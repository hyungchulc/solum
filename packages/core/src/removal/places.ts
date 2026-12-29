import { createHash } from "node:crypto";
import { lstat, readdir, realpath } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, posix, relative, sep, win32 } from "node:path";
import { CONNECTED_DIRS_KEY, listBackups, PLUGIN_DIRS_KEY } from "../backup/backup.js";
import type { OneDb } from "../db/oneDb.js";
import { sizeOf } from "../db/storage.js";
import { keychainsOf } from "../security/keychain.js";
import { FOREST_AGENT_KEY, type ForestAgentInfo } from "../memory/forestAgent.js";
import { meta } from "../memory/memoryForest.js";
import { getSettings } from "../settings/settings.js";
import { told } from "../texts.js";

/** What the app is called to the system: the identifier in tauri.conf.json, and the program itself when it runs outside of a bundle. */
export const APP_NAMES = ["dev.solum.app", "solum-desktop"] as const;

export type PartKind = "database" | "files" | "memory" | "passwords" | "before_restore" | "upkeep";
export type PlaceKind = "workspace" | "other_workspace" | "backups" | "unfinished_backups" | "app_data" | "temporary" | "memory_notes" | "memory" | "plugin" | "forest_agent" | "keychain" | "program";

/** A place where this Solum has something, found by looking. */
export interface Place {
  /** Stands for exactly this one. */
  id: string;
  kind: PlaceKind;
  path: string;
  bytes: number;
  /** `yours` stays, always. `solum` can go, by the hand of the user. */
  owner: "solum" | "yours";
  /** What there is to move, by its whole path. Empty for what stays. */
  items: { path: string; folder: boolean }[];
  /** False when nothing is there now, such as on a disk that is not connected. Then it is only what Solum has written down. */
  there: boolean;
  /** Of a workspace, by what it is. */
  parts?: { kind: PartKind; names: string[]; bytes: number }[];
  /** What is in it and not Solum's, or holds something of the user's. It stays, and the rest goes one by one. */
  stays?: string[];
  /** Backups of other workspaces, or that cannot be read, in the same folder. They stay. */
  others?: number;
  /** Of a keychain, how many passwords this workspace has saved there. */
  count?: number;
  /** `path` is a link to here. */
  leadsTo?: string;
  /** The name of a memory, or of Solum in a forest. */
  name?: string;
}

export interface PlaceList {
  places: Place[];
  /** Stands for what is where, and not for how large it is. */
  digest: string;
  platform: NodeJS.Platform;
}

/** Where to look. Tests have a computer of their own. */
export interface Computer {
  platform: NodeJS.Platform;
  home: string;
  temporary: string;
  env: Record<string, string | undefined>;
  /** Where the program that is running is. */
  program?: string;
}
export const thisComputer = (program?: string): Computer => ({ platform: process.platform, home: homedir(), temporary: tmpdir(), env: process.env, ...(program && { program }) });

/** Everything that Solum makes in a workspace. A test compares this with what a running solumd has made. */
const PARTS: [PartKind, RegExp][] = [
  ["database", /^solum\.db(?:-wal|-shm|-journal)?$/],
  ["files", /^(?:uploads|recordings)$/],
  ["memory", /^(?:memory-forest|llm-wiki|memory-plugins)$/],
  ["passwords", /^(?:credentials(?:-mcp)?|\.solum-keychain)$/],
  ["before_restore", /^(?:before-restore-[\d_-]+|restore)$/],
  ["upkeep", /^(?:locks|forest|\.reprise-import|\.reprise-sample-[\da-f-]{36}\.jsonl|(?:daemon-ownership\.sqlite|restore\.lock)(?:-journal|-wal|-shm)?|scheduler\.json(?:\.imported)?)$/],
];
/** What Finder and Explorer leave in a folder that was opened. */
const OF_THE_SYSTEM = /^(?:\.DS_Store|desktop\.ini|Thumbs\.db)$/i;
const TEMPORARY = /^solum-(?:model|memory-check|retrieval-eval)-[A-Za-z0-9]{6}$/;
const UNFINISHED_BACKUP = /^\.solum-backup-\d{8}-\d{6}(?:-\d{1,3})?-[0-9a-f]{8}\.partial$/;

const infoOf = (path: string) => lstat(path).catch(() => undefined);
const namesIn = (path: string) => readdir(path).catch(() => [] as string[]);
/** Of a folder of the user's, also when the way to it is a link. */
const sizeThere = async (path: string) => sizeOf(await realpath(path).catch(() => path));
/** Whether `path` is `folder` or in it. */
const within = (folder: string, path: string) => { const way = relative(folder, path); return way === "" || (way !== ".." && !way.startsWith(".." + sep) && !isAbsolute(way)); };
const place = (kind: PlaceKind, path: string, owner: Place["owner"], more: Partial<Place> = {}): Place => ({ id: `${kind} ${path}`, kind, path, bytes: 0, owner, items: [], there: true, ...more });

