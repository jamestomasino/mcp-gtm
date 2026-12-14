import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContainerStore } from "../src/store";
import { registerExportTools } from "../src/tools/export";

const emptyContainer = {
  exportFormatVersion: 2,
  containerVersion: {
    accountId: "1",
    containerId: "1",
    container: { name: "File policy fixture" }
  }
};

describe("GTM export file policy", () => {
  let base: string;
  let allowed: string;
  let sibling: string;
  let input: string;

  beforeEach(() => {
    vi.stubEnv("GTM_FILE_ROOTS", undefined);
    base = mkdtempSync(join(tmpdir(), "mcp-gtm-file-policy-"));
    allowed = join(base, "workspace");
    sibling = join(base, "workspace-sibling");
    mkdirSync(allowed);
    mkdirSync(sibling);
    input = join(allowed, "input.json");
    writeFileSync(input, JSON.stringify(emptyContainer));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(base, { recursive: true, force: true });
  });

  it("uses the same directory scope for loads, diffs and new exports", async () => {
    const secondRoot = join(base, "output");
    mkdirSync(secondRoot);
    vi.stubEnv("GTM_FILE_ROOTS", [allowed, secondRoot].join(delimiter));
    const otherInput = join(sibling, "input.json");
    writeFileSync(otherInput, JSON.stringify(emptyContainer));
    const store = new ContainerStore();
    const diff = registerExportTools(store).find(
      (tool) => tool.name === "gtm_diff_containers"
    )!;

    expect(() => store.load(otherInput)).toThrow("outside GTM_FILE_ROOTS");
    store.load(input);
    await expect(
      diff.handler({ file_a: input, file_b: otherInput } as never)
    ).rejects.toThrow("outside GTM_FILE_ROOTS");
    expect(() => store.exportTo(join(sibling, "new.json"))).toThrow(
      "outside GTM_FILE_ROOTS"
    );
    expect(existsSync(join(sibling, "new.json"))).toBe(false);

    const output = join(secondRoot, "new.json");
    store.exportTo(output);
    expect(JSON.parse(readFileSync(output, "utf8"))).toEqual(emptyContainer);
    await expect(
      diff.handler({ file_a: input, file_b: output } as never)
    ).resolves.toBeDefined();
  });

  it.skipIf(process.platform === "win32")(
    "resolves directory links and rejects link destinations in scoped mode",
    () => {
      vi.stubEnv("GTM_FILE_ROOTS", allowed);
      const alternateDirectory = join(allowed, "destination-directory");
      const alternateFile = join(allowed, "destination.json");
      symlinkSync(sibling, alternateDirectory, "dir");
      symlinkSync(input, alternateFile, "file");
      const store = new ContainerStore();
      store.load(alternateFile);

      expect(() =>
        store.exportTo(join(alternateDirectory, "new.json"))
      ).toThrow("outside GTM_FILE_ROOTS");
      expect(() => store.exportTo(alternateFile)).toThrow(
        "must be a regular file or a new path"
      );
      expect(JSON.parse(readFileSync(input, "utf8"))).toEqual(emptyContainer);
    }
  );

  it("bounds input size and nesting before schema validation even without a configured root", () => {
    const store = new ContainerStore();
    const oversized = join(base, "oversized.json");
    writeFileSync(oversized, "{}");
    truncateSync(oversized, 32 * 1024 * 1024 + 1);
    expect(() => store.load(oversized)).toThrow("32 MiB input limit");

    writeFileSync(input, "[".repeat(129) + "0" + "]".repeat(129));
    expect(() => store.load(input)).toThrow("128 levels of nesting");
    expect(() => store.load(allowed)).toThrow("must be a regular file");
    writeFileSync(input, "{");
    expect(() => store.load(input)).toThrow("Invalid GTM container JSON");
    expect(store.isLoaded).toBe(false);
  });

  it("counts actual nesting and ignores braces and escaped quotes in strings", () => {
    const exportWithNotes = {
      ...emptyContainer,
      opaque: 'escaped " and \\ ' + "[".repeat(200)
    };
    writeFileSync(input, JSON.stringify(exportWithNotes));
    const store = new ContainerStore();
    store.load(input);
    expect(store.data).toEqual(exportWithNotes);
  });

  it("fails closed if a scope is explicitly set without a usable directory", () => {
    vi.stubEnv("GTM_FILE_ROOTS", "");
    expect(() => new ContainerStore()).toThrow("existing directory paths");
    vi.stubEnv("GTM_FILE_ROOTS", input);
    expect(() => new ContainerStore()).toThrow("existing directory paths");
  });
});
