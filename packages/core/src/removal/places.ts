import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, posix, resolve, win32 } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { CONNECTED_DIRS_KEY, listBackups, PLUGIN_DIRS_KEY } from "../backup/backup.js";
import type { OneDb } from "../db/oneDb.js";
import { sizeOf } from "../db/storage.js";
import { filesWithSolum } from "../extensions/agentEntries.js";
import { keychainsOf } from "../security/keychain.js";
import { FOREST_AGENT_KEY, type ForestAgentInfo } from "../memory/forestAgent.js";
import { meta } from "../memory/memoryForest.js";
import { accountOfFolder } from "../models/accountIds.js";
import { accountsFolder } from "../models/aiAccounts.js";
import { canBeWithin } from "../paths.js";
import { placeOfSource } from "../pluginSource.js";
import { getSettings } from "../settings/settings.js";
import { SYNC_FOLDER } from "../sync/folder.js";
import { SYNC_KEY } from "../sync/folderSync.js";
import { told } from "../texts.js";

/** What the app is called to the system: the identifier in tauri.conf.json, and the program itself when it runs outside of a bundle. */
export const APP_NAMES = ["dev.solum.app", "solum-desktop"] as const;

export type PartKind = "database" | "files" | "memory" | "passwords" | "before_restore" | "upkeep";
export type PlaceKind = "workspace" | "other_workspace" | "backups" | "unfinished_backups" | "app_data" | "ai_accounts" | "temporary" | "memory_notes" | "memory" | "plugin" | "forest_agent" | "keychain" | "extension_file" | "sync" | "app_before" | "program";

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
  /** What is in it and not Solum's, or holds something of the user's. It stays, and of a workspace the rest goes one by one. */
  stays?: string[];
  /** What looks like Solum's, but nothing in it proves that it is from this workspace. It stays. */
  unsure?: string[];
  /** Backups of other workspaces, or that cannot be read, in the same folder. They stay. */
  others?: number;
  /** Of the backups of this workspace, how many open only with their passphrase. Nobody can recover that. */
  encrypted?: number;
  /** Of a keychain, how many passwords this workspace has saved there. Of the accounts of AI programs, how many there are. */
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
  /** Historical speech copies used a different shared root on macOS. Warning-only. */
  legacySpeechTemporary?: string;
  env: Record<string, string | undefined>;
  /** Where the program that is running is. */
  program?: string;
}
export const thisComputer = (program?: string): Computer => ({ platform: process.platform, home: homedir(), temporary: tmpdir(), ...(process.platform==="darwin"&&{legacySpeechTemporary:"/private/tmp"}), env: process.env, ...(program && { program }) });

/** Everything that Solum makes in a workspace. A test compares this with what a running solumd has made. */
const PARTS: [PartKind, RegExp][] = [
  ["database", /^solum\.db(?:-wal|-shm|-journal)?$/],
  ["files", /^(?:uploads|recordings|incoming)$/],
  ["memory", /^(?:memory-forest|llm-wiki|memory-plugins)$/],
  ["passwords", /^(?:credentials(?:-(?:mcp|calendar|sync|models|devices|memory))?|\.solum-keychain|\.solum-keyring)$/],
  ["before_restore", /^(?:before-restore-[\d_-]+|damaged-\d{8}-\d{6}(?:_\d+)?|restore)$/],
  ["upkeep", /^(?:agents|locks|speech-models|updates|forest|recovery|config-copies|skill-copies|telemetry|\.reprise-import|\.reprise-sample-[\da-f-]{36}\.jsonl|(?:daemon-ownership\.sqlite|restore\.lock)(?:-journal|-wal|-shm)?|scheduler\.json(?:\.imported)?|model-updates\.json(?:\.[0-9a-f-]{36}\.tmp)?|\.backup-folder(?:\.[0-9a-f-]{36}\.tmp)?|\.workspace-identity(?:\.[0-9a-f-]{36}\.tmp)?|\.recovery-journal\.json(?:\.[0-9a-f-]{36}\.tmp)?)$/],
];
/** What Finder and Explorer leave in a folder that was opened. */
const OF_THE_SYSTEM = /^(?:\.DS_Store|desktop\.ini|Thumbs\.db)$/i;
/**
 * What an update leaves beside the app on a Mac (#134, `app_update.rs`): the version from before, and for a moment the new one. Of a
 * program that is in no app there is none.
 */
