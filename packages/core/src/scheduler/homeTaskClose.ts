import { createHash } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";
import { ChangeReceipts } from "../db/changeReceipts.js";
import { RecordTrash } from "../db/recordTrash.js";
import { workspaceKey } from "../db/workspaceKey.js";
import { isIncognito } from "../incognito/session.js";
import type { OneDbRecord } from "../types.js";

/**
 * What became of the record of a Task, once its answer is in the chat, or once its worker is done where no chat waits for one. It is decided
 * once. `done`: all of it came, so the result is in the notes and the task is done. `partial`: a part is missing or something is left for the
 * user, so what came is in the notes and the task stays as it is. `left`: the user had put it away. The decision is kept, so an undo or a
 * task that the user opens again is never closed a second time.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS home_task_closures (
  run_id TEXT PRIMARY KEY,
  record_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('done','partial','left')),
  receipt_id TEXT,
  -- Older versions listed here what had not come back, and in the properties of the record. The result says it now.
  missing TEXT,
  at TEXT NOT NULL
);`;

export interface HomeTaskClosure {
  runId: string;
  recordId: string;
  outcome: "done" | "partial" | "left";
  /** The change in the history of the record, when one was made. Undo takes it back. */
  receiptId?: string;
  at: string;
}

const there = (db: OneDb, table: string) => !!db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table);

