import { randomUUID } from "node:crypto";
import { mkdir, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { MemoryAbout, MemoryAdapter, MemoryCopyPreview, MemoryLayer, MemorySystemKind } from "../types.js";
import { AGENT_FOREST, AgentForestAdapter, isAgentForest, superseded, type AgentForestOptions } from "./agentForest.js";
import { folders, MARKDOWN, MemoryForestAdapter, meta, type MemoryAudit } from "./memoryForest.js";
import { LlmWikiAdapter } from "./llmWiki.js";
import type { RetrievalOptions } from "./retrieval.js";
import { openStore, PluginAdapter, readManifest, type MemoryStore, type PluginClaims } from "./plugin.js";
import { isSafeMode } from "../recovery/recovery.js";
import { IncognitoError } from "../incognito/session.js";
import { mem0Connection, placeOfSource } from "../pluginSource.js";
import { readMem0Server } from "./mem0.js";
import { told } from "../texts.js";

function builtIn(kind: MemorySystemKind, rootDir: string, onAudit: MemoryAudit | undefined, workspaceDir: string): MemoryAdapter {
  switch (kind) {
    case "memory-forest": return new MemoryForestAdapter(rootDir, onAudit, workspaceDir);
    case "llm-wiki": return new LlmWikiAdapter(rootDir, onAudit, workspaceDir);
    default: throw new Error("Unknown memory system");
  }
}

const unreachable = (dir: string) =>
  told(Error, "The connected memory folder cannot be reached: {folder}. Make it available again or connect another one.", { folder: placeOfSource(dir) });

/**
 * Stands in for a connected folder that cannot be reached. Reading falls back to the folder in the workspace. Everything
 * that writes or copies is refused, because it would end up in the wrong place or pass the wrong notes on.
 */
function whileAway(adapter: MemoryAdapter, dir: string): MemoryAdapter {
  const refuse = async (): Promise<never> => { throw unreachable(dir); };
  const changed: Partial<MemoryAdapter> = {
    proposeWrite: refuse, proposeAll: refuse, commitWrite: refuse, rejectWrite: refuse, rollback: refuse, exportEntries: refuse, importEntries: refuse, previewImport: refuse,
    upsertImportedCapture: refuse, versions: undefined, forgetOld: refuse,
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

const OWN: Record<"llm-wiki" | "memory-forest", string[]> = { "llm-wiki": ["index.md", "entities", "topics"], "memory-forest": Object.values(folders) };

export interface MemoryFolderLook {
  is: "agent-forest" | "memory-forest" | "llm-wiki" | "empty" | "other";
  /** As which memory it can be connected. Missing for a folder with other things in it. */
  kind?: "memory-forest" | "llm-wiki";
  /** Markdown files in it, as far as the look went. */
  pages: number;
  more: boolean;
  /** What connecting it would add to the folder. */
  adds: string[];
  about?: MemoryAbout;
}

async function kindOfFolder(rootDir: string): Promise<{ is: MemoryFolderLook["is"]; names: string[] }> {
  const names = await readdir(rootDir);
  if (await isAgentForest(rootDir)) return { is: "agent-forest", names };
  if (!names.some((name) => name !== ".DS_Store")) return { is: "empty", names };
  return { is: (["memory-forest", "llm-wiki"] as const).find((kind) => names.some((name) => OWN[kind].includes(name))) ?? "other", names };
}

const MOST_PAGES = 5_000;

/** What a folder is before it is connected. Reads names only, follows no link, and changes nothing. */
export async function lookAtMemoryFolder(rootDir: string): Promise<MemoryFolderLook> {
  const { is, names } = await kindOfFolder(rootDir), waiting = [rootDir];
  let pages = 0;
  while (waiting.length && pages < MOST_PAGES) {
    const folder = waiting.pop()!;
    // One that cannot be opened is no reason to say nothing of the others.
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      if (entry.name.startsWith(".")) continue;
      if (entry.isDirectory()) waiting.push(join(folder, entry.name));
      else if (entry.isFile() && entry.name.endsWith(".md")) pages++;
    }
  }
  const kind = is === "other" ? undefined : is === "llm-wiki" ? is : "memory-forest";
  const own = is === "agent-forest" || !kind ? [] : [...(kind === "llm-wiki" ? [...OWN[kind], "log.md"] : OWN[kind]), meta].filter((name) => !names.includes(name));
  return { is, ...(kind && { kind }), pages, more: waiting.length > 0, adds: own, ...(is === "agent-forest" ? { about: AGENT_FOREST } : kind && { about: MARKDOWN }) };
}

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
  /** While Solum is incognito, only what the user writes gets in. Asked right before each proposal. */
  incognito?: () => boolean;

  constructor(
    private readonly workspaceDir: string,
    activeKind: MemorySystemKind = "memory-forest",
    private readonly onAudit?: MemoryAudit,
    /** A workspace only exposes one adapter. Explicit copies have a separate, short-lived hub. */
    private readonly single = false,
  ) {
    this.selected = activeKind;
    if (single) {
      if (!isPluginKind(activeKind)) this.registerAdapter(this.builtIn(activeKind));
      return;
    }
    this.registerAdapter(this.builtIn("memory-forest"));
    this.registerAdapter(this.builtIn("llm-wiki"));
  }

  private builtIn(kind: MemorySystemKind) {
    return builtIn(kind, join(this.workspaceDir, kind), this.onAudit, this.workspaceDir);
  }

  registerAdapter(adapter: MemoryAdapter) {
    const kind = adapter.kind;
    if (this.single) {
      this.selected = kind;
      this.adapters.clear();
      this.instances.clear();
      this.away.clear();
      this.gated.clear();
      for (const id of this.plugins.keys()) if (id !== kind) this.plugins.delete(id);
    }
    // A plugin stays behind a gate that is checked at every call, so an adapter that a caller took before safe mode
    // was turned on still cannot run the plugin's code.
    this.adapters.set(kind, this.single || isPluginKind(kind) ? this.gatedAdapter(kind, adapter) : adapter);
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
      gated = whileAway(this.pluginAdapter(kind, pluginId(kind), nothing, dir), dir);
      this.gated.set(kind, gated);
    }
    return gated;
  }

  /** Held methods expire with their connection. In safe mode a plugin can only reach the stand-in. */
  private gatedAdapter(kind: MemorySystemKind, adapter: MemoryAdapter): MemoryAdapter {
    const live = () => (isPluginKind(kind) && isSafeMode(this.workspaceDir) ? this.safeModeAdapter(kind) : adapter);
    const registered = new Proxy(adapter, {
      get: (_target, key) => {
        const origin = live(), current: unknown = Reflect.get(origin, key);
        if (typeof current !== "function") return current;
        // A method taken before safe mode was turned on (`const read = held.read`) gets this wrapper, not a method
        // already bound to the plugin: the target (plugin or stand-in) is chosen when it is called.
        return (...args: unknown[]) => {
          // A reference held across a disconnect must not keep using the old server and credential.
          if (this.adapters.get(kind) !== registered) throw new Error("The memory connection changed. Try again.");
          const chosen = live();
          const value: unknown = chosen === origin ? current : Reflect.get(chosen, key);
          if (typeof value !== "function") throw new TypeError(`${String(key)} is not a function`);
          return value.apply(chosen, args);
        };
      },
    });
    return registered;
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
    // A plugin's adapter (see gatedAdapter) checks safe mode at every call; its registration and the selection stay,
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

  /** Rotate the identity after a change to the permissions on the current folder. */
  renewInstance() {
    this.instances.set(this.activeKind, randomUUID());
    this.count++;
  }

  /** The connected folder of a system, while it cannot be reached. */
  unavailableDir(kind: MemorySystemKind = this.activeKind) { return this.away.get(kind); }

  /** For work that would make no sense on the folder in the workspace. */
  requireReachable() {
    const dir = this.unavailableDir();
    if (dir) throw unreachable(dir);
  }

  /** For a connected folder that cannot be reached, until useFolder succeeds. */
  async markUnavailable(kind: MemorySystemKind, dirPath: string) {
    if (this.single) {
      // An unavailable external folder must never reveal the other memory in the workspace.
      const refuse = async (): Promise<never> => { throw unreachable(dirPath); };
      this.registerAdapter({
        kind, rootDir: dirPath, init: async () => {},
        status: async () => ({ kind, rootDir: dirPath, unavailableDir: dirPath, fileCount: 0, pendingProposals: 0, currentRevision: "" }),
        listProposals: async () => [], search: async () => [], timeline: async () => [],
        read: refuse, proposeWrite: refuse, proposeAll: refuse, commitWrite: refuse, rejectWrite: refuse,
        rollback: refuse, exportEntries: refuse, importEntries: refuse,
      });
      this.away.set(kind, dirPath);
      return;
    }
    const adapter = isPluginKind(kind) ? this.pluginAdapter(kind, pluginId(kind), nothing, dirPath) : this.builtIn(kind);
    await adapter.init();
    this.registerAdapter(whileAway(adapter, dirPath));
    this.away.set(kind, dirPath);
  }

  private pluginAdapter(kind: MemorySystemKind, name: string, store: MemoryStore, source: string, claims?: PluginClaims) {
    return new PluginAdapter(kind, name, this.pluginState(kind, source), store, this.onAudit, this.workspaceDir, claims);
  }

  private pluginState(kind: MemorySystemKind, source: string) {
    // A proposal for one server must never be approved against another after reconnection.
    const root = join(this.workspaceDir, "memory-plugins", pluginId(kind)), id = mem0Connection(source);
    return id ? join(root, "connections", id) : root;
  }

  /** Where a plugin was loaded from, as its folder or as the name of one that comes with Solum. */
  pluginDir(kind: MemorySystemKind) { return this.plugins.get(kind); }

  /** Plugins whose code ran in this process (they may have timers of their own that gating cannot stop), removed or not. */
  pluginsLoaded(): MemorySystemKind[] { return [...this.loaded]; }

  /** Runs the plugin only after checking its identity. A failed replacement leaves the previous adapter in place. */
  async usePlugin(pluginDir: string, beforeRegister?: (kind: MemorySystemKind) => void, expected?: MemorySystemKind): Promise<MemorySystemKind> {
    // Safe mode: no plugin's code runs. Its pages and settings stay as they are; leaving safe mode loads it again.
    if (isSafeMode(this.workspaceDir)) throw new Error("Safe mode is on, so memory plugins do not start.");
    const { id, name, main, mainPath, folder, keeps, outside } = await readManifest(pluginDir);
    // Checked again after the awaited read: safe mode can be turned on while the manifest is being read.
    if (isSafeMode(this.workspaceDir)) throw new Error("Safe mode is on, so memory plugins do not start.");
    const kind = `custom:${id}` as const;
    if (expected && expected !== kind) throw new Error("The memory plugin id changed.");
    const connection = mem0Connection(pluginDir);
    if (connection && (id !== "mem0" || main !== "index.mjs")) throw new Error("Unexpected Mem0 plugin.");
    const server = connection ? await readMem0Server(this.workspaceDir, connection) : undefined;
    const dataDir = join(this.pluginState(kind, pluginDir), "data");
    await mkdir(dataDir, { recursive: true });
    if (isSafeMode(this.workspaceDir)) throw new Error("Safe mode is on, so memory plugins do not start.");
    // Recorded before the loader runs: importing and calling the plugin's main file can run its code (and start its
    // own timers) even when the load then fails, and those timers stay until a restart.
    this.loaded.add(kind);
    const store = await openStore(mainPath, dataDir, folder, server);
    if (isSafeMode(this.workspaceDir)) throw new Error("Safe mode is on, so memory plugins do not start.");
    const adapter = this.pluginAdapter(kind, name, store, pluginDir, { keeps, outside });
    await adapter.init();
    if (isSafeMode(this.workspaceDir)) throw new Error("Safe mode is on, so memory plugins do not start.");
    if (this.single && beforeRegister) {
      const status = await adapter.status();
      if (status.problem !== undefined) throw new Error(status.problem);
      if (isSafeMode(this.workspaceDir)) throw new Error("Safe mode is on, so memory plugins do not start.");
    }
    beforeRegister?.(kind);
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

  async activateFolder(kind: MemorySystemKind, dir: string | undefined, options: AgentForestOptions, beforeRegister: () => void) {
    const adapter = dir ? await this.openExisting(kind, resolve(dir), options) : this.builtIn(kind);
    await adapter.init();
    const status = await adapter.status();
    if (status.problem !== undefined) throw new Error(status.problem);
    beforeRegister();
    this.registerAdapter(adapter);
    return status;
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
    const { is, names } = await kindOfFolder(rootDir);
    if (is === "agent-forest") {
      if (kind !== "memory-forest") throw told(Error, "This folder is an Agent Memory Forest. Connect it as Memory Forest.");
      return new AgentForestAdapter(rootDir, options);
    }
    // Initializing adds folders and pages, which must not happen in an unrelated folder.
    if (is !== "empty" && !names.some((name) => OWN[kind as keyof typeof OWN]?.includes(name))) {
      throw told(Error, "This folder holds other files and no {kind} pages: {folder}", { kind, folder: rootDir });
    }
    return builtIn(kind, rootDir, this.onAudit, this.workspaceDir);
  }

  /** What `migrate` would do now. Writes nothing. */
  async previewMigration(fromKind: MemorySystemKind, toKind: MemorySystemKind): Promise<MemoryCopyPreview> {
    if (fromKind === toKind) throw told(Error, "Choose a different destination memory system");
    const destination = this.getAdapter(toKind), entries = await this.getAdapter(fromKind).exportEntries();
    if (!destination.previewImport || (await destination.status()).readOnly) throw told(Error, "This memory is read-only in Solum.");
    return { pages: entries.length, ...(await destination.previewImport(entries)) };
  }

  /** With the `digest` of a preview, it copies what that has shown, or nothing. */
  async migrate(fromKind: MemorySystemKind, toKind: MemorySystemKind, actor: string, digest?: string) {
    if (fromKind === toKind) throw told(Error, "Choose a different destination memory system");
    const source = this.getAdapter(fromKind);
    const destination = this.getAdapter(toKind);
    if (digest !== undefined && (await this.previewMigration(fromKind, toKind)).digest !== digest) throw told(Error, "Stale preview: pages in one of the two memories have changed since. Nothing was copied. Look at it again.");
    const { imported } = await destination.importEntries(await source.exportEntries(), actor);
    return { migrated: imported, from: fromKind, to: toKind };
  }

  status() { return this.active.status(); }
  /**
   * Searches the way the user chose. With `local`, without the model that compares by meaning, for what must not reach any service.
   * With `words`, also without the pages that are only linked from one with the words.
   */
  search(query: string, { local, words, ...options }: { limit?: number; layer?: MemoryLayer; only?: (path: string) => boolean; local?: boolean; words?: boolean } = {}) {
    const { limit, ...retrieval } = this.retrieval?.(this.activeKind) ?? {};
    // The vectors are those of all pages, and a search with some of them would throw the others away.
    if ((options.only || local) && "similar" in retrieval) delete retrieval.similar;
    return this.active.search(query, {
      ...options, limit: options.limit ?? limit, ...("mode" in retrieval && !words && { retrieval: retrieval as RetrievalOptions }),
    });
  }
  read(...args: Parameters<MemoryAdapter["read"]>) { return this.active.read(...args); }
  timeline(...args: Parameters<MemoryAdapter["timeline"]>) { return this.active.timeline(...args); }
  async proposeWrite(...args: Parameters<MemoryAdapter["proposeWrite"]>) {
    if (args[0].provenance !== "user_direct" && this.incognito?.()) throw told(IncognitoError, "Solum is incognito, so this waits until you leave that. Nothing was saved.");
    return this.active.proposeWrite(...args);
  }
  commitWrite(...args: Parameters<MemoryAdapter["commitWrite"]>) { return this.active.commitWrite(...args); }
  rejectWrite(...args: Parameters<MemoryAdapter["rejectWrite"]>) { return this.active.rejectWrite(...args); }
  rollback(...args: Parameters<MemoryAdapter["rollback"]>) { return this.active.rollback(...args); }
  listProposals() { return this.active.listProposals(); }
  exportEntries() { return this.active.exportEntries(); }
  importEntries(...args: Parameters<MemoryAdapter["importEntries"]>) { return this.active.importEntries(...args); }
}
