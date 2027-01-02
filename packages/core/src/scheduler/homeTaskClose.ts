import type { OneDb } from "../db/oneDb.js";
import { ChangeReceipts, type ChangeSource } from "../db/changeReceipts.js";
import { RecordTrash } from "../db/recordTrash.js";
import { workspaceKey } from "../db/workspaceKey.js";
import { isIncognito } from "../incognito/session.js";
import type { TaskPlan } from "./taskAdmission.js";
import { workerModel } from "./taskAnswer.js";
import { taskOutcome, type TaskOutcome } from "./taskResults.js";

/**
 * What became of the One DB Task that Home made out of a request in the chat (one admission that is not
 * `own_task`, whose record holds `taskAdmissionId`). Once the answer is in that chat, the record is decided once:
 * every worker returned a result → done; a part is missing → it stays open and names what is missing
 * (`properties.taskMissing`); the person had already closed or archived it → left as it is. The decision is kept in
 * `home_task_closures`, so an undo or a task that the person opens again is never closed a second time, and the
 * backfill of runs from before this table closes each one only once.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS home_task_closures (
  run_id TEXT PRIMARY KEY,
  record_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('done','partial','left')),
  receipt_id TEXT,
  missing TEXT,
  at TEXT NOT NULL
);`;

export type HomeTaskClosureOutcome = "done" | "partial" | "left";
export interface HomeTaskMissing {
  workerId: string;
  role: string;
  model: string;
  outcome: TaskOutcome;
}
export interface HomeTaskClosure {
  runId: string;
  recordId: string;
  outcome: HomeTaskClosureOutcome;
  /** The change in the record's history, when one was made. Undo takes it back. */
  receiptId?: string;
  /** What the workers did not return (partial only). */
  missing?: HomeTaskMissing[];
  at: string;
}

/** In the properties of the Task record: which part did not come back, so that the open Task says what is missing. */
export const TASK_MISSING_PROPERTY = "taskMissing";

/** The line written on the record for what is missing. Roles and models as they were approved. */
export const homeTaskMissingText = (missing: readonly HomeTaskMissing[]): string =>
  missing.map(({ role, model, outcome }) => `${role} (${model}): ${outcome.replaceAll("_", " ")}`).join("; ");

export function installHomeTaskClosures(db: OneDb): void {
  db.sqlite.exec(SCHEMA);
}

/** The record of a Task that Home made, once the answer to it is in the chat. It changes the record, never the run. */
export class HomeTaskClosures {
  constructor(private readonly db: OneDb, private readonly now = () => new Date()) {
    installHomeTaskClosures(db);
  }

  /** Runs whose answer is in the chat and whose Task record has no decision yet. This may be from before the update. */
  pending(): string[] {
    const tables = new Set(this.db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map((row) => String(row.name)));
    if (!tables.has("task_admissions") || !tables.has("task_api_starts") || !tables.has("records")) return [];
    const workspace = workspaceKey(this.db);
    return this.db.sqlite.prepare(`SELECT s.run_id AS id FROM task_api_starts s
      JOIN task_admissions a ON a.id = s.run_id
      JOIN records r ON r.id = a.record_id AND r.type = 'task'
      LEFT JOIN home_task_closures c ON c.run_id = s.run_id
      WHERE s.workspace = ? AND a.workspace_key = ? AND a.own_task = 0 AND s.answer_state IN ('model', 'plain') AND c.run_id IS NULL
        AND json_extract(r.properties, '$.taskAdmissionId') = a.id
      ORDER BY s.started_at, s.run_id`).all(workspace, workspace).map((row) => String(row.id));
  }

  /** The user has the run go on, so its Task is decided again at its next end. */
  forget(runId: string): void {
    this.db.sqlite.prepare("DELETE FROM home_task_closures WHERE run_id = ?").run(runId);
  }