/** `task_api_starts.answer_kept`: the length and the digest of a result in the notes find it again there as long as nobody has changed it. */
const markOf = (result: string) => `${result.length}:${createHash("sha256").update(result).digest("hex")}`;
function without(notes: string, mark: string): string {
  const length = Number.parseInt(mark, 10);
  for (const { index } of notes.matchAll(/^## /gm))
    if (markOf(notes.slice(index, index + length)) === mark) return [notes.slice(0, index).trimEnd(), notes.slice(index + length).trim()].filter(Boolean).join("\n\n");
  return notes;
}
/** The notes of a task without the results that Solum has put there. One that the user has changed since is theirs. */
export function ownNotes(db: OneDb, { id, body }: Pick<OneDbRecord, "id" | "body">): string {
  if (!there(db, "task_api_starts")) return body;
  return db.sqlite.prepare("SELECT s.answer_kept FROM task_api_starts s JOIN task_admissions a ON a.id = s.run_id WHERE a.record_id = ? AND s.answer_kept IS NOT NULL").all(id)
    .reduce((notes, { answer_kept }) => without(notes, String(answer_kept)), body);
}

/** The turn with the answer in the chat that began the Task, if it is still there. */
export function taskAnswerTurn(db: OneDb, conversationId: string | undefined, runId: string): { id: number; reply: string; at: string } | undefined {
  if (!conversationId) return undefined;
  return db.sqlite.prepare(`SELECT t.id, t.reply, t.created_at AS at FROM conversation_turns t, json_each(t.tools) step
    WHERE t.conversation_id = ? AND json_extract(step.value, '$.taskAnswer.runId') = ? ORDER BY t.id DESC LIMIT 1`).get(conversationId, runId) as { id: number; reply: string; at: string } | undefined;
}

/** It changes the record, never the run. */
export class HomeTaskClosures {
  constructor(private readonly db: OneDb, private readonly now = () => new Date()) {
    db.sqlite.exec(SCHEMA);
  }

  /** The runs that are over and have nobody to tell any more, and whose record is not decided yet. */
  pending(): string[] {
    if (!there(this.db, "task_admissions") || !there(this.db, "task_api_starts")) return [];
    const workspace = workspaceKey(this.db);
    return this.db.sqlite.prepare(`SELECT s.run_id AS id FROM task_api_starts s
      JOIN task_admissions a ON a.id = s.run_id
      JOIN records r ON r.id = a.record_id AND r.type = 'task'
      LEFT JOIN home_task_closures c ON c.run_id = s.run_id
      WHERE s.workspace = ? AND a.workspace_key = ? AND s.answer_state IN ('model', 'plain', 'none') AND c.run_id IS NULL
      ORDER BY s.started_at, s.run_id`).all(workspace, workspace).map((row) => String(row.id));
  }

  /** The user has the run go on, so its record is decided again at its next end. */
  forget(runId: string): void {
    this.db.sqlite.prepare("DELETE FROM home_task_closures WHERE run_id = ?").run(runId);
  }

  /** Decides what has waited: for a turn of Home, for the end of an incognito session, or for the next start. */
  settle(resultOf: (runId: string) => string | undefined): number {
    if (isIncognito(this.db)) return 0;
    let decided = 0;
    for (const runId of this.pending()) {
      try { if (this.answered(runId, resultOf(runId))) decided++; }
      catch (error) { console.error(`The Task record of ${runId}: ${(error as Error).message}`); }
    }
    return decided;
  }

  /**
   * Decides the record of one run, in the transaction that has just told its answer, or later from `settle`. `result` is what the notes get,
   * undefined when nothing came. It takes the place of an earlier one that the user has not changed. A turn of Home that is being answered
   * has read records, and one that changes now would make it refuse its own answer. So nothing is decided until that is over, and the
   * caller tries again.
   */
  answered(runId: string, result: string | undefined): HomeTaskClosure | undefined {
    return this.db.transaction(() => {
      if (isIncognito(this.db) || !this.pending().includes(runId) || this.homeTurnActive()) return undefined;
      const { sqlite } = this.db, run = sqlite.prepare(`SELECT s.state, s.started_at, s.finished_at, a.record_id, a.conversation_id,
        (SELECT count(*) FROM json_each(a.plan, '$.workers') part LEFT JOIN task_dispatch_workers w ON w.run_id = a.id AND w.worker_id = json_extract(part.value, '$.id')
          WHERE w.state IS NOT 'succeeded' OR a.own_task = 1 AND w.complete = 0) AS missing
        FROM task_api_starts s JOIN task_admissions a ON a.id = s.run_id WHERE s.run_id = ?`).get(runId)!;
      // A start that a restart cut off is marked over just after this try, and the next one decides it.
      if (run.state === "running") return undefined;
      const recordId = String(run.record_id), record = this.db.getRecord(recordId)!, at = this.now().toISOString();
      const decide = (outcome: HomeTaskClosure["outcome"], receiptId?: string): HomeTaskClosure => {
        sqlite.prepare("INSERT INTO home_task_closures(run_id, record_id, outcome, receipt_id, at) VALUES(?, ?, ?, ?, ?)").run(runId, recordId, outcome, receiptId ?? null, at);
        return { runId, recordId, outcome, ...(receiptId && { receiptId }), at };
      };
      if (record.status === "archived") return decide("left");
      if (result === undefined) return decide("partial");
      const turn = taskAnswerTurn(this.db, run.conversation_id as string | undefined, runId), since = turn?.at ?? String(run.finished_at ?? run.started_at);
      // Whoever has changed its status after the answer came says themselves how it stands.
      const theirs = new RecordTrash(this.db).history(recordId).some((change) => change.at > since && Object.hasOwn(change.before, "status"));
      const all = run.missing === 0, { taskMissing, ...properties } = record.properties;
      const receiptId = new ChangeReceipts(this.db).editOwn(recordId, {
        body: [ownNotes(this.db, record).trimEnd(), result].filter(Boolean).join("\n\n"), ...(all && !theirs && { status: "done" as const }), ...(taskMissing !== undefined && { properties }),
      }, "assistant", turn ? { by: "home", turn: turn.id } : { by: "task" }, "one");
      sqlite.prepare("UPDATE task_api_starts SET answer_kept = ? WHERE run_id = ?").run(markOf(result), runId);
      return decide(all && !theirs ? "done" : "partial", receiptId);
    });
  }

  /** A turn of Home that is being answered now (`home_conversation`, see `HomeConversationStore`). */
  private homeTurnActive(): boolean {
    if (!there(this.db, "home_conversation")) return false;
    const columns = new Set(this.db.sqlite.prepare("PRAGMA table_info(home_conversation)").all().map((column) => String(column.name)));
    if (!columns.has("active_id") || !columns.has("active_phase")) return false;
    const row = this.db.sqlite.prepare("SELECT active_id, active_phase FROM home_conversation WHERE singleton=1").get() as { active_id?: unknown; active_phase?: unknown } | undefined;
    return typeof row?.active_id === "string" && row.active_phase !== "interrupted";
  }
}