const BESIDE_APP = [".Solum-before", ".Solum-new"];
const besideApp = (program: string | undefined) => {
  const app = program && /^(.*)[\\/][^\\/]+\.app[\\/]Contents[\\/]Resources[\\/]/.exec(program)?.[1];
  return app === undefined || app === "" ? [] : BESIDE_APP.map((name) => join(app, name));
};
/** How Solum names its temporary folders. Anybody can name one so, and nothing in them says who made them, so they are only shown. */
// A run of a model has the id of the Solum that made it after "model", so that a crash can leave its folder to that Solum.
const TEMPORARY = /^solum-(?:model(?:-\d+)?|model-catalog|plugin|memory-check|retrieval-eval|answer-adapter|quota|speech|install|grok-(?:probe|home|status|cli|build))-[A-Za-z0-9]{6}$/;
const LEGACY_SPEECH = /^solum-speech-[A-Za-z0-9]{6}$/;
const WORKSPACE_SPEECH = /^\.solum-speech-[A-Za-z0-9]{6}$/;
const UNFINISHED_BACKUP = /^\.solum-(?:backup|export)-\d{8}-\d{6}(?:-\d{1,3})?-[0-9a-f]{8}\.partial$/;
/** The files of this device in the sync folder, also half written or only in iCloud. */
const SYNCED_FILE = /^(?:\d{6,12}\.age|\.\d{6,12}\.age\.icloud|\.solum-[0-9a-f-]{36}\.tmp)$/;
/** A copy of the database that was to become a backup. */
const DATABASE_COPY = /^\.backup-copy-.+$/;

const infoOf = (path: string) => lstat(path).catch(() => undefined);
const namesIn = (path: string) => readdir(path).catch(() => [] as string[]);
/** Of a folder of the user's, also when the way to it is a link. */
const sizeThere = async (path: string) => sizeOf(await realpath(path).catch(() => path));

/** What stays, whatever is around it. */
interface Yours {
  /** A place that has one of these, or that is in one, does not go as one. */
  folders: string[];
  /** Solum has things of its own in these. So only a place that has one of them does not go. */
  holders: string[];
}
/** What of the user's `path` has in it, is, or is in. */
const clashes = (path: string, { folders, holders }: Yours) => [...new Set([...folders.filter((dir) => canBeWithin(path, dir) || canBeWithin(dir, path)), ...holders.filter((dir) => canBeWithin(path, dir))])];

/** The workspace that a copy of the database is from. Changes nothing, and leaves no file beside it. */
async function workspaceIn(path: string): Promise<string | undefined> {
  if (!(await infoOf(path))?.isFile()) return undefined;
  const from = pathToFileURL(path);
  from.search = "immutable=1";
  try {
    const copy = new DatabaseSync(from, { readOnly: true });
    try {
      const id: unknown = JSON.parse(copy.prepare("SELECT value FROM settings WHERE key = 'workspace.id'").get()?.value as string);
      return typeof id === "string" ? id : undefined;
    } finally {
      copy.close();
    }
  } catch {
    return undefined;
  }
}

