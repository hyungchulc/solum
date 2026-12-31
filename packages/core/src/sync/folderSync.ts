import { statSync } from "node:fs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { hostname } from "node:os";
import { isAbsolute } from "node:path";
import { addColumn, type OneDb } from "../db/oneDb.js";
import { workspaceFilesystem, type WorkspaceFilesystem } from "../db/workspaceFilesystem.js";
import { workspaceKey } from "../db/workspaceKey.js";
import { assertNotIncognito, isIncognito } from "../incognito/session.js";
import { canBeWithin } from "../paths.js";
import { Credentials } from "../security/credentials.js";
import { textOf, told, type SolumText } from "../texts.js";
import type { ExclusionRules } from "../types.js";
import { differences, hashOf, heldBack, isExcluded, SYNC_KINDS, SyncContents, type Difference, type HeldBack, type SyncDoc, type SyncKind, type SyncStays } from "./contents.js";
import { NewerFormatError, SyncFolder, UnreadableError, type Change, type Head, type Listing, type SyncKey } from "./folder.js";
import { bumped, compare, merged, type Version } from "./versions.js";

export const SYNC_KEY = "sync.folder";

const SCHEMA = `
-- Every record and chat that this device knows of, also when it is gone. Without a hash it is not here.
CREATE TABLE IF NOT EXISTS sync_items (
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  version TEXT NOT NULL,
  hash TEXT,
  -- The device in whose files this version is, how large it is there, and the last file of this device that had any version of it.
  source TEXT,
  size INTEGER NOT NULL DEFAULT 0,
  published INTEGER,
  -- It has to go into a file of this device.
  waits INTEGER NOT NULL DEFAULT 0,
  -- A version came that the exclusion rules keep out.
  excluded INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (kind, id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_sync_items_waits ON sync_items(kind, id) WHERE waits = 1;
-- How far the files of the other devices were read.
CREATE TABLE IF NOT EXISTS sync_devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, done INTEGER NOT NULL, at TEXT NOT NULL) WITHOUT ROWID;
-- What another device has made of something that was changed here too. It waits for the user.
CREATE TABLE IF NOT EXISTS sync_conflicts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  item_id TEXT NOT NULL,
  version TEXT NOT NULL,
  content TEXT NOT NULL,
  device TEXT NOT NULL,
  found_at TEXT NOT NULL
);
`;

/** What the user has said yes to, as it was shown. It counts only while all of it is still so. */
interface Yes { at: string; dir: string; folder: string; device: string; workspace: string; /** See `homeOf`. */ home: string; kinds: SyncKind[] }

/** What there is to know about the folder and this device. The key itself is with the passwords, never here. */
interface Stored {
  on: boolean;
  yes?: Yes | undefined;
  /** What the yes before was about, to know what has to be looked at anew. It allows nothing. */
  had?: SyncKind[];
  /** This product cannot resume the old mixed sync scope or offer its files for removal. */
  suspended?: true;
  /** Of the yes. Work that began before another one does not go on. */
  run: string;
  dir: string;
  folder: string;
  sum: string;
  device: string;
  name: string;
  secret: string;
  workspace: string;
  /** The number of the next file. It is counted before the file is written, so one with this number or above is not from here. */
  next: number;
  /** The files from here on have everything that this device has to say, and this many bytes. */
  base: number;
  bytes: number;
  rewrite: boolean;
  since: string;
  lastAt?: string;
  /** Why Solum has turned it off itself. */
  stopped?: Stop;
}
export type Stop = "restored" | "copied" | "moved";
interface Item { version: Version; hash: string | null; published: number | null; shared: boolean }

export interface SyncProblem { error: string; text?: SolumText }
export type WaitReason = "missing" | "away" | "unreadable" | "newer" | "here";
/** A file of another device that was not taken over, and nothing after it. */
export interface SyncWait { device: string; file: number; reason: WaitReason; problem?: SyncProblem }
export interface SyncConflict {
  id: number;
  kind: SyncKind;
  title: string;
  device: string;
  foundAt: string;
  /** Who has deleted it for good. */
  gone?: "mine" | "theirs";
  differences: Difference[];
  mineAt: string | null;
  theirsAt: string | null;
  /** A message in this chat was not sent yet. It would go too. */
  unsent?: true;
  /** Stands for the two versions that are shown. */
  seen: string;
}
export interface SyncStatus {
  unavailable?: true;
  on: boolean;
  /** What may leave this computer, and since when. */
  kinds: SyncKind[];
  agreedAt?: string;
  dir: string;
  name: string;
  suggestedName: string;
  since?: string;
  lastAt?: string;
  running: boolean;
  /** Solum is incognito, so nothing goes by itself. */
  resting?: true;
  stopped?: Stop;
  problem?: SyncProblem;
  /** Changes that did not get into the folder yet. */
  toSend: number;
  waiting: SyncWait[];
  /** Kept out by the exclusion rules. */
  excluded: number;
  /** Chosen, and still not sent: it has a word or an app that the user excludes, or what looks like a password or a key. */
  held: Record<HeldBack, number>;
  /** In the folder, and not from Solum. */
  others: number;
  devices: { id: string; name: string; at: string }[];
  /** The oldest ones, of so many. */
  conflicts: SyncConflict[];
  conflictCount: number;
  /** Files of this device are still in the folder: how many, and how large. */
  filesThere: boolean;
  files: number;
  bytes: number;
}
export type SyncChoice = "mine" | "theirs" | "both";
/** What would happen, before anything does. Nothing is written for it. */
export interface SyncLook {
  /** Where it really is. The yes is for this place. */
  dir: string;
  /** "on": sync is on there, and this is about other kinds. "wait": the key of another device has not arrived. */
  there: "new" | "join" | "wait" | "on";
  kinds: SyncKind[];
  /** Other devices that have files there. */
  devices: number;
  /** What would go now, records by their type. What is in the trash goes too, and is counted in both. */
  goes: { records: Record<string, number>; trashed: number; chats: number; messages: number; bytes: number };
  stays: SyncStays & Record<HeldBack, number>;
  /** Stands for the place, its key, this device, the workspace and the kinds that were shown. */
  seen: string;
}
export interface SyncStart { dir: string; passphrase: string; name: string; kinds: readonly SyncKind[]; seen: string }

