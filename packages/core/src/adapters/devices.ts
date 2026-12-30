import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { buildQuickCaptureRecord } from "../capture/quickCapture.js";
import { Outages } from "../connectors/outages.js";
import type { OneDb } from "../db/oneDb.js";
import { applyView, DEFAULT_VIEW } from "../db/recordViews.js";
import { PermissionStore } from "../security/permissions.js";
import { told } from "../texts.js";

/**
 * The user's own phones and other devices, and how one is let in:
 *
 *   code -> asks with it, once -> waits, with a number that both show -> the user says yes -> device
 *
 * The code and those that wait are only in memory. So a restart, a restore and closing the door end them, and nothing of them is
 * ever written down. Of a device, the database has a hash of its token.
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
);`;
const DOOR_KEY = "devices.door";
export const DEVICES_PORT = 47824;

const MINUTE = 60_000;
export const DEVICE_LIMITS = {
  devices: 10, waiting: 5, name: 60,
  /** How long a code is good, and how long a device waits for a yes. */
  codeMs: 5 * MINUTE, waitMs: 5 * MINUTE,
  /** In characters. */
  note: 20_000, key: 200,
  /** Of the list of what is due. */
  due: 200,
} as const;

/** All that a device can be allowed. Nothing else has a route on its port. */
export const DEVICE_RIGHTS = ["note", "today"] as const;
export type DeviceRight = typeof DEVICE_RIGHTS[number];

