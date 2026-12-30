import { randomUUID } from "node:crypto";
import { mkdir, readdir, realpath } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type { MemoryInUse } from "../profiles/profileInUse.js";
import type { MemoryAdapter, MemoryLayer, MemorySearchHit, MemorySystemKind } from "../types.js";
import { AgentForestAdapter, isAgentForest, superseded, type AgentForestOptions } from "./agentForest.js";
import { folders, MemoryForestAdapter, type MemoryAudit } from "./memoryForest.js";
import { LlmWikiAdapter } from "./llmWiki.js";
import type { RetrievalOptions } from "./retrieval.js";
import { openStore, PluginAdapter, readManifest, type MemoryStore } from "./plugin.js";
import { isSafeMode } from "../recovery/recovery.js";
import { told } from "../texts.js";

function builtIn(kind: MemorySystemKind, rootDir: string, onAudit: MemoryAudit | undefined, workspaceDir: string): MemoryAdapter {
  switch (kind) {
    case "memory-forest": return new MemoryForestAdapter(rootDir, onAudit, workspaceDir);
    case "llm-wiki": return new LlmWikiAdapter(rootDir, onAudit, workspaceDir);
    default: throw new Error("Unknown memory system");
  }
}

const unreachable = (dir: string) =>
  told(Error, "The connected memory folder cannot be reached: {folder}. Make it available again or connect another one.", { folder: dir });

/**
 * Stands in for a connected folder that cannot be reached. Reading falls back to the folder in the workspace. Everything
 * that writes or copies is refused, because it would end up in the wrong place or pass the wrong notes on.
 */