/** The user turned it off, or Solum stops. */
class StoppedError extends Error {}
const problemOf = (error: unknown): SyncProblem => { const text = textOf(error); return { error: (error as Error).message, ...(text && { text }) }; };
/** The folder of the workspace as this disk knows it. In a copy, also one on another computer with the same path and the same key, it is another one. */
const homeOf = ({ workspaceDir }: OneDb) => String(statSync(workspaceDir, { bigint: true }).ino);
const pause = () => new Promise((resolve) => setImmediate(resolve));

interface Options {
  /** Product gate: never touch the shared folder or serialize/apply workspace contents. */
  disabled?: boolean;
  rules?: () => ExclusionRules;
  /** How much one file holds, and how much more than needed there may be in the folder. */
  fileBytes?: number;
  slackBytes?: number;
  filesystem?: (path: string) => WorkspaceFilesystem;
}

/** Only the kinds that there are, each once and in one order, and at least one. */
export function kindsIn(wanted: readonly unknown[]): SyncKind[] {
  if (!wanted.length || wanted.some((kind) => !(SYNC_KINDS as readonly unknown[]).includes(kind))) throw told(TypeError, "Choose what may leave this computer: records, conversations or both. Nothing else can be synced yet.");
  return SYNC_KINDS.filter((kind) => wanted.includes(kind));
}

/**
 * The records and chats of one person on several of their devices, over a folder that some service or network brings to all of them.
 * There is no server and no order between the devices. Each writes down what it has changed, with a version that says which changes of the
 * others it had seen. A version that has seen the one here takes its place. Of two that have not seen each other, both stay, and the user
 * decides. See docs/sync.md.
 */
export class FolderSync {
  private readonly contents: SyncContents;
  private readonly credentials: Credentials;
  private readonly options: Required<Options>;
  private current: Promise<void> | undefined;
  private changing: Promise<unknown> = Promise.resolve();
  /** The key of a folder that this device has left goes beside the rest, because the keychain can wait for the person. */
  private forgetting: Promise<unknown> = Promise.resolve();
  private closed = false;
  private problem: SyncProblem | undefined;
  private waiting: SyncWait[] = [];
  private others = 0;
  /** So that a look from before this start, or one that nobody has had, is no yes. */
  private readonly salt = randomBytes(16).toString("hex");

  constructor(private readonly db: OneDb, options: Options = {}) {
    const none = { excludeApps: [], excludeNotifications: { apps: [], keywords: [] } };
    this.options = { disabled: false, rules: () => none, fileBytes: 4 * 1024 * 1024, slackBytes: 4 * 1024 * 1024, filesystem: workspaceFilesystem, ...options };
    this.contents = new SyncContents(db);
    db.sqlite.exec(SCHEMA);
    // Whether any version of it has been in the folder. What never was there leaves no trace of its end there either.
    addColumn(db, "sync_items", "shared", "INTEGER NOT NULL DEFAULT 0");
    addColumn(db, "sync_items", "held", "TEXT");
    this.credentials = new Credentials(db.workspaceDir, "credentials-sync");
    if (this.options.disabled) {
      // An older database or restore may say sync is on. Keep its local history and shared files intact.
      this.db.transaction(() => {
        this.contents.watch(false);
        const stored = this.db.getSetting<Stored>(SYNC_KEY);
        if (stored) this.save({ on: false, suspended: true, yes: undefined });
      });
    }
  }

  /** What is stored, once it is sure that this is the workspace that it was stored for. */
  private stored(): Stored | null {
    const stored = this.db.getSetting<Stored>(SYNC_KEY);
    if (!stored) return null;
    if (stored.workspace !== workspaceKey(this.db)) return this.renew(stored, "restored");
    if (stored.on && stored.yes && stored.yes.home !== homeOf(this.db)) return this.renew(stored, "moved");
    // Such as from a version that did not ask. Being on is no yes.
    if (stored.on && !this.agreed(stored)) {
      this.db.transaction(() => { this.save({ on: false, yes: undefined }); this.contents.watch(false); });
      return this.db.getSetting<Stored>(SYNC_KEY);
    }
    return stored;
  }

  /** The yes, as long as everything in it is as it was. */
  private agreed({ on, yes, dir, folder, device, workspace }: Stored): Yes | undefined {
    return on && yes && yes.dir === dir && yes.folder === folder && yes.device === device && yes.workspace === workspace && workspace === workspaceKey(this.db) && Array.isArray(yes.kinds) && yes.kinds.length ? yes : undefined;
  }

  private save(patch: Partial<Stored>): void {
    this.db.setSetting(SYNC_KEY, { ...this.db.getSetting<Stored>(SYNC_KEY)!, ...patch });
  }

