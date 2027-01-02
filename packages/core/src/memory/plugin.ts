import { createHash } from "node:crypto";
import { access, readFile, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { MemoryAbout, MemoryAdapter, MemoryAdapterStatus, MemoryExportEntry, MemoryLayer, MemorySearchHit, MemorySystemKind } from "../types.js";
import { datesOf } from "./lineDates.js";
import { folders, MarkdownAdapter, meta, titleOf, validatePath, type MemoryAudit } from "./memoryForest.js";
import { memoryPluginParts } from "../includedPlugins.js";
import { ONE_FILE_PLUGIN } from "../pluginSource.js";
import type { Mem0Server } from "./mem0.js";
import { told } from "../texts.js";

/**
 * What a memory plugin provides: a place for pages. Solum does the rest on top of it, such as proposals, approvals,
 * revisions, undo and migration, so a plugin cannot get around the user's approval by accident.
 *
 * Several Solum processes can use the same store at once, such as the app and an agent's connection. So a store must not
 * answer from a copy it keeps in memory.
 *
 * A page is Markdown text under a relative path such as "02-ltm/travel.md": "/" between folders, ".md" at the end.
 */
export interface MemoryStore {
  /** The paths of all pages, in any order. */
  list(): Promise<string[]>;
  /** The exact text that was written, or null when there is no such page. */
  read(path: string): Promise<string | null>;
  /**
   * Creates or replaces a page, also in a folder that does not exist yet. When it returns, the page is stored, and when it
   * fails, it is not. Solum waits for either, however long it takes.
   */
  write(path: string, content: string): Promise<void>;
  /** Does nothing when there is no such page. */
  remove(path: string): Promise<void>;
  /** Best first. Without it, Solum reads the pages and ranks them itself. */
  search?(query: string, options: { limit: number }): Promise<MemoryStoreHit[]>;
  /** When a page last changed, as an ISO date. Without it, migrated pages count as changed now. */
  updatedAt?(path: string): Promise<string>;
}

export interface MemoryStoreHit {
  path: string;
  score: number;
  /** Counted from 1. Without it, the hit points at the first line. */
  line?: number;
  excerpt?: string;
}

/** The default export of a plugin's main file. */
export type CreateMemoryStore = (options: {
  /** An existing folder in the workspace that belongs to this plugin alone. */
  dataDir: string;
  /** The folder that the user has chosen for the pages. Only for a plugin that comes with Solum, which asks for one. */
  folder?: string;
}) => MemoryStore | Promise<MemoryStore>;

/** The content of solum-memory.json in the plugin's folder. */
export interface MemoryPluginManifest {
  /** Lowercase letters, digits and hyphens. */
  id: string;
  name: string;
  /** The JavaScript module to load, relative to the folder. */
  main: string;
  /** How long something stays there, in a few words for the user. Without it, Solum says that it is not known. */
  keeps?: string;
  /** What leaves this computer and where it goes, in a few words for the user, or false for nothing. Without it, Solum says that it is not known. */
  outside?: string | false;
}

/** What a plugin says of itself before any of its code runs. */
export type PluginClaims = Pick<MemoryPluginManifest, "keeps" | "outside">;

export const pluginAbout = ({ keeps, outside }: PluginClaims, search: MemoryAbout["search"] = "unknown"): MemoryAbout => ({
  search, pages: "edit", links: true, copy: true, keeps: keeps ? { says: keeps } : "unknown", outside: outside === undefined ? "unknown" : { says: outside },
});

export const MANIFEST = "solum-memory.json";

/** `source` is an absolute path, or the name of a plugin that comes with Solum. */
export async function readManifest(source: string): Promise<MemoryPluginManifest & { mainPath: string; folder?: string }> {
  const { dir: pluginDir, folder } = memoryPluginParts(source);
  if (!isAbsolute(pluginDir)) throw told(TypeError, "The plugin folder must be an absolute path.");
  const text = await readFile(join(pluginDir, MANIFEST), "utf8").catch(() => {
    throw told(TypeError, "There is no {file} in {folder}.", { file: MANIFEST, folder: pluginDir });
  });
  let manifest: Partial<Record<string, unknown>> | null;
  try {
    manifest = JSON.parse(text) as typeof manifest;
  } catch {
    throw told(TypeError, "{file} is not valid JSON.", { file: MANIFEST });
  }
  const { id, name, main, keeps, outside } = manifest ?? {};
  if (typeof id !== "string" || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)) {
    throw new TypeError(`${MANIFEST}: "id" must be lowercase letters, digits and hyphens.`);
  }
  if (typeof name !== "string" || !name.trim()) throw new TypeError(`${MANIFEST}: "name" is missing.`);
  if (typeof main !== "string" || !main) throw new TypeError(`${MANIFEST}: "main" is missing.`);
  const said = (value: unknown) => typeof value === "string" && !!value.trim() && value.length <= 300;
  if (keeps !== undefined && !said(keeps)) throw new TypeError(`${MANIFEST}: "keeps" must be a text of up to 300 characters.`);
  if (outside !== undefined && outside !== false && !said(outside)) throw new TypeError(`${MANIFEST}: "outside" must be false or a text of up to 300 characters.`);
  const mainPath = resolve(pluginDir, main);
  const inside = relative(resolve(pluginDir), mainPath);
  if (!inside || inside.startsWith("..") || isAbsolute(inside)) throw new TypeError(`${MANIFEST}: "main" must be a file in the plugin's folder.`);
  await access(mainPath).catch(() => { throw new TypeError(`${MANIFEST}: "main" points to a missing file, ${main}.`); });
  const displayName = source === ONE_FILE_PLUGIN ? "SQLite" : name.trim();
  return { id, name: displayName, main, mainPath, ...(folder !== undefined && { folder }), ...(keeps !== undefined && { keeps: (keeps as string).trim() }), ...(outside !== undefined && { outside: outside === false ? false : (outside as string).trim() }) };
}

