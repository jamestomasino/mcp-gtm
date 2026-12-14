import { z } from "zod";
import { ParameterInputListSchema } from "../schemas/parameter.js";
import { isTagEnabled, type Tag } from "../schemas/tag.js";
import type { ContainerStore } from "../store.js";
import { resolveFolderName, resolveTriggerNames } from "../utils/entity.js";
import { checkReferenceImpact } from "../utils/references.js";
import { textResult } from "../utils/response.js";
import { getTagTypeName } from "../utils/typeCodes.js";

/** Tag tools (CRUD + search) */
export function registerTagTools(store: ContainerStore) {
  return [
    {
      name: "gtm_list_tags",
      description:
        "List all tags with summary info, trigger assignments, and consent settings. Requires a loaded container.",
      parameters: z.object({}),
      handler: async () => {
        const tags = store.tags.map((tag) => ({
          tag_id: tag.tagId,
          name: tag.name,
          type: tag.type,
          type_name: getTagTypeName(tag.type),
          enabled: isTagEnabled(tag),
          folder_id: tag.parentFolderId ?? null,
          folder_name: resolveFolderName(tag.parentFolderId, store.folders),
          firing_trigger_ids: tag.firingTriggerId ?? [],
          firing_trigger_names: resolveTriggerNames(
            tag.firingTriggerId ?? [],
            store.triggers
          ),
          blocking_trigger_ids: tag.blockingTriggerId ?? [],
          blocking_trigger_names: resolveTriggerNames(
            tag.blockingTriggerId ?? [],
            store.triggers
          ),
          consent_settings: tag.consentSettings ?? null,
          notes: tag.notes ?? null
        }));
        return textResult({ tags, total_count: tags.length });
      }
    },
    {
      name: "gtm_get_tag",
      description:
        "Get full tag configuration by tag_id or name. Requires a loaded container.",
      parameters: z.object({
        tag_id: z.string().optional().describe("Tag ID to look up"),
        name: z
          .string()
          .optional()
          .describe("Tag name to look up (alternative to tag_id)")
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
        return textResult({
          ...tag,
          type_name: getTagTypeName(tag.type),
          folder_name: resolveFolderName(tag.parentFolderId, store.folders),
          firing_trigger_names: resolveTriggerNames(
            tag.firingTriggerId ?? [],
            store.triggers
          ),
          blocking_trigger_names: resolveTriggerNames(
            tag.blockingTriggerId ?? [],
            store.triggers
          )
        });
      }
    },
    {
      name: "gtm_create_tag",
      description:
        "Create a new tag. Validates against GTM schema, auto-assigns tagId if not provided.",
      parameters: z.object({
        name: z.string().describe("Tag name"),
        type: z
          .string()
          .describe(
            "Tag type code (e.g. gaawe for GA4, googtag for Google Tag, html for Custom HTML)"
          ),
        folder_id: z.string().optional().describe("Parent folder ID"),
        notes: z.string().optional().describe("Notes for the tag"),
        enabled: z
          .boolean()
          .optional()
          .describe("Whether the tag is enabled (default: true)"),
        parameters: ParameterInputListSchema.describe(
          "Tag configuration parameters (e.g. html content for Custom HTML tags)"
        ),
        firing_trigger_ids: z
          .array(z.string())
          .optional()
          .describe("Firing trigger IDs for the tag"),
        blocking_trigger_ids: z
          .array(z.string())
          .optional()
          .describe("Blocking trigger IDs for the tag"),
        consent_types: z
          .array(z.string())
          .optional()
          .describe(
            "Required consent types (e.g. ad_storage, analytics_storage). Empty array means no consent required."
          )
      }),
      handler: async (params: Record<string, unknown>) => {
        const consentSettings =
          params.consent_types !== undefined
            ? (params.consent_types as string[]).length === 0
              ? { consentStatus: "NOT_NEEDED" }
              : {
                  consentStatus: "NEEDED",
                  consentType: {
                    type: "LIST",
                    list: (params.consent_types as string[]).map((value) => ({
                      type: "TEMPLATE",
                      value
                    }))
                  }
                }
            : undefined;

        const tag = store.createTag({
          name: params.name,
          type: params.type,
          parentFolderId: params.folder_id,
          notes: params.notes,
          enabled: params.enabled !== false,
          parameter: params.parameters,
          firingTriggerId: params.firing_trigger_ids,
          blockingTriggerId: params.blocking_trigger_ids,
          consentSettings
        });
        return textResult({
          status: "created",
          tag,
          type_name: getTagTypeName(tag.type)
        });
      }
    },
    {
      name: "gtm_update_tag",
      description: "Update an existing tag by tag_id.",
      parameters: z.object({
        tag_id: z.string().describe("Tag ID to update"),
        name: z.string().optional().describe("New tag name"),
        allow_referenced: z
          .boolean()
          .optional()
          .describe("Allow renaming when other entities reference this name"),
        folder_id: z.string().optional().describe("New parent folder ID"),
        notes: z.string().optional().describe("New notes"),
        enabled: z.boolean().optional().describe("Enable or disable the tag"),
        firing_trigger_ids: z
          .array(z.string())
          .optional()
          .describe("Replace the tag's firing trigger IDs"),
        blocking_trigger_ids: z
          .array(z.string())
          .optional()
          .describe("Replace the tag's blocking trigger IDs"),
        consent_types: z
          .array(z.string())
          .optional()
          .describe(
            "Replace required additional consent types; an empty array marks no additional consent required"
          ),
        parameters: ParameterInputListSchema.describe(
          "Replace the tag's configuration parameters"
        )
      }),
      handler: async ({
        tag_id,
        ...updates
      }: {
        tag_id: string;
        [key: string]: unknown;
      }) => {
        const updatesObj: Record<string, unknown> = {};
        if (typeof updates.name === "string") {
          checkReferenceImpact(
            store.data.containerVersion.container,
            "tag",
            tag_id,
            updates.allow_referenced === true,
            updates.name
          );
          updatesObj.name = updates.name;
        }
        if (updates.folder_id !== undefined)
          updatesObj.parentFolderId = updates.folder_id as string;
        if (updates.notes !== undefined)
          updatesObj.notes = updates.notes as string;
        if (updates.enabled !== undefined)
          updatesObj.enabled = updates.enabled as boolean;
        if (updates.firing_trigger_ids !== undefined)
          updatesObj.firingTriggerId = updates.firing_trigger_ids as string[];
        if (updates.blocking_trigger_ids !== undefined)
          updatesObj.blockingTriggerId =
            updates.blocking_trigger_ids as string[];
        if (updates.consent_types !== undefined) {
          const consentTypes = updates.consent_types as string[];
          updatesObj.consentSettings =
            consentTypes.length === 0
              ? { consentStatus: "NOT_NEEDED" }
              : {
                  consentStatus: "NEEDED",
                  consentType: {
                    type: "LIST",
                    list: consentTypes.map((value) => ({
                      type: "TEMPLATE",
                      value
                    }))
                  }
                };
        }
        if (updates.parameters !== undefined && updates.parameters !== null) {
          updatesObj.parameter = updates.parameters as unknown[];
        }
        const tag = store.updateTag(tag_id, updatesObj as Partial<Tag>);
        return textResult({ status: "updated", tag });
      }
    },
    {
      name: "gtm_delete_tag",
      description: "Delete a tag from the container by tag_id.",
      parameters: z.object({
        tag_id: z.string().describe("Tag ID to delete"),
        allow_referenced: z
          .boolean()
          .optional()
          .describe("Allow deleting an entity with references")
      }),
      handler: async ({
        tag_id,
        allow_referenced
      }: {
        tag_id: string;
        allow_referenced?: boolean;
      }) => {
        checkReferenceImpact(
          store.data.containerVersion.container,
          "tag",
          tag_id,
          allow_referenced === true
        );
        const deleted = store.deleteTag(tag_id);
        if (!deleted) throw new Error(`Tag not found: ${tag_id}`);
        return textResult({ status: "deleted", tag_id });
      }
    },
    {
      name: "gtm_find_tags_by_type",
      description:
        "Find tags by type code (e.g. gaawe, googtag, html). Requires a loaded container.",
      parameters: z.object({
        type: z.string().describe("Tag type code to search for")
      }),
      handler: async ({ type }: { type: string }) => {
        const matched = store.tags
          .filter((t) => t.type === type)
          .map((t) => ({
            tag_id: t.tagId,
            name: t.name,
            type: t.type,
            type_name: getTagTypeName(t.type),
            enabled: isTagEnabled(t)
          }));
        return textResult({
          type,
          type_name: getTagTypeName(type),
          tags: matched,
          total_count: matched.length
        });
      }
    }
  ];
}