  /**
   * A restored or copied workspace is a device of its own, or two would write as one. What it knows of the versions stays, so everything
   * newer in the folder still counts as newer. It is off until the user joins again.
   */
  private renew(stored: Stored, why: Stop): Stored {
    const { lastAt: _, yes, ...rest } = stored;
    const next: Stored = { ...rest, on: false, device: randomUUID(), workspace: workspaceKey(this.db), next: 1, base: 1, bytes: 0, rewrite: false, ...(yes && { had: yes.kinds }), ...(stored.on && { stopped: why }) };
    this.db.transaction(() => {
      // Two copies have counted on with the same id. What did not go out yet from here gets a version that the other one cannot have.
      if (why !== "restored") for (const { kind, id, version } of this.rows("waits = 1")) this.set(kind, id, { version: bumped(version, next.device) });
      this.db.sqlite.exec("UPDATE sync_items SET published = NULL");
      this.contents.watch(false);
      this.db.setSetting(SYNC_KEY, next);
    });
    this.forgetting = Promise.all([this.forgetting, this.credentials.forget(stored.secret).catch((error: Error) => console.error(error.message))]);
    return next;
  }

  private rows(where: string, ...values: string[]) {
    return this.db.sqlite.prepare(`SELECT * FROM sync_items WHERE ${where}`).all(...values)
      .map((row) => ({ kind: row.kind as SyncKind, id: row.id as string, version: JSON.parse(row.version as string) as Version, hash: row.hash as string | null, published: row.published as number | null, shared: row.shared === 1 }));
  }

  private item(kind: SyncKind, id: string): Item {
    return this.rows("kind = ? AND id = ?", kind, id)[0] ?? { version: {}, hash: null, published: null, shared: false };
  }

  private set(kind: SyncKind, id: string, { version, ...more }: { version: Version; hash?: string | null; source?: string; waits?: 0 | 1; excluded?: 0 | 1; shared?: 1 }): void {
    const values = { version: JSON.stringify(version), ...more }, names = Object.keys(values);
    this.db.sqlite.prepare(`INSERT INTO sync_items (kind, id, ${names.join(", ")}) VALUES (?, ?, ${names.map(() => "?").join(", ")})
      ON CONFLICT (kind, id) DO UPDATE SET ${names.map((name) => `${name} = excluded.${name}`).join(", ")}`).run(kind, id, ...Object.values(values));
  }

  private conflictsOf(kind: SyncKind, id: string) {
    return this.db.sqlite.prepare("SELECT * FROM sync_conflicts WHERE kind = ? AND item_id = ? ORDER BY id").all(kind, id).map((row) => {
      const doc = JSON.parse(row.content as string) as SyncDoc | null;
      return { id: row.id as number, version: JSON.parse(row.version as string) as Version, hash: doc && hashOf(doc) };
    });
  }

  /** The other versions that this one has seen need no choice any more. */
  private dropSeen(kind: SyncKind, id: string, version: Version): void {
    for (const conflict of this.conflictsOf(kind, id)) if (["older", "same"].includes(compare(conflict.version, version))) this.db.sqlite.prepare("DELETE FROM sync_conflicts WHERE id = ?").run(conflict.id);
  }

  /** Gives what was changed here a version of its own. Nothing when it is only for this device. The caller holds the transaction. */
  private settle(device: string, kind: SyncKind, id: string): { item: Item; doc: SyncDoc | null } | undefined {
    const doc = this.contents.read(kind, id);
    this.db.sqlite.prepare("DELETE FROM sync_changed WHERE kind = ? AND id = ?").run(kind, id);
    if (doc === undefined) return undefined;
    const item = this.item(kind, id), hash = doc && hashOf(doc);
    if (hash === item.hash) return { item, doc };
    let version = bumped(item.version, device);
    // The user may have made the same of it by hand as the other device.
    for (const other of this.conflictsOf(kind, id)) if (other.hash === hash) version = merged(version, other.version);
    this.dropSeen(kind, id, version);
    this.set(kind, id, { version, hash, source: device, waits: 1 });
    this.goneFromHere(item, doc);
    return { item: { ...item, version, hash }, doc };
  }

  /** What is deleted for good must not stay in the files of this device. */
  private goneFromHere({ published }: Item, doc: SyncDoc | null): void {
    if (!doc && published !== null) this.save({ rewrite: true });
  }

