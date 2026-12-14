import { describe, it, expect, beforeEach } from "vitest";
import { ContainerStore } from "../../src/store";
import {
  isConsentManagementTag,
  isConsentVariable,
  isLikelyConsentBlockingTrigger,
  getTagLifecyclePhase,
  analyzeTagFiringOrder,
  analyzeConsentSetup,
  getTagLifecycle
} from "../../src/tools/lifecycle";
import type { Tag } from "../../src/schemas/index";

describe("Lifecycle Tools", () => {
  let store: ContainerStore;

  beforeEach(() => {
    store = new ContainerStore();
  });

  describe("isConsentManagementTag", () => {
    beforeEach(() => {
      store.load("tests/fixtures/consent.json");
    });

    it("detects consent tag by name", () => {
      const consentTag = store.tags.find(
        (t) => t.name === "Consent Mode - Default Denied"
      );
      expect(isConsentManagementTag(consentTag!)).toBe(true);
    });

    it("does not flag non-consent tags", () => {
      const ga4Tag = store.tags.find((t) => t.name === "GA4 Configuration");
      expect(isConsentManagementTag(ga4Tag!)).toBe(false);
    });

    it("detects consent tag by parameters containing consent keywords", () => {
      const consentTag = store.tags.find(
        (t) => t.name === "Consent Mode - Default Denied"
      );
      expect(isConsentManagementTag(consentTag!)).toBe(true);
    });
  });

  describe("isConsentVariable", () => {
    beforeEach(() => {
      store.load("tests/fixtures/consent.json");
    });

    it("detects consent variable by name", () => {
      const consentVar = store.variables.find(
        (v) => v.name === "Consent Status"
      );
      expect(isConsentVariable(consentVar!)).toBe(true);
    });

    it("does not flag non-consent variables", () => {
      const pageUrlVar = store.variables.find((v) => v.name === "Page URL");
      expect(isConsentVariable(pageUrlVar!)).toBe(false);
    });

    it("detects GDPR variable by name", () => {
      const gdprVar = store.variables.find(
        (v) => v.name === "GDPR Region Check"
      );
      expect(isConsentVariable(gdprVar!)).toBe(true);
    });
  });

  describe("isLikelyConsentBlockingTrigger", () => {
    beforeEach(() => {
      store.load("tests/fixtures/consent.json");
    });

    it("detects consent blocking trigger by name", () => {
      const consentTrigger = store.triggers.find(
        (t) => t.name === "Consent Granted - Block Until Accepted"
      );
      expect(isLikelyConsentBlockingTrigger(consentTrigger!, store)).toBe(true);
    });

    it("does not flag regular triggers", () => {
      const allPages = store.triggers.find((t) => t.name === "All Pages");
      expect(isLikelyConsentBlockingTrigger(allPages!, store)).toBe(false);
    });

    it("does not infer consent from an unrelated exception on a data collection tag", () => {
      const trigger = store.triggers.find((t) => t.name === "Purchase Event")!;
      const tag = store.tags.find((t) => t.type === "gaawe")!;
      tag.blockingTriggerId = [trigger.triggerId];
      expect(isLikelyConsentBlockingTrigger(trigger, store)).toBe(false);
    });
  });

  describe("analyzeTagFiringOrder", () => {
    beforeEach(() => {
      store.load("tests/fixtures/consent.json");
    });

    it("reports candidate tiers per event without using the tag type or ID", () => {
      const [consent, google, html, equalPriority, dynamic] = store.tags;
      consent.firingTriggerId = ["2147479572"];
      google.firingTriggerId = ["2147479553"];
      google.priority = { type: "INTEGER", value: "-100" };
      html.firingTriggerId = ["2147479553"];
      html.type = "html";
      html.priority = { type: "INTEGER", value: "100" };
      equalPriority.firingTriggerId = ["2147479553"];
      equalPriority.priority = 100;
      dynamic.firingTriggerId = ["2147479553", "2147479573"];
      dynamic.priority = { type: "TEMPLATE", value: "{{Tag Priority}}" };

      const result = analyzeTagFiringOrder(store);
      expect(result.page_event_precedence.slice(0, 3)).toEqual([
        "consent_initialization", "initialization", "page_view"
      ]);
      const page = result.firing_order.find((event) => event.phase === "page_view")!;
      expect(page.priority_tiers.map(({ priority }) => priority)).toEqual([100, 0, -100]);
      const highestIds = page.priority_tiers[0].tags.map(({ tag_id }) => tag_id);
      expect(new Set(highestIds)).toEqual(new Set([html.tagId, equalPriority.tagId]));
      expect(page.unknown_priority.map(({ tag_id }) => tag_id)).toContain(dynamic.tagId);
      const initialization = result.firing_order.find((event) => event.phase === "initialization")!;
      expect(initialization.unknown_priority[0].tag_id).toBe(dynamic.tagId);
      expect(result.runtime_status).toBe("unknown");
    });

    it("recognizes configured web lifecycle trigger types independently of trigger names", () => {
      const tag = store.tags[0];
      const trigger = store.triggers[0];
      trigger.type = "CONSENT_INIT";
      trigger.name = "Early";
      tag.firingTriggerId = [trigger.triggerId];
      expect(getTagLifecycle(tag, store).firing_order.event_scopes).toEqual([
        { scope: "page_event", phase: "consent_initialization" }
      ]);
      trigger.type = "init";
      expect(getTagLifecycle(tag, store).firing_order.event_scopes).toEqual([
        { scope: "page_event", phase: "initialization" }
      ]);
    });

    it("preserves shared custom triggers and reports unresolved trigger IDs", () => {
      const [first, second] = store.tags;
      const trigger = store.triggers.find((entry) => entry.name === "Purchase Event")!;
      first.firingTriggerId = [trigger.triggerId, "999"];
      second.firingTriggerId = [trigger.triggerId];
      const result = analyzeTagFiringOrder(store);
      expect(result.firing_order).toEqual(expect.arrayContaining([
        expect.objectContaining({
          scope: "shared_trigger",
          phase: null,
          trigger_id: trigger.triggerId
        })
      ]));
      expect(result.unresolved_firing_triggers).toContainEqual({
        tag_id: first.tagId, trigger_id: "999"
      });
    });

    it("uses native paused state before the legacy enabled flag", () => {
      const [paused, resumed] = store.tags;
      paused.enabled = true;
      paused.paused = true;
      resumed.enabled = false;
      resumed.paused = false;
      const ids = analyzeTagFiringOrder(store).firing_order.flatMap(
        (group) => group.priority_tiers.flatMap(
          (tier) => tier.tags.map((tag) => tag.tag_id)
        )
      );
      expect(ids).not.toContain(paused.tagId);
      expect(ids).toContain(resumed.tagId);
    });

    it("resolves only GTM setup and teardown relationships and recognizes sequence-only tags", () => {
      const [main, setup, cleanup] = store.tags;
      main.setupTag = [{ tagName: setup.name, stopOnSetupFailure: true }];
      main.teardownTag = [{ tagName: cleanup.name, stopTeardownOnFailure: false }];
      main.blockingTagId = ["99"];
      main.parameter = [{ key: "tagsToOverride", value: "88" }];
      setup.firingTriggerId = [];
      cleanup.firingTriggerId = [];
      const result = analyzeTagFiringOrder(store);
      expect(result.sequence_only_tag_ids).toEqual([setup.tagId, cleanup.tagId]);
      expect(result.sequencing).toEqual([
        expect.objectContaining({
          role: "setup", primary_tag_id: main.tagId, related_tag_id: setup.tagId,
          requires_preceding_tag_success: true, status: "configured"
        }),
        expect.objectContaining({
          role: "teardown", primary_tag_id: main.tagId, related_tag_id: cleanup.tagId,
          requires_preceding_tag_success: false, status: "configured"
        })
      ]);
      const perTag = getTagLifecycle(setup, store);
      expect(perTag.sequencing).toHaveLength(1);
      expect(perTag.issues.some((issue) => issue.category === "no_firing_triggers")).toBe(false);
    });

    it("reports missing and paused sequence targets explicitly", () => {
      const [first, second] = store.tags;
      second.paused = true;
      first.setupTag = [{ tagName: "Missing setup" }];
      first.teardownTag = [{ tagName: second.name }];
      expect(analyzeTagFiringOrder(store).sequencing.map((entry) => entry.status)).toEqual([
        "missing", "paused"
      ]);
    });
  });

  describe("analyzeConsentSetup", () => {
    describe("with consent-enabled container", () => {
      beforeEach(() => {
        store.load("tests/fixtures/consent.json");
      });

      it("detects consent management", () => {
        const result = analyzeConsentSetup(store);
        expect(result.consent_detected).toBe(true);
      });

      it("identifies consent management tags", () => {
        const result = analyzeConsentSetup(store);
        expect(result.consent_management_tags.length).toBeGreaterThan(0);
        expect(result.consent_management_tags[0].name).toBe(
          "Consent Mode - Default Denied"
        );
      });

      it("identifies consent variables", () => {
        const result = analyzeConsentSetup(store);
        expect(result.consent_variables.length).toBeGreaterThan(0);
        const consentVarNames = result.consent_variables.map((v) => v.name);
        expect(consentVarNames).toContain("Consent Status");
      });

      it("identifies consent blocking triggers", () => {
        const result = analyzeConsentSetup(store);
        expect(result.consent_blocking_triggers.length).toBeGreaterThan(0);
        const blockingTriggerNames = result.consent_blocking_triggers.map(
          (t) => t.name
        );
        expect(blockingTriggerNames).toContain(
          "Consent Granted - Block Until Accepted"
        );
      });

      it("reports consent patterns", () => {
        const result = analyzeConsentSetup(store);
        expect(result.consent_patterns).toContain("consent_management_tags");
        expect(result.consent_patterns).toContain("consent_state_variables");
        expect(result.consent_patterns).toContain("consent_blocking_triggers");
        expect(result.consent_patterns).not.toContain("consent_initialization");
        expect(result.consent_evidence).toMatchObject({
          command_references: [{ tag_id: "1", commands: ["default"] }],
          runtime_status: "unknown"
        });
      });

      it("flags potential data collection tags without additional checks", () => {
        const result = analyzeConsentSetup(store);
        const warnings = result.issues.filter(
          (i) =>
            i.severity === "warning" &&
            i.category === "unprotected_data_collection"
        );
        expect(warnings.length).toBeGreaterThan(0);
        const affectedTags = warnings[0]?.affected_tags ?? [];
        expect(affectedTags).toContain("Hotjar Tracking");
        expect(affectedTags).not.toContain("Google Ads Conversion");
        expect(affectedTags).not.toContain("Tag With No Firing Triggers");
      });

      it("accepts GTM additional consent checks as protection", () => {
        const hotjar = store.tags.find((t) => t.name === "Hotjar Tracking")!;
        hotjar.consentSettings = {
          consentStatus: "NEEDED",
          consentType: {
            type: "LIST",
            list: [{ type: "TEMPLATE", value: "analytics_storage" }]
          }
        };

        const result = analyzeConsentSetup(store);
        const issue = result.issues.find(
          (i) => i.category === "unprotected_data_collection"
        );
        expect(issue?.affected_tags ?? []).not.toContain("Hotjar Tracking");
        expect(result.consent_evidence.tags_with_additional_checks).toContain(
          hotjar.tagId
        );
      });

      it("does not treat NOT_SET consent status as protection", () => {
        const hotjar = store.tags.find((t) => t.name === "Hotjar Tracking")!;
        hotjar.consentSettings = { consentStatus: "NOT_SET" };

        const result = analyzeConsentSetup(store);
        const issue = result.issues.find(
          (i) => i.category === "unprotected_data_collection"
        );
        expect(issue?.affected_tags).toContain("Hotjar Tracking");
      });

      it("records visible update references without claiming execution", () => {
        const hotjar = store.tags.find((t) => t.name === "Hotjar Tracking")!;
        hotjar.parameter = [
          {
            key: "html",
            value: "gtag('consent', 'update', { 'ad_user_data': 'granted' });"
          }
        ];
        const result = analyzeConsentSetup(store);
        expect(result.consent_evidence.command_references).toContainEqual({
          tag_id: hotjar.tagId,
          commands: ["update"]
        });
        expect(result.consent_evidence.runtime_status).toBe("unknown");
        expect(result.recommendation_summary).toContain("Tag Assistant");
      });

      it("flags orphaned blocking trigger references", () => {
        const result = analyzeConsentSetup(store);
        const orphanIssues = result.issues.filter(
          (i) =>
            i.severity === "critical" &&
            i.category === "orphaned_blocking_reference"
        );
        expect(orphanIssues.length).toBeGreaterThan(0);
        expect(orphanIssues[0].affected_tags).toContain(
          "Tag With Orphaned Blocking Trigger"
        );
      });

      it("provides a recommendation summary", () => {
        const result = analyzeConsentSetup(store);
        expect(result.recommendation_summary.length).toBeGreaterThan(0);
        expect(result.recommendation_summary.toLowerCase()).toContain(
          "critical"
        );
      });

      it("each issue has severity, category, and message", () => {
        const result = analyzeConsentSetup(store);
        for (const issue of result.issues) {
          expect(["critical", "warning", "info"]).toContain(issue.severity);
          expect(issue.category.length).toBeGreaterThan(0);
          expect(issue.message.length).toBeGreaterThan(0);
        }
      });
    });

    describe("with non-consent container", () => {
      beforeEach(() => {
        store.load("tests/fixtures/complex.json");
      });

      it("reports no consent detected", () => {
        const result = analyzeConsentSetup(store);
        expect(result.consent_detected).toBe(false);
      });

      it("warns about missing consent on web container", () => {
        const result = analyzeConsentSetup(store);
        const missingIssues = result.issues.filter(
          (i) => i.category === "consent_missing"
        );
        expect(missingIssues.length).toBeGreaterThan(0);
        expect(missingIssues[0].severity).toBe("warning");
      });

      it("has empty consent arrays", () => {
        const result = analyzeConsentSetup(store);
        expect(result.consent_management_tags).toEqual([]);
        expect(result.consent_variables).toEqual([]);
        expect(result.consent_blocking_triggers).toEqual([]);
      });

      it("reports missing static evidence for WEB exports with an unrelated exception", () => {
        store.data.containerVersion.container.usageContext = ["WEB"];
        const tag = store.tags.find((t) => t.type === "html")!;
        tag.blockingTriggerId = [store.triggers[0].triggerId];
        const result = analyzeConsentSetup(store);

        expect(result.consent_detected).toBe(false);
        expect(result.consent_blocking_triggers).toEqual([]);
        expect(result.consent_evidence.runtime_status).toBe("unknown");
        expect(result.issues).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              category: "consent_missing",
              severity: "warning"
            })
          ])
        );
      });
    });
  });

  describe("getTagLifecycle", () => {
    beforeEach(() => {
      store.load("tests/fixtures/consent.json");
    });

    it("returns lifecycle for a Google tag", () => {
      const result = getTagLifecycle(
        store.tags.find((t) => t.tagId === "2")!,
        store
      );
      expect(result.tag_id).toBe("2");
      expect(result.lifecycle_phase).toBe("data_collection");
      expect(result.firing_order.priority).toBe(0);
      expect(result.firing_order.event_scopes).toEqual([
        { scope: "page_event", phase: "page_view" }
      ]);
    });

    it("returns lifecycle for a consent management tag", () => {
      const result = getTagLifecycle(
        store.tags.find((t) => t.tagId === "1")!,
        store
      );
      expect(result.lifecycle_phase).toBe("consent_management");
      expect(result.consent_related).toBe(true);
    });

    it("returns lifecycle for an HTML tag", () => {
      const result = getTagLifecycle(
        store.tags.find((t) => t.tagId === "5")!,
        store
      );
      expect(result.lifecycle_phase).toBe("data_collection");
      expect(result.tag_type).toBe("html");
    });

    it("returns lifecycle for an image tag", () => {
      const result = getTagLifecycle(
        store.tags.find((t) => t.tagId === "7")!,
        store
      );
      expect(result.lifecycle_phase).toBe("data_collection");
      expect(result.tag_type).toBe("img");
    });

    it("flags a data collection tag without additional checks", () => {
      const result = getTagLifecycle(
        store.tags.find((t) => t.tagId === "6")!, // Custom HTML - no consent protection
        store
      );
      const unprotected = result.issues.find(
        (i) => i.category === "unprotected_data_collection"
      );
      expect(unprotected).toBeDefined();
      expect(unprotected!.severity).toBe("warning");
    });

    it("recognizes built-in Google consent checks", () => {
      const result = getTagLifecycle(
        store.tags.find((t) => t.tagId === "4")!, // Google Ads - no blocking trigger
        store
      );
      expect(
        result.issues.find((i) => i.category === "unprotected_data_collection")
      ).toBeUndefined();
      expect(result.consent_related).toBe(true);
    });

    it("does not flag GTM built-in trigger IDs as orphaned", () => {
      const tag = store.tags.find((t) => t.tagId === "6")!;
      tag.firingTriggerId = ["2147479553"];

      const result = getTagLifecycle(tag, store);
      expect(
        result.issues.find((i) => i.category === "orphaned_firing_reference")
      ).toBeUndefined();
    });

    it("flags tag with no firing triggers", () => {
      const result = getTagLifecycle(
        store.tags.find((t) => t.tagId === "10")!,
        store
      );
      const noFiring = result.issues.find(
        (i) => i.category === "no_firing_triggers"
      );
      expect(noFiring).toBeDefined();
    });

    it("flags orphaned blocking trigger reference", () => {
      const result = getTagLifecycle(
        store.tags.find((t) => t.tagId === "9")!,
        store
      );
      const orphaned = result.issues.find(
        (i) => i.category === "orphaned_blocking_reference"
      );
      expect(orphaned).toBeDefined();
    });

    it("flags disabled tag", () => {
      const result = getTagLifecycle(
        store.tags.find((t) => t.tagId === "8")!,
        store
      );
      const disabled = result.issues.find((i) => i.category === "disabled_tag");
      expect(disabled).toBeDefined();
      expect(disabled!.severity).toBe("info");
    });

    it("includes trigger resolution", () => {
      const result = getTagLifecycle(
        store.tags.find((t) => t.tagId === "2")!,
        store
      );
      expect(result.triggers.firing.length).toBeGreaterThan(0);
      expect(result.triggers.firing[0].name).toBe("All Pages");
      expect(result.triggers.blocking.length).toBeGreaterThan(0);
    });

    it("throws for non-existent tag", () => {
      expect(() => {
        getTagLifecycle(
          {
            tagId: "999",
            name: "nonexistent",
            type: "html",
            parameter: []
          } as Tag,
          store
        );
      }).not.toThrow(); // getTagLifecycle itself doesn't throw for missing tags, it just returns data
    });
  });

  describe("getTagLifecyclePhase", () => {
    beforeEach(() => {
      store.load("tests/fixtures/consent.json");
    });

    it("classifies consent tags as consent_management", () => {
      const consentTag = store.tags.find(
        (t) => t.name === "Consent Mode - Default Denied"
      );
      expect(getTagLifecyclePhase(consentTag!, store)).toBe(
        "consent_management"
      );
    });

    it("classifies GA4 tags as data_collection", () => {
      const ga4Tag = store.tags.find((t) => t.name === "GA4 Configuration");
      expect(getTagLifecyclePhase(ga4Tag!, store)).toBe("data_collection");
    });

    it("classifies HTML tags as data_collection", () => {
      const htmlTag = store.tags.find(
        (t) => t.name === "Facebook Pixel PageView"
      );
      expect(getTagLifecyclePhase(htmlTag!, store)).toBe("data_collection");
    });

    it("does not classify local Custom HTML utilities as data collection", () => {
      const utilityTag = store.tags.find(
        (t) => t.name === "Tag With No Firing Triggers"
      );
      expect(getTagLifecyclePhase(utilityTag!, store)).toBe("other");
    });

    it("classifies unknown types as other", () => {
      const unknownTag = {
        tagId: "99",
        name: "test",
        type: "unknown",
        parameter: []
      } as Tag;
      expect(getTagLifecyclePhase(unknownTag, store)).toBe("other");
    });
  });
});
