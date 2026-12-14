import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const { name, version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf-8")
);
const tarball = fileURLToPath(
  new URL(`../${name}-${version}.tgz`, import.meta.url)
);
const fixture = fileURLToPath(
  new URL("./fixtures/workspace-format.json", import.meta.url)
);
const installDir = mkdtempSync(join(tmpdir(), "mcp-gtm-package-"));
const bin = join(installDir, "node_modules", ".bin", name);

async function checkSession(env, check) {
  const client = new Client({ name: "package-smoke", version: "1.0.0" });
  try {
    await client.connect(
      new StdioClientTransport({ command: bin, cwd: installDir, env })
    );
    assert.deepEqual(client.getServerVersion(), { name, version });

    const loaded = await client.callTool({
      name: "gtm_load_container",
      arguments: { file_path: fixture }
    });
    assert.equal(loaded.isError, undefined);
    assert.equal(loaded.structuredContent.status, "loaded");
    assert.deepEqual(
      loaded.structuredContent,
      JSON.parse(loaded.content[0].text)
    );
    await check(client);
  } finally {
    await client.close();
  }
}

async function assertUnavailable(client, name, args = {}) {
  await client.callTool({ name, arguments: args }).then(
    (result) => {
      assert.equal(result.isError, true, name);
      assert.match(result.content[0].text, /not found|unknown|disabled/i);
    },
    (error) => assert.match(error.message, /not found|unknown|disabled/i)
  );
}

try {
  execFileSync(
    process.execPath,
    [
      process.env.npm_execpath,
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      tarball
    ],
    { cwd: installDir, stdio: "inherit" }
  );

  let writableTools;
  await checkSession({}, async (client) => {
    writableTools = (await client.listTools()).tools;
    const annotations = (name) =>
      writableTools.find((tool) => tool.name === name)?.annotations;
    assert.equal(annotations("gtm_list_tags")?.readOnlyHint, true);
    assert.equal(annotations("gtm_load_container")?.readOnlyHint, false);
    assert.equal(annotations("gtm_load_container")?.destructiveHint, true);
    assert.equal(annotations("gtm_export_container")?.destructiveHint, true);
    assert.equal(annotations("gtm_create_tag")?.destructiveHint, false);
    assert.equal(annotations("gtm_delete_tag")?.destructiveHint, true);
    assert.equal(annotations("gtm_undo")?.readOnlyHint, false);
    assert.equal(annotations("gtm_redo")?.readOnlyHint, false);

    const listed = await client.callTool({
      name: "gtm_list_tags",
      arguments: {}
    });
    assert.equal(listed.isError, undefined);
    assert.ok(listed.structuredContent.total_count > 0);
    assert.deepEqual(
      listed.structuredContent,
      JSON.parse(listed.content[0].text)
    );

    const missing = await client.callTool({
      name: "gtm_get_tag",
      arguments: { tag_id: "missing" }
    });
    assert.equal(missing.isError, true);
    assert.equal(missing.structuredContent.category, "not_found");
    assert.deepEqual(
      missing.structuredContent,
      JSON.parse(missing.content[0].text)
    );

    const createTag = writableTools.find((tool) => tool.name === "gtm_create_tag");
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
  });

  await checkSession({ GTM_READ_ONLY: "1" }, async (client) => {
    const { tools } = await client.listTools();
    assert.deepEqual(
      tools.map((tool) => tool.name).sort(),
      writableTools
        .filter(
          (tool) =>
            tool.annotations?.readOnlyHint || tool.name === "gtm_load_container"
        )
        .map((tool) => tool.name)
        .sort()
    );

    const before = await client.callTool({
      name: "gtm_list_tags",
      arguments: {}
    });
    const exportPath = join(installDir, "denied-export.json");
    await assertUnavailable(client, "gtm_create_tag", {
      name: "Denied",
      type: "html"
    });
    await assertUnavailable(client, "gtm_delete_tag", { tag_id: "1" });
    await assertUnavailable(client, "gtm_undo");
    await assertUnavailable(client, "gtm_redo");
    await assertUnavailable(client, "gtm_export_container", {
      file_path: exportPath
    });
    assert.equal(existsSync(exportPath), false);
    const after = await client.callTool({
      name: "gtm_list_tags",
      arguments: {}
    });
    assert.deepEqual(after.structuredContent, before.structuredContent);
  });
} finally {
  rmSync(installDir, { recursive: true, force: true });
}