/** Whose a backup is that was cut off. Other computers can write into the same folder, and only what is in it can tell. */
async function whose(folder: string, mine: string | undefined): Promise<"mine" | "other" | "unsure"> {
  const names = await namesIn(folder), found: (string | undefined)[] = [];
  if (names.includes("manifest.json")) found.push(await readFile(join(folder, "manifest.json"), "utf8").then((text) => (JSON.parse(text) as { workspaceId?: string }).workspaceId).catch(() => undefined));
  if (names.includes("solum.db")) found.push(await workspaceIn(join(folder, "solum.db")));
  if (!found.length || !found.every((id) => typeof id === "string" && id !== "" && id === found[0])) return "unsure";
  return found[0] === mine ? "mine" : "other";
}
const place = (kind: PlaceKind, path: string, owner: Place["owner"], more: Partial<Place> = {}): Place => ({ id: `${kind} ${path}`, kind, path, bytes: 0, owner, items: [], there: true, ...more });

/** Where a system keeps what the window of an app stores: its settings, its cache and its state. They are names to look for, no more. */
export function appFolders({ platform, home, env }: Computer): string[] {
  const { join: at, isAbsolute } = platform === "win32" ? win32 : posix;
  if (platform === "darwin") {
    const library = (...parts: string[]) => at(home, "Library", ...parts);
    return APP_NAMES.flatMap((name) => [
      library("WebKit", name), library("Caches", name), library("HTTPStorages", name), library("HTTPStorages", `${name}.binarycookies`), library("Application Support", name),
      library("Preferences", `${name}.plist`), library("Saved Application State", `${name}.savedState`), library("Logs", name),
    ]);
  }
  const roots = platform === "win32" ? [env.LOCALAPPDATA ?? at(home, "AppData", "Local"), env.APPDATA ?? at(home, "AppData", "Roaming")]
    : [env.XDG_DATA_HOME || at(home, ".local", "share"), env.XDG_CACHE_HOME || at(home, ".cache"), env.XDG_CONFIG_HOME || at(home, ".config")];
  // The system does not use one that is not a whole path either.
  return APP_NAMES.flatMap((name) => roots.filter((root) => isAbsolute(root)).map((root) => at(root, name)));
}

/** The workspace, by what is in it. It goes as one only when nothing else is in it. */
async function workspacePlace(path: string, yours: Yours, id: string | undefined): Promise<Place> {
  const real = await realpath(path), names = (await readdir(real)).filter((name) => !OF_THE_SYSTEM.test(name)).sort();
  const parts = new Map<PartKind, { names: string[]; bytes: number }>(), items: Place["items"] = [], stays: string[] = [], unsure: string[] = [];
  for (const name of names) {
    const full = join(real, name), copy = DATABASE_COPY.test(name);
    // May be plaintext from a failed speech run, or something with a similar
    // name. Do not inspect contents, remove it, or offer the whole workspace
    // as one trash action while its ownership is uncertain.
    if (WORKSPACE_SPEECH.test(name)) { unsure.push(name); continue; }
    if (copy && (id === undefined || await workspaceIn(full) !== id)) { unsure.push(name); continue; }
    const kind = copy ? "database" : PARTS.find(([, known]) => known.test(name))?.[0];
    // A folder that the user has connected can be in here, too.
    if (!kind || clashes(full, yours).length) { stays.push(name); continue; }
    const part = parts.get(kind) ?? { names: [], bytes: 0 };
    part.names.push(name);
    part.bytes += await sizeOf(full);
    parts.set(kind, part);
    items.push({ path: full, folder: (await infoOf(full))?.isDirectory() ?? false });
  }
  const linked = (await infoOf(path))?.isSymbolicLink();
  // Without this, a home folder or a whole disk could go that somebody has chosen as a workspace.
  const alone = !stays.length && !unsure.length && !clashes(path, yours).length;
  return place("workspace", path, "solum", {
    bytes: [...parts.values()].reduce((sum, { bytes }) => sum + bytes, 0), parts: PARTS.flatMap(([kind]) => (parts.has(kind) ? [{ kind, ...parts.get(kind)! }] : [])),
    items: [...(alone ? [{ path: real, folder: true }] : items), ...(linked && alone ? [{ path, folder: false }] : [])],
    ...(stays.length && { stays }), ...(unsure.length && { unsure }), ...(linked && { leadsTo: real }),
  });
}