  /** One change of another device. The caller holds the transaction. */
  private take({ kind, id, version, doc }: Change, from: string, device: string, kinds: readonly SyncKind[]): void {
    // What may not leave does not come in either. Once it is chosen, the files are read again.
    if (!kinds.includes(kind)) return;
    const settled = this.settle(device, kind, id);
    if (!settled) return;
    this.db.sqlite.prepare("UPDATE sync_items SET shared = 1 WHERE kind = ? AND id = ?").run(kind, id);
    const { item } = settled, hash = doc && hashOf(doc), order = compare(version, item.version), same = hash === item.hash;
    if (order === "older" || (order === "same" && same)) return;
    if (this.conflictsOf(kind, id).some((known) => { const to = compare(version, known.version); return to === "older" || (to === "same" && known.hash === hash); })) return;
    if (order !== "newer" && same) {
      const both = merged(version, item.version);
      this.set(kind, id, { version: both });
      this.dropSeen(kind, id, both);
      if (doc) this.contents.sameAs(kind, id, doc);
      return;
    }
    if (doc && isExcluded(kind, doc, this.options.rules())) {
      this.set(kind, id, { version: item.version, excluded: 1 });
      return;
    }
    this.dropSeen(kind, id, version);
    if (order !== "newer" || (!doc && this.contents.hasUnsent(kind, id))) {
      this.db.sqlite.prepare("INSERT INTO sync_conflicts (kind, item_id, version, content, device, found_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(kind, id, JSON.stringify(version), JSON.stringify(doc), from, new Date().toISOString());
      return;
    }
    this.apply(kind, id, doc);
    this.set(kind, id, { version, hash: this.hashHere(kind, id), source: from, waits: 0, excluded: 0, shared: 1 });
    this.goneFromHere(item, doc);
  }

  /** What came in is no change of this device. */
  private apply(kind: SyncKind, id: string, doc: SyncDoc | null): void {
    this.contents.write(kind, id, doc);
    this.db.sqlite.prepare("DELETE FROM sync_changed WHERE kind = ? AND id = ?").run(kind, id);
  }

  private hashHere(kind: SyncKind, id: string): string | null {
    const doc = this.contents.read(kind, id);
    return doc ? hashOf(doc) : null;
  }

  // Turning it on and off

  private available(): void {
    if (this.options.disabled) throw new StoppedError("Device sync is not available in this build.");
  }

  /** The folder as it really is, when it can be one. Another one behind the same name is another one. */
  private async place(dir: string): Promise<string> {
    if (!isAbsolute(dir) || !(await stat(dir).catch(() => undefined))?.isDirectory()) throw told(TypeError, "The sync folder must be a whole path to a folder that is there.");
    const [folder, workspace] = await Promise.all([realpath(dir), realpath(this.db.workspaceDir)]);
    if (canBeWithin(workspace, folder) || canBeWithin(folder, workspace)) throw told(TypeError, "The sync folder must not be the workspace, in it or around it. A sync service would copy the open database.");
    if (this.options.filesystem(this.db.workspaceDir).kind === "synced") throw told(TypeError, "This workspace is itself in a folder that a sync service copies. Move it to a local folder first.");
    return folder;
  }

  /** The devices are those of one person. What a team shares has rights that nobody could keep there. */
  private refuseTeam(): void {
    const { sqlite } = this.db;
    if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'team_people'").get() && sqlite.prepare("SELECT 1 FROM team_people LIMIT 1").get()) throw told(TypeError, "A team shares this workspace, so it does not sync with the devices of one person.");
  }

  private seal(shown: Pick<SyncLook, "dir" | "there" | "kinds">, key: string | undefined): string {
    const stored = this.stored();
    return createHash("sha256").update(JSON.stringify([this.salt, shown.dir, shown.there, shown.kinds, key ?? "", workspaceKey(this.db), stored?.device ?? "", stored?.run ?? "", !!stored?.on])).digest("hex");
  }

  /** What a yes would mean. Without a folder it is about other kinds in the one where sync is on. It reads, and writes nothing anywhere. */
  async look({ dir, kinds: wanted }: { dir?: string; kinds: readonly SyncKind[] }): Promise<SyncLook> {
    this.available();
    this.refuseTeam();
    const kinds = kindsIn(wanted), now = this.stored();
    if (now?.on && dir !== undefined) throw told(Error, "Stale choice: sync is already on.");
    const at = now?.on ? now.dir : await this.place(dir ?? ""), folder = new SyncFolder(at), there = now?.on ? "on" as const : await folder.state(), key = await folder.keySum();
    const seen = this.seal({ dir: at, there, kinds }, key), devices = (await folder.devices()).ids.filter((id) => id !== now?.device).length;
    return { dir: at, there, kinds, devices, ...await this.count(kinds), seen };
  }

  private async count(kinds: readonly SyncKind[]): Promise<Pick<SyncLook, "goes" | "stays">> {
    const goes: SyncLook["goes"] = { records: {}, trashed: 0, chats: 0, messages: 0, bytes: 0 }, stays = { ...this.contents.staying(), excluded: 0, secret: 0 }, rules = this.options.rules();
    let looked = 0;
    for (const kind of kinds) for (const id of this.contents.ids(kind)) {
      if (++looked % 200 === 0) await pause();
      const doc = this.contents.read(kind, id), why = doc && heldBack(kind, doc, rules);
      if (!doc) continue;
      if (why) { stays[why]++; continue; }
      goes.bytes += Buffer.byteLength(JSON.stringify(doc));
      if (kind === "chat") { goes.chats++; goes.messages += doc.turns!.length; continue; }
      const type = doc.row.type as string;
      goes.records[type] = (goes.records[type] ?? 0) + 1;
      if (doc.trashed) goes.trashed++;
    }
    return { goes, stays };
  }

  start(input: SyncStart): Promise<void> {
    return this.oneByOne(() => this.turnOn(input));
  }

  private async turnOn({ dir, passphrase, name, kinds: wanted, seen }: SyncStart): Promise<void> {
    this.available();
    await this.current;
    const kinds = kindsIn(wanted), refuseWhenOn = () => { if (this.stored()?.on) throw told(Error, "Stale choice: sync is already on."); };
    refuseWhenOn();
    this.refuseTeam();
    assertNotIncognito(this.db);
    const at = await this.place(dir), folder = new SyncFolder(at), there = await folder.state(), stale = () => told(Error, "Stale choice: the sync folder is not as it was when you looked at it. Look at it again.");
    if (at !== dir || there === "wait" || this.seal({ dir: at, there, kinds }, await folder.keySum()) !== seen) throw stale();
    const lost = (folder?: string) => {
      if (this.stored()?.folder !== folder && this.db.sqlite.prepare("SELECT 1 FROM sync_conflicts").get()) throw told(Error, "Settle the open conflicts of the other sync folder first. In this one, they would be lost.");
    };
    // Before a key is made for nothing.
    if (there === "new") lost();
    const run = this.stored()?.run, key = await (there === "new" ? folder.create(passphrase) : folder.open(passphrase));
    const before = this.stored(), known = before?.folder === key.folder, numbers = known ? (await folder.list(before.device)).numbers : [], secret = randomUUID();
    await this.credentials.add(secret, key.identity);
    try {
      this.db.transaction(() => {
        refuseWhenOn();
        assertNotIncognito(this.db);
        // Another window has said yes and taken it back meanwhile.
        if (this.stored()?.run !== run) throw stale();
        lost(key.folder);
        // The same device goes on, unless a file is there that it did not write.
        if (known && (numbers.at(-1) ?? 0) >= before.next) this.renew(before, "copied");
        if (!known) this.db.sqlite.exec("DELETE FROM sync_items; DELETE FROM sync_devices; DELETE FROM sync_changed; DELETE FROM sync_links");
        const { device, next, base, bytes, rewrite, had = [] } = known ? this.stored()! : { device: randomUUID(), next: 1, base: 1, bytes: 0, rewrite: false };
        const now = new Date().toISOString(), workspace = workspaceKey(this.db);
        this.db.setSetting(SYNC_KEY, {
          on: true, yes: { at: now, dir: at, folder: key.folder, device, workspace, home: homeOf(this.db), kinds },
          run: randomUUID(), dir: at, folder: key.folder, sum: key.sum, name: name.trim().slice(0, 80) || hostname(), secret, workspace, since: now,
          device, next, base, bytes, rewrite: rewrite || had.some((kind) => !kinds.includes(kind)),
        } satisfies Stored);
        this.contents.watch(true);
        this.lookAnew(device, kinds.filter((kind) => !had.includes(kind)));
      });
    } catch (error) {
      await this.credentials.forget(secret);
      throw error;
    }
    this.problem = undefined;
  }

  /** Everything counts as changed, also what was deleted while nobody watched. What is newly chosen goes out whole, and what the others had said about it is read again. */
  private lookAnew(device: string, added: readonly SyncKind[]): void {
    this.contents.noteAll();
    this.db.sqlite.exec("INSERT OR IGNORE INTO sync_changed SELECT kind, id FROM sync_items WHERE hash IS NOT NULL");
    if (!added.length) return;
    this.db.sqlite.prepare("UPDATE sync_items SET source = ?, waits = 1 WHERE kind IN (SELECT value FROM json_each(?))").run(device, JSON.stringify(added));
    this.db.sqlite.exec("UPDATE sync_devices SET done = 0");
  }

  /** Less than before counts at once, also in the middle of a run, and needs nothing shown. More needs a look and a yes to exactly that. */
  async change({ kinds: wanted, seen }: { kinds: readonly SyncKind[]; seen?: string }): Promise<void> {
    this.available();
    const kinds = kindsIn(wanted), off = () => told(Error, "Stale choice: sync is off now."), before = this.stored();
    if (!before?.on) throw off();
    const more = kinds.some((kind) => !before.yes!.kinds.includes(kind)), key = more ? await new SyncFolder(before.dir).keySum() : undefined;
    this.db.transaction(() => {
      const now = this.stored();
      if (!now?.on || !now.yes) throw off();
      const had = now.yes.kinds, added = kinds.filter((kind) => !had.includes(kind));
      if (added.length) {
        assertNotIncognito(this.db);
        if (key !== now.sum || this.seal({ dir: now.dir, there: "on", kinds }, key) !== seen) throw told(Error, "Stale choice: the sync folder is not as it was when you looked at it. Look at it again.");
      }
      // Another run, so that the one of before does not write what it had collected.
      this.save({ run: randomUUID(), yes: { ...now.yes, kinds, ...(added.length && { at: new Date().toISOString() }) }, rewrite: now.rewrite || had.some((kind) => !kinds.includes(kind)) });
      if (added.length) this.lookAnew(now.device, added);
    });
    await this.current;
  }

  /** What is on this device stays. With `remove`, its files leave the folder, and the other devices keep what they have. */
  async stop({ remove }: { remove: boolean }): Promise<void> {
    if (this.options.disabled) { if (remove) throw new StoppedError("Device sync is not available in this build."); return; }
    const stored = this.stored();
    if (!stored) return;
    // At once, and not after what is running: that ends by itself when it sees this.
    this.db.transaction(() => { this.save({ on: false, stopped: undefined, yes: undefined, run: randomUUID(), ...(stored.yes && { had: stored.yes.kinds }) }); this.contents.watch(false); });
    [this.problem, this.waiting, this.others] = [undefined, [], 0];
    await this.credentials.forget(stored.secret);
    await this.current;
    if (remove) await this.oneByOne(() => this.takeFilesAway(stored));
  }

  private async takeFilesAway({ dir, sum, device }: Stored): Promise<void> {
    const folder = new SyncFolder(dir), now = this.stored();
    if (!now || now.on || now.device !== device) return;
    if (await folder.keySum() !== sum) throw told(Error, "Sync is off. The sync folder cannot be reached now, so the files of this device are still in it.");
    await folder.removeDevice(device);
    this.db.transaction(() => { this.save({ bytes: 0, base: now.next, rewrite: true }); this.db.sqlite.exec("UPDATE sync_items SET published = NULL"); });
  }

  private oneByOne<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.changing.catch(() => {}).then(work);
    this.changing = mine;
    return mine;
  }