  /** Decides every answered Home Task that has no decision yet. Runs at the start, and after an incognito session. */
  settle(): number {
    if (isIncognito(this.db)) return 0;
    let decided = 0;
    for (const runId of this.pending()) {
      try { if (this.answered(runId, undefined, true)) decided++; }
      catch (error) { console.error(`The Task record of ${runId}: ${(error as Error).message}`); }
    }
    return decided;
  }

  /**
   * Decides the Task record of one run. Call in the transaction that has just put the answer in the chat (the chat
   * turn and `answer_state`), or from `settle`. Without the answer in the chat (or a plan) nothing is closed: the
   * record stays open and is marked `left`. While a turn of Home is being answered, or the run itself has not ended
   * yet, it returns undefined and keeps no decision, so the caller tries again when that is over.
   *
   * `settled` is a decision made later by `settle`, for a run from before this decision existed or one that waited:
   * a Task whose history shows its status changed (done by hand, then opened again) is the person's, and is left as
   * it is.
   */
  answered(runId: string, turn?: number, settled = false): HomeTaskClosure | undefined {
    return this.db.transaction(() => {
      if (isIncognito(this.db)) return undefined;
      const workspace = workspaceKey(this.db);
      const start = this.db.sqlite.prepare(`SELECT s.workspace, s.state, s.answer_state, a.record_id, a.own_task, a.conversation_id, a.plan, a.workspace_key
        FROM task_api_starts s JOIN task_admissions a ON a.id = s.run_id WHERE s.run_id = ?`).get(runId) as
        { workspace?: unknown; state?: unknown; answer_state?: unknown; record_id?: unknown; own_task?: unknown; conversation_id?: unknown; plan?: unknown; workspace_key?: unknown } | undefined;
      if (!start || start.workspace !== workspace || start.workspace_key !== workspace) return undefined;
      // A task that the user wrote themselves is theirs to close; a run never closes it.
      if (start.own_task !== 0) return undefined;
      if (start.answer_state !== "model" && start.answer_state !== "plain") return undefined;
      if (this.db.sqlite.prepare("SELECT 1 FROM home_task_closures WHERE run_id = ?").get(runId)) return undefined;
      if (typeof start.record_id !== "string") return undefined;
      const at = this.now().toISOString();
      // A plan that is gone (the Task was deleted and restored) has no workers left to tell of; it is not closed.
      let plan: TaskPlan | undefined;
      if (typeof start.plan === "string") {
        try {
          const parsed = JSON.parse(start.plan) as TaskPlan;
          if (parsed && Array.isArray(parsed.workers)) plan = parsed;
        } catch { /* left below */ }
      }
      if (!plan) return this.remember(runId, start.record_id, "left", undefined, undefined, at);
      // The result has to be in the chat itself, not only the state of the start row. Without it there is nothing
      // to close, and the Task stays open for the person.
      const chatTurn = this.answerTurn(start.conversation_id, runId);
      if (chatTurn === undefined) return this.remember(runId, start.record_id, "left", undefined, undefined, at);
      // An answer of Home that is being prepared has read records. A record that changes now makes it refuse what it
      // was about to say as stale, so the decision waits until that turn is over (`TaskAnswers` tries again).
      if (this.homeTurnActive()) return undefined;
      const recordId = start.record_id, record = this.db.getRecord(recordId);
      if (!record || record.type !== "task" || String(record.properties.taskAdmissionId ?? "") !== runId) return undefined;

      const hasWorkers = !!this.db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='task_dispatch_workers'").get();
      const rows = new Map(hasWorkers
        ? this.db.sqlite.prepare("SELECT worker_id, state, reason, uncertain FROM task_dispatch_workers WHERE run_id = ? ORDER BY ordinal").all(runId).map((row) => [String(row.worker_id), row]) : []);
      const missing: HomeTaskMissing[] = [];
      for (const worker of plan.workers) {
        const row = rows.get(worker.id);
        const outcome: TaskOutcome = row ? taskOutcome(row) : "not_run";
        if (outcome !== "done") missing.push({ workerId: worker.id, role: worker.role, model: workerModel(worker), outcome });
      }

      const receipts = new ChangeReceipts(this.db);
      const from: ChangeSource = { by: "home", turn: turn ?? chatTurn };
      const open = record.status === "todo" || record.status === "in_progress";
      // A Task that the person has changed the status of in its history (done by hand and opened again): theirs.
      const theirs = settled && this.statusChanged(recordId);
      if (missing.length === 0) {
        if (!open) return this.remember(runId, recordId, "left", undefined, undefined, at);
        if (theirs) return this.remember(runId, recordId, "left", undefined, undefined, at);
        // The Task is closed once the run is over. A start that a restart cut off is marked over just after this
        // try (`settleCutOff`), and the next one decides it.
        if (start.state === "running") return undefined;
        // A part that was missing the last time has come with this run.
        const { [TASK_MISSING_PROPERTY]: missed, ...properties } = record.properties;
        const receiptId = receipts.editOwn(recordId, { status: "done", ...(missed !== undefined && { properties }) }, "assistant", from);
        return receiptId ? this.remember(runId, recordId, "done", receiptId, undefined, at) : this.remember(runId, recordId, "left", undefined, undefined, at);
      }
      // Ended without a result, or only a part of it is there: it stays open and says what is missing.
      if (!open) return this.remember(runId, recordId, "left", undefined, missing, at);
      if (theirs) return this.remember(runId, recordId, "left", undefined, missing, at);
      const receiptId = receipts.editOwn(recordId, { properties: { ...record.properties, [TASK_MISSING_PROPERTY]: homeTaskMissingText(missing) } }, "assistant", from);
      return this.remember(runId, recordId, "partial", receiptId, missing, at);
    });
  }

