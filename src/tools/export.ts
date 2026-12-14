import { z } from "zod";
import type { ContainerStore } from "../store.js";
import {
  ContainerDiffResultSchema,
  diffContainerVersions
} from "../utils/containerDiff.js";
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
          .describe("Output file path for the exported container JSON"),
        overwrite: z
          .boolean()
          .optional()
          .describe("Allow replacing an existing file")
      }),
      handler: async ({
        file_path,
        overwrite
      }: {
        file_path: string;
        overwrite?: boolean;
      }) => {
        store.exportTo(file_path, overwrite);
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
      outputSchema: ContainerDiffResultSchema,
      handler: async ({
        file_a,
        file_b
      }: {
        file_a: string;
        file_b: string;
      }) => {
        const a = store.readExportFile(file_a).containerVersion;
        const b = store.readExportFile(file_b).containerVersion;
        return textResult(diffContainerVersions(a, b));
      }
    }
  ];
}
