import { z } from "zod";
import { isTagEnabled } from "../schemas/tag.js";
import type { ContainerStore } from "../store.js";
import { resolveTriggerNames } from "../utils/entity.js";
import {
  type EditableEntity,
  findInboundReferences,
  inspectReferences
} from "../utils/references.js";
import { textResult } from "../utils/response.js";
import {
  getTagTypeName,
  getTriggerTypeName,
  getVariableTypeName
} from "../utils/typeCodes.js";

const EditableEntitySchema = z.enum(["tag", "trigger", "variable", "folder"]);

/** Analysis tools: dependencies, unused entities, orphaned triggers, validation */
export function registerAnalysisTools(store: ContainerStore) {
  return [
    {
      name: "gtm_get_tag_dependencies",
      description:
        "Show which triggers and variables a tag references. Requires a loaded container.",
      parameters: z.object({
        tag_id: z.string().optional().describe("Tag ID to analyze"),
        name: z
          .string()
          .optional()
          .describe("Tag name to analyze (alternative to tag_id)")
      }),
      handler: async ({ tag_id, name }: { tag_id?: string; name?: string }) => {
        let tag;
        if (tag_id) {
          tag = store.tags.find((t) => t.tagId === tag_id);
        } else if (name) {
          tag = store.tags.find((t) => t.name === name);
        }
        if (!tag) {
          throw new Error(
            `Tag not found. Provided: tag_id=${tag_id ?? "none"}, name=${name ?? "none"}`
          );
        }
        const graph = inspectReferences(store.data.containerVersion.container);
        const references = graph.references.filter(
          (reference) => reference.from.data === tag
        );
        const variableNames = new Set(
          references
            .filter((reference) => reference.to === "variable")
            .map((reference) => reference.target)
        );
        return textResult({
          tag_id: tag.tagId,
          tag_name: tag.name,
          firing_triggers: (tag.firingTriggerId ?? []).map((id) => ({
            trigger_id: id,
            trigger_name: resolveTriggerNames([id], store.triggers)[0]
          })),
          variables: [...variableNames],
          references: references.map((reference) => ({
            kind: reference.to,
            target: reference.target,
            field: reference.field,
            ...(reference.weak ? { weak: true } : {})
          })),
          blocking_triggers: (tag.blockingTriggerId ?? []).map((id) => ({
            trigger_id: id,
            trigger_name: resolveTriggerNames([id], store.triggers)[0]
          }))
        });
      }
    },
    {
      name: "gtm_check_delete",
      description:
        "Preview references that may break if an entity is deleted. Uses the loaded export and does not edit it.",
      parameters: z.object({
        kind: EditableEntitySchema,
        id: z.string()
      }),
      outputSchema: z.object({
        kind: EditableEntitySchema,
        id: z.string(),
        name: z.string(),
        reference_coverage: z.literal("loaded_export_only"),
        inbound_references: z.array(
          z.object({
            kind: z.string(),
            id: z.string(),
            name: z.string(),
            field: z.string(),
            weak: z.boolean()
          })
        )
      }),
      handler: async ({ kind, id }: { kind: EditableEntity; id: string }) => {
        const { entity, inbound } = findInboundReferences(
          store.data.containerVersion.container,
          kind,
          id
        );
        return textResult({
          kind,
          id,
          name: entity.name,
          reference_coverage: "loaded_export_only",
          inbound_references: inbound.map((edge) => ({
            kind: edge.from.kind,
            id: edge.from.id,
            name: edge.from.name,
            field: edge.field,
            weak: edge.weak ?? false
          }))
        });
      }
    },
    {
      name: "gtm_find_unused_entities",
      description:
        "Find paused tags and triggers or variables with no detected references in the loaded export. Use the results to review candidates before deleting; a partial export and external code can hide references.",
      parameters: z.object({
        entity_type: z
          .enum(["tags", "triggers", "variables", "all"])
          .optional()
          .default("all")
          .describe("Which entity type to check")
      }),
      handler: async ({ entity_type }: { entity_type: string }) => {
        const result: Record<
          string,
          { id: string; name: string; type?: string; type_name?: string }[]
        > = {};

        const { references } = inspectReferences(
          store.data.containerVersion.container
        );
        if (entity_type === "triggers" || entity_type === "all") {
          const usedTriggerIds = new Set(
            references
              .filter((edge) => edge.to === "trigger")
              .map((edge) => edge.target)
          );
          result.triggers = store.triggers
            .filter((t) => !usedTriggerIds.has(t.triggerId))
            .map((t) => ({
              id: t.triggerId,
              name: t.name,
              type: t.type,
              type_name: getTriggerTypeName(t.type)
            }));
        }

        if (entity_type === "variables" || entity_type === "all") {
          const names = new Set(
            references
              .filter((edge) => edge.to === "variable")
              .map((edge) => edge.target)
          );
          result.variables = store.variables
            .filter((v) => !names.has(v.name))
            .map((v) => ({
              id: v.variableId,
              name: v.name,
              type: v.type,
              type_name: getVariableTypeName(v.type)
            }));
        }

        if (entity_type === "tags" || entity_type === "all") {
          const tagReferences = references.filter((edge) => edge.to === "tag");
          const tagIds = new Set(
            tagReferences
              .filter((edge) => edge.by === "id")
              .map((edge) => edge.target)
          );
          const tagNames = new Set(
            tagReferences
              .filter((edge) => edge.by === "name")
              .map((edge) => edge.target)
          );
          result.tags = store.tags
            .filter(
              (t) =>
                !isTagEnabled(t) &&
                !tagIds.has(t.tagId) &&
                !tagNames.has(t.name)
            )
            .map((t) => ({
              id: t.tagId,
              name: t.name,
              type: t.type,
              type_name: getTagTypeName(t.type)
            }));
        }

        return textResult({
          ...result,
          reference_coverage: "loaded_export_only"
        });
      }
    },
    {
      name: "gtm_find_orphaned_triggers",
      description:
        "Find triggers with no detected references in the loaded export.",
      parameters: z.object({}),
      handler: async () => {
        const { references } = inspectReferences(
          store.data.containerVersion.container
        );
        const usedTriggerIds = new Set(
          references
            .filter((edge) => edge.to === "trigger")
            .map((edge) => edge.target)
        );
        const orphaned = store.triggers
          .filter((t) => !usedTriggerIds.has(t.triggerId))
          .map((t) => ({
            trigger_id: t.triggerId,
            name: t.name,
            type: t.type
          }));
        return textResult({
          orphaned_triggers: orphaned,
          total_count: orphaned.length,
          reference_coverage: "loaded_export_only"
        });
      }
    },
    {
      name: "gtm_validate_container",
      description:
        "Check the loaded export's structure and known GTM references. Reports unresolved variable names separately because exports can be partial.",
      parameters: z.object({}),
      outputSchema: z.object({
        valid: z.boolean(),
        issue_count: z.number().int().nonnegative(),
        issues: z.array(z.string()),
        structural_valid: z.boolean(),
        reference_coverage: z.literal("loaded_export_only"),
        unresolved_variables: z.array(z.string())
      }),
      handler: async () => {
        const structuralIssues = store.validate();
        const graph = inspectReferences(store.data.containerVersion.container);
        const issues = [...structuralIssues, ...graph.issues];
        return textResult({
          valid: issues.length === 0,
          issue_count: issues.length,
          issues,
          structural_valid: structuralIssues.length === 0,
          reference_coverage: "loaded_export_only",
          unresolved_variables: graph.unresolvedVariables
        });
      }
    }
  ];
}
