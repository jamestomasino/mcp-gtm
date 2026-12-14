import { z } from "zod";
import type { Tag, Trigger, Variable } from "../schemas/index.js";
import type { ContainerStore } from "../store.js";
import { resolveTriggerName } from "../utils/entity.js";
import { ContainerNotLoadedError } from "../utils/errors.js";
import { textResult } from "../utils/response.js";
import { getTagTypeName } from "../utils/typeCodes.js";

// ---------------------------------------------------------------------------
// GTM Tag Firing Order Constants
// ---------------------------------------------------------------------------

/**
 * GTM evaluates tags in a deterministic order on each event:
 *
 * 1. Google tags (gaawe, googtag, ua, awct, gf, dbm, adm, dfa, rem) — sorted by tagId ascending
 * 2. Custom HTML tags (html) — sorted by tagId ascending
 * 3. Custom Image tags (img) — sorted by tagId ascending
 * 4. Custom Template tags (cvt_*) — sorted by tagId ascending
 *
 * Within each group, lower tagId fires first.
 * Tags can override this with "tagsToOverride" (fires after) and
 * "blockingTagId" (won't fire until the blocking tag completes).
 */
const FIRING_ORDER_GROUP_PRIORITY: Record<string, number> = {
  // Google tags fire first
  gaawe: 1,
  googtag: 1,
  ua: 1,
  awct: 1,
  gf: 1,
  dbm: 1,
  adm: 1,
  dfa: 1,
  rem: 1,
  // Custom HTML fires second
  html: 2,
  // Custom Image fires third
  img: 3,
  // Custom templates fire last
  cvt_: 4
};

function getFiringGroup(tag: Tag): { group: string; priority: number } {
  const priority =
    FIRING_ORDER_GROUP_PRIORITY[tag.type] ?? FIRING_ORDER_GROUP_PRIORITY.cvt_;
  const group =
    priority === 1
      ? "google"
      : priority === 2
        ? "custom_html"
        : priority === 3
          ? "custom_image"
          : "custom_template";
  return { group, priority };
}

// ---------------------------------------------------------------------------
// Consent Mode Detection Helpers
// ---------------------------------------------------------------------------

const CONSENT_TYPES = new Set([
  "ad_storage",
  "ad_user_data",
  "ad_personalization",
  "analytics_storage",
  "functionality_storage",
  "personalization_storage",
  "security_storage"
]);

const CONSENT_HINT =
  /(?:^|[^a-z0-9])(?:consent(?:_?mode)?|gdpr|ccpa|cmp|(?:ad|analytics|functionality|personalization|security)_storage|ad_user_data|ad_personalization)(?=$|[^a-z0-9])/i;

type ConsentCommand = "default" | "update";

