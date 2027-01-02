import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { buildQuickCaptureRecord } from "../capture/quickCapture.js";
import { Outages } from "../connectors/outages.js";
import { ChangeReceipts } from "../db/changeReceipts.js";
import { addColumn, type OneDb } from "../db/oneDb.js";
import { applyView, beginsAt, dayOf, dayStartOf, DEFAULT_VIEW, isWithinDays } from "../db/recordViews.js";
import { Credentials } from "../security/credentials.js";
import { DueReminders } from "../reminders/due.js";
import { PermissionStore } from "../security/permissions.js";
import { told } from "../texts.js";
import type { OneDbRecord, RecordStatus } from "../types.js";
import { DEVICE_FILE_LIMITS, deviceNoteId, DeviceFiles, type DeviceFileState, type NewDeviceFile } from "./deviceFiles.js";
import { DeviceQuestions } from "./deviceQuestions.js";
import { DeviceRecords, NO_READS, readsOf, type DeviceReads, type DeviceRecord } from "./deviceRecords.js";

/**
 * The user's own phones and other devices, and how one is let in:
 *
 *   code -> asks with it, once -> waits, with a number that both show -> the user says yes -> device
 *
 * The code and those that wait are only in memory. So a restart, a restore and closing the door end them, and nothing of them is
 * ever written down. Of a device, the database has a hash of its token.
 *
 * A device that is let in can ask for more, and only the user says yes to that too, in the app. Its token and its id stay.
 */
const TABLES = `
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  -- SHA-256 of the token, never the token.
  token_hash TEXT NOT NULL,
  -- What it may do, as JSON. Exactly what the user has said yes to.
  may TEXT NOT NULL,
  paired_at INTEGER NOT NULL,
  last_seen_at INTEGER
);
-- What a device has asked to be changed, by a hash of the device, its key and the change. So the same request again changes nothing.
CREATE TABLE IF NOT EXISTS device_requests (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE
);`;
const DOOR_KEY = "devices.door";
export const DEVICE_HOME_KEY = "devices.home";
export const DEVICES_PORT = 47824;

const MINUTE = 60_000;
export const DEVICE_LIMITS = {
  devices: 10, waiting: 5, name: 60,
  /** How long a code is good, and how long a device waits for a yes. */
  codeMs: 5 * MINUTE, waitMs: 5 * MINUTE,
  /** How long the user is not asked again about a right, after no yes to it or after it was taken away. */
  restMs: 60 * MINUTE,
  /** In characters. */
  note: 20_000, key: 200,
  /** Of the list of what is due. */
  due: 200,
  /** Of the list of the next days, today included. */
  days: 14, ahead: 500,
  /** How many requests of one device are known again. */
  requests: 1_000,
  /** Of a question, in characters, and how many of one device can wait at a time. */
  question: 20_000, open: 5,
  /** In 24 hours, of all devices together: what it is until the user changes it, and the most. */
  questions: 50, mostQuestions: 1_000,
} as const;

/** All that a device can be allowed. Nothing else has a route on its port. */
export const DEVICE_RIGHTS = ["note", "today", "done", "ahead", "files", "chat", "records", "change"] as const;
export type DeviceRight = typeof DEVICE_RIGHTS[number];

