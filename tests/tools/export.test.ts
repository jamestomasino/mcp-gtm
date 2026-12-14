import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { ContainerStore } from "../../src/store";
import { registerExportTools } from "../../src/tools/export";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = join(__dirname, "..", "fixtures");
const SIMPLE_FIXTURE = join(FIXTURES_DIR, "simple.json");
const COMPLEX_FIXTURE = join(FIXTURES_DIR, "complex.json");
const WORKSPACE_FIXTURE = join(FIXTURES_DIR, "workspace-format.json");

describe("Export tools", () => {
  let store: ContainerStore;
  let tools: ReturnType<typeof registerExportTools>;

  beforeEach(() => {
    store = new ContainerStore();
    store.load(SIMPLE_FIXTURE);
    tools = registerExportTools(store);
  });

  describe("gtm_export_container", () => {
    const exportPath = join(FIXTURES_DIR, "tool_test_export.json");

    afterEach(() => {
      try {
        unlinkSync(exportPath);
      } catch {
        // ignore cleanup errors
      }
    });

    it("should export container to file", async () => {
      const result = await tools.find((t) => t.name === "gtm_export_container")!.handler({ file_path: exportPath });
      const text = JSON.parse(result.content[0].text);
      expect(text.status).toBe("exported");
      expect(text.file_path).toBe(exportPath);
      expect(text.counts.tags).toBe(3);

      // Verify file was written
      const exported = JSON.parse(readFileSync(exportPath, "utf-8"));
      expect(exported.containerVersion.container.name).toBe("Test Web Container");
    });

    it("should export modified container", async () => {
      store.createTag({ name: "Exported Tag", type: "html" });

      const result = await tools.find((t) => t.name === "gtm_export_container")!.handler({ file_path: exportPath });
      const text = JSON.parse(result.content[0].text);
      expect(text.counts.tags).toBe(4);

      const exported = JSON.parse(readFileSync(exportPath, "utf-8"));
      expect(exported.containerVersion.container.tag.length).toBe(4);
    });
  });

  describe("gtm_diff_containers", () => {
    let directory: string;

    beforeEach(() => {
      directory = mkdtempSync(join(tmpdir(), "mcp-gtm-diff-"));
    });

    afterEach(() => {
      rmSync(directory, { recursive: true, force: true });
    });

    async function diffExports(a: unknown, b: unknown) {
      const file_a = join(directory, "a.json");
      const file_b = join(directory, "b.json");
      writeFileSync(file_a, JSON.stringify(a));
      writeFileSync(file_b, JSON.stringify(b));
      const tool = tools.find((tool) => tool.name === "gtm_diff_containers")!;
      const result = await tool.handler({ file_a, file_b });
      return JSON.parse(result.content[0].text);
    }

    it("reports nested changes to the same tag ID and preserves the add/remove contract", async () => {
      const a = JSON.parse(readFileSync(WORKSPACE_FIXTURE, "utf-8"));
      const b = structuredClone(a);
      const tag = b.containerVersion.tag[0];
      tag.name = "Renamed Google tag";
      tag.consentSettings = { consentStatus: "NEEDED" };
      tag.parameter[0].value = "G-CHANGED";
      tag.parameter[0]["a/b~c"] = "extension";
      tag.fingerprint = "new storage fingerprint";
      const diff = await diffExports(a, b);

      expect(diff.same_container).toBe(true);
      expect(diff.tags).toMatchObject({ added: [], removed: [], count_a: 3, count_b: 3 });
      expect(diff.tags.modified).toEqual([{
        id: tag.tagId,
        name: tag.name,
        before: { id: tag.tagId, name: a.containerVersion.tag[0].name },
        changes: [
          { path: "/consentSettings/consentStatus", kind: "modified" },
          { path: "/name", kind: "modified" },
          { path: "/parameter/0/a~1b~0c", kind: "added" },
          { path: "/parameter/0/value", kind: "modified" }
        ],
        changes_truncated: false
      }]);
    });

    it("reports changes to typed and opaque collections outside tags, triggers, and variables", async () => {
      const a = JSON.parse(readFileSync(WORKSPACE_FIXTURE, "utf-8"));
      a.containerVersion.client = [{ clientId: "1", name: "Analytics client", type: "gaaw_client" }];
      a.containerVersion.gtagConfig = [{
        gtagConfigId: "1", type: "test", option: { flag: true }
      }];
      const b = structuredClone(a);
      b.containerVersion.client[0].type = "updated_client";
      b.containerVersion.gtagConfig[0].option.flag = false;
      b.containerVersion.transformation = [{
        transformationId: "1", name: "Filter event data", type: "test"
      }];
      const diff = await diffExports(a, b);

      expect(diff.clients.modified[0].changes).toEqual([{ path: "/type", kind: "modified" }]);
      expect(diff.gtag_configs.modified[0].changes).toEqual([{ path: "/option/flag", kind: "modified" }]);
      expect(diff.transformations.added).toEqual([{ id: "1", name: "Filter event data" }]);
    });

    it("matches cross-container names, reports conflict candidates, and flags ambiguous names", async () => {
      const a = {
        containerVersion: {
          accountId: "1",
          containerId: "1",
          container: { name: "Origin" },
          tag: [
            { tagId: "1", name: "Shared", type: "html" },
            { tagId: "2", name: "Repeated", type: "html" },
            { tagId: "3", name: "Repeated", type: "html" },
            { tagId: "4", name: "Source only", type: "html" },
            { tagId: "5", name: "Identical", type: "html" }
          ]
        }
      };
      const b = {
        containerVersion: {
          accountId: "1",
          containerId: "2",
          container: { name: "Destination" },
          tag: [
            { tagId: "10", name: "Shared", type: "googtag" },
            { tagId: "11", name: "Repeated", type: "html" },
            { tagId: "4", name: "Destination only", type: "html" },
            { tagId: "12", name: "Identical", type: "html" }
          ]
        }
      };
      const diff = await diffExports(a, b);
      expect(diff.same_container).toBe(false);
      expect(diff.tags.added).toEqual([{ id: "4", name: "Destination only" }]);
      expect(diff.tags.removed).toEqual([{ id: "4", name: "Source only" }]);
      expect(diff.tags.modified).toHaveLength(1);
      expect(diff.tags.modified[0].changes).toEqual([{ path: "/type", kind: "modified" }]);
      expect(diff.tags.potential_merge_conflicts).toEqual([{
        before: { id: "1", name: "Shared" },
        after: { id: "10", name: "Shared" }
      }]);
      expect(diff.tags.ambiguous).toEqual([{
        key: "Repeated",
        before: [{ id: "2", name: "Repeated" }, { id: "3", name: "Repeated" }],
        after: [{ id: "11", name: "Repeated" }]
      }]);
    });

    it("should diff two container files", async () => {
      const result = await tools.find((t) => t.name === "gtm_diff_containers")!.handler({
        file_a: SIMPLE_FIXTURE,
        file_b: COMPLEX_FIXTURE,
      });
      const text = JSON.parse(result.content[0].text);
      expect(text).toHaveProperty("tags");
      expect(text).toHaveProperty("triggers");
      expect(text).toHaveProperty("variables");
      expect(text.tags).toHaveProperty("added");
      expect(text.tags).toHaveProperty("removed");
      expect(text.tags).toHaveProperty("count_a");
      expect(text.tags).toHaveProperty("count_b");
    });

    it("should show no differences for identical files", async () => {
      const result = await tools.find((t) => t.name === "gtm_diff_containers")!.handler({
        file_a: SIMPLE_FIXTURE,
        file_b: SIMPLE_FIXTURE,
      });
      const text = JSON.parse(result.content[0].text);
      expect(text.tags.added.length).toBe(0);
      expect(text.tags.removed.length).toBe(0);
      expect(text.triggers.added.length).toBe(0);
      expect(text.triggers.removed.length).toBe(0);
    });

    it("should read entities from canonical workspace exports", async () => {
      const result = await tools.find((t) => t.name === "gtm_diff_containers")!.handler({
        file_a: WORKSPACE_FIXTURE,
        file_b: WORKSPACE_FIXTURE,
      });
      const text = JSON.parse(result.content[0].text);
      expect(text.tags.count_a).toBeGreaterThan(0);
      expect(text.tags.count_b).toBe(text.tags.count_a);
      expect(text.triggers.count_a).toBeGreaterThan(0);
      expect(text.variables.count_a).toBeGreaterThan(0);
    });

    it("should fail with invalid file path", async () => {
      const tool = tools.find((t) => t.name === "gtm_diff_containers")!;
      await expect(tool.handler({
        file_a: "/nonexistent.json",
        file_b: SIMPLE_FIXTURE,
      })).rejects.toThrow();
    });
  });
});