/** Where a system keeps what the window of an app stores: its settings, its cache and its state. They are names to look for, no more. */
export function appFolders({ platform, home, env }: Computer): string[] {
  const { join: at } = platform === "win32" ? win32 : posix;
  if (platform === "darwin") {
    const library = (...parts: string[]) => at(home, "Library", ...parts);
    return APP_NAMES.flatMap((name) => [
      library("WebKit", name), library("Caches", name), library("HTTPStorages", name), library("HTTPStorages", `${name}.binarycookies`), library("Application Support", name),
      library("Preferences", `${name}.plist`), library("Saved Application State", `${name}.savedState`), library("Logs", name),
    ]);
  }
  const roots = platform === "win32" ? [env.LOCALAPPDATA ?? at(home, "AppData", "Local"), env.APPDATA ?? at(home, "AppData", "Roaming")]
    : [env.XDG_DATA_HOME || at(home, ".local", "share"), env.XDG_CACHE_HOME || at(home, ".cache"), env.XDG_CONFIG_HOME || at(home, ".config")];
  return APP_NAMES.flatMap((name) => roots.map((root) => at(root, name)));
}

/** The workspace, by what is in it. It goes as one only when nothing else is in it. */
async function workspacePlace(path: string, yours: string[]): Promise<Place> {
  const real = await realpath(path), names = (await readdir(real)).filter((name) => !OF_THE_SYSTEM.test(name)).sort();
  const parts = new Map<PartKind, { names: string[]; bytes: number }>(), items: Place["items"] = [], stays: string[] = [];
  for (const name of names) {
    const kind = PARTS.find(([, known]) => known.test(name))?.[0], full = join(real, name);
    // A folder that the user has connected can be in here, too.
    if (!kind || yours.some((dir) => within(full, dir))) { stays.push(name); continue; }
    const part = parts.get(kind) ?? { names: [], bytes: 0 };
    part.names.push(name);
    part.bytes += await sizeOf(full);
    parts.set(kind, part);
    items.push({ path: full, folder: (await infoOf(full))?.isDirectory() ?? false });
  }
  const linked = (await infoOf(path))?.isSymbolicLink();
  // Without this, a home folder or a whole disk could go that somebody has chosen as a workspace.
  const alone = !stays.length && !yours.some((dir) => within(real, dir));
  return place("workspace", path, "solum", {
    bytes: [...parts.values()].reduce((sum, { bytes }) => sum + bytes, 0), parts: PARTS.flatMap(([kind]) => (parts.has(kind) ? [{ kind, ...parts.get(kind)! }] : [])),
    items: [...(alone ? [{ path: real, folder: true }] : items), ...(linked && alone ? [{ path, folder: false }] : [])],
    ...(stays.length && { stays }), ...(linked && { leadsTo: real }),
  });
}

async function backupPlaces(db: OneDb): Promise<Place[]> {
  const folder = getSettings(db).advanced.backupDir, id = db.getSetting<string>("workspace.id");
  if (!folder) return [];
  const all = await listBackups(db, folder).catch(() => undefined);
  if (!all) return [place("backups", folder, "solum", { there: false })];
  const mine = all.filter((item) => !("problem" in item) && item.workspaceId === id).map(({ name }) => join(folder, name));
  const cut = (await namesIn(folder)).filter((name) => UNFINISHED_BACKUP.test(name)).map((name) => join(folder, name));
  const sum = async (paths: string[]) => (await Promise.all(paths.map(sizeOf))).reduce((bytes, one) => bytes + one, 0), folders = (paths: string[]) => paths.map((path) => ({ path, folder: true }));
  return [
    ...(all.length ? [place("backups", folder, "solum", { items: folders(mine), bytes: await sum(mine), ...(all.length > mine.length && { others: all.length - mine.length }) })] : []),
    ...(cut.length ? [place("unfinished_backups", folder, "solum", { items: folders(cut), bytes: await sum(cut) })] : []),
  ];
}

/**
 * Every place where this installation stores something. Each is one that Solum writes to and that is there now, or that the user has
 * connected. Nothing is changed. Solum writes no configuration of other programs, so none is here: see places.test.ts.
 */