async function backupPlaces(db: OneDb, yours: Yours, id: string | undefined): Promise<Place[]> {
  const folder = getSettings(db).advanced.backupDir;
  if (!folder) return [];
  const all = await listBackups(db, folder).catch(() => undefined);
  if (!all) return [place("backups", folder, "solum", { there: false })];
  // An encrypted one says outside, in its manifest, which workspace it is from.
  const own = all.flatMap((item) => (!("problem" in item) && id !== undefined && item.workspaceId === id ? [item] : [])), mine = own.map(({ name }) => name), encrypted = own.filter((item) => item.encrypted).length;
  const left = { mine: [] as string[], other: [] as string[], unsure: [] as string[] };
  for (const name of (await namesIn(folder)).filter((name) => UNFINISHED_BACKUP.test(name)).sort()) {
    // An export has nothing that says whose it is.
    left[(await infoOf(join(folder, name)))?.isDirectory() && name.startsWith(".solum-backup-") ? await whose(join(folder, name), id) : "unsure"].push(name);
  }
  const one = async (kind: PlaceKind, names: string[], others: number, unsure: string[] = []) => {
    const goes = names.filter((name) => !clashes(join(folder, name), yours).length), stays = names.filter((name) => !goes.includes(name)), bytes = await Promise.all(goes.map((name) => sizeOf(join(folder, name))));
    return place(kind, folder, "solum", {
      items: goes.map((name) => ({ path: join(folder, name), folder: true })), bytes: bytes.reduce((sum, size) => sum + size, 0),
      ...(others && { others }), ...(stays.length && { stays }), ...(unsure.length && { unsure }),
    });
  };
  return [
    ...(all.length ? [{ ...await one("backups", mine, all.length - mine.length), ...(encrypted && { encrypted }) }] : []),
    ...(left.mine.length + left.other.length + left.unsure.length ? [await one("unfinished_backups", left.mine, left.other.length, left.unsure)] : []),
  ];
}

/**
 * Every place where this installation stores something. Each is one that Solum writes to and that is there now, or that the user has
 * connected. Nothing is changed. Files of other programs that extensions were added to are listed, as the user's: Solum only changes
 * its own entry there, so none of them is ever moved: see places.test.ts.
 */
