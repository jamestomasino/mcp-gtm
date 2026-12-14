import { z } from "zod";
import type { Tag, Trigger, Variable } from "../schemas/index.js";
import { isTagEnabled } from "../schemas/tag.js";
import type { ContainerStore } from "../store.js";
import { resolveTriggerName } from "../utils/entity.js";
import { ContainerNotLoadedError } from "../utils/errors.js";
import { textResult } from "../utils/response.js";
import { getTagTypeName } from "../utils/typeCodes.js";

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

const PAGE_PHASES = [
  "consent_initialization",
  "initialization",
  "page_view",
  "dom_ready",
  "window_loaded"
] as const;
type PagePhase = (typeof PAGE_PHASES)[number];
const BUILT_IN_TRIGGERS = new Map<
  string,
  { name: string; phase: PagePhase | null }
>([
  ["2147479553", { name: "All Pages", phase: "page_view" }],
  [
    "2147479572",
    {
      name: "Consent Initialization - All Pages",
      phase: "consent_initialization"
    }
  ],
  [
    "2147479573",
    { name: "Initialization - All Pages", phase: "initialization" }
  ],
  ["2147479574", { name: "All Events", phase: null }]
]);
const PHASE_BY_TRIGGER_TYPE = new Map<string, PagePhase>([
  ["consentinit", "consent_initialization"],
  ["consentinitialization", "consent_initialization"],
  ["init", "initialization"],
  ["initialization", "initialization"],
  ["pageview", "page_view"],
  ["domready", "dom_ready"],
  ["windowloaded", "window_loaded"]
]);

function isBuiltInTriggerId(id: string): boolean {
  return BUILT_IN_TRIGGERS.has(id);
}

