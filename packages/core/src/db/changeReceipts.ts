import { createHash, randomUUID } from "node:crypto";
import type { SQLInputValue } from "node:sqlite";
import type { RepeatScope } from "../calendar/repeat.js";
import type { RecordType } from "../types.js";
import type { OneDb, UpdateRecordInput } from "./oneDb.js";
import { followRepeat } from "./repeats.js";
import { RECORD_COLUMNS, fieldsOf, HANGS_ON, noteChange, noteEdit, RecordTrash, type RecordField } from "./recordTrash.js";

/**
 * Who made a change that can be taken back: the assistant, for the message of the user in this turn, a Task that put its result into its own
 * record, an agent over MCP after a yes, a paired device of the user, an import with a plugin, the user's own click in a widget, or the user
 * in the app where one change goes to several records.
 */
export type ChangeSource = { by: "user" } | { by: "home"; turn?: number } | { by: "task" } | { by: "agent"; way: string; name?: string } | { by: "device"; name: string } | { by: "plugin"; name: string } | { by: "widget" };

/** In `record_changes.receipt`, next to what the changed columns were before. */
interface Stored {
  id: string;
  from: ChangeSource;
  /** The changed columns as this change left them. */
  after: Row;
  /** Of all that a user can change in the record, as this change left it. */
  digest: string;
  /** The change in the history that took this one back. */
  undone?: number;
}

type Row = Record<string, SQLInputValue>;
type Fields = Partial<Record<RecordField, unknown>>;

export interface ChangeState {
  /**
   * `current`: the record is just as the change left it, so the change can be taken back. `trash` and `missing` are about the record.
   * `unverified`: a record with this id is there, but its history does not have this change. It can be another record.
   */
  state: "current" | "changed" | "undone" | "trash" | "missing" | "unverified";
  made?: "create" | "edit";
  title?: string;
  type?: RecordType;
  before?: Fields;
  after?: Fields;
  /** Of a changed one: which fields are not as the change left them. Empty when something else holds on to a created record, such as a file. */
  differs?: { field: RecordField; left: unknown; now: unknown }[];
}

const NAMES = Object.values(RECORD_COLUMNS);
const digestOf = (row: Row) => createHash("sha256").update(JSON.stringify(NAMES.map((name) => row[name]))).digest("hex");
const only = (row: Row, names: readonly string[]) => Object.fromEntries(names.map((name) => [name, row[name]!]));

/**
 * Changes that an assistant or an agent made in One DB, each with a receipt in the history of its record. The receipt is written in
 * the transaction of the change, so there is none without the other. It is bound to the row in the history, which goes to the trash
 * and comes back with its record, and which another record under the same id never has.
 */
export class ChangeReceipts {
  constructor(private readonly db: OneDb) {}

  /** For a record that this very transaction has made. */
  created(recordId: string, actor: string, from: ChangeSource, id: string = randomUUID()): string {
    const { sqlite } = this.db;
    if (!sqlite.isTransaction) throw new Error("A receipt has to be written with its change.");
    noteChange(sqlite, recordId, actor, "create");
    return this.write(recordId, id, from, NAMES);
  }

  /** Changes a record. Undefined when it is so already, and then nothing is written. `scope` is whom a change of a task that repeats is for, as in `OneDb.updateRecord`. */
  edit(recordId: string, patch: UpdateRecordInput, actor: string, from: ChangeSource, scope?: RepeatScope): string | undefined {
    return this.change(recordId, patch, actor, from, scope, false);
  }

  /**
   * Changes a record as Solum's own upkeep, which may also set or remove the keys that Solum keeps for itself
   * (`OWN_PROPERTIES`, see `ownPropertiesOf`). Only for what Solum writes itself, never for a save from outside. Undo takes it back.
   */
  editOwn(recordId: string, patch: UpdateRecordInput, actor: string, from: ChangeSource, scope?: RepeatScope): string | undefined {
    return this.change(recordId, patch, actor, from, scope, true);
  }

  private change(recordId: string, patch: UpdateRecordInput, actor: string, from: ChangeSource, scope: RepeatScope | undefined, own: boolean): string | undefined {
    return this.db.transaction(() => {
      const last = this.last(recordId)?.id ?? 0;
      this.db.editRecord(recordId, patch, actor, scope, own);
      const row = this.last(recordId);
      return row && Number(row.id) > Number(last) ? this.write(recordId, randomUUID(), from, Object.keys(JSON.parse(row.before as string) as Row)) : undefined;
    });
  }

  /** The turn is stored after the change, because it shows the receipt. The same transaction. */
  bindTurn(recordId: string, receiptId: string, turn: number): void {
    const { changes } = this.db.sqlite.prepare("UPDATE record_changes SET receipt = json_set(receipt, '$.from.turn', ?) WHERE record_id = ? AND json_extract(receipt, '$.id') = ?").run(turn, recordId, receiptId);
    if (Number(changes) !== 1) throw new Error("The receipt of this change is missing.");
  }