export async function findPlaces(db: OneDb, computer = thisComputer()): Promise<PlaceList> {
  const places: Place[] = [], one = async (kind: PlaceKind, path: string, more: Partial<Place> = {}) => {
    const info = await infoOf(path);
    if (info) places.push(place(kind, path, "solum", { bytes: await sizeOf(path), items: [{ path, folder: info.isDirectory() }], ...more }));
  };
  const connected = Object.entries(db.getSetting<Record<string, string>>(CONNECTED_DIRS_KEY) ?? {}), plugins = Object.entries(db.getSetting<Record<string, string>>(PLUGIN_DIRS_KEY) ?? {});
  const forest = db.getSetting<ForestAgentInfo>(FOREST_AGENT_KEY), { backupDir } = getSettings(db).advanced;
  const yours = await Promise.all([...connected.map(([, dir]) => dir), ...plugins.map(([, dir]) => dir), ...(forest ? [forest.dir] : []), ...(backupDir ? [backupDir] : []), computer.home, ...(computer.program ? [computer.program] : [])]
    .map((dir) => realpath(dir).catch(() => dir)));
  places.push(await workspacePlace(db.workspaceDir, yours));

  const usual = join(computer.home, ".solum");
  if (await realpath(usual).catch(() => undefined) !== await realpath(db.workspaceDir) && await infoOf(join(usual, "solum.db"))) places.push(place("other_workspace", usual, "yours", { bytes: await sizeOf(usual) }));
  places.push(...await backupPlaces(db));
  for (const path of appFolders(computer)) await one("app_data", path);
  for (const name of await namesIn(computer.temporary)) {
    const path = join(computer.temporary, name), info = TEMPORARY.test(name) ? await infoOf(path) : undefined;
    // On a computer with several accounts, all can have the same folder for these.
    if (info?.isDirectory() && (process.getuid === undefined || info.uid === process.getuid())) await one("temporary", path);
  }
  for (const [name, dir] of connected) {
    places.push(place("memory", dir, "yours", { name, there: await infoOf(dir) !== undefined, bytes: await sizeThere(dir) }));
    await one("memory_notes", join(dir, meta), { name });
  }
  for (const [name, dir] of plugins) places.push(place("plugin", dir, "yours", { name, there: await infoOf(dir) !== undefined, bytes: await sizeThere(dir) }));
  if (forest) places.push(place("forest_agent", forest.dir, "yours", { name: forest.name, there: await infoOf(forest.dir) !== undefined }));
  for (const [path, count] of keychainsOf(db.workspaceDir)) places.push(place("keychain", path, "yours", { count, there: await infoOf(path) !== undefined }));
  if (computer.program) places.push(place("program", computer.program, "yours"));
  const what = places.map(({ id, items, stays, there, count }) => [id, items, stays, there, count]);
  return { places, digest: createHash("sha256").update(JSON.stringify(what)).digest("hex"), platform: computer.platform };
}

/** What the user does by hand. Solum runs none of it. */
export interface RemovalStep {
  kind: PlaceKind;
  /** Which folder to open, and what to move from there to the trash of the system. */
  folders: { from: string; names: string[] }[];
  /** Moves them to the trash. Only for what holds no work of the user's and is Solum's beyond doubt. */
  commands?: string[];
  /** What stays in the workspace. */
  stays?: string[];
}

/** To the trash and not for good, so that a mistake can be undone. Nothing for a path that a terminal could read in another way. */
export function trashCommand({ path, folder }: Place["items"][number], platform: NodeJS.Platform): string | undefined {
  if (/[\x00-\x1f\x7f\u2028\u2029]/.test(path)) return undefined;
  if (platform === "win32") {
    // PowerShell takes some other quotes for the straight one.
    if (/[\u2018-\u201b]/.test(path)) return undefined;
    return `Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::Delete${folder ? "Directory" : "File"}('${path.replaceAll("'", "''")}', 'OnlyErrorDialogs', 'SendToRecycleBin')`;
  }
  const quoted = `'${path.replaceAll("'", `'\\''`)}'`;
  return platform === "darwin" ? `mv -n ${quoted} ~/.Trash/` : `gio trash ${quoted}`;
}

const WITH_COMMANDS: ReadonlySet<PlaceKind> = new Set(["app_data", "temporary"]);

/** Steps for exactly the places that the user has chosen, from the list that they have seen. */
export function planRemoval({ places, digest, platform }: PlaceList, seen: string, ids: readonly string[]): RemovalStep[] {
  if (seen !== digest) throw told(Error, "Stale list: something is in another place since you looked. Look at the list again.");
  return ids.map((id) => {
    const found = places.find((item) => item.id === id);
    if (found?.owner !== "solum" || !found.items.length) throw told(TypeError, "This is not Solum's to remove, or nothing is there.");
    const { kind, items, stays } = found, commands = WITH_COMMANDS.has(kind) ? items.map((item) => trashCommand(item, platform)).filter((command) => command !== undefined) : [];
    const folders = new Map<string, string[]>();
    for (const { path } of items) folders.set(dirname(path), [...folders.get(dirname(path)) ?? [], basename(path)]);
    return { kind, folders: [...folders].map(([from, names]) => ({ from, names })), ...(commands.length && { commands }), ...(stays && { stays }) };
  });
}
