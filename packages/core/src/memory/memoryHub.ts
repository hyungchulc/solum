import { join } from "node:path";
import type { CustomMemoryBackendManifest, MemoryBackendPlugin, MemoryBackendSummary, MemoryAdapter, MemorySystemKind, MemoryLayer, MemorySearchHit, RetrievalConfig } from "../types.js";
import { searchEntriesWithRetrieval } from "./retrievalPipeline.js";
import { MemoryForestAdapter } from "./memoryForest.js";
import { BUILT_IN_MEMORY_IDS, MarkdownFolderMemoryPlugin, validateMemoryPluginManifest } from "./memoryPluginSdk.js";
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

  registerAdapter(adapter: MemoryBackendPlugin) {
    if (adapter.schema.id !== adapter.kind) throw new Error("Backend schema id must match kind");
    if (this.adapters.has(adapter.kind)) throw new Error("Memory backend is already registered: " + adapter.kind);
    this.adapters.set(adapter.kind, adapter);
  }

  async listBackends(): Promise<MemoryBackendSummary[]> {
    return Promise.all([...this.adapters.values()].map(async adapter => {
      const health = await adapter.health();
      const status = { kind: adapter.kind, rootDir: health.rootDir,
        fileCount: health.fileCount, pendingProposals: health.pendingProposals, currentRevision: health.currentRevision };
      return { id: adapter.kind, schema: adapter.schema, status, health };
    }));
  }

  async registerCustomBackend(raw: CustomMemoryBackendManifest): Promise<MemoryBackendSummary> {
    const manifest = validateMemoryPluginManifest(raw);
    if (this.adapters.has(manifest.id)) throw new Error("Memory backend is already registered: " + manifest.id);
    const adapter = new MarkdownFolderMemoryPlugin(manifest);
    await adapter.init();
    const summary = { id: adapter.kind, schema: adapter.schema, status: await adapter.status(), health: await adapter.health() };
    this.registerAdapter(adapter);
    return summary;
  }

  unregisterCustomBackend(id: string): void {
    if ((BUILT_IN_MEMORY_IDS as readonly string[]).includes(id)) throw new Error("Cannot unregister a built-in memory backend");
    this.getAdapter(id);
    this.adapters.delete(id);
    if (this.selected === id) this.selected = "memory-forest";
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
    return adapter.status().then(status => {
      this.selected = kind;
      return status;
    });
  }

  async connectExisting(kind: MemorySystemKind, dirPath: string) {
    const previous = this.getAdapter(kind);
    const adapter = previous instanceof MarkdownFolderMemoryPlugin
      ? new MarkdownFolderMemoryPlugin({ ...previous.manifest, rootDir: dirPath })
      : (BUILT_IN_MEMORY_IDS as readonly string[]).includes(kind) ? builtIn(kind, dirPath)
      : await previous.connectExisting?.(dirPath);
    if (!adapter) throw new Error("This backend does not support connecting a local folder");
    if (adapter.kind !== kind || adapter.schema.id !== kind) throw new Error("Connected backend must retain its id");
    await adapter.init();
    this.adapters.set(kind, adapter);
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
  async searchWithRetrieval(query: string, config: RetrievalConfig, options?: { layer?: MemoryLayer }): Promise<MemorySearchHit[]> {
    const adapter = this.active;
    return searchEntriesWithRetrieval(await adapter.listPages(), query, adapter.kind, config, options);
  }
  read(...args: Parameters<MemoryAdapter["read"]>) { return this.active.read(...args); }
  timeline(...args: Parameters<MemoryAdapter["timeline"]>) { return this.active.timeline(...args); }
  proposeWrite(...args: Parameters<MemoryAdapter["proposeWrite"]>) { return this.active.proposeWrite(...args); }
  commitWrite(...args: Parameters<MemoryAdapter["commitWrite"]>) { return this.active.commitWrite(...args); }
  rollback(...args: Parameters<MemoryAdapter["rollback"]>) { return this.active.rollback(...args); }
  listProposals() { return this.active.listProposals(); }
  exportEntries() { return this.active.exportEntries(); }
  importEntries(...args: Parameters<MemoryAdapter["importEntries"]>) { return this.active.importEntries(...args); }
}