export interface PluginLook {
  id: string;
  name: string;
  about: MemoryAbout;
  /** Stands for its description and its main file. What that file loads itself is not in it. */
  digest: string;
}

/** What is in the folder of a plugin. Runs none of it. */
export async function lookAtPlugin(source: string): Promise<PluginLook> {
  const { id, name, mainPath, ...claims } = await readManifest(source);
  const [manifest, main] = await Promise.all([join(memoryPluginParts(source).dir, MANIFEST), mainPath].map((path) => readFile(path)));
  return { id, name, about: pluginAbout(claims), digest: createHash("sha256").update(manifest!).update("\0").update(main!).digest("hex") };
}

/** Runs the plugin's code in this process, with everything this process may do. Call it only for a plugin that the user added. */
export async function openStore(mainPath: string, dataDir: string, folder?: string, server?: Mem0Server): Promise<MemoryStore> {
  // Node keeps a loaded module, so a changed file needs an address of its own.
  const { mtimeMs } = await stat(mainPath);
  const module = (await import(`${pathToFileURL(mainPath).href}?changed=${mtimeMs}`)) as { default?: unknown };
  if (typeof module.default !== "function") throw told(TypeError, "The plugin's main file must export a function by default.");
  const options = { dataDir, ...(folder !== undefined && { folder }), ...(server && { server }) };
  const store = await inTime("The plugin", (module.default as CreateMemoryStore)(options)) as MemoryStore | undefined;
  for (const method of ["list", "read", "write", "remove"] as const) {
    if (typeof store?.[method] !== "function") throw new TypeError(`The plugin's store has no ${method}().`);
  }
  // Screens wait for these, so one that never answers must not keep the rest of Solum waiting. A write has no limit: giving up
  // on it would not stop it, and nobody could say whether the page was kept.
  return new Proxy(store!, {
    get(target, name) {
      const value: unknown = Reflect.get(target, name);
      if (typeof value !== "function") return value;
      if (!READS.has(name)) return value.bind(target);
      return async (...args: unknown[]) => inTime(`The plugin's ${String(name)}()`, value.apply(target, args));
    },
  });
}