export async function findPlaces(db: OneDb, computer = thisComputer()): Promise<PlaceList> {
  const places: Place[] = [], one = async (kind: PlaceKind, path: string, more: Partial<Place> = {}) => {
    const info = await infoOf(path);
    if (!info) return;
    // The notes of Solum in a memory are in a folder of the user's by their nature. Being in another one still counts.
    const stays = clashes(path, kind === "memory_notes" ? { ...yours, folders: yours.folders.filter((dir) => dir !== dirname(path)) } : yours);
    places.push(place(kind, path, "solum", { bytes: await sizeOf(path), items: stays.length ? [] : [{ path, folder: info.isDirectory() }], ...(stays.length && { stays }), ...more }));
  };
  const connected = Object.entries(db.getSetting<Record<string, string>>(CONNECTED_DIRS_KEY) ?? {}), plugins = Object.entries(db.getSetting<Record<string, string>>(PLUGIN_DIRS_KEY) ?? {}).map(([id, source]) => [id, placeOfSource(source)] as const);
  const forest = db.getSetting<ForestAgentInfo>(FOREST_AGENT_KEY), { backupDir } = getSettings(db).advanced, sync = db.getSetting<{ dir: string; device: string; bytes: number; suspended?: true }>(SYNC_KEY);
  // A project of the user's. One can be the whole home folder, so being in it says nothing.
  const projects = db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'project_profile_folders'").get() ? db.sqlite.prepare("SELECT folder FROM project_profile_folders").all().map(({ folder }) => folder as string) : [];
  const id = db.getSetting<string>("workspace.id") ?? undefined, keychains = [...keychainsOf(db.workspaceDir)], usual = join(computer.home, ".solum");
  const another = await realpath(usual).catch(() => undefined) !== await realpath(db.workspaceDir) && await infoOf(join(usual, "solum.db")) !== undefined;
  const yours: Yours = {
    folders: [...connected.map(([, dir]) => resolve(dir)), ...plugins.map(([, dir]) => resolve(dir)), ...(forest ? [resolve(forest.dir)] : [])],
    holders: [computer.home, ...projects, ...(backupDir ? [backupDir] : []), ...(sync ? [sync.dir] : []), ...(another ? [usual] : []), ...(computer.program ? [computer.program] : []), ...keychains.map(([path]) => path)],
  };
  places.push(await workspacePlace(db.workspaceDir, yours, id));
  // It has the work of the user, so nothing goes that is around it, such as when somebody has put it into a folder of the app.
  yours.holders.push(db.workspaceDir);
  if (another) places.push(place("other_workspace", usual, "yours", { bytes: await sizeOf(usual) }));
  places.push(...await backupPlaces(db, yours, id));
  if (sync?.bytes && !sync.suspended) {
    // What the other devices have there is theirs.
    const path = join(sync.dir, SYNC_FOLDER, "devices", sync.device), strange = (await namesIn(path)).filter((name) => !SYNCED_FILE.test(name) && !OF_THE_SYSTEM.test(name)).sort();
    if (await infoOf(path)) await one("sync", path, strange.length ? { items: [], stays: strange } : {});
    else places.push(place("sync", path, "solum", { there: false }));
  }
  for (const path of appFolders(computer)) await one("app_data", path);
  // Logins of this computer, which every workspace of this user has.
  const logins = accountsFolder(computer.home);
  await one("ai_accounts", logins, { count: (await namesIn(logins)).filter(accountOfFolder).length });
  const uid = process.getuid?.();
  const warnTemporary = async (root:string,pattern:RegExp) => {
    const temporary:string[]=[];
    for (const name of (await namesIn(root)).filter((name) => pattern.test(name)).sort()) {
      const info = await infoOf(join(root, name));
      // On a shared computer, never list another account's directories or
      // follow a link. A same-account name still isn't proof of ownership.
      if (info?.isDirectory() && (uid === undefined || info.uid === uid)) temporary.push(name);
    }
    if(temporary.length)places.push(place("temporary", root, "solum", { unsure:temporary }));
  };
  await warnTemporary(computer.temporary,TEMPORARY);
  if(computer.legacySpeechTemporary &&
    await realpath(computer.legacySpeechTemporary).catch(()=>computer.legacySpeechTemporary) !==
    await realpath(computer.temporary).catch(()=>computer.temporary))
    await warnTemporary(computer.legacySpeechTemporary,LEGACY_SPEECH);
  for (const [name, dir] of connected) {
    places.push(place("memory", dir, "yours", { name, there: await infoOf(dir) !== undefined, bytes: await sizeThere(dir) }));
    await one("memory_notes", join(resolve(dir), meta), { name });
  }
  for (const [name, dir] of plugins) places.push(place("plugin", dir, "yours", { name, there: await infoOf(dir) !== undefined, bytes: await sizeThere(dir) }));
  if (forest) places.push(place("forest_agent", forest.dir, "yours", { name: forest.name, there: await infoOf(forest.dir) !== undefined }));
  for (const [path, count] of keychains) places.push(place("keychain", path, "yours", { count, there: await infoOf(path) !== undefined }));
  // Whether another person of this computer uses the same app, nobody can say here. It is only of use for the way back.
  if (computer.platform === "darwin") for (const path of besideApp(computer.program)) await one("app_before", path);
  if (computer.program) places.push(place("program", computer.program, "yours"));
  // The settings files of other programs that an extension was added to. They are the user's and stay; Connections removes the entry.
  const extPlaces = db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'extension_places'").get()
    ? db.sqlite.prepare("SELECT DISTINCT file FROM extension_places WHERE target <> 'solum' ORDER BY file").all().map(({ file }) => file as string) : [];
  // And where Solum is entered as a server for an agent on this computer.
  for (const path of [...new Set([...extPlaces, ...filesWithSolum(db.workspaceDir, { home: computer.home, env: computer.env })])]) places.push(place("extension_file", path, "yours", { there: (await infoOf(path)) !== undefined }));
  const what = places.map(({ id, items, stays, unsure, others, there, count, encrypted }) => [id, items, stays, unsure, others, there, count, encrypted]);
  return { places, digest: createHash("sha256").update(JSON.stringify(what)).digest("hex"), platform: computer.platform };
}

