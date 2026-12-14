# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

### Added
- Biome linter and formatter for code quality
- Structured error responses with error categories (`not_loaded`, `not_found`, `validation`, `io`, `disabled`, `internal`)
- `consent_settings` field in tag lifecycle responses

### Changed
- Improved error handling: errors now return JSON with `category` and `message` fields instead of plain text

---

## [1.1.1] - 2026-12-14

### Fixed
- Recognize the implicit GTM event-name operand in exported Custom Event trigger conditions. Missing variables elsewhere are still reported.

---

## [1.1.0] - 2026-12-14

### Added
- Declare MCP output schemas for diff, validation, and deletion review results.
- Set `GTM_MAX_TOOL_RESULT_BYTES` to cap read-only tool results.

---

## [1.0.0] - 2026-12-14

### Changed
- Firing analysis returns event-specific priority groups and explicit setup and teardown relationships. Consult the event groups instead of a global list of tags. Observed firing still requires runtime verification.
- Deleting a referenced entity or renaming a referenced tag or variable requires `allow_referenced: true`. Replacing an existing export requires `overwrite: true`.
- Upgraded to the TypeScript SDK v2. The executable supports MCP 2026-07-28 and legacy stdio clients. Calls to unknown tools return a JSON-RPC error.
- Requires Node.js 22.12 or a more recent supported line. Upgraded the test runner and audit both production and development dependencies.

### Added
- A verification runbook for GTM-native imports and re-exports, web and server Preview, Consent Mode, and GA4 DebugView.

---

## [0.13.0] - 2026-12-14

### Added
- Restrict load, diff, and export paths to configured directories with `GTM_FILE_ROOTS`.

### Changed
- Load and diff accept regular JSON files up to 32 MiB and 128 levels of nesting.

---

## [0.12.1] - 2026-12-14

### Fixed
- Accept GTM 360 linked-container zones that omit the legacy type field. Inspect zone boundaries, child containers, type restrictions, and evaluation-trigger references.
- Exercise nonempty server client and transformation records in automated tests.

---

## [0.12.0] - 2026-12-14

### Added
- MCP tools declare their capabilities and mirror existing JSON text results into structured results.

### Fixed
- Read-only mode excludes editing, export, undo, and redo. Loading remains available to select the current container.
- The packed-executable test checks tool discovery and rejected writes in both modes.

---

## [0.11.1] - 2026-12-14

### Fixed
- Update the MCP SDK, Zod, and transitive production dependencies to address published advisories.
- Require a clean high-severity production dependency audit in CI and before publishing. Check Node.js 26 alongside the existing runtime matrix.

---

## [0.11.0] - 2026-12-14

### Added
- Preview inbound references with `gtm_check_delete`. Validation now reports dangling, ambiguous, duplicate, and cyclic references found in the loaded export alongside structural validation.

### Fixed
- Dependency and cleanup tools account for exception triggers, nested parameter maps, and other references in the export. Paused tags and enabled tags are distinguished consistently.

---

## [0.10.0] - 2026-12-14

### Added
- Container diff reports modified fields, ambiguous matches, and potential cross-container merge conflicts across ten entity collections.

---

## [0.9.4] - 2026-12-14

### Fixed
- Preserve native trigger conditions and nested list and map parameters when editing tags, triggers, and variables.
- Synchronize the existing enable/disable controls with GTM's paused state.
- Reject moves to missing folders, update membership consistently, and preserve undo and redo history when edits fail.

---

## [0.9.3] - 2026-12-14

### Fixed
- The consent audit distinguishes visible default and update commands, built-in and additional consent checks, and behavior that requires Tag Assistant verification.
- Ordinary trigger exceptions no longer count as consent evidence or protection. Web checks accept both export formats.

---

## [0.9.2] - 2026-12-14

### Fixed
- Preserve Google tag configs, unknown fields, and each collection's original layout when exporting.
- Export from the in-memory snapshot even if the source file has moved. Write changes atomically.
- Load and diff use the same parser for flat and nested exports.

---

## [0.9.1] - 2026-12-14

### Fixed
- The npm executable starts under Node.js and reports the package version during MCP initialization.
- CI installs and tests the packed executable over stdio. The publish workflow publishes that verified tarball.

---

## [0.9.0] - 2026-08-14

### Added
- `parameters` support in `gtm_create_tag` and `gtm_update_tag` — set tag configuration (e.g. HTML content) directly
- `firing_trigger_ids`, `blocking_trigger_ids`, `consent_types` in `gtm_create_tag` — configure triggers and consent at creation
- `parameters` and `filters` in `gtm_create_trigger` and `gtm_update_trigger` — configure trigger conditions and settings directly

---

## [0.1.0] - 2026-07-16

### Added

#### Lifecycle & Consent Analysis
- `gtm_analyze_tag_firing_order` — deterministic firing order, sequencing dependencies, conflict detection
- `gtm_analyze_consent_setup` — consent pattern detection, issue classification, recommendations
- `gtm_get_tag_lifecycle` — per-tag lifecycle phase, consent relationships, issues
- `audit_consent` MCP prompt for consent compliance audits

#### Server-Side GTM
- `gtm_list_zones`, `gtm_get_zone` — zone management
- `gtm_list_clients`, `gtm_get_client` — client management
- `gtm_list_transformations`, `gtm_get_transformation` — transformation management
- `gtm_list_custom_templates`, `gtm_get_custom_template` — custom template support
- Full Zod schemas for server-side entities

#### Folder Management
- `gtm_move_trigger_to_folder` — move triggers between folders
- `gtm_move_variable_to_folder` — move variables between folders

#### Analysis
- `gtm_get_tag_dependencies` — trigger dependency tracing
- `gtm_find_unused_entities` — find unused tags, triggers, variables
- `gtm_find_orphaned_triggers` — find triggers not used by any tag
- `gtm_validate_container` — full Zod validation

#### Export & Diff
- `gtm_export_container` — export current state to JSON file
- `gtm_diff_containers` — compare two container files

#### MCP Resources (4)
- `gtm://container/state` — entity counts and metadata
- `gtm://container/tags` — full tag listing
- `gtm://container/triggers` — full trigger listing
- `gtm://container/variables` — full variable listing

#### MCP Prompts (5)
- `inspect_container` — list all entities with resolved names
- `audit_container` — find unused/orphaned/disabled entities
- `debug_tag` — debug why a specific tag isn't firing
- `compare_containers` — compare two container files
- `audit_consent` — audit consent setup and compliance

#### Configuration
- `GTM_CONTAINER_FILE` env var for auto-loading on startup
- `GTM_READ_ONLY` env var to disable all write tools
- Workspace export format normalization (handles entities at containerVersion level)

#### Core
- Tag CRUD tools with Zod validation
- Trigger CRUD tools with Zod validation
- Variable CRUD tools with Zod validation
- Folder CRUD tools
- Entity type code to human-readable name mapping
- 181 tests across 14 test files
