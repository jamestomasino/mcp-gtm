import type { Container } from "../schemas/container.js";
import { EntityNotFoundError, ValidationError } from "./errors.js";

type EntityKind = "tag" | "trigger" | "variable" | "folder" | "builtInVariable";
export type EditableEntity = Exclude<EntityKind, "builtInVariable">;
type Entity = {
  kind: string;
  id: string;
  name: string;
  data: Record<string, unknown>;
};
export type Reference = {
  from: Entity;
  to: EntityKind;
  by: "id" | "name";
  target: string;
  field: string;
  weak?: boolean;
};

function cyclicDependencies(edges: Map<Entity, Entity[]>): string[] {
  const visiting = new Set<Entity>();
  const visited = new Set<Entity>();
  const issues = new Set<string>();
  for (const entity of edges.keys()) {
    if (visited.has(entity)) continue;
    const stack = [{ entity, next: 0 }];
    visiting.add(entity);
    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      const dependency = edges.get(frame.entity)?.[frame.next++];
      if (!dependency) {
        visiting.delete(frame.entity);
        visited.add(frame.entity);
        stack.pop();
      } else if (visiting.has(dependency)) {
        const cycleStart = stack.findIndex(
          (item) => item.entity === dependency
        );
        const cycle = stack
          .slice(cycleStart)
          .map((item) => item.entity.name || item.entity.id);
        issues.add(
          `Cyclic ${dependency.kind} dependency: ${[...cycle, cycle[0]].join(" → ")}`
        );
      } else if (!visited.has(dependency)) {
        visiting.add(dependency);
        stack.push({ entity: dependency, next: 0 });
      }
    }
  }
  return [...issues];
}

// GTM exports reference these built-in triggers without a trigger record.
const builtInTriggerIds = new Set([
  "2147479553",
  "2147479572",
  "2147479573",
  "2147479574"
]);

function findEntities(container: Container): Entity[] {
  const collections = [
    ["tag", container.tag, "tagId"],
    ["trigger", container.trigger, "triggerId"],
    ["variable", container.userDefinedVariable, "variableId"],
    ["folder", container.folder, "folderId"],
    ["builtInVariable", container.builtInVariable, "type"],
    ["client", container.client, "clientId"],
    ["transformation", container.transformation, "transformationId"],
    ["zone", container.zone, "zoneId"],
    ["customTemplate", container.customTemplate, "templateId"],
    ["gtagConfig", container.gtagConfig, "gtagConfigId"]
  ] as const;
  return collections.flatMap(([kind, records, idKey]) =>
    (records ?? []).flatMap((data: unknown) => {
      if (data === null || typeof data !== "object" || Array.isArray(data))
        return [];
      const record = data as Record<string, unknown>;
      const id = record[idKey];
      return [
        {
          kind,
          id: typeof id === "string" ? id : "",
          name: typeof record.name === "string" ? record.name : "",
          data: record
        }
      ];
    })
  );
}

function referencesFrom(from: Entity): Reference[] {
  const references: Reference[] = [];
  function add(
    to: EntityKind,
    by: Reference["by"],
    target: unknown,
    field: string,
    weak = false
  ) {
    if (typeof target === "string" && target.length > 0) {
      references.push({
        from,
        to,
        by,
        target,
        field,
        ...(weak ? { weak } : {})
      });
    }
  }

  function visit(value: unknown, field: string) {
    if (typeof value === "string") {
      for (const match of value.matchAll(/\{\{([^{}]+)\}\}/g)) {
        add("variable", "name", match[1], field);
      }
    } else if (Array.isArray(value)) {
      value.forEach((item, index) => visit(item, `${field}[${index}]`));
    } else if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      const type =
        typeof record.type === "string"
          ? record.type.replaceAll("_", "").toLowerCase()
          : "";
      if (type === "triggerreference" || type === "tagreference") {
        const to = type === "triggerreference" ? "trigger" : "tag";
        add(
          to,
          to === "tag" ? "name" : "id",
          record.value,
          `${field}.value`,
          record.isWeakReference === true
        );
      }
      for (const [key, child] of Object.entries(record)) {
        // GTM exports the event-name operand as an implicit system variable.
        if (
          from.kind === "trigger" &&
          field.startsWith("customEventFilter[") &&
          record.key === "arg0" &&
          key === "value" &&
          child === "{{_event}}"
        ) {
          continue;
        }
        if (key !== "key" && key !== "type") visit(child, `${field}.${key}`);
      }
    }
  }

  const { data } = from;
  add("folder", "id", data.parentFolderId, "parentFolderId");
  if (from.kind === "zone") {
    const ids = (
      data.boundary as { customEvaluationTriggerId?: unknown[] } | undefined
    )?.customEvaluationTriggerId;
    if (Array.isArray(ids)) {
      ids.forEach((id) =>
        add("trigger", "id", id, "boundary.customEvaluationTriggerId")
      );
    }
  }
  for (const field of [
    "firingTriggerId",
    "blockingTriggerId",
    "enablingTriggerId",
    "disablingTriggerId"
  ]) {
    const ids = data[field];
    if (Array.isArray(ids))
      ids.forEach((id) => add("trigger", "id", id, field));
  }
  if (Array.isArray(data.blockingTagId)) {
    data.blockingTagId.forEach((id) => add("tag", "id", id, "blockingTagId"));
  }
  for (const field of ["setupTag", "teardownTag"]) {
    const sequence = data[field];
    if (Array.isArray(sequence)) {
      for (const item of sequence) add("tag", "name", item?.tagName, field);
    }
  }
  for (const field of [
    "parameter",
    "filter",
    "customEventFilter",
    "autoEventFilter",
    "boundary",
    "typeRestriction",
    "priority",
    "monitoringMetadata",
    "formatValue"
  ]) {
    visit(data[field], field);
  }
  return references;
}