function whileAway(adapter: MemoryAdapter, dir: string): MemoryAdapter {
  const refuse = async (): Promise<never> => { throw unreachable(dir); };
  const changed: Partial<MemoryAdapter> = {
    proposeWrite: refuse, proposeAll: refuse, commitWrite: refuse, rejectWrite: refuse, rollback: refuse, exportEntries: refuse, importEntries: refuse,
    upsertImportedCapture: refuse,
    status: async () => ({ ...(await adapter.status()), unavailableDir: dir }),
  };
  return new Proxy(adapter, {
    get(target, key) {
      if (Object.hasOwn(changed, key)) return changed[key as keyof MemoryAdapter];
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** How many pages are looked through for those in one folder. */
const FOLDER_HITS = 100;

export const isPluginKind = (kind: MemorySystemKind) => kind.startsWith("custom:");
const pluginId = (kind: MemorySystemKind) => kind.slice("custom:".length);

/** For a plugin that cannot be loaded. */
const nothing: MemoryStore = { list: async () => [], read: async () => null, write: async () => {}, remove: async () => {} };

export class MemoryHub {
  private readonly adapters = new Map<MemorySystemKind, MemoryAdapter>();
  private readonly away = new Map<MemorySystemKind, string>();
  private readonly plugins = new Map<MemorySystemKind, string>();
  private readonly instances = new Map<MemorySystemKind, string>();
  /** Stands in for a loaded plugin while safe mode is on, so none of its code runs. The real adapter stays registered. */
  private readonly gated = new Map<MemorySystemKind, MemoryAdapter>();
  /** Plugins whose code ran in this process, kept for the life of the process: removing one does not stop its timers. */
  private readonly loaded = new Set<MemorySystemKind>();
  private selected: MemorySystemKind;
  private count = 0;
  /** How to search one system. Asked before each search. Without it, a search goes by words alone. */
  retrieval?: (kind: MemorySystemKind) => RetrievalOptions & { limit: number };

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
    return builtIn(kind, join(this.workspaceDir, kind), this.onAudit, this.workspaceDir);
  }

  registerAdapter(adapter: MemoryAdapter) {
    const kind = adapter.kind;
    // A plugin stays behind a gate that is checked at every call, so an adapter that a caller took before safe mode
    // was turned on still cannot run the plugin's code.
    this.adapters.set(kind, isPluginKind(kind) ? this.gatedPlugin(kind, adapter) : adapter);
    this.instances.set(kind, randomUUID());
    this.away.delete(kind);
    this.gated.delete(kind);
    this.count++;
  }

  /** The stand-in for a plugin while safe mode is on: an empty store that reports the plugin's folder as unavailable. */
  private safeModeAdapter(kind: MemorySystemKind) {
    let gated = this.gated.get(kind);
    if (!gated) {
      const dir = this.plugins.get(kind) ?? this.away.get(kind) ?? kind;
      gated = whileAway(this.pluginAdapter(kind, pluginId(kind), nothing), dir);
      this.gated.set(kind, gated);
    }
    return gated;
  }

  /** A plugin's adapter whose every call goes to the stand-in while safe mode is on, and to the plugin otherwise. */
  private gatedPlugin(kind: MemorySystemKind, adapter: MemoryAdapter): MemoryAdapter {
    const live = () => (isSafeMode(this.workspaceDir) ? this.safeModeAdapter(kind) : adapter);
    return new Proxy(adapter, {
      get: (target, key) => {
        const current: unknown = Reflect.get(live(), key);
        if (typeof current !== "function") return current;
        // A method taken before safe mode was turned on (`const read = held.read`) gets this wrapper, not a method
        // already bound to the plugin: the target (plugin or stand-in) is chosen when it is called.
        return (...args: unknown[]) => {
          const chosen = live();
          const value: unknown = Reflect.get(chosen, key);
          if (typeof value !== "function") throw new TypeError(`${String(key)} is not a function`);
          return value.apply(chosen, args);
        };
      },
    });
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
    // A plugin's adapter (see gatedPlugin) checks safe mode at every call; its registration and the selection stay,
    // so leaving safe mode brings the same plugin back without loading it again.
    return adapter;
  }

  /** Stands for one connection of a memory. After any new one it is another, also for the same folder. */
  instance(kind: MemorySystemKind = this.activeKind) { return this.instances.get(kind)!; }

  /** Goes up with every connection, switch and removal, so that equal numbers mean nothing has changed in between. */
  get changes() { return this.count; }

  /** The built-in systems, then the plugins. */
  get kinds() { return [...this.adapters.keys()]; }

  switchSystem(kind: MemorySystemKind) {
    const adapter = this.getAdapter(kind);
    this.selected = kind;
    this.count++;
    return adapter.status();
  }

  /** The connected folder of a system, while it cannot be reached. */
  unavailableDir(kind: MemorySystemKind = this.activeKind) { return this.away.get(kind); }

  /** For work that would make no sense on the folder in the workspace. */
  requireReachable(kind: MemorySystemKind = this.activeKind) {
    const dir = this.unavailableDir(kind);
    if (dir) throw unreachable(dir);
  }

  /** For a connected folder that cannot be reached, until useFolder succeeds. */
  async markUnavailable(kind: MemorySystemKind, dirPath: string) {
    const adapter = isPluginKind(kind) ? this.pluginAdapter(kind, pluginId(kind), nothing) : this.builtIn(kind);
    await adapter.init();
    this.registerAdapter(whileAway(adapter, dirPath));
    this.away.set(kind, dirPath);
  }

  private pluginAdapter(kind: MemorySystemKind, name: string, store: MemoryStore) {
    return new PluginAdapter(kind, name, this.pluginState(kind), store, this.onAudit, this.workspaceDir);
  }

  private pluginState(kind: MemorySystemKind) { return join(this.workspaceDir, "memory-plugins", pluginId(kind)); }

  /** The folder that a plugin was loaded from. */
  pluginDir(kind: MemorySystemKind) { return this.plugins.get(kind); }

  /** Plugins whose code ran in this process (they may have timers of their own that gating cannot stop), removed or not. */
  pluginsLoaded(): MemorySystemKind[] { return [...this.loaded]; }

  /** Runs the plugin's code. Loading the same folder again picks up a changed main file. Does not switch to it. */
  async usePlugin(pluginDir: string): Promise<MemorySystemKind> {
    // Safe mode: no plugin's code runs. Its pages and settings stay as they are; leaving safe mode loads it again.
    if (isSafeMode(this.workspaceDir)) throw new Error("Safe mode is on, so memory plugins do not start.");
    const { id, name, mainPath } = await readManifest(pluginDir);
    // Checked again after the awaited read: safe mode can be turned on while the manifest is being read.
    if (isSafeMode(this.workspaceDir)) throw new Error("Safe mode is on, so memory plugins do not start.");
    const kind = `custom:${id}` as const;
    const dataDir = join(this.pluginState(kind), "data");
    await mkdir(dataDir, { recursive: true });
    if (isSafeMode(this.workspaceDir)) throw new Error("Safe mode is on, so memory plugins do not start.");
    // Recorded before the loader runs: importing and calling the plugin's main file can run its code (and start its
    // own timers) even when the load then fails, and those timers stay until a restart.
    this.loaded.add(kind);
    const store = await openStore(mainPath, dataDir);
    if (isSafeMode(this.workspaceDir)) throw new Error("Safe mode is on, so memory plugins do not start.");
    const adapter = this.pluginAdapter(kind, name, store);
    await adapter.init();
    this.plugins.set(kind, pluginDir);
    this.registerAdapter(adapter);
    return kind;
  }

  /** Its pages, proposals and revisions stay on disk. */
  removePlugin(kind: MemorySystemKind) {
    if (!isPluginKind(kind)) throw new Error("Only a memory plugin can be removed");
    if (kind === this.activeKind) throw told(Error, "This memory is in use. Switch to another one first");
    this.adapters.delete(kind);
    this.away.delete(kind);
    this.gated.delete(kind);
    this.plugins.delete(kind);
    this.instances.delete(kind);
    this.count++;
  }

  /**
   * Uses a folder for one system without switching to it. Rejects before writing anything when the folder does not hold that system.
   * Opening one takes time, so `newest` says whether the user still wants this one then.
   */
  async useFolder(kind: MemorySystemKind, dirPath: string, options: AgentForestOptions = {}, newest = () => true) {
    const adapter = await this.openExisting(kind, resolve(dirPath), options);
    await adapter.init();
    if (!newest()) throw superseded();
    this.registerAdapter(adapter);
  }

  async connectExisting(kind: MemorySystemKind, dirPath: string, options: AgentForestOptions = {}, newest?: () => boolean) {
    await this.useFolder(kind, dirPath, options, newest);
    return this.switchSystem(kind);
  }

  /** Goes back to the folder in the workspace. Nothing in the connected one is changed. `newest` is as for `useFolder`. */
  async leaveFolder(kind: MemorySystemKind, newest = () => true) {
    const adapter = this.builtIn(kind);
    await adapter.init();
    if (!newest()) return;
    this.registerAdapter(adapter);
  }

  private async openExisting(kind: MemorySystemKind, rootDir: string, options: AgentForestOptions) {
    const names = await readdir(rootDir);
    if (await isAgentForest(rootDir)) {
      if (kind !== "memory-forest") throw told(Error, "This folder is an Agent Memory Forest. Connect it as Memory Forest.");
      return new AgentForestAdapter(rootDir, options);
    }
    const expected: string[] = kind === "llm-wiki" ? ["index.md", "entities", "topics"] : Object.values(folders);
    // Initializing adds folders and pages, which must not happen in an unrelated folder.
    if (names.some((name) => name !== ".DS_Store") && !names.some((name) => expected.includes(name))) {
      throw told(Error, "This folder holds other files and no {kind} pages: {folder}", { kind, folder: rootDir });
    }
    return builtIn(kind, rootDir, this.onAudit, this.workspaceDir);
  }

  async migrate(fromKind: MemorySystemKind, toKind: MemorySystemKind, actor: string) {
    if (fromKind === toKind) throw told(Error, "Choose a different destination memory system");
    const source = this.getAdapter(fromKind);
    const destination = this.getAdapter(toKind);
    const { imported } = await destination.importEntries(await source.exportEntries(), actor);
    return { migrated: imported, from: fromKind, to: toKind };
  }

  status() { return this.active.status(); }
  /** Searches the way the user chose. */
  search(query: string, options: { limit?: number; layer?: MemoryLayer; only?: (path: string) => boolean } = {}) { return this.searchIn(this.activeKind, query, options); }

  private searchIn(kind: MemorySystemKind, query: string, options: { limit?: number; layer?: MemoryLayer; only?: (path: string) => boolean }, mode?: RetrievalOptions["mode"]) {
    const { limit, ...retrieval } = this.retrieval?.(kind) ?? {};
    // The vectors are those of all pages, and a search with some of them would throw the others away.
    if (options.only && "similar" in retrieval) delete retrieval.similar;
    return this.getAdapter(kind).search(query, {
      ...options, limit: options.limit ?? limit, ...("mode" in retrieval && { retrieval: { ...retrieval, ...(mode && { mode }) } as RetrievalOptions }),
    });
  }

  /**
   * Searches what a project profile lets its chats read, without switching to it. A memory that the profile names has to be there
   * itself: nothing else, such as the folder that stands in for one that is away, may take its place. The same goes for a folder.
   */
  async searchUnder({ kind, folder, mode }: MemoryInUse, query: string, limit: number): Promise<MemorySearchHit[]> {
    const chosen = kind ?? this.activeKind;
    if (!this.kinds.includes(chosen)) throw told(Error, "The memory {memory} of this profile is not connected here.", { memory: chosen.replace("custom:", "") });
    if (kind || folder) this.requireReachable(chosen);
    if (!folder) return this.searchIn(chosen, query, { limit }, mode);
    const within = await this.folderIn(chosen, folder), hits = await this.searchIn(chosen, query, { limit: FOLDER_HITS }, mode);
    return hits.filter(({ path }) => !within || path.startsWith(`${within}/`)).slice(0, limit);
  }

  /** The memory that a profile's chats read (the active one when it names none) and the folder of it, if any. */
  async scopeFor({ kind, folder }: Pick<MemoryInUse, "kind" | "folder">): Promise<{ kind: MemorySystemKind; within?: string }> {
    const chosen = kind ?? this.activeKind;
    if (!this.kinds.includes(chosen)) throw told(Error, "The memory {memory} of this profile is not connected here.", { memory: chosen.replace("custom:", "") });
    if (kind || folder) this.requireReachable(chosen);
    const within = folder ? await this.folderIn(chosen, folder) : undefined;
    return { kind: chosen, ...(within !== undefined && { within }) };
  }

  /** Searches one memory the way the user chose for it, within a folder of it when given. */
  async searchScoped(kind: MemorySystemKind, query: string, options: { limit?: number; layer?: MemoryLayer; within?: string }, mode?: MemoryInUse["mode"]): Promise<MemorySearchHit[]> {
    const within = options.within, hits = await this.searchIn(kind, query, { limit: within === undefined ? options.limit : FOLDER_HITS, ...(options.layer && { layer: options.layer }) }, mode);
    return within === undefined ? hits : hits.filter(({ path }) => path.startsWith(`${within}/`)).slice(0, options.limit ?? FOLDER_HITS);
  }

  /** Where a folder is in a memory, as the start of the paths of its pages. Throws when it is not a part of it. */
  async folderIn(kind: MemorySystemKind, folder: string): Promise<string> {
    const { rootDir } = this.getAdapter(kind);
    // By what the folders really are, so that a link leads nowhere else.
    const [root, inside] = await Promise.all([realpath(rootDir), realpath(folder)]).catch(() => []);
    const within = root && inside && relative(root, inside).split(sep).join("/");
    if (within === undefined || /^\.\.(\/|$)|^[A-Za-z]:|^\//.test(within)) throw told(Error, "The folder of this profile is not a part of its memory: {folder}", { folder });
    return within;
  }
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
