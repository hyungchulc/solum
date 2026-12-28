import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { MemoryAdapter, MemorySystemKind } from "../types.js";
import { AgentForestAdapter, isAgentForest, type AgentForestOptions } from "./agentForest.js";
import { folders, MemoryForestAdapter, type MemoryAudit } from "./memoryForest.js";
import { LlmWikiAdapter } from "./llmWiki.js";

function builtIn(kind: MemorySystemKind, rootDir: string, onAudit?: MemoryAudit): MemoryAdapter {
  switch (kind) {
    case "memory-forest": return new MemoryForestAdapter(rootDir, onAudit);
    case "llm-wiki": return new LlmWikiAdapter(rootDir, onAudit);
    default: throw new Error("Unknown memory system");
  }
}

export class MemoryHub {
  private readonly adapters = new Map<MemorySystemKind, MemoryAdapter>();
  private selected: MemorySystemKind;

  constructor(
    private readonly workspaceDir: string,
    activeKind: MemorySystemKind = "memory-forest",
    private readonly onAudit?: MemoryAudit,
  ) {
    this.selected = activeKind;
    this.registerAdapter(this.builtIn("memory-forest"));
    this.registerAdapter(this.builtIn("llm-wiki"));
  }

  private builtIn(kind: MemorySystemKind) {
    return builtIn(kind, join(this.workspaceDir, kind), this.onAudit);
  }

  registerAdapter(adapter: MemoryAdapter) {
    this.adapters.set(adapter.kind, adapter);
  }

  async init() {
    await Promise.all([...this.adapters.values()].map(adapter => adapter.init()));
  }

  get activeKind() { return this.selected; }
  get active() { return this.getAdapter(this.activeKind); }
  get rootDir() { return this.active.rootDir; }

  getAdapter(kind: MemorySystemKind) {
    const adapter = this.adapters.get(kind);
    if (!adapter) throw new Error("Unknown memory system: " + kind);
    return adapter;
  }

  switchSystem(kind: MemorySystemKind) {
    const adapter = this.getAdapter(kind);
    this.selected = kind;
    return adapter.status();
  }

  /** Goes back from a connected folder to the one in the workspace. */
  async useBuiltIn(kind: MemorySystemKind) {
    const adapter = this.builtIn(kind);
    await adapter.init();
    this.registerAdapter(adapter);
  }

  /** Uses a folder for one system without switching to it. Rejects before writing anything when the folder does not hold that system. */
  async useFolder(kind: MemorySystemKind, dirPath: string, options: AgentForestOptions = {}) {
    const adapter = await this.openExisting(kind, resolve(dirPath), options);
    await adapter.init();
    this.registerAdapter(adapter);
  }

  async connectExisting(kind: MemorySystemKind, dirPath: string, options: AgentForestOptions = {}) {
    await this.useFolder(kind, dirPath, options);
    return this.switchSystem(kind);
  }

  private async openExisting(kind: MemorySystemKind, rootDir: string, options: AgentForestOptions) {
    const names = await readdir(rootDir);
    if (await isAgentForest(rootDir)) {
      if (kind !== "memory-forest") throw new Error("This folder is an Agent Memory Forest. Connect it as Memory Forest.");
      return new AgentForestAdapter(rootDir, options);
    }
    const expected: string[] = kind === "llm-wiki" ? ["index.md", "entities", "topics"] : Object.values(folders);
    // Initializing adds folders and pages, which must not happen in an unrelated folder.
    if (names.some((name) => name !== ".DS_Store") && !names.some((name) => expected.includes(name))) {
      throw new Error("This folder holds other files and no " + kind + " pages: " + rootDir);
    }
    return builtIn(kind, rootDir, this.onAudit);
  }

  async migrate(fromKind: MemorySystemKind, toKind: MemorySystemKind, actor: string) {
    if (fromKind === toKind) throw new Error("Choose a different destination memory system");
    const source = this.getAdapter(fromKind);
    const destination = this.getAdapter(toKind);
    const { imported } = await destination.importEntries(await source.exportEntries(), actor);
    return { migrated: imported, from: fromKind, to: toKind };
  }

  status() { return this.active.status(); }
  search(...args: Parameters<MemoryAdapter["search"]>) { return this.active.search(...args); }
  read(...args: Parameters<MemoryAdapter["read"]>) { return this.active.read(...args); }
  timeline(...args: Parameters<MemoryAdapter["timeline"]>) { return this.active.timeline(...args); }
  proposeWrite(...args: Parameters<MemoryAdapter["proposeWrite"]>) { return this.active.proposeWrite(...args); }
  commitWrite(...args: Parameters<MemoryAdapter["commitWrite"]>) { return this.active.commitWrite(...args); }
  rejectWrite(...args: Parameters<MemoryAdapter["rejectWrite"]>) { return this.active.rejectWrite(...args); }
  rollback(...args: Parameters<MemoryAdapter["rollback"]>) { return this.active.rollback(...args); }
  listProposals() { return this.active.listProposals(); }
  exportEntries() { return this.active.exportEntries(); }
  importEntries(...args: Parameters<MemoryAdapter["importEntries"]>) { return this.active.importEntries(...args); }
}
