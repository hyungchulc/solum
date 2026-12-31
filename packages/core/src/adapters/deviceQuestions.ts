import { createHash } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";
import type { SolumText } from "../texts.js";

/**
 * What a paired device has asked in the Home chat. The words are where every message of that chat is: first with those that wait, then in
 * the turn. Here is only which of them came from a device, so that Home can say so, and by what the same request is known again.
 */
const TABLE = `
CREATE TABLE IF NOT EXISTS device_questions (
  -- Of the message that waits (home_next) and of the turn that it becomes.
  id TEXT PRIMARY KEY,
  -- A hash of the device, its key and the text. So a question that is sent twice is asked once.
  request TEXT NOT NULL UNIQUE,
  device_id TEXT NOT NULL,
  -- As it was called then, also after it was ended.
  name TEXT NOT NULL,
  -- conversation_turns.id, once there is an answer or a part of one.
  turn_id INTEGER,
  asked_at INTEGER NOT NULL
);`;

const DAY = 24 * 60 * 60_000;
/** How many are known again that have no turn any more. */
const KEPT = 1_000;
export const DEVICE_MAY_NOT_ASK: SolumText["key"] = "The device that sent this may not ask any more, so Solum does not send it by itself.";

export interface DeviceQuestion { id: string; device: string; name: string; turn?: number }
interface Row { id: string; device_id: string; name: string; turn_id: number | null }
const toQuestion = ({ id, device_id: device, name, turn_id: turn }: Row): DeviceQuestion => ({ id, device, name, ...(turn !== null && { turn }) });
const requestOf = (device: string, key: string, text: string) => createHash("sha256").update(JSON.stringify([device, key, text])).digest("hex");

export class DeviceQuestions {
  constructor(private readonly db: OneDb, private readonly now: () => number = () => Date.now()) { db.sqlite.exec(TABLE); }

  /** What this same request has begun before. */
  known(device: string, key: string, text: string): DeviceQuestion | undefined { return this.one("request = ?", requestOf(device, key, text)); }

  get(id: string): DeviceQuestion | undefined { return this.one("id = ?", id); }

  /** The caller holds the transaction in which its message begins to wait. */
  add(id: string, device: { id: string; name: string }, { key, text }: { key: string; text: string }): void {
    const { sqlite } = this.db;
    sqlite.prepare("INSERT INTO device_questions (id, request, device_id, name, asked_at) VALUES (?, ?, ?, ?, ?)").run(id, requestOf(device.id, key, text), device.id, device.name, this.now());
    sqlite.prepare(`DELETE FROM device_questions WHERE NOT EXISTS (SELECT 1 FROM conversation_turns WHERE id = device_questions.turn_id)
      AND rowid <= (SELECT rowid FROM device_questions ORDER BY rowid DESC LIMIT 1 OFFSET ?)`).run(KEPT);
  }

  /** Of all devices together in the last 24 hours. One with a time that is still to come counts, so that a clock that is put back gives no more. */
  today(): number { return this.db.sqlite.prepare("SELECT count(*) AS n FROM device_questions WHERE asked_at > ?").get(this.now() - DAY)!.n as number; }

  /** In how many milliseconds one more fits, when `most` are used up. */
  again(most: number): number {
    const at = this.db.sqlite.prepare("SELECT asked_at AS at FROM device_questions WHERE asked_at > ? ORDER BY asked_at DESC LIMIT 1 OFFSET ?").get(this.now() - DAY, Math.max(0, most - 1))?.at;
    return typeof at === "number" ? Math.min(DAY, Math.max(1_000, at + DAY - this.now())) : 1_000;
  }

  /** The turn in which these have ended up. The ids of others are no harm. */
  became(ids: readonly string[], turn: number | undefined): void {
    if (turn !== undefined) this.db.sqlite.prepare("UPDATE device_questions SET turn_id = ? WHERE id IN (SELECT value FROM json_each(?))").run(turn, JSON.stringify(ids));
  }

  /** From which device each came, by its id and by its turn. */
  from(): { ids: Map<string, string>; turns: Map<number, string> } {
    const rows = this.db.sqlite.prepare("SELECT id, name, turn_id FROM device_questions ORDER BY rowid").all() as unknown as Row[];
    return { ids: new Map(rows.map(({ id, name }) => [id, name])), turns: new Map(rows.flatMap(({ name, turn_id: turn }) => (turn === null ? [] : [[turn, name] as const]))) };
  }

  /** The device may not ask any more. What has not gone out yet waits for the user. */
  hold(device: string): void {
    if (!this.db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'home_next'").get()) return;
    this.db.sqlite.prepare("UPDATE home_next SET state = 'held', reason = ? WHERE state = 'waiting' AND id IN (SELECT id FROM device_questions WHERE device_id = ?)")
      .run(JSON.stringify({ key: DEVICE_MAY_NOT_ASK }), device);
  }

  private one(where: string, value: string): DeviceQuestion | undefined {
    const row = this.db.sqlite.prepare(`SELECT * FROM device_questions WHERE ${where}`).get(value) as unknown as Row | undefined;
    return row && toQuestion(row);
  }
}
