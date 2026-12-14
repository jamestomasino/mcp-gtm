import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";

const capabilities = {
  inspect: { readOnlyHint: true, openWorldHint: false },
  readFiles: { readOnlyHint: true, openWorldHint: true },
  load: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  create: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  edit: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  export: { readOnlyHint: false, destructiveHint: true, openWorldHint: true }
} satisfies Record<string, ToolAnnotations>;

type Capability = keyof typeof capabilities;

const tools = {
  gtm_analyze_consent_setup: "inspect",
  gtm_analyze_tag_firing_order: "inspect",
  gtm_check_delete: "inspect",
  gtm_create_folder: "create",
  gtm_create_tag: "create",
  gtm_create_trigger: "create",
  gtm_create_variable: "create",
  gtm_delete_folder: "edit",
  gtm_delete_tag: "edit",
  gtm_delete_trigger: "edit",
  gtm_delete_variable: "edit",
  gtm_diff_containers: "readFiles",
  gtm_export_container: "export",
  gtm_find_orphaned_triggers: "inspect",
  gtm_find_tags_by_type: "inspect",
  gtm_find_unused_entities: "inspect",
  gtm_get_client: "inspect",
  gtm_get_container_info: "inspect",
  gtm_get_container_state: "inspect",
  gtm_get_custom_template: "inspect",
  gtm_get_folder: "inspect",
  gtm_get_tag: "inspect",
  gtm_get_tag_dependencies: "inspect",
  gtm_get_tag_lifecycle: "inspect",
  gtm_get_transformation: "inspect",
  gtm_get_trigger: "inspect",
  gtm_get_variable: "inspect",
  gtm_get_zone: "inspect",
  gtm_list_builtin_variables: "inspect",
  gtm_list_clients: "inspect",
  gtm_list_custom_templates: "inspect",
  gtm_list_folders: "inspect",
  gtm_list_tags: "inspect",
  gtm_list_transformations: "inspect",
  gtm_list_triggers: "inspect",
  gtm_list_variables: "inspect",
  gtm_list_zones: "inspect",
  gtm_load_container: "load",
  gtm_move_tag_to_folder: "edit",
  gtm_move_trigger_to_folder: "edit",
  gtm_move_variable_to_folder: "edit",
  gtm_redo: "edit",
  gtm_search: "inspect",
  gtm_undo: "edit",
  gtm_update_tag: "edit",
  gtm_update_trigger: "edit",
  gtm_update_variable: "edit",
  gtm_validate_container: "inspect"
} satisfies Record<string, Capability>;

export function getToolCapability(name: string) {
  if (!Object.hasOwn(tools, name))
    throw new Error(`No tool capability declared for ${name}`);
  const capability = tools[name as keyof typeof tools];
  const annotations = capabilities[capability];
  // Selecting an input file resets the session without editing any GTM artifact.
  return {
    annotations,
    availableInReadOnly: annotations.readOnlyHint || capability === "load"
  };
}