  // The work

  /** Takes over what the others have changed, and writes down what was changed here. A problem is in the status. */
  run(): Promise<void> {
    if (this.options.disabled) return Promise.resolve();
    this.current ??= this.work().then(() => { this.problem = undefined; }, (error: unknown) => {
      if (!(error instanceof StoppedError)) this.problem = problemOf(error);
    }).finally(() => { this.current = undefined; });
    return this.current;
  }

  /** What is running stops at the next step. */
  async close(): Promise<void> {
    this.closed = true;
    await this.current;
    await this.forgetting;
  }

  /** The state of now, for as long as the yes from the beginning holds. */
  private still(run: string): Stored {
    const stored = this.closed ? null : this.stored();
    if (!stored?.on || stored.run !== run) throw new StoppedError();
    return stored;
  }

  private async work(): Promise<void> {
    const stored = this.closed ? null : this.stored();
    // Nothing of this computer goes anywhere by itself while the user is incognito.
    if (!stored?.on || isIncognito(this.db)) return;
    this.refuseTeam();
    const { run } = stored, folder = new SyncFolder(stored.dir), identity = await this.credentials.get(stored.secret);
    if (!identity) throw told(Error, "The key of the sync folder is not on this device any more. Turn sync off, and join the folder again.");
    const key: SyncKey = { identity, folder: stored.folder }, sum = await folder.keySum();
    if (sum !== undefined && await realpath(stored.dir).catch(() => undefined) !== stored.dir) throw told(Error, "The sync folder leads to another place now than when you said yes, so nothing was read or written there. Turn sync off, and choose the folder again.");
    if (sum === undefined) throw told(Error, "The sync folder cannot be reached, or its key file is not there. Solum tries again.");
    if (sum !== stored.sum) throw told(Error, "The sync folder has another key now, such as when two devices have set it up at the same time. Turn sync off, and join the folder again.");
    try {
      await this.checkOwn(run, folder);
      await this.settleChanged(run);
      await this.pull(run, folder, key);
      this.db.transaction(() => { this.still(run); this.contents.placeLinks(); });
      // Once more when something was deleted for good while its last version was on its way out.
      do await this.push(run, folder, key); while (this.still(run).rewrite);
      this.db.transaction(() => { this.still(run); this.save({ lastAt: new Date().toISOString() }); });
    } finally {
      if (!this.closed) this.tidy();
    }
  }