export interface DeviceDoor {
  enabled: boolean; port: number;
  /** The https address that leads to the port, such as from Tailscale Serve. */
  address: string;
  /** How many questions all devices together can ask in 24 hours. */
  questions: number;
  /** Whether this computer is kept from falling asleep while devices are let in. */
  awake: boolean;
}
/** The second way in, from the network at home. The computer listens there only in a network that is in `networks`. */
export interface DeviceHome {
  on: boolean;
  /** The name of its private key in `Credentials`, never the key. It stays when the way is closed, so that paired devices know the computer again. */
  key: string;
  /** Goes into the mark of each network, so that nobody reads from a mark which network it is. */
  salt: string;
  /** The marks of the networks to which the user has said yes. */
  networks: string[];
  /** Another network, in which it is closed now. For the notice. */
  away?: { id: string; since: string };
}
/** How a device reaches this computer in the network at home, and by what it knows it. */
export interface HomeReach { /** Each as `192.168.1.23:47824`. */ at: string[]; /** SHA-256 of the public key, in Base64url. */ key: string }
export interface Device {
  id: string; name: string; may: DeviceRight[];
  /** Of each right that it has. */
  since: Partial<Record<DeviceRight, string>>;
  /** What it has asked for and may not do. The user can allow it at any time. */
  mayNot: DeviceRight[];
  /** Which records it may see, once it has the right `records`. */
  reads: DeviceReads;
  pairedAt: string; lastSeenAt?: string;
}
/** `name` is what the device calls itself, so anybody can choose it. `check` is shown on the device too. */
export interface WaitingDevice { id: string; name: string; may: DeviceRight[]; check: string; until: string }
/** The question about more rights for a device that is let in. The `id` stands for exactly these rights. */
export interface DeviceWish { id: string; device: string; name: string; may: DeviceRight[]; more: DeviceRight[]; until: string }
/** What is true of a task now. `missing` is also something that is no task. */
export type DeviceTaskState = "open" | "done" | "archived" | "trash" | "missing";
export interface DueItem { id: string; type: "task" | "event"; title: string; dueAt?: string; startAt?: string; overdue: boolean; /** Its calendar or task list cannot be read since then, so it can have changed there. */ lastRead?: string; /** When the device is to tell it by itself, see `DueReminders.moments`. */ tell?: string }
/**
 * One of the next two weeks. A whole day has its date only, `YYYY-MM-DD`, wherever the device is. Everything else is a moment, and `timeZone`
 * is the one that its calendar has for it.
 */
export interface AheadItem { id: string; type: "task" | "event"; title: string; allDay: boolean; dueAt?: string; startAt?: string; endAt?: string; timeZone?: string; done: boolean; /** As with `DueItem`. */ lastRead?: string; tell?: string }
export interface Ahead {
  day: string; timeZone: string;
  /** Everything from today on that begins before this moment is in the list, and nothing is said about what comes later. */
  until: string;
  items: AheadItem[];
  /** The list was too long, so it ends earlier than after two weeks. */
  more: boolean;
}

/** Of one device, for the log of permissions. */
export const devicePermission = (id: string) => `device:${id}`;

const hash = (text: string) => createHash("sha256").update(text).digest();
const iso = (ms: unknown) => new Date(ms as number).toISOString();
/** With a beginning by which programs that look for secrets can know it. */
const secret = (what: "pair" | "device") => `solum_${what}_${randomBytes(32).toString("base64url")}`;
/** One line without what is not seen or turns the text around, because the user decides by it. */
const nameOf = (text: string) => text.replace(/[\p{C}\p{Z}\s]+/gu, " ").trim();

export class Devices {
  private code?: { hash: Buffer; from: number };
  private readonly asked = new Map<string, WaitingDevice & { hash: Buffer; from: number }>();
  /** What devices send with a note. */
  readonly files: DeviceFiles;
  /** What devices ask in the Home chat. */
  readonly questions: DeviceQuestions;
  /** What devices may read in One DB, and change there. */
  readonly records: DeviceRecords;
  /** Where the private key for the network at home is, see `DeviceHome`. */
  readonly homeKeys: Credentials;
  /** One for each device, by its id. */
  private readonly wished = new Map<string, { id: string; more: DeviceRight[]; from: number }>();
  /** Since when the user is not asked, by the device and the right. */
  private readonly rests = new Map<string, number>();

  constructor(private readonly db: OneDb, private readonly now: () => number = () => Date.now()) {
    db.sqlite.exec(TABLES);
    // Since when it has each right, as JSON, and null for one that it only has asked for. A device of before has none, and has had all since it was paired.
    addColumn(db, "devices", "rights", "TEXT");
    // Which kinds and tags of records the user has chosen for it, as JSON. Null is none.
    addColumn(db, "devices", "reads", "TEXT");
    this.files = new DeviceFiles(db, now, (device) => this.used(device));
    this.questions = new DeviceQuestions(db, now);
    this.homeKeys = new Credentials(db.workspaceDir, "credentials-devices");
    this.records = new DeviceRecords(db, {
      reads: (id) => this.get(id)?.reads ?? NO_READS, deciding: () => this.list().flatMap(({ reads }) => reads.tags ?? []),
      once: (id, request) => this.once(id, request), used: (device) => this.used(device),
    });
  }