export function inspectReferences(container: Container) {
  const entities = findEntities(container);
  const references = entities.flatMap(referencesFrom);
  const targets = new Map<string, Entity[]>();
  for (const entity of entities) {
    for (const by of ["id", "name"] as const) {
      if (!entity[by]) continue;
      const key = JSON.stringify([entity.kind, by, entity[by]]);
      const matches = targets.get(key);
      if (matches) matches.push(entity);
      else targets.set(key, [entity]);
    }
  }

  function resolve(reference: Reference): Entity[] {
    const matches =
      targets.get(
        JSON.stringify([reference.to, reference.by, reference.target])
      ) ?? [];
    if (matches.length === 0 && reference.to === "variable") {
      return (
        targets.get(
          JSON.stringify(["builtInVariable", "name", reference.target])
        ) ?? []
      );
    }
    return matches;
  }

  const issues = [...targets.values()]
    .filter((matches) => matches.length > 1)
    .flatMap((matches) => {
      const [first, ...rest] = matches;
      if (first.id && rest.every((entry) => entry.id === first.id)) {
        return [`Duplicate ${first.kind} ID ${first.id}`];
      }
      return [];
    });
  const unresolvedVariables = new Set<string>();
  const dependencies = new Map<Entity, Entity[]>();
  for (const reference of references) {
    const matches = resolve(reference);
    const { from, to, target, field } = reference;
    if (matches.length === 1) {
      const [match] = matches;
      const sequence =
        to === "tag" && (field === "setupTag" || field === "teardownTag");
      if (
        !reference.weak &&
        from.kind === match.kind &&
        (to !== "tag" || sequence)
      ) {
        const [first, second] =
          field === "teardownTag" ? [match, from] : [from, match];
        const links = dependencies.get(first);
        if (links) links.push(second);
        else dependencies.set(first, [second]);
      }
      continue;
    }
    if (matches.length === 0) {
      if (reference.weak || (to === "trigger" && builtInTriggerIds.has(target)))
        continue;
      if (to === "variable") {
        unresolvedVariables.add(target);
        continue;
      }
    }
    issues.push(
      `${from.kind} "${from.name || from.id}" ${field} references ${matches.length ? "ambiguous" : "missing"} ${to} "${target}"`
    );
  }
  return {
    entities,
    references,
    issues: [...new Set([...issues, ...cyclicDependencies(dependencies)])],
    unresolvedVariables: [...unresolvedVariables],
    resolve
  };
}

export function findInboundReferences(
  container: Container,
  kind: EditableEntity,
  id: string
) {
  const graph = inspectReferences(container);
  const matches = graph.entities.filter(
    (entry) => entry.kind === kind && entry.id === id
  );
  if (matches.length === 0) {
    const label = kind[0].toUpperCase() + kind.slice(1);
    throw new EntityNotFoundError(`${label} not found: ${id}`);
  }
  if (matches.length > 1)
    throw new ValidationError(`Duplicate ${kind} ID: ${id}`);
  const [entity] = matches;
  const inbound = graph.references.filter(
    (edge) =>
      edge.from !== entity &&
      edge.to === kind &&
      edge.target === entity[edge.by]
  );
  return { entity, inbound };
}

export function checkReferenceImpact(
  container: Container,
  kind: EditableEntity,
  id: string,
  allowReferenced: boolean,
  newName?: string
): void {
  const { entity, inbound } = findInboundReferences(container, kind, id);
  if (allowReferenced || newName === entity.name) return;
  const affected = inbound.filter(
    (edge) => !edge.weak && (newName === undefined || edge.by === "name")
  );
  if (affected.length === 0) return;
  throw new ValidationError(
    `${kind} "${entity.name}" has ${affected.length} incoming reference(s) in this export. Check gtm_check_delete or set allow_referenced to true.`
  );
}