  /** Deleted for good means here too that it is not left in a free part of the database. */
  private tidy(): void {
    this.db.removeDeletedFiles({ scrub: false });
    this.db.flushScrub();
  }

  /** The files of this device are what the others know of it, so they are looked at first. */
  private async checkOwn(run: string, folder: SyncFolder): Promise<void> {
    const { device } = this.still(run), { numbers, away, bytes } = await folder.list(device), now = this.still(run);
    if ((numbers.at(-1) ?? 0) >= now.next) { this.renew(now, "copied"); throw new StoppedError(); }
    const there = new Set(numbers);
    let whole = 0, gap = false;
    for (let number = now.base; number < now.next; number++) { whole += bytes.get(number) ?? 0; gap ||= !there.has(number); }
    const { live } = this.db.sqlite.prepare("SELECT coalesce(sum(size), 0) AS live FROM sync_items WHERE source = ? AND waits = 0").get(device) as { live: number };
    if (gap || (!away.size && whole !== now.bytes) || now.bytes > 2 * live + this.options.slackBytes) this.save({ rewrite: true });
  }

  private async settleChanged(run: string): Promise<void> {
    for (;;) {
      const left = this.db.transaction(() => {
        const { device } = this.still(run), some = this.db.sqlite.prepare("SELECT kind, id FROM sync_changed LIMIT 200").all();
        for (const { kind, id } of some) this.settle(device, kind as SyncKind, id as string);
        return some.length;
      });
      if (!left) return;
      await pause();
    }
  }

  private async pull(run: string, folder: SyncFolder, key: SyncKey): Promise<void> {
    const { ids, others } = await folder.devices(), waiting: SyncWait[] = [];
    let foreign = others;
    for (const id of ids) {
      const listing = await folder.list(id);
      foreign += listing.others;
      if (id === this.still(run).device) continue;
      const wait = await this.readDevice(run, folder, key, id, listing);
      if (wait) waiting.push(wait);
    }
    [this.waiting, this.others] = [waiting, foreign];
  }

  private nameOf(id: string): string {
    return this.db.sqlite.prepare("SELECT name FROM sync_devices WHERE id = ?").get(id)?.name as string | undefined ?? id.slice(0, 8);
  }

  private doneWith(id: string): number {
    return this.db.sqlite.prepare("SELECT done FROM sync_devices WHERE id = ?").get(id)?.done as number | undefined ?? 0;
  }

  /** Each file as a whole and in its order. Where that does not go on, everything behind it waits. */
  private async readDevice(run: string, folder: SyncFolder, key: SyncKey, id: string, { numbers, away }: Listing): Promise<SyncWait | undefined> {
    const there = new Set(numbers), last = numbers.at(-1) ?? 0;
    const read = async (number: number) => away.has(number) ? "away" : !there.has(number) ? "missing" : folder.read(key, id, number).catch((error: unknown): WaitReason => {
      if (error instanceof UnreadableError) return "unreadable";
      if (error instanceof NewerFormatError) return "newer";
      throw error;
    });
    for (let before = this.doneWith(id); before < last; before = this.doneWith(id)) {
      let number = before + 1, file = await read(number);
      if (file === "missing" || file === "unreadable") {
        // The device may have written everything anew since, and then says so in each file.
        const newest = await read(last), base = typeof newest === "string" ? 0 : newest.head.base;
        if (base > number && there.has(base)) file = await read(number = base);
      }
      if (typeof file === "string") return { device: this.nameOf(id), file: number, reason: file };
      const { head, changes } = file;
      try {
        this.db.transaction(() => {
          const { device, yes } = this.still(run);
          for (const change of changes) this.take(change, id, device, yes!.kinds);
          this.db.sqlite.prepare("INSERT INTO sync_devices (id, name, done, at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (id) DO UPDATE SET name = ?2, done = ?3, at = ?4").run(id, head.name, number, head.at);
        });
      } catch (error) {
        if (error instanceof StoppedError) throw error;
        // Such as a meeting that is being recorded here, and was deleted there.
        return { device: head.name, file: number, reason: "here", problem: problemOf(error) };
      }
      await pause();
    }
    return undefined;
  }

