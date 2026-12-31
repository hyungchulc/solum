import { StaleRecordError, type OneDb } from "../db/oneDb.js";
import { linkRecords } from "../db/recordLinks.js";
import { RecordTrash } from "../db/recordTrash.js";
import type { OneDbRecord } from "../types.js";
import { NOTE_WORDS, placeText } from "./notes.js";
import { todosOf } from "./todos.js";

/** A title is one line in a table. A longer to-do is also there in full, in the text. */
const TITLE = 200;
/** A task as it was made. It can be taken back for as long as it is still that. */
export interface MadeTask { id: string; updatedAt: string }

/** What the user has written for a to-do before it becomes a task. A field that is left out is as in the summary, and an empty one is none. */
export interface TodoDetails { key: string; title?: string; who?: string; /** YYYY-MM-DD */ due?: string }

/** The to-dos of this meeting that have a task, by their keys. */
export const meetingTaskKeys = (db: OneDb, meeting: string) => new Set(db.sqlite.prepare(
  "SELECT json_extract(properties, '$.meetingTodo') AS key FROM record_links JOIN records ON id = part_id WHERE whole_id = ? AND type = 'task'",
).all(meeting).map(({ key }) => key as string | null));

/**
 * Makes tasks of to-dos in the summary of a meeting, by their keys, each part of the meeting. One that has its task already gets no second.
 * Its deadline and who does it are those that stand beside the to-do in the summary, where the user has seen them, or what the user has
 * put in their place. Nothing is guessed from the words. They come from what others have said, so the task counts as text from
 * elsewhere. Null when the meeting is not there.
 */
export function makeMeetingTasks(db: OneDb, meetingId: string, keys: readonly string[], details: readonly TodoDetails[] = []): { made: MadeTask[]; there: number } | null {
  return db.transaction(() => {
    const meeting = db.getRecord(meetingId);
    if (meeting?.type !== "event" || meeting.properties.kind !== "meeting") return null;
    const todos = new Map(todosOf(meeting.body).map((todo) => [todo.key, todo])), done = meetingTaskKeys(db, meetingId), wanted = [...new Set(keys)];
    // The summary is another one than the user has seen.
    if (wanted.some((key) => !todos.has(key))) throw new StaleRecordError(meeting);
    const fresh = wanted.filter((key) => !done.has(key));
    const made = fresh.map((key): OneDbRecord => {
      const todo = todos.get(key)!, own = details.find((one) => one.key === key), title = own?.title?.replace(/\s+/g, " ").trim() || todo.text, long = title.length > TITLE;
      const who = (own?.who ?? todo.who?.name ?? "").trim(), due = own?.due ?? todo.due?.day, [place] = todo.places;
      const task = db.createRecord({
        type: "task", title: long ? `${title.slice(0, TITLE - 1).trimEnd()}…` : title, ...(long && { body: title }), status: "todo", provenance: "meet", ...(due && { dueAt: due }),
        // The user sees the names of properties, so this one is in the language of the summary.
        properties: { ...(who && { [NOTE_WORDS[todo.language].who]: who }), meetingTodo: key, ...(place && { meetingAt: placeText(place).slice(1, -1) }) },
      });
      linkRecords(db.sqlite, task.id, meetingId);
      return task;
    });
    return { made: made.map(({ id, updatedAt }) => ({ id, updatedAt })), there: wanted.length - fresh.length };
  });
}

/** Moves tasks that were just made to the trash. One that somebody has worked on since stays. */
export function undoMeetingTasks(db: OneDb, meetingId: string, tasks: readonly MadeTask[], actor: string): { undone: number; kept: number } {
  return db.transaction(() => {
    const trash = new RecordTrash(db);
    let undone = 0, kept = 0;
    for (const { id, updatedAt } of tasks) {
      const task = db.getRecord(id);
      if (!task) continue;
      const same = task.updatedAt === updatedAt && task.type === "task" && typeof task.properties.meetingTodo === "string" && !!task.partOf?.includes(meetingId) && !task.attachments.length;
      if (same && trash.put(id, actor)) undone++; else kept++;
    }
    return { undone, kept };
  });
}
