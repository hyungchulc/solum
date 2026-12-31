import { createHash } from "node:crypto";
import { atOfDue, dueOfAt, movedSeries, nextOf, ownRule, type RepeatInput, type RepeatKept, type RepeatScope, type TaskRepeat } from "../calendar/repeat.js";
import { told } from "../texts.js";
import type { OneDbRecord } from "../types.js";
import type { OneDb, UpdateRecordInput } from "./oneDb.js";
import { linkRecords } from "./recordLinks.js";
import { ownPropertiesOf } from "./ownProperties.js";
import { RecordTrash } from "./recordTrash.js";

// A task that repeats is one record for each time. Only one of them is open: when it is done or skipped, the next one is made in the same
// step, and the closed ones stay as the history.

export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** What only this one time was about, and what another program knows it by (see `OWN_PROPERTIES`): the next one is not that. */
const KEPT = ["title", "body", "priority", "tags", "properties"] as const satisfies readonly (keyof RepeatKept)[];
const isWhole = (repeat: RepeatInput | TaskRepeat): repeat is TaskRepeat => "at" in repeat && "series" in repeat;

/** The field for a task with this due date, from what somebody says about it. What is complete already, such as from a file or an earlier version, stays as it is. */
export function repeatFor(id: string, dueAt: string | null | undefined, repeat: RepeatInput | TaskRepeat, series = id): TaskRepeat {
  if (isWhole(repeat)) return repeat;
  if (!dueAt || Number.isNaN(Date.parse(dueAt))) throw told(TypeError, "A task that repeats needs a due date, because it counts from there.");
  const at = atOfDue(dueAt, localZone()), rule = ownRule(repeat.rule, at, repeat.fromDone);
  if (!rule) throw told(TypeError, "Solum does not know this way to repeat a task.");
  return { rule, at, ...(repeat.fromDone && { fromDone: true }), series };
}

/**
 * The patch with what it means for the series. "one" keeps for the next ones what this one was called before, and "series" moves them along.
 * Without a scope, as from a board or another program, a new date is for this one only, and the words go on to the next one.
 */
export function repeatPatch(record: OneDbRecord, patch: UpdateRecordInput, scope?: RepeatScope): UpdateRecordInput {
  const { repeat } = record, type = patch.type ?? record.type;
  if (type !== "task") return repeat || patch.repeat ? { ...patch, repeat: null } : patch;
  if (patch.repeat !== undefined) {
    if (!patch.repeat || isWhole(patch.repeat)) return patch;
    if (repeat?.elsewhere) throw told(TypeError, "The list that this task came from repeats it, so Solum does not change how.");
    return { ...patch, repeat: repeatFor(record.id, patch.dueAt === undefined ? record.dueAt : patch.dueAt, patch.repeat, repeat?.series) };
  }
  if (!repeat || repeat.elsewhere || !scope) return patch;
  const changed = KEPT.filter((name) => patch[name] !== undefined && JSON.stringify(patch[name]) !== JSON.stringify(record[name])), { keep = {}, ...rest } = repeat;
  if (scope === "one") return changed.length ? { ...patch, repeat: { ...rest, keep: { ...Object.fromEntries(changed.map((name) => [name, record[name]])), ...keep } } } : patch;
  const kept = Object.fromEntries(Object.entries(keep).filter(([name]) => !changed.includes(name as keyof RepeatKept)));
  const moved = patch.dueAt && patch.dueAt !== record.dueAt ? movedSeries(repeat, atOfDue(patch.dueAt, localZone())) : undefined;
  if (patch.dueAt && patch.dueAt !== record.dueAt && !moved) throw told(TypeError, "Solum does not know this rule well enough to move all of it. Change only this one.");
  return { ...patch, repeat: { ...rest, ...moved, ...(Object.keys(kept).length && { keep: kept }) } };
}

/** The same id for the same one of a series, so that two devices on which it was done make one task and not two. */
function idOf(series: string, at: string): string {
  const hash = createHash("sha256").update(`${series}\n${at}`).digest("hex");
  return [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20, 32)].join("-");
}

const store = (db: OneDb, id: string, repeat: TaskRepeat) => void db.sqlite.prepare("UPDATE records SET repeats = ? WHERE id = ?").run(JSON.stringify(repeat), id);
const inTrash = (db: OneDb, id: string) => db.sqlite.prepare("SELECT id FROM trash WHERE json_extract(record, '$.id') = ? ORDER BY id DESC LIMIT 1").get(id)?.id as number | undefined;
/** A list of things to do begins anew. */
const unticked = (body: string) => body.replace(/^([ \t>]*(?:[-*+]|\d+[.)])[ \t]+)\[[xX]\]/gm, "$1[ ]");

