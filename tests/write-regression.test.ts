import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import { ContainerStore } from "../src/store";
import { registerFolderTools } from "../src/tools/folders";
import { registerTagTools } from "../src/tools/tags";
import { registerTriggerTools } from "../src/tools/triggers";
import { registerVariableTools } from "../src/tools/variables";

const fixture = fileURLToPath(
  new URL("./fixtures/simple.json", import.meta.url)
);
const listWithMap = [
  {
    key: "settings",
    type: "LIST",
    list: [
      {
        type: "MAP",
        map: [
          {
            key: "target",
            type: "TAG_REFERENCE",
            value: "Collect",
            isWeakReference: true
          }
        ]
      }
    ]
  }
];

describe("GTM write regressions", () => {
  let store: ContainerStore;

  beforeEach(() => {
    store = new ContainerStore();
    store.load(fixture);
  });

  it("accepts and preserves nested parameters through create and update tools", async () => {
    const tools = [
      ...registerTagTools(store),
      ...registerTriggerTools(store),
      ...registerVariableTools(store)
    ];
    const entityTypes = [
      ["tag", "html", "tagId"],
      ["trigger", "custom", "triggerId"],
      ["variable", "v", "variableId"]
    ] as const;
    for (const [entity, type, idKey] of entityTypes) {
      const create = tools.find(
        (tool) => tool.name === `gtm_create_${entity}`
      )!;
      const update = tools.find(
        (tool) => tool.name === `gtm_update_${entity}`
      )!;
      const createInput = create.parameters.parse({
        name: entity,
        type,
        parameters: listWithMap
      });
      const created = await create.handler(createInput as never);
      const createdEntity = JSON.parse(created.content[0].text)[entity];
      expect(createdEntity.parameter).toEqual(listWithMap);

      const replacement = [{ key: "details", type: "MAP", map: listWithMap }];
      const updateInput = update.parameters.parse({
        [`${entity}_id`]: createdEntity[idKey],
        parameters: replacement
      });
      const updated = await update.handler(updateInput as never);
      expect(JSON.parse(updated.content[0].text)[entity].parameter).toEqual(
        replacement
      );
    }
  });

  it("preserves native filter operands and accepts legacy filter input", async () => {
    const tools = registerTriggerTools(store);
    const create = tools.find((tool) => tool.name === "gtm_create_trigger")!;
    const update = tools.find((tool) => tool.name === "gtm_update_trigger")!;
    const native = {
      type: "equals",
      parameter: [
        { key: "arg0", type: "field", value: { field: "event" } },
        { key: "arg1", type: "template", value: "purchase" }
      ]
    };
    const args = create.parameters.parse({
      name: "Purchase",
      type: "custom",
      filters: [native]
    });
    const created = await create.handler(args as never);
    const { trigger } = JSON.parse(created.content[0].text);
    expect(trigger.filter).toEqual([native]);

    const legacy = update.parameters.parse({
      trigger_id: trigger.triggerId,
      filters: [{ type: "equals", key: "{{Event}}", value: "refund" }]
    });
    const updated = await update.handler(legacy as never);
    expect(JSON.parse(updated.content[0].text).trigger.filter).toEqual([
      {
        type: "equals",
        parameter: [
          { key: "arg0", type: "TEMPLATE", value: "{{Event}}" },
          { key: "arg1", type: "TEMPLATE", value: "refund" }
        ]
      }
    ]);
  });

  it("uses native paused state while preserving the enabled tool argument", async () => {
    const tools = registerTagTools(store);
    const update = tools.find((tool) => tool.name === "gtm_update_tag")!;
    const list = tools.find((tool) => tool.name === "gtm_list_tags")!;
    const paused = store.createTag({
      name: "Paused",
      type: "html",
      paused: true
    });
    expect(paused.enabled).toBe(false);

    const before = await list.handler({} as never);
    expect(JSON.parse(before.content[0].text).tags).toContainEqual(
      expect.objectContaining({ tag_id: paused.tagId, enabled: false })
    );
    await update.handler({ tag_id: paused.tagId, enabled: true } as never);
    expect(store.tags.find((tag) => tag.tagId === paused.tagId)).toMatchObject({
      paused: false,
      enabled: true
    });

    await update.handler({ tag_id: "2", enabled: false } as never);
    expect(store.tags.find((tag) => tag.tagId === "2")).toMatchObject({
      paused: true,
      enabled: false
    });
    expect(JSON.parse(before.content[0].text).tags).toContainEqual(
      expect.objectContaining({ tag_id: "3", enabled: false })
    );
  });

  it("keeps state and redo history after a rejected write", () => {
    store.updateTag("1", { name: "New name" });
    expect(store.undo()).toBe(true);
    expect(() => store.updateTag("missing", { name: "Invalid" })).toThrow(
      "Tag not found"
    );
    expect(() => store.updateTrigger("1", { name: 42 } as never)).toThrow(
      "Invalid trigger"
    );
    expect(() => store.moveVariableToFolder("1", "missing")).toThrow(
      "Folder not found"
    );
    expect(store.undoSteps).toBe(0);
    expect(store.redoSteps).toBe(1);
    expect(store.redo()).toBe(true);
    expect(store.tags[0].name).toBe("New name");
  });

  it("moves a tag between folders without duplicate or stale memberships", async () => {
    store.moveTagToFolder("1", "2");
    store.moveTagToFolder("1", "2");
    expect(
      store.folders.find((folder) => folder.folderId === "1")?.tagId
    ).not.toContain("1");
    expect(
      store.folders
        .find((folder) => folder.folderId === "2")
        ?.tagId?.filter((id) => id === "1")
    ).toHaveLength(1);

    const nativeFolder = store.folders.find(
      (folder) => folder.folderId === "2"
    )!;
    delete (nativeFolder as Partial<typeof nativeFolder>).tagId;
    const get = registerFolderTools(store).find(
      (tool) => tool.name === "gtm_get_folder"
    )!;
    const result = await get.handler({ folder_id: "2" } as never);
    expect(JSON.parse(result.content[0].text).tagId).toContain("1");

    store.moveVariableToFolder("1", "2");
    store.deleteFolder("2");
    expect(store.tags[0].parentFolderId).toBeUndefined();
    expect(store.triggers[0].parentFolderId).toBeUndefined();
    expect(store.variables[0].parentFolderId).toBeUndefined();
    expect(store.undo()).toBe(true);
    expect(store.tags[0].parentFolderId).toBe("2");
  });
});