  /** It was taken back in another way than `undo`, such as at a calendar that then gave the record what it had before. The caller holds the transaction. */
  undone(recordId: string, receiptId: string): void {
    this.db.sqlite.prepare("UPDATE record_changes SET receipt = json_set(receipt, '$.undone', ?) WHERE record_id = ? AND json_extract(receipt, '$.id') = ?").run(this.last(recordId)?.id ?? 0, recordId, receiptId);
  }

  private last(recordId: string): Row | undefined {
    return this.db.sqlite.prepare("SELECT id, before FROM record_changes WHERE record_id = ? ORDER BY id DESC LIMIT 1").get(recordId) as Row | undefined;
  }

  private write(recordId: string, id: string, from: ChangeSource, names: readonly string[]): string {
    const row = this.row(recordId)!, stored: Stored = { id, from, after: only(row, names), digest: digestOf(row) };
    this.db.sqlite.prepare("UPDATE record_changes SET receipt = ? WHERE id = ?").run(JSON.stringify(stored), this.last(recordId)!.id!);
    return id;
  }

  private row(recordId: string): Row | undefined {
    return this.db.sqlite.prepare("SELECT * FROM records WHERE id = ?").get(recordId) as Row | undefined;
  }

  private find(recordId: string, receiptId: string) {
    const change = this.db.sqlite.prepare("SELECT id, action, before, receipt FROM record_changes WHERE record_id = ? AND json_extract(receipt, '$.id') = ?").get(recordId, receiptId);
    return change && { id: change.id as number, made: change.action as "create" | "edit", before: JSON.parse(change.before as string) as Row, stored: JSON.parse(change.receipt as string) as Stored };
  }

  look(recordId: string, receiptId: string): ChangeState {
    const { sqlite } = this.db, now = this.row(recordId);
    if (!now) {
      const kept = sqlite.prepare(`SELECT json_extract(record, '$.title') AS title FROM trash, json_each(changes) change
        WHERE json_extract(record, '$.id') = ? AND json_extract(json_extract(change.value, '$.receipt'), '$.id') = ?`).get(recordId, receiptId);
      return kept ? { state: "trash", title: kept.title as string } : { state: "missing" };
    }
    const found = this.find(recordId, receiptId);
    if (!found) return { state: "unverified" };
    const { id, made, before, stored } = found, said = { made, title: now.title as string, type: now.type as RecordType, before: fieldsOf(before), after: fieldsOf(stored.after) };
    if (stored.undone !== undefined) return { state: "undone", ...said };
    // Who brought a record back from the trash wants it, also when it is just as it was made. Nothing that others have put on it goes with it.
    const wanted = made === "create" && (!!sqlite.prepare("SELECT 1 FROM record_changes WHERE record_id = ? AND id > ? AND action = 'restore'").get(recordId, id)
      || HANGS_ON.some((sql) => sqlite.prepare(`${sql} LIMIT 1`).get(recordId)));
    if (digestOf(now) === stored.digest && !wanted) return { state: "current", ...said };
    // Later changes, taken back one by one in thought, say how this one left the rest.
    const later = sqlite.prepare("SELECT before FROM record_changes WHERE record_id = ? AND id > ? ORDER BY id DESC").all(recordId, id).map((row) => JSON.parse(row.before as string) as Row);
    const left = Object.assign({}, ...later, stored.after) as Row, names = NAMES.filter((name) => name in left && left[name] !== now[name]);
    const [was, is] = [fieldsOf(only(left, names)), fieldsOf(only(now, names))];
    return { state: "changed", ...said, differs: (Object.keys(was) as RecordField[]).map((field) => ({ field, left: was[field], now: is[field] })) };
  }

  /** Takes back exactly this change, and only while the record is as the change left it. Looked at and written in one step. */
  undo(recordId: string, receiptId: string, actor: string): ChangeState {
    return this.db.transaction(() => {
      const state = this.look(recordId, receiptId);
      if (state.state !== "current") return state;
      const { id, made, before } = this.find(recordId, receiptId)!, { sqlite } = this.db, was = this.row(recordId) as { status: string; repeats: string | null };
      if (made === "create") new RecordTrash(this.db).put(recordId, actor);
      else {
        noteEdit(sqlite, recordId, actor, Object.entries(before), "revert");
        sqlite.prepare(`UPDATE records SET ${Object.keys(before).map((name) => `${name} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(...Object.values(before), new Date().toISOString(), recordId);
        const note = this.last(recordId)!.id!;
        // Done has made the next one of a task that repeats, so that goes as well while nobody has touched it.
        if ("status" in before) followRepeat(this.db, recordId, was, actor);
        sqlite.prepare("UPDATE record_changes SET receipt = json_set(receipt, '$.undone', ?) WHERE id = ?").run(note, id);
      }
      return this.look(recordId, receiptId);
    });
  }
}