  // The user, in the app

  door(): DeviceDoor { return { enabled: false, port: DEVICES_PORT, address: "", questions: DEVICE_LIMITS.questions, awake: false, ...this.db.getSetting<Partial<DeviceDoor>>(DOOR_KEY) }; }

  /** When the way in changes, a code of before is worth nothing, and who waits has to ask again. */
  setDoor(change: Partial<DeviceDoor>): void {
    const door = { ...this.door(), ...change };
    if ("enabled" in change || "port" in change || "address" in change) this.forget();
    this.db.setSetting(DOOR_KEY, door);
  }

  home(): DeviceHome | undefined { return this.db.getSetting<DeviceHome>(DEVICE_HOME_KEY) ?? undefined; }

  setHome(home: DeviceHome): void {
    // A code names the ways that there were, so it ends with one.
    if (home.on !== !!this.home()?.on) this.forget();
    this.db.setSetting(DEVICE_HOME_KEY, home);
  }

  forget(): void { this.code = undefined; this.asked.clear(); this.wished.clear(); }

  /**
   * The only code that is good from now on. It is in this one answer and nowhere else. `v` is what an app must understand at least: with an
   * https address it is 1, as ever, and an app that knows nothing of the network at home goes there. Without one, only a newer app can use it.
   */
  newCode(home?: HomeReach): { text: string; until: string } {
    const { enabled, address } = this.door(), value = secret("pair"), from = this.now();
    if (!enabled) throw told(TypeError, "First let devices in.");
    if (!address && !home?.at.length) throw told(TypeError, "First give the address at which your devices reach this computer, or let them in from your home network.");
    this.roomFor();
    this.code = { hash: hash(value), from };
    const ways = [...(address ? [["address", address]] : []), ...(home?.at.length ? [...home.at.map((at) => ["home", at]), ["key", home.key]] : [])];
    return { text: `solum://pair?${new URLSearchParams([["v", address ? "1" : "2"], ...ways, ["secret", value]])}`, until: iso(from + DEVICE_LIMITS.codeMs) };
  }

  /** Until when the code of now is good. */
  codeUntil(): string | undefined { this.settle(); return this.code && iso(this.code.from + DEVICE_LIMITS.codeMs); }

  waiting(): WaitingDevice[] { this.settle(); return [...this.asked.values()].map(({ hash: _, from: __, ...device }) => device); }

  list(): Device[] { return this.db.sqlite.prepare("SELECT * FROM devices ORDER BY paired_at, rowid").all().map(toDevice); }

  get(id: string): Device | null { return this.list().find((device) => device.id === id) ?? null; }