  private async push(run: string, folder: SyncFolder, key: SyncKey): Promise<void> {
    const { device, name } = this.still(run), alive = [device], may = () => void this.still(run);
    for (const id of (await folder.devices()).ids) if ((await folder.list(id)).numbers.length) alive.push(id);
    this.db.transaction(() => {
      const now = this.still(run);
      // The rules can have changed, or the program knows more secrets now. So what was held back is asked about each time.
      this.db.sqlite.exec("UPDATE sync_items SET waits = 1, held = NULL WHERE held IS NOT NULL");
      // A device that has left took its files along. A new one still needs to find what was in them.
      this.db.sqlite.prepare("UPDATE sync_items SET source = ?1, waits = 1 WHERE source NOT IN (SELECT value FROM json_each(?2))").run(device, JSON.stringify(alive));
      if (!now.rewrite) return;
      this.save({ rewrite: false, base: now.next, bytes: 0 });
      this.db.sqlite.exec("UPDATE sync_items SET published = NULL");
      this.db.sqlite.prepare("UPDATE sync_items SET waits = 1 WHERE source = ?").run(device);
    });
    for (;;) {
      const { number, base, changes } = this.db.transaction(() => { const { next, base, yes } = this.still(run); return { number: next, base, changes: this.collect(device, yes!.kinds) }; });
      if (!changes.length) break;
      const file = await folder.seal(key, device, number, { name, base, at: new Date().toISOString() } satisfies Head, changes);
      this.db.transaction(() => this.noteWritten(this.still(run), number, changes, file.length));
      try {
        await folder.write(device, number, file, may);
      } catch (error) {
        this.noteNotWritten(device, number, file.length);
        throw error;
      }
    }
    // What is still needed is written by now.
    const { base } = this.still(run);
    await folder.remove(device, (await folder.list(device)).numbers.filter((number) => number < base), may);
  }

  /** What has to go out, as it is at this moment and together with its version. The one place that decides what leaves. */
  private collect(device: string, kinds: readonly SyncKind[]): Change[] {
    const changes: Change[] = [], rules = this.options.rules(), stays = this.db.sqlite.prepare("UPDATE sync_items SET waits = 0, held = ? WHERE kind = ? AND id = ?");
    this.db.sqlite.prepare("UPDATE sync_items SET waits = 0 WHERE waits = 1 AND kind NOT IN (SELECT value FROM json_each(?))").run(JSON.stringify(kinds));
    let size = 0;
    for (;;) {
      const some = this.rows("waits = 1 ORDER BY kind DESC, id LIMIT 1000");
      for (const { kind, id, shared } of some) {
        const settled = this.settle(device, kind, id), held = settled?.doc && heldBack(kind, settled.doc, rules);
        if (!settled || held || (!settled.doc && !shared)) { stays.run(held || null, kind, id); continue; }
        changes.push({ kind, id, version: settled.item.version, doc: settled.doc });
        size += Buffer.byteLength(JSON.stringify(settled.doc));
        if (size >= this.options.fileBytes) return changes;
      }
      if (changes.length || !some.length) return changes;
    }
  }

  /** Before it is written. After a stop in between, the number is missing in the folder, and then everything is written anew. */
  private noteWritten(now: Stored, number: number, changes: readonly Change[], bytes: number): void {
    const wrote = this.db.sqlite.prepare("UPDATE sync_items SET published = ?, size = ?, source = ?, shared = 1 WHERE kind = ? AND id = ?");
    // What was changed again meanwhile goes out once more.
    const done = this.db.sqlite.prepare("UPDATE sync_items SET waits = 0 WHERE kind = ? AND id = ? AND version = ?");
    this.save({ next: number + 1, bytes: now.bytes + bytes });
    for (const { kind, id, version, doc } of changes) {
      wrote.run(number, Buffer.byteLength(JSON.stringify(doc)), now.device, kind, id);
      done.run(kind, id, JSON.stringify(version));
      if (doc && this.item(kind, id).hash === null) this.save({ rewrite: true });
    }
  }

  /** The number is free again. */
  private noteNotWritten(device: string, number: number, bytes: number): void {
    this.db.transaction(() => {
      const now = this.stored();
      if (now?.device !== device || now.next !== number + 1) return;
      this.save({ next: number, bytes: now.bytes - bytes });
      this.db.sqlite.prepare("UPDATE sync_items SET waits = 1 WHERE published = ?").run(number);
    });
  }

  // What the user decides

  private shown(row: Record<string, unknown>): SyncConflict {
    const kind = row.kind as SyncKind, item = row.item_id as string, mine = this.contents.read(kind, item) ?? null, theirs = JSON.parse(row.content as string) as SyncDoc | null;
    return {
      id: row.id as number, kind, title: String((mine ?? theirs)?.row.title ?? ""), device: this.nameOf(row.device as string), foundAt: row.found_at as string,
      ...(!mine ? { gone: "mine" as const } : !theirs ? { gone: "theirs" as const } : {}), ...(!theirs && this.contents.hasUnsent(kind, item) && { unsent: true as const }),
      differences: mine && theirs ? differences(mine, theirs) : [], mineAt: (mine?.row.updated_at ?? null) as string | null, theirsAt: (theirs?.row.updated_at ?? null) as string | null,
      seen: createHash("sha256").update(JSON.stringify([mine && hashOf(mine), row.version, row.content])).digest("hex"),
    };
  }