function isLikelyConsentBlockingTrigger(
  trigger: Trigger,
  store: ContainerStore
): boolean {
  const isException = store.tags.some(
    (tag) =>
      isTagEnabled(tag) &&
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

function getFiringPriority(tag: Tag): number | null {
  if (tag.priority === undefined) return 0;
  const value =
    typeof tag.priority === "object" &&
    tag.priority !== null &&
    "value" in tag.priority
      ? tag.priority.value
      : tag.priority;
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "string" && /^[+-]?\d+$/.test(value.trim())) {
    const priority = Number(value);
    if (Number.isSafeInteger(priority)) return priority;
  }
  return null;
}

function getSequencing(tags: Tag[]) {
  const tagsByName = new Map<string, Tag[]>();
  for (const tag of tags) {
    const matches = tagsByName.get(tag.name);
    if (matches) matches.push(tag);
    else tagsByName.set(tag.name, [tag]);
  }

  return tags.filter(isTagEnabled).flatMap((primary) => {
    return (["setup", "teardown"] as const).flatMap((role) => {
      const configured =
        role === "setup" ? primary.setupTag : primary.teardownTag;
      if (!Array.isArray(configured)) return [];
      return configured.flatMap((entry: unknown) => {
        if (
          !entry ||
          typeof entry !== "object" ||
          !("tagName" in entry) ||
          typeof entry.tagName !== "string"
        ) {
          return [];
        }
        const matches = tagsByName.get(entry.tagName) ?? [];
        const related = matches.length === 1 ? matches[0] : undefined;
        const failureField =
          role === "setup" ? "stopOnSetupFailure" : "stopTeardownOnFailure";
        const onFailure = entry as Record<string, unknown>;
        const status = related
          ? isTagEnabled(related)
            ? "configured"
            : "paused"
          : matches.length
            ? "ambiguous"
            : "missing";
        return [
          {
            role,
            primary_tag_id: primary.tagId,
            primary_tag_name: primary.name,
            related_tag_id: related?.tagId ?? null,
            related_tag_name: entry.tagName,
            requires_preceding_tag_success: onFailure[failureField] === true,
            status
          }
        ];
      });
    });
  });
}

type EventScope = {
  phase: PagePhase | null;
  scope: "page_event" | "shared_trigger";
  trigger_id?: string;
  trigger_name?: string;
};

function getEventScope(
  id: string,
  triggers: Map<string, Trigger>
): EventScope | null {
  const trigger = triggers.get(id);
  const builtIn = BUILT_IN_TRIGGERS.get(id);
  if (!trigger && !builtIn) return null;
  const phase =
    builtIn?.phase ??
    (trigger
      ? PHASE_BY_TRIGGER_TYPE.get(
          trigger.type.replaceAll("_", "").toLowerCase()
        )
      : undefined);
  if (phase) return { phase, scope: "page_event" };
  return {
    phase: null,
    scope: "shared_trigger",
    trigger_id: id,
    trigger_name: trigger?.name ?? builtIn?.name
  };
}

function analyzeTagFiringOrder(store: ContainerStore) {
  const tags = store.tags.filter(isTagEnabled);
  const triggers = new Map(
    store.triggers.map((trigger) => [trigger.triggerId, trigger])
  );
  const sequencing = getSequencing(store.tags);
  const events = new Map<
    string,
    {
      event: EventScope;
      candidates: Map<Tag, string[]>;
    }
  >();
  const unresolvedTriggers: { tag_id: string; trigger_id: string }[] = [];
  for (const tag of tags) {
    for (const triggerId of new Set(tag.firingTriggerId ?? [])) {
      const event = getEventScope(triggerId, triggers);
      if (!event) {
        unresolvedTriggers.push({ tag_id: tag.tagId, trigger_id: triggerId });
        continue;
      }
      const key = event.phase ?? `trigger:${triggerId}`;
      let group = events.get(key);
      if (!group) {
        group = { event, candidates: new Map() };
        events.set(key, group);
      }
      const triggerIds = group.candidates.get(tag);
      if (triggerIds) triggerIds.push(triggerId);
      else group.candidates.set(tag, [triggerId]);
    }
  }

  const eventKeys = [
    ...PAGE_PHASES,
    ...[...events.keys()].filter((key) => key.startsWith("trigger:"))
  ];
  const firingOrder = eventKeys.flatMap((key) => {
    const group = events.get(key);
    if (!group) return [];
    const { event, candidates } = group;
    const priorities = new Map<number, ReturnType<typeof candidate>[]>();
    const unknownPriority = [];
    function candidate(tag: Tag, triggerIds: string[]) {
      return {
        tag_id: tag.tagId,
        tag_name: tag.name,
        type: tag.type,
        firing_trigger_ids: triggerIds,
        blocking_trigger_ids: tag.blockingTriggerId ?? []
      };
    }
    for (const [tag, triggerIds] of candidates) {
      const priority = getFiringPriority(tag);
      const item = candidate(tag, triggerIds);
      if (priority === null) {
        unknownPriority.push(item);
        continue;
      }
      const tier = priorities.get(priority);
      if (tier) tier.push(item);
      else priorities.set(priority, [item]);
    }
    return [
      {
        ...event,
        priority_tiers: [...priorities]
          .sort(([a], [b]) => b - a)
          .map(([priority, tags]) => ({ priority, tags })),
        unknown_priority: unknownPriority
      }
    ];
  });

  const addressedTags = new Set(
    sequencing
      .filter((entry) => entry.status === "configured")
      .map((entry) => entry.related_tag_id)
  );
  return {
    firing_order: firingOrder,
    page_event_precedence: [...PAGE_PHASES],
    groups: {
      page_events: firingOrder.filter((group) => group.scope === "page_event")
        .length,
      shared_triggers: firingOrder.filter(
        (group) => group.scope === "shared_trigger"
      ).length
    },
    sequencing,
    sequence_only_tag_ids: tags
      .filter(
        (tag) => !tag.firingTriggerId?.length && addressedTags.has(tag.tagId)
      )
      .map((tag) => tag.tagId),
    unresolved_firing_triggers: unresolvedTriggers,
    total_tags: tags.length,
    runtime_status: "unknown",
    interpretation:
      "Priority tiers compare candidates within the same configured event or trigger. Equal and dynamic priorities have no inferred order. Trigger conditions, consent, schedules, sequence outcomes, and runtime completion require Tag Assistant verification."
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

  const activeTags = store.tags.filter(isTagEnabled);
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

function getTagLifecycle(tag: Tag, store: ContainerStore) {
  const issues: LifecycleIssue[] = [];
  const active = isTagEnabled(tag);
  const triggers = new Map(
    store.triggers.map((trigger) => [trigger.triggerId, trigger])
  );
  const sequencing = getSequencing(store.tags).filter(
    (entry) =>
      entry.primary_tag_id === tag.tagId || entry.related_tag_id === tag.tagId
  );

  function describeTrigger(id: string) {
    return {
      id,
      name:
        resolveTriggerName(id, store.triggers) ??
        BUILT_IN_TRIGGERS.get(id)?.name ??
        id
    };
  }
  const firingTriggers = (tag.firingTriggerId ?? []).map(describeTrigger);
  const blockingTriggers = (tag.blockingTriggerId ?? []).map(describeTrigger);

  const lifecyclePhase = getTagLifecyclePhase(tag, store);

  const tagHasConsentGating = hasAdditionalConsentChecks(tag);
  const tagHasBuiltInConsentChecks = GOOGLE_CONSENT_AWARE_TAG_TYPES.has(
    tag.type
  );

  const hasConsentSetup =
    store.tags.some(
      (candidate) =>
        isTagEnabled(candidate) && isConsentManagementTag(candidate)
    ) ||
    store.triggers.some((t) => isLikelyConsentBlockingTrigger(t, store)) ||
    store.variables.some(isConsentVariable);

  if (
    lifecyclePhase === "data_collection" &&
    hasConsentSetup &&
    isTagEnabled(tag) &&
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

  if (
    active &&
    firingTriggers.length === 0 &&
    !sequencing.some(
      (entry) =>
        entry.status === "configured" && entry.related_tag_id === tag.tagId
    )
  ) {
    issues.push({
      severity: "warning",
      category: "no_firing_triggers",
      message:
        "This tag has no firing trigger or resolved incoming setup or teardown relationship in the export.",
      recommendation:
        "Check whether the tag is intended to run directly or as part of a sequence."
    });
  }

  if (!active) {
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
    enabled: active,
    firing_order: {
      priority: getFiringPriority(tag),
      event_scopes: firingTriggers
        .map(({ id }) => getEventScope(id, triggers))
        .filter((event) => event !== null),
      runtime_status: "unknown"
    },
    triggers: {
      firing: firingTriggers,
      blocking: blockingTriggers
    },
    sequencing,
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
        "Inspect configured firing priorities by page event or shared trigger, and setup and teardown relationships. Verify runtime firing in Tag Assistant. Requires a loaded container.",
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
        "Get detailed lifecycle analysis for a specific tag. Reports the lifecycle phase (consent_management, data_collection, other), event scopes, firing priority, trigger configuration, sequencing dependencies, consent relationships, and per-tag issues. Use these configuration details to guide verification in Tag Assistant. Requires a loaded container.",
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
  getTagLifecycle,
  getTagLifecyclePhase,
  isConsentManagementTag,
  isConsentVariable,
  isLikelyConsentBlockingTrigger
};