/** What the user does by hand. Solum runs none of it. */
export interface RemovalStep {
  kind: PlaceKind;
  /** Which folder to open, and what to move from there to the trash of the system. */
  folders: { from: string; names: string[] }[];
  /** Moves them to the trash. Only for what holds no work of the user's and is Solum's beyond doubt. */
  commands?: string[];
  /** What stays there. */
  stays?: string[];
  unsure?: string[];
}

/** Characters that nobody sees, that a terminal acts on, or that stand for what could not be read. */
const UNSAFE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\ufffd]/u;

/** To the trash and not for good, so that a mistake can be undone. Nothing for a path that a terminal could read in another way. */
export function trashCommand({ path, folder }: Place["items"][number], platform: NodeJS.Platform): string | undefined {
  if (UNSAFE.test(path)) return undefined;
  if (platform === "win32") {
    // PowerShell takes some other quotes for the straight one. On a share of the network there is no recycle bin, and it would be gone.
    if (/[\u2018-\u201b]/.test(path) || !/^[A-Za-z]:\\/.test(path)) return undefined;
    return `Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::Delete${folder ? "Directory" : "File"}('${path.replaceAll("'", "''")}', 'OnlyErrorDialogs', 'SendToRecycleBin')`;
  }
  // Within quotes, fish reads a backslash and csh an exclamation mark in their own way. One that does not begin at the top could be an option.
  if (/[\\!]/.test(path) || !path.startsWith("/")) return undefined;
  const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
  // Several of these folders have the same name, and `mv -n` says nothing about one that it has left where it was.
  return platform === "darwin" ? `mv -n ${quoted(path)} ~/.Trash/${quoted(`${posix.basename(path)} (${posix.basename(posix.dirname(path))})`)}` : `gio trash ${quoted(path)}`;
}

const WITH_COMMANDS: ReadonlySet<PlaceKind> = new Set(["app_data"]);

/** Steps for exactly the places that the user has chosen, from the list that they have seen. */
export function planRemoval({ places, digest, platform }: PlaceList, seen: string, ids: readonly string[]): RemovalStep[] {
  if (seen !== digest) throw told(Error, "Stale list: something is in another place since you looked. Look at the list again.");
  return ids.map((id) => {
    const found = places.find((item) => item.id === id);
    if (found?.owner !== "solum" || !found.items.length) throw told(TypeError, "This is not Solum's to remove, or nothing is there.");
    const { kind, items, stays, unsure } = found, commands = WITH_COMMANDS.has(kind) ? items.map((item) => trashCommand(item, platform)).filter((command) => command !== undefined) : [];
    const folders = new Map<string, string[]>();
    for (const { path } of items) folders.set(dirname(path), [...folders.get(dirname(path)) ?? [], basename(path)]);
    return { kind, folders: [...folders].map(([from, names]) => ({ from, names })), ...(commands.length && { commands }), ...(stays && { stays }), ...(unsure && { unsure }) };
  });
}
