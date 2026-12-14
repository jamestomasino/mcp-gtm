import {
  linkSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { dirname, join } from "node:path";
import { GtmExportSchema } from "./schemas/export.js";
import type {
  BuiltInVariable,
  Client,
  CustomTemplate,
  Folder,
  GtmExport,
  Tag,
  Transformation,
  Trigger,
  Variable,
  Zone
} from "./schemas/index.js";
import { TagSchema } from "./schemas/tag.js";
import { TriggerSchema } from "./schemas/trigger.js";
import { VariableSchema } from "./schemas/variable.js";
import { readGtmExport, serializeGtmExport } from "./utils/containerExport.js";
import { nextId } from "./utils/entity.js";
import { IoError } from "./utils/errors.js";
import { GtmFilePolicy } from "./utils/filePolicy.js";

/**
 * ContainerStore — in-memory state for a loaded GTM container.
 * Provides load, CRUD, and export operations with Zod validation.
 */
export class ContainerStore {
  private _data: GtmExport | null = null;
  private _sourcePath: string | null = null;
  private _flatLayout = new Map<string, string>();
  private _undoStack: GtmExport[] = [];
  private _redoStack: GtmExport[] = [];
  private readonly MAX_UNDO = 50;
  private readonly filePolicy = new GtmFilePolicy();

  /** Whether a container is currently loaded */
  get isLoaded(): boolean {
    return this._data !== null;
  }

  /** The source file path, if loaded from file */
  get sourcePath(): string | null {
    return this._sourcePath;
  }

  /** Number of undo steps available */
  get undoSteps(): number {
    return this._undoStack.length;
  }

  /** Number of redo steps available */
  get redoSteps(): number {
    return this._redoStack.length;
  }

  /** Load a container from a JSON file path */
  load(filePath: string): void {
    const { data, flatLayout } = readGtmExport(filePath, this.filePolicy);
    this._data = data;
    this._flatLayout = flatLayout;
    this._sourcePath = filePath;
    // Clear undo/redo stacks on load
    this._undoStack = [];
    this._redoStack = [];
  }

  /** Read an export for comparison without modifying the loaded container. */
  readExportFile(filePath: string): GtmExport {
    return readGtmExport(filePath, this.filePolicy).data;
  }

  /** Get the full export data (throws if not loaded) */
  get data(): GtmExport {
    if (!this._data) {
      throw new Error("No container loaded. Call gtm_load_container first.");
    }
    return this._data;
  }

  /** Get tags */
  get tags(): Tag[] {
    return this.data.containerVersion.container.tag ?? [];
  }

  /** Get triggers */
  get triggers(): Trigger[] {
    return this.data.containerVersion.container.trigger ?? [];
  }

  /** Get user-defined variables */
  get variables(): Variable[] {
    return this.data.containerVersion.container.userDefinedVariable ?? [];
  }

  /** Get folders */
  get folders(): Folder[] {
    return this.data.containerVersion.container.folder ?? [];
  }

  /** Get built-in variables */
  get builtInVariables(): BuiltInVariable[] {
    return this.data.containerVersion.container.builtInVariable ?? [];
  }

  /** Get zones (server-side GTM) */
  get zones(): Zone[] {
    return this.data.containerVersion.container.zone ?? [];
  }

  /** Get clients (server-side GTM) */
  get clients(): Client[] {
    return this.data.containerVersion.container.client ?? [];
  }

  /** Get transformations (server-side GTM) */
  get transformations(): Transformation[] {
    return this.data.containerVersion.container.transformation ?? [];
  }

  /** Get custom templates */
  get customTemplates(): CustomTemplate[] {
    return this.data.containerVersion.container.customTemplate ?? [];
  }

  /** Get container metadata */
  get containerInfo() {
    const cv = this.data.containerVersion;
    const container = cv.container;
    return {
      accountId: cv.accountId,
      containerId: cv.containerId,
      containerVersionId: cv.containerVersionId ?? null,
      name: container.name,
      description: container.description ?? null,
      usageContext: container.usageContext ?? [],
      defaultTimezone: container.defaultTimezone ?? null
    };
  }

  /** Get summary counts */
  get state() {
    return {
      tags: this.tags.length,
      triggers: this.triggers.length,
      variables: this.variables.length,
      folders: this.folders.length,
      builtInVariables: this.builtInVariables.length,
      zones: this.zones.length,
      clients: this.clients.length,
      transformations: this.transformations.length,
      customTemplates: this.customTemplates.length
    };
  }

  /** Create a tag (validates, auto-assigns tagId) */
  createTag(tag: Omit<Tag, "tagId"> & { tagId?: string }): Tag {
    const allIds = [
      ...this.tags.map((t) => t.tagId),
      ...this.triggers.map((t) => t.triggerId),
      ...this.variables.map((v) => v.variableId)
    ];
    const newId = tag.tagId ?? nextId(allIds);

    const newTag = {
      ...tag,
      tagId: newId,
      enabled: typeof tag.paused === "boolean" ? !tag.paused : tag.enabled,
      paused: tag.paused ?? (tag.enabled === false ? true : undefined)
    };
    const result = TagSchema.safeParse(newTag);
    if (!result.success) {
      const errors = result.error.issues
        .map((e) => `${e.path.join(".")}: ${e.message}`)
        .join("; ");
      throw new Error(`Invalid tag: ${errors}`);
    }

    this.assertFolder(result.data.parentFolderId);
    this.snapshot();
    this.data.containerVersion.container.tag = [...this.tags, result.data];
    if (result.data.parentFolderId) {
      this.updateFolderTagMembership(
        result.data.tagId,
        result.data.parentFolderId
      );
    }
    return result.data;
  }

  /** Create a trigger (validates, auto-assigns triggerId) */
  createTrigger(
    trigger: Omit<Trigger, "triggerId"> & { triggerId?: string }
  ): Trigger {
    const allIds = [
      ...this.tags.map((t) => t.tagId),
      ...this.triggers.map((t) => t.triggerId),
      ...this.variables.map((v) => v.variableId)
    ];
    const newId = trigger.triggerId ?? nextId(allIds);

    const newTrigger: Trigger = { ...trigger, triggerId: newId } as Trigger;
    const result = TriggerSchema.safeParse(newTrigger);
    if (!result.success) {
      const errors = result.error.issues
        .map((e) => `${e.path.join(".")}: ${e.message}`)
        .join("; ");
      throw new Error(`Invalid trigger: ${errors}`);
    }

    this.assertFolder(result.data.parentFolderId);
    this.snapshot();
    this.data.containerVersion.container.trigger = [
      ...this.triggers,
      result.data
    ];
    return result.data;
  }

  /** Create a variable (validates, auto-assigns variableId) */
  createVariable(
    variable: Omit<Variable, "variableId"> & { variableId?: string }
  ): Variable {
    const allIds = [
      ...this.tags.map((t) => t.tagId),
      ...this.triggers.map((t) => t.triggerId),
      ...this.variables.map((v) => v.variableId)
    ];
    const newId = variable.variableId ?? nextId(allIds);

    const newVariable: Variable = {
      ...variable,
      variableId: newId
    } as Variable;
    const result = VariableSchema.safeParse(newVariable);
    if (!result.success) {
      const errors = result.error.issues
        .map((e) => `${e.path.join(".")}: ${e.message}`)
        .join("; ");
      throw new Error(`Invalid variable: ${errors}`);
    }

    this.assertFolder(result.data.parentFolderId);
    this.snapshot();
    this.data.containerVersion.container.userDefinedVariable = [
      ...this.variables,
      result.data
    ];
    return result.data;
  }

  /** Update a tag by ID */
  updateTag(tagId: string, updates: Partial<Tag>): Tag {
    const index = this.tags.findIndex((t) => t.tagId === tagId);
    if (index === -1) throw new Error(`Tag not found: ${tagId}`);

    const updated = {
      ...this.tags[index],
      ...updates,
      tagId: this.tags[index].tagId
    };
    if (typeof updates.enabled === "boolean" && updates.paused === undefined) {
      updated.paused = !updates.enabled;
    } else if (
      typeof updates.paused === "boolean" &&
      updated.enabled !== undefined
    ) {
      updated.enabled = !updates.paused;
    }
    const result = TagSchema.safeParse(updated);
    if (!result.success) {
      const errors = result.error.issues
        .map((e) => `${e.path.join(".")}: ${e.message}`)
        .join("; ");
      throw new Error(`Invalid tag: ${errors}`);
    }

    this.assertFolder(updates.parentFolderId);
    this.snapshot();
    this.data.containerVersion.container.tag = [
      ...this.tags.slice(0, index),
      updated as Tag,
      ...this.tags.slice(index + 1)
    ];
    if (Object.hasOwn(updates, "parentFolderId")) {
      this.updateFolderTagMembership(tagId, updated.parentFolderId);
    }
    return updated as Tag;
  }

  /** Update a trigger by ID */
  updateTrigger(triggerId: string, updates: Partial<Trigger>): Trigger {
    const index = this.triggers.findIndex((t) => t.triggerId === triggerId);
    if (index === -1) throw new Error(`Trigger not found: ${triggerId}`);

    const updated = {
      ...this.triggers[index],
      ...updates,
      triggerId: this.triggers[index].triggerId
    };
    const result = TriggerSchema.safeParse(updated);
    if (!result.success) {
      const errors = result.error.issues
        .map((e) => `${e.path.join(".")}: ${e.message}`)
        .join("; ");
      throw new Error(`Invalid trigger: ${errors}`);
    }

    this.assertFolder(updates.parentFolderId);
    this.snapshot();
    this.data.containerVersion.container.trigger = [
      ...this.triggers.slice(0, index),
      result.data,
      ...this.triggers.slice(index + 1)
    ];
    return result.data;
  }

  /** Update a variable by ID */
  updateVariable(variableId: string, updates: Partial<Variable>): Variable {
    const index = this.variables.findIndex((v) => v.variableId === variableId);
    if (index === -1) throw new Error(`Variable not found: ${variableId}`);

    const updated = {
      ...this.variables[index],
      ...updates,
      variableId: this.variables[index].variableId
    };
    const result = VariableSchema.safeParse(updated);
    if (!result.success) {
      const errors = result.error.issues
        .map((e) => `${e.path.join(".")}: ${e.message}`)
        .join("; ");
      throw new Error(`Invalid variable: ${errors}`);
    }

    this.assertFolder(updates.parentFolderId);
    this.snapshot();
    this.data.containerVersion.container.userDefinedVariable = [
      ...this.variables.slice(0, index),
      result.data,
      ...this.variables.slice(index + 1)
    ];
    return result.data;
  }

  /** Delete a tag by ID */
  deleteTag(tagId: string): boolean {
    const index = this.tags.findIndex((t) => t.tagId === tagId);
    if (index === -1) return false;
    this.snapshot();
    this.data.containerVersion.container.tag = [
      ...this.tags.slice(0, index),
      ...this.tags.slice(index + 1)
    ];
    this.updateFolderTagMembership(tagId, undefined);
    return true;
  }

  /** Delete a trigger by ID */
  deleteTrigger(triggerId: string): boolean {
    const index = this.triggers.findIndex((t) => t.triggerId === triggerId);
    if (index === -1) return false;
    this.snapshot();
    this.data.containerVersion.container.trigger = [
      ...this.triggers.slice(0, index),
      ...this.triggers.slice(index + 1)
    ];
    return true;
  }

  /** Delete a variable by ID */
  deleteVariable(variableId: string): boolean {
    const index = this.variables.findIndex((v) => v.variableId === variableId);
    if (index === -1) return false;
    this.snapshot();
    this.data.containerVersion.container.userDefinedVariable = [
      ...this.variables.slice(0, index),
      ...this.variables.slice(index + 1)
    ];
    return true;
  }

  /** Export current state to a JSON file */
  exportTo(filePath: string, overwrite = false): void {
    const destination = this.filePolicy.exportDestination(filePath);
    const content = serializeGtmExport(this.data, this._flatLayout);
    const temporaryDirectory = mkdtempSync(
      join(dirname(destination), ".mcp-gtm-")
    );
    const temporaryFile = join(temporaryDirectory, "export.json");
    try {
      writeFileSync(temporaryFile, content, { encoding: "utf-8", mode: 0o600 });
      if (overwrite) {
        renameSync(temporaryFile, destination);
      } else {
        linkSync(temporaryFile, destination);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw new IoError(
          "Export destination already exists. Set overwrite to true to replace it."
        );
      }
      throw error;
    } finally {
      rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  }

  /** Full Zod validation — returns all issues */
  validate(): string[] {
    const result = GtmExportSchema.safeParse(this.data);
    if (result.success) return [];
    return result.error.issues.map((e) => `${e.path.join(".")}: ${e.message}`);
  }

  /** Create a folder */
  createFolder(
    name: string,
    notes?: string
  ): { folderId: string; name: string; tagId: string[] } {
    const allIds = [
      ...this.tags.map((t) => t.tagId),
      ...this.triggers.map((t) => t.triggerId),
      ...this.variables.map((v) => v.variableId),
      ...this.folders.map((f) => f.folderId)
    ];
    const newId = nextId(allIds);
    const folder = { folderId: newId, name, tagId: [], notes };
    this.snapshot();
    this.data.containerVersion.container.folder = [...this.folders, folder];
    return folder;
  }

  /** Delete a folder and unassign its contents. */
  deleteFolder(folderId: string): boolean {
    if (!this.folders.some((folder) => folder.folderId === folderId)) {
      return false;
    }
    const container = this.data.containerVersion.container;
    const unassign = <T extends { parentFolderId?: string }>(entity: T): T => {
      if (entity.parentFolderId !== folderId) return entity;
      const { parentFolderId: _parentFolderId, ...unassigned } = entity;
      return unassigned as T;
    };
    this.snapshot();
    container.folder = this.folders
      .filter((folder) => folder.folderId !== folderId)
      .map(unassign);
    if (container.tag) container.tag = container.tag.map(unassign);
    if (container.trigger) container.trigger = container.trigger.map(unassign);
    if (container.userDefinedVariable) {
      container.userDefinedVariable =
        container.userDefinedVariable.map(unassign);
    }
    return true;
  }

  /** Move a tag to a folder (or unassign by passing null) */
  moveTagToFolder(tagId: string, folderId: string | null): boolean {
    if (!this.tags.some((tag) => tag.tagId === tagId)) return false;
    this.updateTag(tagId, { parentFolderId: folderId ?? undefined });
    return true;
  }

  /** Move a trigger to a folder (or unassign by passing null) */
  moveTriggerToFolder(triggerId: string, folderId: string | null): boolean {
    if (!this.triggers.some((trigger) => trigger.triggerId === triggerId)) {
      return false;
    }
    this.updateTrigger(triggerId, { parentFolderId: folderId ?? undefined });
    return true;
  }

  /** Move a variable to a folder (or unassign by passing null) */
  moveVariableToFolder(variableId: string, folderId: string | null): boolean {
    if (
      !this.variables.some((variable) => variable.variableId === variableId)
    ) {
      return false;
    }
    this.updateVariable(variableId, { parentFolderId: folderId ?? undefined });
    return true;
  }

  private assertFolder(folderId: string | undefined): void {
    if (
      folderId !== undefined &&
      !this.folders.some((folder) => folder.folderId === folderId)
    ) {
      throw new Error(`Folder not found: ${folderId}`);
    }
  }

  /** Keep existing legacy folder membership arrays in sync with tag assignments. */
  private updateFolderTagMembership(
    tagId: string,
    folderId: string | undefined
  ): void {
    const container = this.data.containerVersion.container;
    if (!container.folder) return;
    container.folder = container.folder.map((folder) => {
      if (!folder.tagId) return folder;
      const belongs = folder.folderId === folderId;
      const previous = folder.tagId;
      const others = previous.filter((id) => id !== tagId);
      const count = previous.length - others.length;
      if (count === (belongs ? 1 : 0)) return folder;
      return { ...folder, tagId: belongs ? [...others, tagId] : others };
    });
  }

  /** Snapshot current state for undo */
  private snapshot(): void {
    if (!this._data) return;
    this._undoStack.push(JSON.parse(JSON.stringify(this._data)));
    if (this._undoStack.length > this.MAX_UNDO) {
      this._undoStack.shift();
    }
    // Clear redo stack on new mutation
    this._redoStack = [];
  }

  /** Undo the last mutation */
  undo(): boolean {
    if (this._undoStack.length === 0 || !this._data) return false;
    this._redoStack.push(JSON.parse(JSON.stringify(this._data)));
    const prev = this._undoStack.pop();
    if (!prev) return false;
    this._data = prev;
    return true;
  }

  /** Redo the last undone mutation */
  redo(): boolean {
    if (this._redoStack.length === 0 || !this._data) return false;
    this._undoStack.push(JSON.parse(JSON.stringify(this._data)));
    const next = this._redoStack.pop();
    if (!next) return false;
    this._data = next;
    return true;
  }
}
