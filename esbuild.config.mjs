import { build } from "esbuild";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * esbuild bundler for mcp-gtm.
 * Bundles application code into dist/index.js using installed dependencies.
 */
await build({
  entryPoints: ["src/index.ts"],
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  outdir: "dist",
  sourcemap: true,
  external: ["@modelcontextprotocol/server", "zod"],
  treeShaking: true,
  logLevel: "info",
});