const READS: ReadonlySet<string | symbol> = new Set(["list", "read", "search", "updatedAt"]);
const TIME_LIMIT_MS = 10_000;

async function inTime<T>(what: string, answer: T | Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([answer, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(told(Error, "{what} gave no answer for {seconds} seconds.", { what, seconds: TIME_LIMIT_MS / 1000 })), TIME_LIMIT_MS);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

const isMeta = (path: string) => path.startsWith(meta + "/");

function isPage(path: unknown): path is string {
  if (typeof path !== "string" || !path.endsWith(".md") || isMeta(path)) return false;
  try {
    validatePath(path);
    return true;
  } catch {
    return false;
  }
}

/** Gives a plugin's store everything else a memory system needs. Its own notes are kept in `stateDir`, not in the store. */
export class PluginAdapter extends MarkdownAdapter {
  protected readonly directories: string[] = [];
  /** What a store keeps of a page that was changed or deleted is its own business, so nothing is promised about it here. */
  override readonly versions = undefined;

  constructor(
    readonly kind: MemorySystemKind,
    private readonly name: string,
    stateDir: string,
    private readonly store: MemoryStore,
    onAudit?: MemoryAudit,
    workspaceDir?: string,
    /** Missing for a plugin that is not loaded. Nothing is known of it then. */
    private readonly claims?: PluginClaims,
  ) {
    super(stateDir, onAudit, workspaceDir);
  }

  protected layerOf(path: string): MemoryLayer | undefined {
    if (!isPage(path)) return undefined;
    return (Object.keys(folders) as (keyof typeof folders)[]).find((layer) => path.startsWith(folders[layer] + "/")) ?? "wiki";
  }

  protected async seed() {}

  protected importPath(entry: MemoryExportEntry) {
    return entry.path;
  }

  protected override async pages() {
    return [...new Set((await this.store.list()).filter(isPage))].sort();
  }

  protected override async load(path: string) {
    if (isMeta(path)) return super.load(path);
    const content = await this.store.read(path);
    if (content !== null && typeof content !== "string") throw new TypeError(`${this.name} returned no text for ${path}.`);
    return content;
  }

  protected override async save(path: string, content: string) {
    await (isMeta(path) ? super.save(path, content) : this.store.write(path, content));
  }

  protected override async remove(path: string) {
    await (isMeta(path) ? super.remove(path) : this.store.remove(path));
  }

  protected override async changedAt(path: string) {
    const date = new Date((await this.store.updatedAt?.(path)) ?? Date.now());
    return Number.isNaN(date.getTime()) ? new Date() : date;
  }

  protected override async knownChange(path: string) { return this.store.updatedAt && this.changedAt(path); }

  protected override async setChangedAt() {}

  /** `updatedAt` of a plugin can be as coarse as a day. */
  protected override async stampOf() { return undefined; }

  private about() { return this.claims && pluginAbout(this.claims, this.store.search ? "own" : "solum"); }

  /** Never rejects, so a plugin that fails does not take the rest of Solum with it. */
  override async status(): Promise<MemoryAdapterStatus> {
    try {
      return { ...(await super.status()), name: this.name, about: this.about() };
    } catch (error) {
      return {
        kind: this.kind, name: this.name, rootDir: this.rootDir, fileCount: 0, pendingProposals: 0, currentRevision: "",
        problem: error instanceof Error ? error.message : String(error), about: this.about(),
      };
    }
  }

  override async search(query: string, options: Parameters<MemoryAdapter["search"]>[1] = {}): Promise<MemorySearchHit[]> {
    const limit = Math.max(0, options.limit ?? 20);
    // The search of a store ranks and cuts over all of its pages.
    if (!this.store.search || !limit || options.only) return super.search(query, options);
    // The store knows nothing of layers, so more is asked for when some of it may be dropped.
    const found = await this.store.search(query, { limit: options.layer ? limit * 5 : limit });
    const hits: MemorySearchHit[] = [];
    for (const { path, score, line = 1, excerpt } of found) {
      const layer = this.layerOf(path);
      if (!layer || (options.layer && layer !== options.layer)) continue;
      const content = await this.load(path);
      if (content === null) continue;
      const said = datesOf(content.split(/\r?\n/), path)[line - 1], date = said ?? await this.changedOn(path);
      hits.push({
        path, title: titleOf(path, content), layer, line, score, system: this.kind,
        excerpt: (excerpt ?? content.split(/\r?\n/)[line - 1] ?? "").trim().slice(0, 280), ...(date && { date, dateOf: said ? "line" as const : "page" as const }),
      });
      if (hits.length === limit) break;
    }
    return hits;
  }
}

/**
 * Tries a store the way Solum uses it and returns what is wrong, in plain sentences. `open` has to return a store on the
 * same data each time, and the data has to be empty at the start.
 */
export async function checkStore(open: () => Promise<MemoryStore>): Promise<string[]> {
  const problems: string[] = [];
  const expect = async (rule: string, test: () => Promise<boolean>) => {
    try {
      if (!(await test())) problems.push(rule);
    } catch (error) {
      problems.push(`${rule} It failed with: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  let store = await open();
  const listed = async () => [...(await store.list())].sort().join("\n");
  const pages = {
    "02-ltm/deep/er/travel.md": "# Travel\n\nAisle seat.\r\nNo trailing newline",
    "메모/여행 계획.md": "# 여행\n\n왜가리 𠮷 \u{1F9ED}\n",
    "empty.md": "",
  };
  await expect("A new store must be empty.", async () => (await listed()) === "");
  await expect("read() must return null for a page that does not exist.", async () => (await store.read("missing.md")) === null);
  await expect("remove() must do nothing for a page that does not exist.", async () => { await store.remove("missing.md"); return true; });
  for (const [path, content] of Object.entries(pages)) {
    await expect(`read() must return exactly what write() stored (${path}).`, async () => {
      await store.write(path, content);
      return (await store.read(path)) === content;
    });
  }
  await expect("list() must return the path of every page as it was written.", async () => (await listed()) === Object.keys(pages).sort().join("\n"));
  await expect("write() must replace a page that exists.", async () => {
    await store.write("empty.md", "Now with a heron");
    return (await store.read("empty.md")) === "Now with a heron" && (await store.list()).length === 3;
  });
  await expect("Writes at the same time must all be kept.", async () => {
    const paths = Array.from({ length: 20 }, (_, i) => `many/${i}.md`);
    await Promise.all(paths.map((path) => store.write(path, path)));
    const read = await Promise.all(paths.map((path) => store.read(path)));
    await Promise.all(paths.map((path) => store.remove(path)));
    return read.every((content, i) => content === paths[i]) && (await store.list()).length === 3;
  });
  if (store.search) {
    await expect("search() must find a page by a word in it, and return its path and a number as its score.", async () => {
      const hits = await store.search!("heron", { limit: 5 });
      return hits[0]?.path === "empty.md" && typeof hits[0].score === "number";
    });
    await expect("search() must return no more hits than the limit.", async () => (await store.search!("a", { limit: 1 })).length <= 1);
  }
  if (store.updatedAt) {
    await expect("updatedAt() must return an ISO date.", async () => !Number.isNaN(Date.parse(await store.updatedAt!("empty.md"))));
  }
  await expect("A store must see what another process has written since it was opened.", async () => {
    const other = await open();
    await store.write("shared.md", "One");
    const seen = await other.read("shared.md");
    await other.write("shared.md", "Two");
    await other.write("second.md", "Two");
    const both = (await store.read("shared.md")) === "Two" && (await store.list()).includes("second.md");
    await store.remove("shared.md");
    await store.remove("second.md");
    return seen === "One" && both && (await other.read("shared.md")) === null;
  });
  await expect("Pages must still be there after the store is opened again.", async () => {
    store = await open();
    return (await store.read("메모/여행 계획.md")) === pages["메모/여행 계획.md"] && (await store.list()).length === 3;
  });
  await expect("remove() must delete a page.", async () => {
    for (const path of await store.list()) await store.remove(path);
    return (await listed()) === "" && (await store.read("empty.md")) === null;
  });
  return problems;
}