function getConsentCommandReferences(tag: Tag): ConsentCommand[] {
  const parameters = tag.parameter ?? [];
  const command = parameters.find(
    (parameter) => parameter.key === "command"
  )?.value;
  const hasConsentState = parameters.some(
    (parameter) =>
      CONSENT_TYPES.has(parameter.key) &&
      (parameter.value === "granted" || parameter.value === "denied")
  );
  const code =
    tag.type === "html"
      ? parameters.find((parameter) => parameter.key === "html")?.value
      : undefined;
  const commands = new Set<ConsentCommand>();
  if (hasConsentState && (command === "default" || command === "update")) {
    commands.add(command);
  }
  if (typeof code === "string") {
    for (const match of code.matchAll(
      /\bgtag\s*\(\s*['"]consent['"]\s*,\s*['"](default|update)['"]/g
    )) {
      commands.add(match[1] as ConsentCommand);
    }
  }
  return [...commands];
}

/**
 * Google tag templates that implement their own built-in Consent Mode checks.
 * These tags should not be treated as unprotected merely because they do not
 * have a user-defined blocking trigger.
 */
const GOOGLE_CONSENT_AWARE_TAG_TYPES = new Set([
  "gaawe",
  "googtag",
  "gclidw",
  "awct",
  "flc",
  "fls"
]);

const LIKELY_GOOGLE_DATA_COLLECTION_TAG_TYPES = new Set([
  ...GOOGLE_CONSENT_AWARE_TAG_TYPES,
  "ua",
  "gf",
  "dbm",
  "adm",
  "dfa",
  "rem"
]);

function containsConsentKeyword(value: unknown): boolean {
  return typeof value === "string" && CONSENT_HINT.test(value);
}

function hasConsentReferences(params: unknown[]): boolean {
  function walk(v: unknown): boolean {
    if (typeof v === "string") return containsConsentKeyword(v);
    if (Array.isArray(v)) return v.some(walk);
    if (v && typeof v === "object") return Object.values(v).some(walk);
    return false;
  }
  return params.some(walk);
}

function hasAdditionalConsentChecks(tag: Tag): boolean {
  if (tag.consentSettings?.consentStatus !== "NEEDED") return false;

  const consentType: unknown = tag.consentSettings.consentType;
  const entries =
    consentType && typeof consentType === "object" && "list" in consentType
      ? consentType.list
      : consentType;
  return (
    Array.isArray(entries) &&
    entries.some((entry: unknown) => {
      const name =
        entry && typeof entry === "object" && "value" in entry
          ? entry.value
          : entry;
      return typeof name === "string" && name.trim().length > 0;
    })
  );
}

function isActiveTag(tag: Tag): boolean {
  return tag.enabled !== false && tag.paused !== true;
}

/**
 * GTM's built-in page lifecycle triggers are referenced by reserved, high
 * numeric IDs and are intentionally omitted from exported trigger arrays.
 */
function isBuiltInTriggerId(id: string): boolean {
  if (!/^\d+$/.test(id)) return false;
  const numericId = Number(id);
  return numericId >= 2_147_470_000 && numericId <= 2_147_483_647;
}

function isLikelyConsentBlockingTrigger(
  trigger: Trigger,
  store: ContainerStore
): boolean {
  const isException = store.tags.some(
    (tag) =>
      isActiveTag(tag) &&
      (tag.blockingTriggerId ?? []).includes(trigger.triggerId)
  );
  return (
    isException &&
    (containsConsentKeyword(trigger.name) ||
      hasConsentReferences([
        trigger.filter,
        trigger.customEventFilter,
        trigger.autoEventFilter
      ]))
  );
}

function isConsentManagementTag(tag: Tag): boolean {
  if (getConsentCommandReferences(tag).length > 0) return true;
  if (containsConsentKeyword(tag.name)) return true;
  if (Array.isArray(tag.parameter) && hasConsentReferences(tag.parameter))
    return true;
  return false;
}

function isConsentVariable(variable: Variable): boolean {
  if (containsConsentKeyword(variable.name)) return true;
  if (
    Array.isArray(variable.parameter) &&
    hasConsentReferences(variable.parameter)
  )
    return true;
  return false;
}

function getSequencingDependencies(tag: Tag): {
  firesAfter: string[];
  firesBefore: string[];
} {
  const firesAfter: string[] = [];
  if (Array.isArray(tag.parameter)) {
    for (const param of tag.parameter) {
      if (param.key === "tagsToOverride" && typeof param.value === "string") {
        firesAfter.push(param.value);
      }
      if (param.key === "tagsToOverride" && Array.isArray(param.value)) {
        firesAfter.push(...param.value.filter((v) => typeof v === "string"));
      }
    }
  }
  return { firesAfter, firesBefore: [] };
}

// ---------------------------------------------------------------------------
// Data Collection Tag Types
// ---------------------------------------------------------------------------

function isLikelyDataCollectionTag(tag: Tag): boolean {
  if (
    LIKELY_GOOGLE_DATA_COLLECTION_TAG_TYPES.has(tag.type) ||
    tag.type === "img"
  ) {
    return true;
  }
  if (tag.type !== "html") return false;

  const serializedParameters = JSON.stringify(tag.parameter ?? []);
  return [
    /https?:\/\//i,
    /(^|[^:])\/\/[a-z0-9]/i,
    /\b(?:fetch|sendBeacon)\s*\(/i,
    /\bXMLHttpRequest\b/i,
    /\bnew\s+Image\s*\(/i,
    /\.src\s*=/i,
    /createElement\s*\(\s*["'](?:script|img|iframe)["']/i,
    /\b(?:fbq|gtag|hj|lintrk|pintrk|snaptr|ttq|twq)\s*[.(]/i,
    /\buetq\b/i
  ].some((pattern) => pattern.test(serializedParameters));
}

// ---------------------------------------------------------------------------
// Issue Classification
// ---------------------------------------------------------------------------

export interface LifecycleIssue {
  severity: "critical" | "warning" | "info";
  category: string;
  message: string;
  affected_tags?: string[];
  affected_triggers?: string[];
  recommendation?: string;
}

// ---------------------------------------------------------------------------
// Tool: gtm_analyze_tag_firing_order
// ---------------------------------------------------------------------------

function analyzeTagFiringOrder(store: ContainerStore) {
  const tags = store.tags.filter((t) => t.enabled !== false);

  const firesBeforeMap = new Map<string, string[]>();
  for (const tag of store.tags) {
    const deps = getSequencingDependencies(tag);
    for (const afterId of deps.firesAfter) {
      if (!firesBeforeMap.has(afterId)) firesBeforeMap.set(afterId, []);
      firesBeforeMap.get(afterId)?.push(tag.tagId);
    }
  }

  const sorted = [...tags].sort((a, b) => {
    const aGroup = getFiringGroup(a);
    const bGroup = getFiringGroup(b);
    if (aGroup.priority !== bGroup.priority)
      return aGroup.priority - bGroup.priority;
    return Number(a.tagId) - Number(b.tagId);
  });

  const sequencingConflicts: { tag: string; firesAfter: string }[] = [];
  for (const tag of store.tags) {
    const deps = getSequencingDependencies(tag);
    for (const afterId of deps.firesAfter) {
      const afterTag = store.tags.find((t) => t.tagId === afterId);
      if (afterTag) {
        const aGroup = getFiringGroup(tag);
        const bGroup = getFiringGroup(afterTag);
        if (
          aGroup.priority <= bGroup.priority &&
          Number(tag.tagId) > Number(afterTag.tagId)
        ) {
          sequencingConflicts.push({
            tag: tag.name,
            firesAfter: afterTag.name
          });
        }
      }
    }
  }

  return {
    firing_order: sorted.map((tag, index) => {
      const { group } = getFiringGroup(tag);
      const deps = getSequencingDependencies(tag);
      const firesBefore = firesBeforeMap.get(tag.tagId) ?? [];
      return {
        position: index + 1,
        tag_id: tag.tagId,
        tag_name: tag.name,
        type: tag.type,
        type_name: getTagTypeName(tag.type),
        firing_group: group,
        fires_after: deps.firesAfter.map((id) => {
          const t = store.tags.find((tg) => tg.tagId === id);
          return t ? t.name : id;
        }),
        fires_before: firesBefore.map((id) => {
          const t = store.tags.find((tg) => tg.tagId === id);
          return t ? t.name : id;
        }),
        blocked_by_tag_ids: tag.blockingTagId ?? [],
        blocked_by_trigger_ids: tag.blockingTriggerId ?? []
      };
    }),
    groups: {
      google: sorted.filter((t) => getFiringGroup(t).group === "google").length,
      custom_html: sorted.filter(
        (t) => getFiringGroup(t).group === "custom_html"
      ).length,
      custom_image: sorted.filter(
        (t) => getFiringGroup(t).group === "custom_image"
      ).length,
      custom_template: sorted.filter(
        (t) => getFiringGroup(t).group === "custom_template"
      ).length
    },
    sequencing_conflicts: sequencingConflicts,
    total_tags: sorted.length
  };
}

// ---------------------------------------------------------------------------
// Tool: gtm_analyze_consent_setup
// ---------------------------------------------------------------------------

function analyzeConsentSetup(store: ContainerStore): {
  consent_detected: boolean;
  consent_evidence: {
    command_references: { tag_id: string; commands: ConsentCommand[] }[];
    tags_with_built_in_checks: string[];
    tags_with_additional_checks: string[];
    runtime_status: "unknown";
  };
  consent_management_tags: {
    tag_id: string;
    name: string;
    detection_reason: string;
  }[];
  consent_variables: { variable_id: string; name: string; type: string }[];
  consent_blocking_triggers: {
    trigger_id: string;
    name: string;
    type: string;
    blocked_tags_count: number;
  }[];
  consent_patterns: string[];
  issues: LifecycleIssue[];
  recommendation_summary: string;
} {
  const issues: LifecycleIssue[] = [];
  const consentPatterns: string[] = [];

  const activeTags = store.tags.filter(isActiveTag);
  const consentTags = activeTags.filter(isConsentManagementTag);
  const consentManagementTags = consentTags.map((tag) => ({
    tag_id: tag.tagId,
    name: tag.name,
    detection_reason:
      getConsentCommandReferences(tag).length > 0
        ? "consent_command_reference"
        : containsConsentKeyword(tag.name)
          ? "tag_name"
          : "tag_parameters"
  }));

  const consentVariables = store.variables
    .filter(isConsentVariable)
    .map((variable) => ({
      variable_id: variable.variableId,
      name: variable.name,
      type: variable.type
    }));
  const consentBlockingTriggers = store.triggers
    .filter((trigger) => isLikelyConsentBlockingTrigger(trigger, store))
    .map((trigger) => ({
      trigger_id: trigger.triggerId,
      name: trigger.name,
      type: trigger.type,
      blocked_tags_count: activeTags.filter((tag) =>
        (tag.blockingTriggerId ?? []).includes(trigger.triggerId)
      ).length
    }));

  const commands = consentTags
    .map((tag) => ({
      tag_id: tag.tagId,
      commands: getConsentCommandReferences(tag)
    }))
    .filter((entry) => entry.commands.length > 0);
  const consentDetected =
    consentTags.length > 0 ||
    consentVariables.length > 0 ||
    consentBlockingTriggers.length > 0;
  if (consentTags.length > 0) consentPatterns.push("consent_management_tags");
  if (consentVariables.length > 0)
    consentPatterns.push("consent_state_variables");
  if (consentBlockingTriggers.length > 0)
    consentPatterns.push("consent_blocking_triggers");

  const isWebContainer = store.containerInfo.usageContext.some(
    (context) => context === 1 || String(context).toUpperCase() === "WEB"
  );
  if (isWebContainer && !consentDetected && activeTags.length > 0) {
    issues.push({
      severity: "warning",
      category: "consent_missing",
      message:
        "No consent management indicators were found in this web container export.",
      recommendation:
        "Check whether a consent platform or consent commands run outside this container. Use Tag Assistant to verify consent defaults and updates."
    });
  }

  if (consentDetected) {
    const tagsWithoutAdditionalChecks = activeTags.filter(
      (tag) =>
        isLikelyDataCollectionTag(tag) &&
        !GOOGLE_CONSENT_AWARE_TAG_TYPES.has(tag.type) &&
        !hasAdditionalConsentChecks(tag)
    );

    if (tagsWithoutAdditionalChecks.length > 0) {
      issues.push({
        severity: "warning",
        category: "unprotected_data_collection",
        message:
          "Potential data collection tags have no recognized built-in or additional GTM consent checks. Trigger and script behavior needs runtime verification.",
        affected_tags: tagsWithoutAdditionalChecks.map((tag) => tag.name),
        recommendation:
          "Verify the firing and exception conditions against the intended consent types. Check tag behavior before and after consent changes in Tag Assistant."
      });
    }
  }

  for (const tag of store.tags) {
    for (const blockId of tag.blockingTriggerId ?? []) {
      if (
        !isBuiltInTriggerId(blockId) &&
        !store.triggers.find((t) => t.triggerId === blockId)
      ) {
        issues.push({
          severity: "critical",
          category: "orphaned_blocking_reference",
          message: `Tag "${tag.name}" references non-existent blocking trigger ID "${blockId}". This tag may never fire or behave unpredictably.`,
          affected_tags: [tag.name],
          recommendation: `Fix or remove the blocking trigger reference "${blockId}" on tag "${tag.name}".`
        });
      }
    }
  }

  let summary = "No consent management indicators were found in the export.";
  if (consentDetected) {
    summary = "The export contains consent-related indicators.";
  }
  if (issues.some((issue) => issue.severity === "critical")) {
    summary += " Review the critical configuration issues.";
  }
  const recommendationSummary = `${summary} Verify consent defaults, updates, regional behavior, and tag firing in Tag Assistant.`;

  return {
    consent_detected: consentDetected,
    consent_evidence: {
      command_references: commands,
      tags_with_built_in_checks: activeTags
        .filter((tag) => GOOGLE_CONSENT_AWARE_TAG_TYPES.has(tag.type))
        .map((tag) => tag.tagId),
      tags_with_additional_checks: activeTags
        .filter(hasAdditionalConsentChecks)
        .map((tag) => tag.tagId),
      runtime_status: "unknown"
    },
    consent_management_tags: consentManagementTags,
    consent_variables: consentVariables,
    consent_blocking_triggers: consentBlockingTriggers,
    consent_patterns: consentPatterns,
    issues,
    recommendation_summary: recommendationSummary
  };
}

// ---------------------------------------------------------------------------
// Tool: gtm_get_tag_lifecycle
// ---------------------------------------------------------------------------

function getTagLifecyclePhase(tag: Tag, _store: ContainerStore): string {
  if (isConsentManagementTag(tag)) return "consent_management";
  if (isLikelyDataCollectionTag(tag)) return "data_collection";
  return "other";
}

function getTagLifecycle(
  tag: Tag,
  store: ContainerStore
): {
  tag_id: string;
  tag_name: string;
  tag_type: string;
  type_name: string;
  lifecycle_phase: string;
  enabled: boolean;
  firing_order: {
    group: string;
    priority: number;
    position_in_group: number;
  };
  triggers: {
    firing: { id: string; name: string }[];
    blocking: { id: string; name: string }[];
  };
  sequencing: {
    fires_after: string[];
    fires_before: string[];
  };
  consent_related: boolean;
  consent_settings: unknown;
  issues: LifecycleIssue[];
} {
  const issues: LifecycleIssue[] = [];
  const { group, priority } = getFiringGroup(tag);

  const sameGroupTags = store.tags
    .filter((t) => getFiringGroup(t).group === group && t.enabled !== false)
    .sort((a, b) => Number(a.tagId) - Number(b.tagId));
  const positionInGroup =
    sameGroupTags.findIndex((t) => t.tagId === tag.tagId) + 1;

  const deps = getSequencingDependencies(tag);
  const firesBefore = store.tags
    .filter((t) => {
      const tDeps = getSequencingDependencies(t);
      return tDeps.firesAfter.includes(tag.tagId);
    })
    .map((t) => t.name);

  const firingTriggers = (tag.firingTriggerId ?? []).map((id) => ({
    id,
    name: resolveTriggerName(id, store.triggers) ?? id
  }));
  const blockingTriggers = (tag.blockingTriggerId ?? []).map((id) => ({
    id,
    name: resolveTriggerName(id, store.triggers) ?? id
  }));

  const lifecyclePhase = getTagLifecyclePhase(tag, store);

  const tagHasConsentGating = hasAdditionalConsentChecks(tag);
  const tagHasBuiltInConsentChecks = GOOGLE_CONSENT_AWARE_TAG_TYPES.has(
    tag.type
  );

  const hasConsentSetup =
    store.tags.some(
      (candidate) => isActiveTag(candidate) && isConsentManagementTag(candidate)
    ) ||
    store.triggers.some((t) => isLikelyConsentBlockingTrigger(t, store)) ||
    store.variables.some(isConsentVariable);

  if (
    lifecyclePhase === "data_collection" &&
    hasConsentSetup &&
    isActiveTag(tag) &&
    !tagHasBuiltInConsentChecks &&
    !tagHasConsentGating
  ) {
    issues.push({
      severity: "warning",
      category: "unprotected_data_collection",
      message:
        "This potential data collection tag has no recognized built-in or additional GTM consent checks.",
      recommendation:
        "Verify its firing and exception conditions before and after consent changes in Tag Assistant."
    });
  }

  for (const ft of firingTriggers) {
    if (
      !isBuiltInTriggerId(ft.id) &&
      !store.triggers.find((t) => t.triggerId === ft.id)
    ) {
      issues.push({
        severity: "critical",
        category: "orphaned_firing_reference",
        message: `Firing trigger ID "${ft.id}" does not exist in the container.`,
        recommendation: "Fix the trigger reference."
      });
    }
  }

  for (const bt of blockingTriggers) {
    if (
      !isBuiltInTriggerId(bt.id) &&
      !store.triggers.find((t) => t.triggerId === bt.id)
    ) {
      issues.push({
        severity: "critical",
        category: "orphaned_blocking_reference",
        message: `Blocking trigger ID "${bt.id}" does not exist in the container.`,
        recommendation: "Fix the trigger reference."
      });
    }
  }

  if (firingTriggers.length === 0) {
    issues.push({
      severity: "warning",
      category: "no_firing_triggers",
      message:
        "This tag has no firing triggers configured. It will never fire.",
      recommendation: "Add at least one firing trigger."
    });
  }

  if (tag.enabled === false) {
    issues.push({
      severity: "info",
      category: "disabled_tag",
      message: "This tag is disabled and will not fire."
    });
  }

  return {
    tag_id: tag.tagId,
    tag_name: tag.name,
    tag_type: tag.type,
    type_name: getTagTypeName(tag.type),
    lifecycle_phase: lifecyclePhase,
    enabled: tag.enabled !== false,
    firing_order: {
      group,
      priority,
      position_in_group: positionInGroup
    },
    triggers: {
      firing: firingTriggers,
      blocking: blockingTriggers
    },
    sequencing: {
      fires_after: deps.firesAfter.map((id) => {
        const t = store.tags.find((tg) => tg.tagId === id);
        return t ? t.name : id;
      }),
      fires_before: firesBefore
    },
    consent_related:
      isConsentManagementTag(tag) ||
      tagHasConsentGating ||
      tagHasBuiltInConsentChecks ||
      blockingTriggers.some((bt) => {
        const trig = store.triggers.find((t) => t.triggerId === bt.id);
        return trig && isLikelyConsentBlockingTrigger(trig, store);
      }),
    consent_settings: tag.consentSettings ?? null,
    issues
  };
}

// ---------------------------------------------------------------------------
// Tool Registration
// ---------------------------------------------------------------------------

export function registerLifecycleTools(store: ContainerStore) {
  return [
    {
      name: "gtm_analyze_tag_firing_order",
      description:
        "Analyze the deterministic tag firing order for the loaded container. Reports the evaluation sequence (Google tags → Custom HTML → Custom Image → Custom Templates), position within each group, sequencing dependencies (fires after/before), and potential ordering conflicts. Requires a loaded container.",
      parameters: z.object({}),
      handler: async () => {
        if (!store.isLoaded) throw new ContainerNotLoadedError();
        return textResult(analyzeTagFiringOrder(store));
      }
    },
    {
      name: "gtm_analyze_consent_setup",
      description:
        "Inspect a loaded export for consent command references, consent-related hints, and built-in or additional GTM checks. Verify actual behavior in Tag Assistant.",
      parameters: z.object({}),
      handler: async () => {
        if (!store.isLoaded) throw new ContainerNotLoadedError();
        return textResult(analyzeConsentSetup(store));
      }
    },
    {
      name: "gtm_get_tag_lifecycle",
      description:
        "Get detailed lifecycle analysis for a specific tag. Reports the lifecycle phase (consent_management, data_collection, other), firing order position, trigger configuration, sequencing dependencies, consent relationships, and per-tag issues. Use these configuration details to guide verification in Tag Assistant. Requires a loaded container.",
      parameters: z.object({
        tag_id: z.string().optional().describe("Tag ID to analyze"),
        name: z
          .string()
          .optional()
          .describe("Tag name to analyze (alternative to tag_id)")
      }),
      handler: async ({ tag_id, name }: { tag_id?: string; name?: string }) => {
        if (!store.isLoaded) throw new ContainerNotLoadedError();
        let tag: Tag | undefined;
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
        return textResult(getTagLifecycle(tag, store));
      }
    }
  ];
}

// Export helpers for testing
export {
  analyzeConsentSetup,
  analyzeTagFiringOrder,
  getFiringGroup,
  getSequencingDependencies,
  getTagLifecycle,
  getTagLifecyclePhase,
  isConsentManagementTag,
  isConsentVariable,
  isLikelyConsentBlockingTrigger
};