  /** The yes of the user to exactly this one, with what was shown or a part of it. Null when it does not wait any more. */
  allow(id: string, chosen?: readonly DeviceRight[]): Device | null {
    this.settle();
    const device = this.asked.get(id);
    if (!device) return null;
    const may = partOf(device.may, chosen), at = this.now();
    this.roomFor();
    this.db.sqlite.prepare("INSERT INTO devices (id, name, token_hash, may, paired_at, rights) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, device.name, device.hash.toString("hex"), JSON.stringify(may), at, JSON.stringify(Object.fromEntries(device.may.map((right) => [right, may.includes(right) ? at : null]))));
    this.asked.delete(id);
    return this.get(id);
  }

  refuse(id: string): boolean { return this.asked.delete(id); }

  /** Its token is worth nothing from this moment on. */
  end(id: string): boolean {
    this.wished.delete(id);
    const ended = this.db.transaction(() => { this.questions.hold(id); return this.db.sqlite.prepare("DELETE FROM devices WHERE id = ?").run(id).changes > 0; });
    this.files.sweep();
    return ended;
  }

  /** What devices that are let in ask for. */
  wishes(): DeviceWish[] {
    this.settle();
    return this.list().flatMap(({ id: device, name, may }) => {
      const wish = this.wished.get(device);
      return wish ? [{ id: wish.id, device, name, may, more: wish.more, until: iso(wish.from + DEVICE_LIMITS.waitMs) }] : [];
    });
  }

  /** The yes of the user to exactly this question, or to a part of it. Null when it does not wait any more. */
  allowMore(id: string, chosen?: readonly DeviceRight[]): Device | null {
    const wish = this.wishes().find((one) => one.id === id);
    if (!wish) return null;
    const yes = partOf(wish.more, chosen);
    this.wished.delete(wish.device);
    for (const right of wish.more) if (!yes.includes(right)) this.rest(wish.device, right);
    return this.change(wish.device, yes, true);
  }

  refuseMore(id: string): boolean {
    const wish = this.wishes().find((one) => one.id === id);
    if (!wish) return false;
    this.wished.delete(wish.device);
    for (const right of wish.more) this.rest(wish.device, right);
    return true;
  }

  /** One right of a device that is let in, by the switch of the user. Only what it once has asked for can be allowed. Null when there is no such device. */
  setRight(id: string, right: DeviceRight, on: boolean): Device | null {
    const device = this.get(id);
    if (!device) return null;
    if (on && !device.may.includes(right) && !device.mayNot.includes(right)) throw new TypeError("This device has not asked for that.");
    const changed = this.change(id, [right], on);
    if (!on && right === "files") this.files.sweep();
    return changed;
  }

  /** Which records a device may see. It counts at once, and it has to have the right too. Null when there is no such device. */
  setReads(id: string, reads: { kinds: readonly string[]; tags: readonly string[] | null }): Device | null {
    this.db.sqlite.prepare("UPDATE devices SET reads = ? WHERE id = ?").run(JSON.stringify(readsOf(reads)), id);
    return this.get(id);
  }

  private change(id: string, rights: readonly DeviceRight[], on: boolean): Device | null {
    return this.db.transaction(() => {
      const device = this.get(id), at = this.now();
      if (!device) return null;
      const changed = rights.filter((right) => device.may.includes(right) !== on), log = new PermissionStore(this.db);
      const may = DEVICE_RIGHTS.filter((right) => (changed.includes(right) ? on : device.may.includes(right)));
      const since = Object.fromEntries([...device.may, ...device.mayNot, ...changed].map((right) => [right, !may.includes(right) ? null : changed.includes(right) ? at : Date.parse(device.since[right]!)]));
      this.db.sqlite.prepare("UPDATE devices SET may = ?, rights = ? WHERE id = ?").run(JSON.stringify(may), JSON.stringify(since), id);
      for (const right of changed) log.noteDeviceRight(on, { id, name: device.name }, right);
      if (!on && changed.includes("chat")) this.questions.hold(id);
      // What the switch has answered is no question any more, and what was taken away is not asked for at once again.
      const wish = this.wished.get(id);
      if (wish && on) {
        const more = wish.more.filter((right) => !may.includes(right));
        // Another question, so that a yes to the one that was shown is not one to this.
        if (!more.length) this.wished.delete(id); else if (more.length < wish.more.length) this.wished.set(id, { ...wish, id: randomUUID(), more });
      }
      if (!on) for (const right of changed) this.rest(id, right);
      return this.get(id);
    });
  }

  private rest(device: string, right: DeviceRight, from = this.now()) { this.rests.set(`${device} ${right}`, from); }

  // The device

  /**
   * A device that is let in wants to do more. The user is asked once about it, whatever comes in meanwhile, and not again for a while when
   * there is no yes. `again` is in how many milliseconds the user can be asked, when nothing of it may be asked now.
   */
  wish(id: string, wanted: readonly DeviceRight[]): { again?: number } {
    this.settle();
    const device = this.get(id);
    if (!device) return {};
    const more = DEVICE_RIGHTS.filter((right) => wanted.includes(right) && !device.may.includes(right)), waits = this.wished.get(id), at = this.now();
    if (!more.length || waits) return {};
    const resting = (right: DeviceRight) => this.rests.get(`${id} ${right}`), now = more.filter((right) => resting(right) === undefined);
    if (!now.length) return { again: Math.min(...more.map((right) => resting(right)! + DEVICE_LIMITS.restMs - at)) };
    this.wished.set(id, { id: randomUUID(), more: now, from: at });
    // So that the user finds it in the list when the time is over.
    if (now.some((right) => !device.mayNot.includes(right))) {
      const { rights } = this.db.sqlite.prepare("SELECT rights FROM devices WHERE id = ?").get(id)!;
      this.db.sqlite.prepare("UPDATE devices SET rights = ? WHERE id = ?").run(JSON.stringify({ ...Object.fromEntries(now.map((right) => [right, null])), ...parsed(rights) }), id);
    }
    return {};
  }

  /** Null when the secret is not the one of the code of now. A good one is used up, whatever becomes of the answer. */
  ask(given: string, { name: called, may }: { name: string; may: DeviceRight[] }): { id: string; token: string; check: string; until: string } | null {
    this.settle();
    const name = nameOf(called), rights = DEVICE_RIGHTS.filter((right) => may.includes(right));
    if (!name || name.length > DEVICE_LIMITS.name || !rights.length) throw new TypeError(`A device needs a name of at most ${DEVICE_LIMITS.name} characters and something that it may do.`);
    if (!this.code || !timingSafeEqual(hash(given), this.code.hash)) return null;
    this.code = undefined;
    // The oldest goes, so that whoever waits for nothing keeps nobody out.
    if (this.asked.size >= DEVICE_LIMITS.waiting) this.asked.delete(this.asked.keys().next().value!);
    const id = randomUUID(), token = secret("device"), from = this.now(), until = iso(from + DEVICE_LIMITS.waitMs), check = String(randomInt(1_000_000)).padStart(6, "0");
    this.asked.set(id, { id, name, may: rights, check, until, hash: hash(token), from });
    return { id, token, check, until };
  }

  /** The device that this token is good for at this moment. One that waits for the yes may nothing. */
  whose(token: string): { id: string; name: string; may: DeviceRight[]; waits: boolean } | null {
    this.settle();
    const given = hash(token), rows = this.db.sqlite.prepare("SELECT * FROM devices").all();
    let found: ReturnType<Devices["whose"]> = null;
    // Looks at all of them, so that the time says nothing about which one was close.
    for (const row of rows) if (timingSafeEqual(given, Buffer.from(row.token_hash as string, "hex"))) { const { id, name, may } = toDevice(row); found = { id, name, may, waits: false }; }
    for (const device of this.asked.values()) if (timingSafeEqual(given, device.hash)) found = { id: device.id, name: device.name, may: [], waits: true };
    return found;
  }

  /** `every` is for a device that asks again and again, so that not each time is written down. */
  seen(id: string, every = 0): void {
    this.db.sqlite.prepare("UPDATE devices SET last_seen_at = ?1 WHERE id = ?2 AND (last_seen_at IS NULL OR abs(?1 - last_seen_at) >= ?3)").run(this.now(), id, every);
  }

  /**
   * A note, as from the quick note of the app. `key` stands for this one note: the same request again, such as from a queue that has
   * heard no answer, saves nothing more. The id is made from both, so another text under the same key is not lost.
   */
  writeNote({ id: device, name }: Pick<Device, "id" | "name">, { text, key }: { text: string; key: string }): { saved: string } {
    checkKey(key);
    if (text.length > DEVICE_LIMITS.note) throw new TypeError(`A note can have at most ${DEVICE_LIMITS.note} characters.`);
    const note = buildQuickCaptureRecord({ type: "note", text: text.replaceAll("\0", "") });
    if (!note) throw new TypeError("text must not be empty.");
    const id = deviceNoteId(device, key, text);
    this.db.transaction(() => {
      const { sqlite } = this.db;
      if (sqlite.prepare("SELECT 1 FROM records WHERE id = ?1 UNION ALL SELECT 1 FROM trash WHERE json_extract(record, '$.id') = ?1").get(id)) return;
      this.db.createRecord({ ...note, id, properties: { device: name } });
      this.used({ id: device, name });
    });
    return { saved: id };
  }

  /** The words of a question, as they go into the chat. */
  readQuestion({ text, key }: { text: string; key: string }): string {
    checkKey(key);
    const words = text.replaceAll("\0", "").trim();
    if (!words || words.length > DEVICE_LIMITS.question) throw new TypeError(`text must have 1 to ${DEVICE_LIMITS.question} characters.`);
    return words;
  }

  /** The beginning of a file, see `DeviceFiles`. Its note is like the one of `writeNote`, and the same one when key and text are the same. */
  startFile(device: Pick<Device, "id" | "name">, file: NewDeviceFile): DeviceFileState {
    checkKey(file.key);
    if (file.note !== undefined) checkKey(file.note);
    if ((file.text?.length ?? 0) > DEVICE_LIMITS.note) throw new TypeError(`A note can have at most ${DEVICE_LIMITS.note} characters.`);
    if (!file.name.trim() || file.name.length > DEVICE_FILE_LIMITS.name) throw new TypeError(`name must have 1 to ${DEVICE_FILE_LIMITS.name} characters.`);
    return this.files.start(device, file);
  }

  /** See `DeviceRecords`. */
  changeRecord(device: Pick<Device, "id" | "name">, wanted: Parameters<DeviceRecords["change"]>[1]): DeviceRecord {
    checkKey(wanted.key);
    return this.records.change(device, wanted);
  }

  /** Open tasks and events up to the end of this day, by the clock of the phone that asked or else of this computer. Titles and times only. */
  dueToday(device: Pick<Device, "id" | "name">, timeZone?: string): { day: string; timeZone: string; items: DueItem[]; more: boolean } {
    const zone = timeZone !== undefined && isZone(timeZone) ? timeZone : undefined, now = new Date(this.now());
    const records = (["task", "event"] as const).flatMap((type) => this.db.listRecords({ type }));
    const all = (["overdue", "today"] as const).flatMap((due) => applyView(records, { ...DEFAULT_VIEW, due, sort: { field: "dueAt", direction: 1 } }, now, zone)
      .filter(({ status }) => status !== "done" && status !== "archived")
      .map(({ id, type, title, dueAt, startAt }): DueItem => ({ id, type: type as DueItem["type"], title, ...(dueAt && { dueAt }), ...(startAt && { startAt }), overdue: due === "overdue" })));
    const items = all.slice(0, DEVICE_LIMITS.due), lastReads = new Outages(this.db, this.now).lastReads(items.map(({ id }) => id));
    const tells = new DueReminders(this.db).moments(items.map(({ id }) => id), now);
    for (const item of items) {
      if (lastReads.has(item.id)) item.lastRead = lastReads.get(item.id)!;
      if (tells.has(item.id)) item.tell = tells.get(item.id)!;
    }
    this.used(device);
    return { ...clockOf(now, zone), items, more: all.length > DEVICE_LIMITS.due };
  }

  /**
   * Tasks and events of today and the thirteen days after it, done or not, by the clock of the phone that asked or else of this computer. Each time
   * of a row that repeats is a record of its own, up to half a year ahead, so it is here as the app shows it. Nothing of a text, a place or a person is even read.
   */
  ahead(device: Pick<Device, "id" | "name">, timeZone?: string): Ahead {
    const zone = timeZone !== undefined && isZone(timeZone) ? timeZone : undefined, now = new Date(this.now()), end = new Date(dayStartOf(now, DEVICE_LIMITS.days, zone));
    const dayPlus = (day: string, days: number) => new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
    const around = (at: Date, days: number) => zone ? dayPlus(dayOf(at, zone), days) : new Date(at.getTime() + days * 24 * 60 * MINUTE).toISOString().slice(0, 10);
    // Two days more on both sides, because a time can be written in any zone. What is exactly in it is decided below.
    const rows = this.db.sqlite.prepare(`SELECT id, type, title, status, due_at AS dueAt, start_at AS startAt, end_at AS endAt, json_extract(properties, '$.timeZone') AS timeZone FROM records
      WHERE type IN ('task', 'event') AND status <> 'archived' AND substr(COALESCE(due_at, start_at), 1, 10) <= ? AND substr(COALESCE(due_at, MAX(start_at, COALESCE(end_at, start_at))), 1, 10) >= ?`)
      .all(around(end, 2), around(now, -2)) as { [name: string]: string | null }[];
    const all = rows.map((row) => ({ ...row, dueAt: row.dueAt ?? undefined, startAt: row.startAt ?? undefined, endAt: row.endAt ?? undefined }) as Partial<OneDbRecord> & { timeZone: unknown })
      .filter((row) => isWithinDays(row, DEVICE_LIMITS.days, now, zone)).map((row) => ({ at: beginsAt(row, zone), row })).sort((a, b) => a.at - b.at || (a.row.id! < b.row.id! ? -1 : 1));
    // Of those that begin at the same moment, all are there or none, so that `until` is true.
    const next = all[DEVICE_LIMITS.ahead], shown = next ? all.slice(0, DEVICE_LIMITS.ahead).filter(({ at }) => at < next.at) : all;
    const ids = shown.map(({ row }) => row.id!), lastReads = new Outages(this.db, this.now).lastReads(ids), tells = new DueReminders(this.db).moments(ids, now);
    this.used(device);
    return {
      ...clockOf(now, zone), until: iso(next ? next.at : end.getTime()),
      items: shown.map(({ row: { id, type, title, status, dueAt, startAt, endAt, timeZone } }) => ({
        id: id!, type: type as AheadItem["type"], title: title!, allDay: (dueAt ?? startAt)!.length === 10, ...(dueAt && { dueAt }), ...(startAt && { startAt }), ...(endAt && { endAt }),
        ...(isZone(timeZone) && { timeZone }), done: status === "done", ...(lastReads.has(id!) && { lastRead: lastReads.get(id!)! }), ...(tells.has(id!) && { tell: tells.get(id!)! }),
      })), more: !!next,
    };
  }

  /**
   * Checks a task off, or takes that back, as a click in the app does, with Undo in its history. Only one that the list of today shows, or
   * showed before it was checked off. The answer is what is true after it, so that a queue has nothing left to send. `key` stands for this one
   * change: the same again changes nothing, also when the user has decided otherwise in the meantime.
   */
  checkOff({ id: device, name }: Pick<Device, "id" | "name">, { id, done, key }: { id: string; done: boolean; key: string }): { id: string; state: DeviceTaskState } {
    checkKey(key);
    if (id.length > DEVICE_LIMITS.key) throw new TypeError(`id can have at most ${DEVICE_LIMITS.key} characters.`);
    return this.db.transaction(() => {
      const isNew = this.once(device, [key, id, done]);
      const state = this.taskState(id), task = isNew && (state === "open" || state === "done") && (state === "done") !== done && this.db.getRecord(id);
      this.used({ id: device, name });
      if (!task || !this.isDueByToday(task)) return { id, state };
      new ChangeReceipts(this.db).edit(id, { status: done ? "done" : this.statusBefore(id) }, "device", { by: "device", name });
      return { id, state: this.taskState(id) };
    });
  }

  /** Whether this very request comes for the first time. The caller holds the transaction, so that it is only known when what it wanted was done. */
  private once(device: string, request: readonly unknown[]): boolean {
    const { sqlite } = this.db, id = hash(JSON.stringify([device, ...request])).toString("hex");
    const isNew = sqlite.prepare("INSERT OR IGNORE INTO device_requests (id, device_id) VALUES (?, ?)").run(id, device).changes > 0;
    if (isNew) sqlite.prepare("DELETE FROM device_requests WHERE device_id = ?1 AND rowid <= (SELECT rowid FROM device_requests WHERE device_id = ?1 ORDER BY rowid DESC LIMIT 1 OFFSET ?2)").run(device, DEVICE_LIMITS.requests);
    return isNew;
  }

  private taskState(id: string): DeviceTaskState {
    const record = this.db.getRecord(id);
    if (record) return record.type !== "task" ? "missing" : record.status === "done" || record.status === "archived" ? record.status : "open";
    return this.db.sqlite.prepare("SELECT 1 FROM trash WHERE json_extract(record, '$.id') = ? AND json_extract(record, '$.type') = 'task'").get(id) ? "trash" : "missing";
  }

  /** As the list of today, but also for a task that is done. */
  private isDueByToday(task: OneDbRecord): boolean {
    const open = [{ ...task, status: "todo" as const }], now = new Date(this.now());
    return (["overdue", "today"] as const).some((due) => applyView(open, { ...DEFAULT_VIEW, due }, now).length > 0);
  }

  /** What an open task was before it was done. */
  private statusBefore(id: string): RecordStatus {
    const was = this.db.sqlite.prepare("SELECT json_extract(before, '$.status') AS status FROM record_changes WHERE record_id = ? AND json_extract(before, '$.status') IS NOT NULL ORDER BY id DESC LIMIT 1").get(id)?.status;
    return was === "inbox" || was === "in_progress" ? was : "todo";
  }

  /** For the log. */
  used({ id, name }: Pick<Device, "id" | "name">) { new PermissionStore(this.db).noteFeature("used", { id: devicePermission(id), name }, "device"); }

  private roomFor() {
    if (this.list().length >= DEVICE_LIMITS.devices) throw told(TypeError, "These are {count} devices already. End one first.", { count: DEVICE_LIMITS.devices });
  }

  /** What is over goes. After the clock was put back, too, because it would be good for longer. */
  private settle() {
    const now = this.now(), over = (from: number, ms: number) => now < from || now >= from + ms;
    if (this.code && over(this.code.from, DEVICE_LIMITS.codeMs)) this.code = undefined;
    for (const [id, { from }] of this.asked) if (over(from, DEVICE_LIMITS.waitMs)) this.asked.delete(id);
    for (const [id, { more, from }] of this.wished) if (over(from, DEVICE_LIMITS.waitMs)) {
      this.wished.delete(id);
      for (const right of more) this.rest(id, right, Math.min(now, from + DEVICE_LIMITS.waitMs));
    }
    for (const [key, from] of this.rests) if (over(from, DEVICE_LIMITS.restMs)) this.rests.delete(key);
  }
}

/** In a database that a restore has put in place. A device of then can have been ended since, so none is let in, and the door is closed. */
export function endRestoredDevices(sqlite: DatabaseSync): void {
  for (const key of [DOOR_KEY, DEVICE_HOME_KEY]) sqlite.prepare("DELETE FROM settings WHERE key = ?").run(key);
  for (const table of ["device_uploads", "device_requests", "devices"]) if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(table)) sqlite.exec(`DELETE FROM ${table}`);
}