  /** Whether the history of the record shows its status changed: the person had the Task in hand (in the app, a widget, a paired device or the chat). */
  private statusChanged(recordId: string): boolean {
    return new RecordTrash(this.db).history(recordId).some(({ before }) => Object.hasOwn(before, "status"));
  }

  /** A turn of Home that is being answered now (`home_conversation`, see `HomeConversationStore`). */
  private homeTurnActive(): boolean {
    const tables = new Set(this.db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map((row) => String(row.name)));
    if (!tables.has("home_conversation")) return false;
    const columns = new Set(this.db.sqlite.prepare("PRAGMA table_info(home_conversation)").all().map((column) => String(column.name)));
    if (!columns.has("active_id") || !columns.has("active_phase")) return false;
    const row = this.db.sqlite.prepare("SELECT active_id, active_phase FROM home_conversation WHERE singleton=1").get() as { active_id?: unknown; active_phase?: unknown } | undefined;
    return typeof row?.active_id === "string" && row.active_phase !== "interrupted";
  }

  /** The turn in the chat that began the Task which carries its answer, if it is still there. */
  private answerTurn(conversationId: unknown, runId: string): number | undefined {
    if (typeof conversationId !== "string" || !conversationId) return undefined;
    const columns = new Set(this.db.sqlite.prepare("PRAGMA table_info(conversation_turns)").all().map((column) => String(column.name)));
    if (!columns.has("tools")) return undefined;
    const row = this.db.sqlite.prepare(`SELECT t.id AS id FROM conversation_turns t, json_each(t.tools) step
      WHERE t.conversation_id = ? AND json_extract(step.value, '$.taskAnswer.runId') = ? ORDER BY t.id DESC LIMIT 1`).get(conversationId, runId) as { id?: unknown } | undefined;
    return typeof row?.id === "number" ? row.id : undefined;
  }

  private remember(runId: string, recordId: string, outcome: HomeTaskClosureOutcome, receiptId: string | undefined, missing: HomeTaskMissing[] | undefined, at: string): HomeTaskClosure {
    this.db.sqlite.prepare("INSERT INTO home_task_closures(run_id, record_id, outcome, receipt_id, missing, at) VALUES(?, ?, ?, ?, ?, ?)")
      .run(runId, recordId, outcome, receiptId ?? null, missing ? JSON.stringify(missing) : null, at);
    return { runId, recordId, outcome, ...(receiptId && { receiptId }), ...(missing && { missing }), at };
  }
}