  /** Counts for exactly the two versions that were shown. It goes to the other devices like any change. */
  resolve(id: number, keep: SyncChoice, seen: string): void {
    this.available();
    this.db.transaction(() => {
      const row = this.db.sqlite.prepare("SELECT * FROM sync_conflicts WHERE id = ?").get(id);
      if (!row || this.shown(row).seen !== seen) throw told(Error, "Stale choice: one of the two versions has changed since you looked. Look at them again.");
      const kind = row.kind as SyncKind, item = row.item_id as string, theirs = JSON.parse(row.content as string) as SyncDoc | null, { device } = this.stored()!;
      const settled = this.settle(device, kind, item), before = settled?.item ?? this.item(kind, item);
      if (keep === "both") {
        if (!settled?.doc || !theirs || settled.doc.trashed || theirs.trashed) throw told(TypeError, "Only one of the two can stay, because the other one is deleted.");
        const copy = randomUUID();
        this.contents.write(kind, copy, { ...theirs, row: { ...theirs.row, id: copy } });
      }
      if (keep === "theirs") this.apply(kind, item, theirs);
      this.db.sqlite.prepare("DELETE FROM sync_conflicts WHERE id = ?").run(id);
      const version = bumped(merged(before.version, JSON.parse(row.version as string) as Version), device);
      this.dropSeen(kind, item, version);
      this.set(kind, item, { version, hash: this.hashHere(kind, item), source: device, waits: 1, excluded: 0 });
      if (keep === "theirs") this.goneFromHere(before, theirs);
    });
    this.tidy();
  }

  /**
   * Removes the files of a device that is not used any more, such as a lost one. What this one has read there goes into its own files
   * first. A device that is still in use writes its files again.
   */
  async forget(id: string): Promise<void> {
    this.available();
    const unread = () => told(Error, "Not everything of this device was read yet, so its files stay.");
    await this.run();
    const stored = this.stored();
    if (!stored?.on || !this.doneWith(id) || id === stored.device) throw told(TypeError, "This device is not in the sync folder.");
    const folder = new SyncFolder(stored.dir), { numbers } = await folder.list(id);
    if (this.problem || (numbers.at(-1) ?? 0) > this.doneWith(id)) throw unread();
    this.db.sqlite.prepare("UPDATE sync_items SET source = ?, waits = 1 WHERE source = ?").run(stored.device, id);
    await this.run();
    if (this.problem || this.db.sqlite.prepare("SELECT 1 FROM sync_items WHERE waits = 1").get()) throw unread();
    this.still(stored.run);
    await folder.remove(id, numbers);
    if (!(await folder.list(id)).numbers.length) await folder.removeDevice(id);
    this.db.sqlite.prepare("DELETE FROM sync_devices WHERE id = ?").run(id);
  }

  status(): SyncStatus {
    if (this.options.disabled) return { unavailable: true, on: false, kinds: [], held: { excluded: 0, secret: 0 }, files: 0, bytes: 0, dir: "", name: "", suggestedName: hostname(), running: false, toSend: 0, waiting: [], excluded: 0, others: 0, devices: [], conflicts: [], conflictCount: 0, filesThere: false };
    const stored = this.stored(), yes = stored && this.agreed(stored), ofKinds = `kind IN (${SYNC_KINDS.filter((kind) => yes?.kinds.includes(kind)).map((kind) => `'${kind}'`).join(", ")})`, count = (sql: string) => this.db.sqlite.prepare(`SELECT count(*) AS n FROM ${sql}`).get()!.n as number;
    return {
      on: !!yes, kinds: yes?.kinds ?? [], ...(yes && { agreedAt: yes.at }), dir: stored?.dir ?? "", name: stored?.name ?? "", suggestedName: hostname(), ...(stored?.on && { since: stored.since }), ...(stored?.lastAt && { lastAt: stored.lastAt }),
      running: this.current !== undefined, ...(yes && isIncognito(this.db) && { resting: true as const }), ...(stored?.stopped && { stopped: stored.stopped }), ...(this.problem && { problem: this.problem }),
      toSend: stored?.on ? count(`(SELECT kind, id FROM sync_changed WHERE ${ofKinds} UNION SELECT kind, id FROM sync_items WHERE waits = 1 AND ${ofKinds})`) : 0,
      waiting: this.waiting, excluded: count("sync_items WHERE excluded = 1"), held: { excluded: count("sync_items WHERE held = 'excluded'"), secret: count("sync_items WHERE held = 'secret'") }, others: this.others,
      devices: this.db.sqlite.prepare("SELECT id, name, at FROM sync_devices ORDER BY name, id").all().map((row) => ({ id: row.id as string, name: row.name as string, at: row.at as string })),
      conflicts: this.db.sqlite.prepare("SELECT * FROM sync_conflicts ORDER BY id LIMIT 20").all().map((row) => this.shown(row)), conflictCount: count("sync_conflicts"),
      filesThere: !!stored && stored.bytes > 0, files: stored?.bytes ? stored.next - stored.base : 0, bytes: stored?.bytes ?? 0,
    };
  }
}

/** Every two minutes, when the user has turned it on. */
export function startSync(sync: FolderSync, { intervalMs = 120_000 }: { intervalMs?: number } = {}): () => Promise<void> {
  const timer = setInterval(() => void sync.run(), intervalMs);
  timer.unref();
  void sync.run();
  return async () => {
    clearInterval(timer);
    await sync.close();
  };
}
