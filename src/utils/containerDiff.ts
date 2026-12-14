import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { ContainerVersion } from "../schemas/export.js";

const collections = {
  tags: { key: "tag", id: "tagId", merge: true },
  triggers: { key: "trigger", id: "triggerId", merge: true },
  variables: { key: "userDefinedVariable", id: "variableId", merge: true },
  folders: { key: "folder", id: "folderId" },
  built_in_variables: { key: "builtInVariable", id: "type", crossKey: "type" },
  zones: { key: "zone", id: "zoneId" },
  clients: { key: "client", id: "clientId" },
  transformations: { key: "transformation", id: "transformationId" },
  custom_templates: { key: "customTemplate", id: "templateId" },
  gtag_configs: { key: "gtagConfig", id: "gtagConfigId", crossKey: "type" }
} as const;

const EntitySummarySchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  index: z.number().int().nonnegative().optional()
});
const DiffCollectionSchema = z.object({
  count_a: z.number().int().nonnegative(),
  count_b: z.number().int().nonnegative(),
  added: z.array(EntitySummarySchema),
  removed: z.array(EntitySummarySchema),
  modified: z.array(
    EntitySummarySchema.extend({
      before: EntitySummarySchema,
      changes: z.array(
        z.object({
          path: z.string(),
          kind: z.enum(["added", "removed", "modified"])
        })
      ),
      changes_truncated: z.boolean()
    })
  ),
  ambiguous: z.array(
    z.object({
      key: z.string().nullable(),
      before: z.array(EntitySummarySchema),
      after: z.array(EntitySummarySchema)
    })
  ),
  potential_merge_conflicts: z.array(
    z.object({
      before: EntitySummarySchema,
      after: EntitySummarySchema
    })
  )
});

export const ContainerDiffResultSchema = z.object({
  same_container: z.boolean(),
  ...Object.fromEntries(
    Object.keys(collections).map((key) => [key, DiffCollectionSchema])
  )
});

const metadataFields = new Set([
  "accountId",
  "containerId",
  "workspaceId",
  "path",
  "fingerprint",
  "tagManagerUrl"
]);

const MAX_CHANGED_PATHS = 100;

type FieldChange = {
  path: string;
  kind: "added" | "removed" | "modified";
};

type Summary = {
  id?: string;
  name?: string;
  index?: number;
};

type IndexedEntity = { value: unknown; summary: Summary };

type CollectionSpec = {
  id: string;
  crossKey?: string;
  merge?: boolean;
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length ? value : undefined;
}

function indexEntities(
  entities: unknown[],
  spec: CollectionSpec,
  sameContainer: boolean
): Map<string | undefined, IndexedEntity[]> {
  const matchField = sameContainer ? spec.id : (spec.crossKey ?? "name");
  const byIdentity = new Map<string | undefined, IndexedEntity[]>();
  for (const [index, value] of entities.entries()) {
    const entity = asRecord(value);
    const id = asString(entity?.[spec.id]);
    const name =
      asString(entity?.name) ?? asString(entity?.[spec.crossKey ?? "name"]);
    const match = asString(entity?.[matchField]);
    const summary = { id, name, ...(!match ? { index } : {}) };
    const item = { value, summary };
    const matches = byIdentity.get(match);
    if (matches) matches.push(item);
    else byIdentity.set(match, [item]);
  }
  return byIdentity;
}

function compareFields(before: unknown, after: unknown, ignore: Set<string>) {
  const changes: FieldChange[] = [];
  let truncated = false;

  function visit(
    beforeValue: unknown,
    afterValue: unknown,
    path: string
  ): void {
    if (truncated || Object.is(beforeValue, afterValue)) return;
    const beforeRecord = asRecord(beforeValue);
    const afterRecord = asRecord(afterValue);

    if (beforeRecord && afterRecord) {
      const keys = new Set([
        ...Object.keys(beforeRecord),
        ...Object.keys(afterRecord)
      ]);
      for (const key of [...keys].sort()) {
        if (!path && ignore.has(key)) continue;
        const segment = key.replaceAll("~", "~0").replaceAll("/", "~1");
        visit(
          Object.hasOwn(beforeRecord, key) ? beforeRecord[key] : undefined,
          Object.hasOwn(afterRecord, key) ? afterRecord[key] : undefined,
          `${path}/${segment}`
        );
        if (truncated) break;
      }
      return;
    }

    if (Array.isArray(beforeValue) && Array.isArray(afterValue)) {
      const length = Math.max(beforeValue.length, afterValue.length);
      for (let index = 0; index < length && !truncated; index++) {
        visit(beforeValue[index], afterValue[index], `${path}/${index}`);
      }
      return;
    }

    if (changes.length === MAX_CHANGED_PATHS) {
      truncated = true;
      return;
    }
    const kind =
      beforeValue === undefined
        ? "added"
        : afterValue === undefined
          ? "removed"
          : "modified";
    changes.push({ path, kind });
  }

  visit(before, after, "");
  return { changes, changes_truncated: truncated };
}

function diffCollection(
  before: unknown[],
  after: unknown[],
  spec: CollectionSpec,
  sameContainer: boolean
) {
  const added: Summary[] = [];
  const removed: Summary[] = [];
  const modified: Array<
    Summary & {
      before: Summary;
      changes: FieldChange[];
      changes_truncated: boolean;
    }
  > = [];
  const ambiguous: Array<{
    key: string | null;
    before: Summary[];
    after: Summary[];
  }> = [];
  const potentialMergeConflicts: Array<{ before: Summary; after: Summary }> =
    [];
  const beforeIndex = indexEntities(before, spec, sameContainer);
  const afterIndex = indexEntities(after, spec, sameContainer);
  const ignore = sameContainer
    ? metadataFields
    : new Set([...metadataFields, spec.id]);

  for (const key of new Set([...beforeIndex.keys(), ...afterIndex.keys()])) {
    const oldItems = beforeIndex.get(key) ?? [];
    const newItems = afterIndex.get(key) ?? [];
    if (key === undefined || oldItems.length > 1 || newItems.length > 1) {
      if (
        key === undefined &&
        isDeepStrictEqual(
          oldItems.map((item) => item.value),
          newItems.map((item) => item.value)
        )
      )
        continue;
      ambiguous.push({
        key: key ?? null,
        before: oldItems.map((item) => item.summary),
        after: newItems.map((item) => item.summary)
      });
      continue;
    }

    const [oldItem] = oldItems;
    const [newItem] = newItems;
    if (!oldItem) {
      added.push(newItem.summary);
    } else if (!newItem) {
      removed.push(oldItem.summary);
    } else {
      const fields = compareFields(oldItem.value, newItem.value, ignore);
      if (fields.changes.length > 0) {
        modified.push({
          ...newItem.summary,
          before: oldItem.summary,
          ...fields
        });
        if (!sameContainer && spec.merge) {
          potentialMergeConflicts.push({
            before: oldItem.summary,
            after: newItem.summary
          });
        }
      }
    }
  }

  return {
    added,
    removed,
    modified,
    ambiguous,
    potential_merge_conflicts: potentialMergeConflicts,
    count_a: before.length,
    count_b: after.length
  };
}

export function diffContainerVersions(
  a: ContainerVersion,
  b: ContainerVersion
) {
  const sameContainer =
    a.accountId === b.accountId && a.containerId === b.containerId;
  return {
    same_container: sameContainer,
    ...Object.fromEntries(
      Object.entries(collections).map(([name, spec]) => [
        name,
        diffCollection(
          a.container[spec.key] ?? [],
          b.container[spec.key] ?? [],
          spec,
          sameContainer
        )
      ])
    )
  };
}