/** Makes the next one, or takes it out of the trash when there was one before. The caller holds the transaction. */
function makeNext(db: OneDb, record: OneDbRecord, repeat: TaskRepeat, now: Date, actor: string): string | undefined {
  const zone = localZone(), next = nextOf(repeat, now.getTime(), zone);
  if (!next) return undefined;
  const id = idOf(repeat.series, next.at);
  if (db.getRecord(id)) return id;
  const thrown = inTrash(db, id);
  if (thrown !== undefined) { new RecordTrash(db).restore(thrown, actor); return id; }
  const merged = { ...record, ...repeat.keep }, { title, body, priority, tags, properties } = merged, own = ownPropertiesOf(merged);
  db.createRecord({
    id, type: "task", status: "todo", provenance: record.provenance, title, body: unticked(body), priority, tags, dueAt: dueOfAt(next.at, zone),
    // Whom a task runs with is chosen for the task itself; everything else that Solum keeps for itself on this record stays with it, and what the person has is theirs on the next one too.
    properties: Object.fromEntries(Object.entries(properties).filter(([name]) => !(own as readonly string[]).includes(name) || name === "taskExecutionTarget")),
    repeat: { rule: next.rule, at: next.at, ...(repeat.fromDone && { fromDone: true }), series: repeat.series },
  });
  for (const whole of record.partOf ?? []) linkRecords(db.sqlite, id, whole);
  return id;
}

/** When the next one will be due, once this one is done. Undefined for one after which none is made. */
export function nextDue({ repeat }: Pick<OneDbRecord, "repeat">, now = new Date()): string | undefined {
  const next = repeat && !repeat.elsewhere && !repeat.closed ? nextOf(repeat, now.getTime(), localZone()) : undefined;
  return next && dueOfAt(next.at, localZone());
}

/** Nobody has done anything with it since it was made. */
const isUntouched = ({ createdAt, updatedAt, status, bookmarkedAt, attachments }: OneDbRecord) => createdAt === updatedAt && status === "todo" && !bookmarkedAt && !attachments.length;

/**
 * After the status of a repeating task has changed, whoever did it. Done closes this one and makes the next. When it is opened again, the
 * next one goes to the trash as long as nobody has touched it. The caller holds the transaction.
 */
export function followRepeat(db: OneDb, id: string, before: { status: string; repeats: string | null }, actor: string): void {
  const record = db.getRecord(id), repeat = record?.repeat;
  if (!record || !repeat || record.type !== "task") return;
  // An import that brings what was closed elsewhere brings what came after it, too.
  if (repeat.closed && before.repeats && !(JSON.parse(before.repeats) as TaskRepeat).closed) return;
  const now = new Date(), was = before.repeats ? JSON.parse(before.repeats) as TaskRepeat : repeat, { closed: _, skipped: __, next: ___, ...open } = repeat;
  if (record.status === "done" && before.status !== "done") {
    const next = repeat.elsewhere ? undefined : was.next && db.getRecord(was.next) ? was.next : makeNext(db, record, repeat, now, actor);
    store(db, id, { ...open, closed: now.toISOString(), ...(next && { next }) });
  } else if (record.status !== "done" && record.status !== "archived" && was.closed) {
    const next = was.next ? db.getRecord(was.next) : null;
    if (next && isUntouched(next)) new RecordTrash(db).put(next.id, actor);
    store(db, id, open);
  }
}

/** Closes this one without having done it, and makes the next. Null when there is no such record. */
export function skipRepeat(db: OneDb, id: string, actor: string): { record: OneDbRecord; next: OneDbRecord | null } | null {
  return db.transaction(() => {
    const record = db.getRecord(id), { repeat } = record ?? {}, now = new Date();
    if (!record) return null;
    if (record.type !== "task" || !repeat || repeat.elsewhere || repeat.closed || record.status === "done" || record.status === "archived") throw told(TypeError, "Only an open task that Solum repeats can be skipped.");
    const next = makeNext(db, record, repeat, now, actor);
    db.editRecord(id, { status: "archived" }, actor);
    store(db, id, { ...repeat, closed: now.toISOString(), skipped: true, ...(next && { next }) });
    return { record: db.getRecord(id)!, next: next ? db.getRecord(next) : null };
  });
}