/** Without a path, because the routes of the device are put behind it. */
export function deviceAddress(text: string): string {
  if (!text.trim()) return "";
  const url = URL.canParse(text.trim()) ? new URL(text.trim()) : undefined;
  if (url?.protocol !== "https:") throw told(TypeError, "Give the whole address that your tunnel shows. It starts with https://.");
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/" || text.length > 300) throw told(TypeError, "Give only the address, without a password, a question mark or a # in it.");
  if (/(^|\.)localhost$|^127\.|^\[/.test(url.hostname)) throw told(TypeError, "Another device cannot reach this address. It means the device itself.");
  return url.origin;
}

function checkKey(key: string) {
  if (!key.trim() || key.length > DEVICE_LIMITS.key) throw new TypeError(`key must have 1 to ${DEVICE_LIMITS.key} characters.`);
}

/** This day and the zone of the phone that asked, or of this computer when it named none. */
function clockOf(now: Date, timeZone?: string): { day: string; timeZone: string } {
  if (timeZone) return { day: dayOf(now, timeZone), timeZone };
  const two = (part: number) => String(part).padStart(2, "0");
  return { day: `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
}

/** The user can give a record any property, so only the name of a zone goes out. */
function isZone(name: unknown): name is string {
  try { return typeof name === "string" && !!new Intl.DateTimeFormat("en", { timeZone: name }); } catch { return false; }
}

/** What the user has chosen of what was shown. Never more, and never nothing. */
function partOf(shown: readonly DeviceRight[], chosen: readonly DeviceRight[] = shown): DeviceRight[] {
  if (!chosen.length || chosen.some((right) => !shown.includes(right))) throw new TypeError("Choose at least one of the rights that were shown, and no other.");
  return shown.filter((right) => chosen.includes(right));
}

const parsed = (rights: unknown): Partial<Record<DeviceRight, number | null>> => (rights === null ? {} : JSON.parse(rights as string));

function toDevice(row: Record<string, unknown>): Device {
  const has = JSON.parse(row.may as string) as DeviceRight[], may = DEVICE_RIGHTS.filter((right) => has.includes(right)), rights = parsed(row.rights);
  return {
    id: row.id as string, name: row.name as string, may, since: Object.fromEntries(may.map((right) => [right, iso(rights[right] ?? row.paired_at)])),
    mayNot: DEVICE_RIGHTS.filter((right) => right in rights && !may.includes(right)),
    reads: typeof row.reads === "string" ? JSON.parse(row.reads) as DeviceReads : NO_READS,
    pairedAt: iso(row.paired_at), ...(row.last_seen_at !== null && { lastSeenAt: iso(row.last_seen_at) }),
  };
}
