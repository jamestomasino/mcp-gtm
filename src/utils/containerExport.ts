import { type GtmExport, GtmExportSchema } from "../schemas/export.js";
import type { GtmFilePolicy } from "./filePolicy.js";

const collections = {
  tag: ["tag"],
  trigger: ["trigger"],
  userDefinedVariable: ["userDefinedVariable", "variable"],
  folder: ["folder"],
  builtInVariable: ["builtInVariable"],
  zone: ["zone"],
  client: ["client"],
  transformation: ["transformation"],
  customTemplate: ["customTemplate"],
  gtagConfig: ["gtagConfig"]
};

type FlatLayout = Map<string, string>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function readGtmExport(
  filePath: string,
  filePolicy: GtmFilePolicy
): {
  data: GtmExport;
  flatLayout: FlatLayout;
} {
  const parsed = filePolicy.readJson(filePath);
  const version = isRecord(parsed) ? parsed.containerVersion : undefined;
  const container = isRecord(version) ? version.container : undefined;
  const flatLayout: FlatLayout = new Map();

  if (isRecord(parsed) && isRecord(version) && isRecord(container)) {
    const entries = Object.entries(collections);
    const hasFlat = entries.some(([, keys]) =>
      keys.some((key) => Object.hasOwn(version, key))
    );
    const hasNested = entries.some(([key]) => Object.hasOwn(container, key));
    const defaultFlat =
      hasFlat || (!hasNested && parsed.exportFormatVersion === 2);

    for (const [key, flatKeys] of entries) {
      if (Object.hasOwn(container, key)) continue;
      const sourceKey = flatKeys.find((candidate) =>
        Object.hasOwn(version, candidate)
      );
      if (sourceKey !== undefined) {
        container[key] = version[sourceKey];
        delete version[sourceKey];
        flatLayout.set(key, sourceKey);
      } else if (defaultFlat) {
        flatLayout.set(key, key === "userDefinedVariable" ? "variable" : key);
      }
    }
  }

  const result = GtmExportSchema.safeParse(parsed);
  if (!result.success) {
    const errors = result.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid GTM container JSON: ${errors}`);
  }

  // Preserve absent fields and opaque data instead of materializing schema defaults.
  return { data: parsed as GtmExport, flatLayout };
}

export function serializeGtmExport(
  data: GtmExport,
  flatLayout: FlatLayout
): string {
  const exported = structuredClone(data);
  const version = exported.containerVersion;
  const container = version.container;
  for (const [key, flatKey] of flatLayout) {
    if (!Object.hasOwn(container, key)) continue;
    version[flatKey] = container[key];
    delete container[key];
  }
  return JSON.stringify(exported, null, 2);
}
