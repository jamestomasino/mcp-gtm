import { z } from "zod";
import type { ContainerStore } from "../store.js";
import { diffContainerVersions } from "../utils/containerDiff.js";
import { readGtmExport } from "../utils/containerExport.js";
import { textResult } from "../utils/response.js";

/** Export and diff tools */
export function registerExportTools(store: ContainerStore) {
  return [
    {
      name: "gtm_export_container",
      description:
        "Write current container state to a JSON file. The file can be imported back into GTM.",
      parameters: z.object({
        file_path: z
          .string()
          .describe("Output file path for the exported container JSON")
      }),
      handler: async ({ file_path }: { file_path: string }) => {
        store.exportTo(file_path);
        return textResult({
          status: "exported",
          file_path,
          counts: store.state
        });
      }
    },
    {
      name: "gtm_diff_containers",
      description:
        "Compare supported GTM entities in two JSON exports. Report additions, removals, field changes, and potential cross-container merge conflicts.",
      parameters: z.object({
        file_a: z
          .string()
          .describe("Path to the first GTM container JSON file"),
        file_b: z
          .string()
          .describe("Path to the second GTM container JSON file")
      }),
      handler: async ({
        file_a,
        file_b
      }: {
        file_a: string;
        file_b: string;
      }) => {
        const a = readGtmExport(file_a).data.containerVersion;
        const b = readGtmExport(file_b).data.containerVersion;
        return textResult(diffContainerVersions(a, b));
      }
    }
  ];
}
