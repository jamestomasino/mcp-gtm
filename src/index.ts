#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { isTagEnabled } from "./schemas/tag.js";
import { ContainerStore } from "./store.js";
import { registerAnalysisTools } from "./tools/analysis.js";
import { getToolCapability } from "./tools/capabilities.js";
import { registerContainerTools } from "./tools/container.js";
import { registerExportTools } from "./tools/export.js";
import { registerFolderTools } from "./tools/folders.js";
import { registerLifecycleTools } from "./tools/lifecycle.js";
import { registerSearchTools } from "./tools/search.js";
import { registerServerSideTools } from "./tools/serverSide.js";
import { registerTagTools } from "./tools/tags.js";
import { registerTriggerTools } from "./tools/triggers.js";
import { registerUndoTools } from "./tools/undo.js";
import { registerVariableTools } from "./tools/variables.js";
import { formatError, ValidationError } from "./utils/errors.js";

const { version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf-8")
) as { version: string };

function buildServer(): McpServer {
  const store = new ContainerStore();
  const server = new McpServer({
    name: "mcp-gtm",
    version
  });

  const readOnly = process.env.GTM_READ_ONLY !== undefined;
  const configuredLimit = process.env.GTM_MAX_TOOL_RESULT_BYTES;
  const toolResultLimit =
    configuredLimit === undefined ? undefined : Number(configuredLimit);
  if (
    toolResultLimit !== undefined &&
    (!Number.isSafeInteger(toolResultLimit) || toolResultLimit < 1)
  ) {
    throw new Error("GTM_MAX_TOOL_RESULT_BYTES must be a positive integer.");
  }

  const allTools = [
    ...registerContainerTools(store),
    ...registerTagTools(store),
    ...registerTriggerTools(store),
    ...registerVariableTools(store),
    ...registerFolderTools(store),
    ...registerAnalysisTools(store),
    ...registerExportTools(store),
    ...registerServerSideTools(store),
    ...registerLifecycleTools(store),
    ...registerSearchTools(store),
    ...registerUndoTools(store)
  ];

  for (const tool of allTools) {
    const { annotations, availableInReadOnly } = getToolCapability(tool.name);
    if (readOnly && !availableInReadOnly) continue;

    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.parameters,
        outputSchema: "outputSchema" in tool ? tool.outputSchema : undefined,
        annotations
      },
      async (params: Record<string, unknown>) => {
        try {
          const result = await tool.handler(params as never);
          if (
            toolResultLimit !== undefined &&
            annotations.readOnlyHint &&
            result.content.some(
              ({ text }) => Buffer.byteLength(text) > toolResultLimit
            )
          ) {
            throw new ValidationError(
              "Tool result exceeds GTM_MAX_TOOL_RESULT_BYTES. Narrow the query, load a smaller export, or raise the configured limit."
            );
          }
          return result;
        } catch (error) {
          return formatError(error);
        }
      }
    );
  }

  // MCP Resources: container state snapshots
  server.registerResource(
    "container_state",
    "gtm://container/state",
    {},
    async () => {
      if (!store.isLoaded) {
        return {
          contents: [
            {
              uri: "gtm://container/state",
              mimeType: "text/plain",
              text: "No container loaded. Use gtm_load_container first."
            }
          ]
        };
      }
      return {
        contents: [
          {
            uri: "gtm://container/state",
            mimeType: "application/json",
            text: JSON.stringify(
              {
                loaded: true,
                source_path: store.sourcePath,
                container: store.containerInfo,
                counts: store.state
              },
              null,
              2
            )
          }
        ]
      };
    }
  );

  server.registerResource(
    "container_tags",
    "gtm://container/tags",
    {},
    async () => {
      if (!store.isLoaded) {
        return {
          contents: [
            {
              uri: "gtm://container/tags",
              mimeType: "text/plain",
              text: "No container loaded."
            }
          ]
        };
      }
      return {
        contents: [
          {
            uri: "gtm://container/tags",
            mimeType: "application/json",
            text: JSON.stringify(
              {
                tags: store.tags.map((t) => ({
                  tag_id: t.tagId,
                  name: t.name,
                  type: t.type,
                  enabled: isTagEnabled(t),
                  firing_trigger_ids: t.firingTriggerId ?? [],
                  blocking_trigger_ids: t.blockingTriggerId ?? [],
                  folder_id: t.parentFolderId ?? null
                })),
                total_count: store.tags.length
              },
              null,
              2
            )
          }
        ]
      };
    }
  );

  server.registerResource(
    "container_triggers",
    "gtm://container/triggers",
    {},
    async () => {
      if (!store.isLoaded) {
        return {
          contents: [
            {
              uri: "gtm://container/triggers",
              mimeType: "text/plain",
              text: "No container loaded."
            }
          ]
        };
      }
      return {
        contents: [
          {
            uri: "gtm://container/triggers",
            mimeType: "application/json",
            text: JSON.stringify(
              {
                triggers: store.triggers.map((t) => ({
                  trigger_id: t.triggerId,
                  name: t.name,
                  type: t.type,
                  folder_id: t.parentFolderId ?? null
                })),
                total_count: store.triggers.length
              },
              null,
              2
            )
          }
        ]
      };
    }
  );

  server.registerResource(
    "container_variables",
    "gtm://container/variables",
    {},
    async () => {
      if (!store.isLoaded) {
        return {
          contents: [
            {
              uri: "gtm://container/variables",
              mimeType: "text/plain",
              text: "No container loaded."
            }
          ]
        };
      }
      return {
        contents: [
          {
            uri: "gtm://container/variables",
            mimeType: "application/json",
            text: JSON.stringify(
              {
                variables: store.variables.map((v) => ({
                  variable_id: v.variableId,
                  name: v.name,
                  type: v.type
                })),
                total_count: store.variables.length
              },
              null,
              2
            )
          }
        ]
      };
    }
  );

  // MCP Prompts: common workflow templates
  server.registerPrompt(
    "inspect_container",
    {
      description:
        "Inspect the GTM container: list all tags, triggers, and variables with resolved names",
      argsSchema: z.object({})
    },
    async () => {
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: "Please inspect the GTM container. List all tags, triggers, and variables. Resolve trigger IDs to trigger names and folder IDs to folder names where possible. Summarize the findings."
            }
          }
        ]
      };
    }
  );

  server.registerPrompt(
    "audit_container",
    {
      description:
        "Audit the container for issues: find unused entities, orphaned triggers, and disabled tags",
      argsSchema: z.object({})
    },
    async () => {
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: "Please audit the GTM container. Find all disabled tags, orphaned triggers (not fired by any tag), and unused entities. Present cleanup recommendations."
            }
          }
        ]
      };
    }
  );

  server.registerPrompt(
    "debug_tag",
    {
      description: "Debug why a specific tag might not be firing",
      argsSchema: z.object({
        tag_identifier: z.string().describe("Tag ID or name to debug")
      })
    },
    async ({ tag_identifier }) => {
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Debug why the tag "${tag_identifier}" might not be firing. Check its trigger configuration, filter conditions, blocking triggers, and dependencies. Identify any misconfigurations.`
            }
          }
        ]
      };
    }
  );

  server.registerPrompt(
    "compare_containers",
    {
      description: "Compare two GTM container files and report differences",
      argsSchema: z.object({
        file_a: z.string().describe("Path to the first container JSON file"),
        file_b: z.string().describe("Path to the second container JSON file")
      })
    },
    async ({ file_a, file_b }) => {
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Compare these two GTM container files: ${file_a} vs ${file_b}. Report what tags, triggers, and variables were added, removed, or modified. Summarize the differences.`
            }
          }
        ]
      };
    }
  );

  server.registerPrompt(
    "audit_consent",
    {
      description:
        "Inspect consent indicators in a GTM export and identify checks for Tag Assistant",
      argsSchema: z.object({})
    },
    async () => {
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: "Inspect the GTM export for consent indicators and configuration issues. Identify references to consent defaults and updates, built-in consent behavior, and additional consent checks. Explain which settings are visible in the export and what to verify in Tag Assistant, including timing, regional behavior, and tag firing before and after consent changes."
            }
          }
        ]
      };
    }
  );

  // Auto-load container from environment variable if provided
  const envContainerFile = process.env.GTM_CONTAINER_FILE;
  if (envContainerFile) {
    try {
      store.load(envContainerFile);
      console.error(`Auto-loaded container from ${envContainerFile}`);
    } catch (error) {
      console.error(
        `Failed to auto-load container from ${envContainerFile}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  return server;
}

serveStdio(buildServer, {
  onerror(error) {
    console.error("MCP stdio error:", error);
  }
});
console.error("mcp-gtm server ready");
