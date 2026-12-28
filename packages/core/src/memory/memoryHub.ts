import { join } from "node:path";
import type { MemoryAdapter, MemorySystemKind } from "../types.js";
import { MemoryForestAdapter } from "./memoryForest.js";
import { LlmWikiAdapter } from "./llmWiki.js";

function builtIn(kind: MemorySystemKind, rootDir: string): MemoryAdapter {
  switch (kind) {
    case "memory-forest": return new MemoryForestAdapter(rootDir);
    case "llm-wiki": return new LlmWikiAdapter(rootDir);
    default: throw new Error("Unknown memory system");
  }
}

export class MemoryHub {
  private readonly adapters = new Map<MemorySystemKind, MemoryAdapter>();
  private selected: MemorySystemKind;

  constructor(workspaceDir: string, activeKind: MemorySystemKind = "memory-forest") {
    this.selected = activeKind;
    this.registerAdapter(builtIn("memory-forest", join(workspaceDir, "memory-forest")));
    this.registerAdapter(builtIn("llm-wiki", join(workspaceDir, "llm-wiki")));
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

  setActiveSystem(kind: MemorySystemKind) {
    return this.switchSystem(kind);
  }

  switchSystem(kind: MemorySystemKind) {
    const adapter = this.getAdapter(kind);
    this.selected = kind;
    return adapter.status();
  }

  async connectExisting(kind: MemorySystemKind, dirPath: string) {
    const adapter = builtIn(kind, dirPath);
    await adapter.init();
    this.registerAdapter(adapter);
    return this.switchSystem(kind);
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
  rollback(...args: Parameters<MemoryAdapter["rollback"]>) { return this.active.rollback(...args); }
  listProposals() { return this.active.listProposals(); }
  exportEntries() { return this.active.exportEntries(); }
  importEntries(...args: Parameters<MemoryAdapter["importEntries"]>) { return this.active.importEntries(...args); }
}