export interface DeviceDoor { enabled: boolean; port: number; /** The https address that leads to the port, such as from Tailscale Serve. */ address: string }
export interface Device { id: string; name: string; may: DeviceRight[]; pairedAt: string; lastSeenAt?: string }
/** `name` is what the device calls itself, so anybody can choose it. `check` is shown on the device too. */
export interface WaitingDevice { id: string; name: string; may: DeviceRight[]; check: string; until: string }
export interface DueItem { id: string; type: "task" | "event"; title: string; dueAt?: string; startAt?: string; overdue: boolean; /** Its calendar or task list cannot be read since then, so it can have changed there. */ lastRead?: string }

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

  constructor(private readonly db: OneDb, private readonly now: () => number = () => Date.now()) { db.sqlite.exec(TABLES); }

  // The user, in the app

  door(): DeviceDoor { return { enabled: false, port: DEVICES_PORT, address: "", ...this.db.getSetting<Partial<DeviceDoor>>(DOOR_KEY) }; }

  /** Whatever changes, a code of before is worth nothing, and who waits has to ask again. */
  setDoor(change: Partial<DeviceDoor>): void {
    const door = { ...this.door(), ...change };
    this.forget();
    this.db.setSetting(DOOR_KEY, door);
  }

  forget(): void { this.code = undefined; this.asked.clear(); }

  /** The only code that is good from now on. It is in this one answer and nowhere else. */
  newCode(): { text: string; until: string } {
    const { enabled, address } = this.door(), value = secret("pair"), from = this.now();
    if (!enabled) throw told(TypeError, "First let devices in.");
    if (!address) throw told(TypeError, "First give the address at which your devices reach this computer.");
    this.roomFor();
    this.code = { hash: hash(value), from };
    return { text: `solum://pair?${new URLSearchParams({ v: "1", address, secret: value })}`, until: iso(from + DEVICE_LIMITS.codeMs) };
  }

  /** Until when the code of now is good. */
  codeUntil(): string | undefined { this.settle(); return this.code && iso(this.code.from + DEVICE_LIMITS.codeMs); }

  waiting(): WaitingDevice[] { this.settle(); return [...this.asked.values()].map(({ hash: _, from: __, ...device }) => device); }

  list(): Device[] { return this.db.sqlite.prepare("SELECT * FROM devices ORDER BY paired_at, rowid").all().map(toDevice); }

  get(id: string): Device | null { return this.list().find((device) => device.id === id) ?? null; }

  /** The yes of the user to exactly this one, with what was shown. Null when it does not wait any more. */
  allow(id: string): Device | null {
    this.settle();
    const device = this.asked.get(id);
    if (!device) return null;
    this.roomFor();
    this.db.sqlite.prepare("INSERT INTO devices (id, name, token_hash, may, paired_at) VALUES (?, ?, ?, ?, ?)").run(id, device.name, device.hash.toString("hex"), JSON.stringify(device.may), this.now());
    this.asked.delete(id);
    return this.get(id);
  }

  refuse(id: string): boolean { return this.asked.delete(id); }

  /** Its token is worth nothing from this moment on. */
  end(id: string): boolean { return this.db.sqlite.prepare("DELETE FROM devices WHERE id = ?").run(id).changes > 0; }

  // The device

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

  seen(id: string): void { this.db.sqlite.prepare("UPDATE devices SET last_seen_at = ? WHERE id = ?").run(this.now(), id); }

  /**
   * A note, as from the quick note of the app. `key` stands for this one note: the same request again, such as from a queue that has
   * heard no answer, saves nothing more. The id is made from both, so another text under the same key is not lost.
   */
  writeNote({ id: device, name }: Pick<Device, "id" | "name">, { text, key }: { text: string; key: string }): { saved: string } {
    if (!key.trim() || key.length > DEVICE_LIMITS.key) throw new TypeError(`key must have 1 to ${DEVICE_LIMITS.key} characters.`);
    if (text.length > DEVICE_LIMITS.note) throw new TypeError(`A note can have at most ${DEVICE_LIMITS.note} characters.`);
    const note = buildQuickCaptureRecord({ type: "note", text: text.replaceAll("\0", "") });
    if (!note) throw new TypeError("text must not be empty.");
    const id = `device-${hash(JSON.stringify([device, key, text])).toString("hex").slice(0, 32)}`;
    this.db.transaction(() => {
      const { sqlite } = this.db;
      if (sqlite.prepare("SELECT 1 FROM records WHERE id = ?1 UNION ALL SELECT 1 FROM trash WHERE json_extract(record, '$.id') = ?1").get(id)) return;
      this.db.createRecord({ ...note, id, properties: { device: name } });
      this.used({ id: device, name });
    });
    return { saved: id };
  }

  /** Open tasks and events up to the end of this day, by the clock of this computer. Titles and times only. */
  dueToday(device: Pick<Device, "id" | "name">): { day: string; timeZone: string; items: DueItem[]; more: boolean } {
    const now = new Date(this.now()), two = (part: number) => String(part).padStart(2, "0");
    const records = (["task", "event"] as const).flatMap((type) => this.db.listRecords({ type }));
    const all = (["overdue", "today"] as const).flatMap((due) => applyView(records, { ...DEFAULT_VIEW, due, sort: { field: "dueAt", direction: 1 } }, now)
      .filter(({ status }) => status !== "done" && status !== "archived")
      .map(({ id, type, title, dueAt, startAt }): DueItem => ({ id, type: type as DueItem["type"], title, ...(dueAt && { dueAt }), ...(startAt && { startAt }), overdue: due === "overdue" })));
    const items = all.slice(0, DEVICE_LIMITS.due), lastReads = new Outages(this.db, this.now).lastReads(items.map(({ id }) => id));
    for (const item of items) if (lastReads.has(item.id)) item.lastRead = lastReads.get(item.id)!;
    this.used(device);
    return { day: `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, items, more: all.length > DEVICE_LIMITS.due };
  }

  private used({ id, name }: Pick<Device, "id" | "name">) { new PermissionStore(this.db).noteFeature("used", { id: devicePermission(id), name }, "device"); }

  private roomFor() {
    if (this.list().length >= DEVICE_LIMITS.devices) throw told(TypeError, "These are {count} devices already. End one first.", { count: DEVICE_LIMITS.devices });
  }

  /** What is over goes. After the clock was put back, too, because it would be good for longer. */
  private settle() {
    const now = this.now(), over = (from: number, ms: number) => now < from || now >= from + ms;
    if (this.code && over(this.code.from, DEVICE_LIMITS.codeMs)) this.code = undefined;
    for (const [id, { from }] of this.asked) if (over(from, DEVICE_LIMITS.waitMs)) this.asked.delete(id);
  }
}

/** In a database that a restore has put in place. A device of then can have been ended since, so none is let in, and the door is closed. */
export function endRestoredDevices(sqlite: DatabaseSync): void {
  sqlite.prepare("DELETE FROM settings WHERE key = ?").run(DOOR_KEY);
  if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'devices'").get()) sqlite.exec("DELETE FROM devices");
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

const toDevice = (row: Record<string, unknown>): Device => ({
  id: row.id as string, name: row.name as string, may: (JSON.parse(row.may as string) as DeviceRight[]).filter((right) => DEVICE_RIGHTS.includes(right)),
  pairedAt: iso(row.paired_at), ...(row.last_seen_at !== null && { lastSeenAt: iso(row.last_seen_at) }),
});
