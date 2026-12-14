import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const { name, version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf-8")
);
const tarball = fileURLToPath(new URL(`../${name}-${version}.tgz`, import.meta.url));
const fixture = fileURLToPath(new URL("./fixtures/workspace-format.json", import.meta.url));
const installDir = mkdtempSync(join(tmpdir(), "mcp-gtm-package-"));
const client = new Client({ name: "package-smoke", version: "1.0.0" });

try {
  execFileSync(process.execPath, [
    process.env.npm_execpath,
    "install",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    tarball
  ], { cwd: installDir, stdio: "inherit" });

  const bin = join(installDir, "node_modules", ".bin", name);
  await client.connect(new StdioClientTransport({ command: bin, cwd: installDir }));
  assert.deepEqual(client.getServerVersion(), { name, version });

  const { tools } = await client.listTools();
  assert.ok(tools.some((tool) => tool.name === "gtm_load_container"));
  const loaded = await client.callTool({
    name: "gtm_load_container",
    arguments: { file_path: fixture }
  });
  assert.equal(loaded.isError, undefined);
  assert.equal(JSON.parse(loaded.content[0].text).status, "loaded");

  const listed = await client.callTool({ name: "gtm_list_tags", arguments: {} });
  assert.equal(listed.isError, undefined);
  assert.ok(JSON.parse(listed.content[0].text).total_count > 0);

  const createTag = tools.find((tool) => tool.name === "gtm_create_tag");
  assert.ok(createTag?.inputSchema.properties.parameters);
  const parameterSchema = JSON.stringify(createTag.inputSchema);
  assert.match(parameterSchema, /"list"/);
  assert.match(parameterSchema, /"map"/);
  assert.match(parameterSchema, /"\$ref"/);

  const parameters = [{
    key: "settings",
    type: "LIST",
    list: [{ type: "MAP", map: [{ key: "mode", value: "example" }] }]
  }];
  const created = await client.callTool({
    name: "gtm_create_tag",
    arguments: { name: "Packed schema smoke test", type: "html", parameters }
  });
  assert.equal(created.isError, undefined);
  assert.deepEqual(JSON.parse(created.content[0].text).tag.parameter, parameters);

  const invalid = await client.callTool({
    name: "gtm_create_tag",
    arguments: {
      name: "Missing map key",
      type: "html",
      parameters: [{ key: "settings", type: "MAP", map: [{ value: "example" }] }]
    }
  });
  assert.equal(invalid.isError, true);
} finally {
  await client.close();
  rmSync(installDir, { recursive: true, force: true });
}
