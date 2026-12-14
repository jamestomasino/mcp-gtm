# mcp-gtm

[![CI](https://github.com/jamestomasino/mcp-gtm/actions/workflows/ci.yml/badge.svg)](https://github.com/jamestomasino/mcp-gtm/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![npm version](https://img.shields.io/npm/v/mcp-gtm.svg)](https://www.npmjs.com/package/mcp-gtm)

An MCP (Model Context Protocol) server that lets LLMs interact with Google Tag Manager through **exported JSON container files**. Zero auth setup, fully offline.

## Quick Start

Use a maintained Node.js release. The minimum supported version is Node.js 22.12.

For local development:

```bash
npm install
npm run dev
```

Or configure in your MCP client:

```json
{
  "mcpServers": {
    "gtm": {
      "command": "npx",
      "args": ["-y", "mcp-gtm"],
      "env": {
        "GTM_CONTAINER_FILE": "/path/to/your-container.json"
      }
    }
  }
}
```

## Tools (48 total)

### Container
| Tool | Description |
|------|-------------|
| `gtm_load_container` | Load a GTM container JSON file |
| `gtm_get_container_info` | Get container metadata |
| `gtm_get_container_state` | Get summary counts |

### Tags
| Tool | Description |
|------|-------------|
| `gtm_list_tags` | List tags with trigger assignments and consent settings |
| `gtm_get_tag` | Get tag by ID or name |
| `gtm_create_tag` | Create a new tag |
| `gtm_update_tag` | Update metadata, firing/blocking triggers, and additional consent checks |
| `gtm_delete_tag` | Delete a tag |
| `gtm_find_tags_by_type` | Find tags by type (e.g. gaawe) |

### Triggers
| Tool | Description |
|------|-------------|
| `gtm_list_triggers` | List all triggers |
| `gtm_get_trigger` | Get trigger by ID or name |
| `gtm_create_trigger` | Create a new trigger |
| `gtm_update_trigger` | Update a trigger |
| `gtm_delete_trigger` | Delete a trigger |

### Variables
| Tool | Description |
|------|-------------|
| `gtm_list_variables` | List user-defined variables |
| `gtm_get_variable` | Get variable details |
| `gtm_create_variable` | Create a variable |
| `gtm_update_variable` | Update a variable |
| `gtm_delete_variable` | Delete a variable |
| `gtm_list_builtin_variables` | List built-in variables |

### Folders
| Tool | Description |
|------|-------------|
| `gtm_list_folders` | List folders |
| `gtm_get_folder` | Get folder details |
| `gtm_create_folder` | Create a new folder |
| `gtm_delete_folder` | Delete a folder |
| `gtm_move_tag_to_folder` | Move a tag to/from a folder |
| `gtm_move_trigger_to_folder` | Move a trigger to/from a folder |
| `gtm_move_variable_to_folder` | Move a variable to/from a folder |

### Analysis
| Tool | Description |
|------|-------------|
| `gtm_get_tag_dependencies` | Show tag, trigger, and variable references |
| `gtm_check_delete` | Preview inbound references before deleting an entity |
| `gtm_find_unused_entities` | Find paused tags and entities with no observed references |
| `gtm_find_orphaned_triggers` | Find triggers with no observed references |
| `gtm_validate_container` | Check the export schema and report missing, ambiguous, or cyclic references |

### Lifecycle
| Tool | Description |
|------|-------------|
| `gtm_analyze_tag_firing_order` | Configured page-event precedence, priority tiers, and setup or teardown relationships |
| `gtm_analyze_consent_setup` | Consent analysis aware of Google built-in checks, explicit checks, and GTM built-in triggers |
| `gtm_get_tag_lifecycle` | Per-tag lifecycle phase, consent relationships, issues |

### Zones, Server-Side GTM, and Templates
| Tool | Description |
|------|-------------|
| `gtm_list_zones` | List GTM 360 linked-container zones |
| `gtm_get_zone` | Get zone details |
| `gtm_list_clients` | List all clients |
| `gtm_get_client` | Get client details |
| `gtm_list_transformations` | List all transformations |
| `gtm_get_transformation` | Get transformation details |
| `gtm_list_custom_templates` | List all custom templates |
| `gtm_get_custom_template` | Get custom template details |

### Export
| Tool | Description |
|------|-------------|
| `gtm_export_container` | Export container state to a new file. Pass `overwrite: true` to replace an existing file. |
| `gtm_diff_containers` | Compare entities and changed fields across version or workspace exports |

### Search
| Tool | Description |
|------|-------------|
| `gtm_search` | Full-text search across entity names and notes |

### Undo/Redo
| Tool | Description |
|------|-------------|
| `gtm_undo` | Undo the last mutation |
| `gtm_redo` | Redo the last undone mutation |

## Resources (4 total)

Read-only MCP resources for container state snapshots:

| Resource | URI | Description |
|----------|-----|-------------|
| `container_state` | `gtm://container/state` | Entity counts and metadata |
| `container_tags` | `gtm://container/tags` | Full tag listing |
| `container_triggers` | `gtm://container/triggers` | Full trigger listing |
| `container_variables` | `gtm://container/variables` | Full variable listing |

## Prompts (5 total)

Pre-built prompt templates for common workflows:

| Prompt | Description |
|--------|-------------|
| `inspect_container` | List all entities with resolved names |
| `audit_container` | Find unused/orphaned/disabled entities |
| `debug_tag` | Debug why a specific tag isn't firing |
| `compare_containers` | Compare two container files |
| `audit_consent` | Audit consent setup, firing order, and tag lifecycle |

## Why JSON Files?

- Zero auth (no GCP project, no service account)
- Fully offline and testable
- Diffable and version-controllable
- Review and import in a GTM workspace

Follow the [GTM verification runbook](docs/gtm-verification.md) to check native import and observed tag behavior.

## Configuration

| Environment Variable | Description |
|---|---|
| `GTM_CONTAINER_FILE` | Path to a GTM export JSON file. Auto-loaded on startup. |
| `GTM_READ_ONLY` | Set to any value to disable edits, export, undo, and redo. Container loading and inspection remain available. |
| `GTM_FILE_ROOTS` | Restrict load, diff, and export to existing directories. Separate paths with `:` on Unix or `;` on Windows. |
| `GTM_MAX_TOOL_RESULT_BYTES` | Optional positive byte limit for a read-only tool's JSON result. Oversized results return an error instead of partial data. |

Input JSON must be a regular file and is limited to 32 MiB and 128 levels of nesting. Configure file roots in directories you control.

To delete a referenced entity or rename a tag or variable referenced by name, review `gtm_check_delete` first. Pass `allow_referenced: true` to proceed when you intend to handle the affected references yourself.

## Development

```bash
npm test        # Run tests
npm run dev     # Run server
npm run build   # TypeScript check
npm run lint    # Biome lint
npm run format  # Biome format
```

## License

MIT
