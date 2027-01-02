import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChangeReceipts } from "../db/changeReceipts.js";
import { Conversations } from "../db/conversations.js";
import { OneDb } from "../db/oneDb.js";
import { RecordTrash } from "../db/recordTrash.js";
import { workspaceKey } from "../db/workspaceKey.js";
import type { Destination } from "../models/providers.js";
import { TaskAdmissions, type TaskAdmissionRequest, type TaskModelPlan } from "./taskAdmission.js";
import { TaskDispatch } from "./taskDispatch.js";
import { installTaskLifecycleSchema } from "./taskLifecycleSchema.js";
import { HomeTaskClosures, ownNotes } from "./homeTaskClose.js";
import { taskResultsText } from "./taskResults.js";

const request = "Compare two synthetic reports and produce a summary.", result = "## Result · 2 Jan 2027, 14:05\n\nReport A is **shorter**.\n\n## Sources\n\n- [A](https://a.example)";
const destination = (model: string): Destination => ({ model, place: { at: "provider", name: "Fixture" } });
const main = destination("fake/main"), first = destination("fake/a"), second = destination("fake/b");
const direct = (submissionId: string) => ({ kind: "direct_request" as const, id: submissionId });
const route = (to: Destination, input = direct("submission-1")): TaskModelPlan => ({ destination: to, fallback: [], inputs: [input] });

let root: string, db: OneDb, admissions: TaskAdmissions, conversations: Conversations, closures: HomeTaskClosures;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "solum-home-task-"));
  db = new OneDb({ workspaceDir: join(root, "workspace") });
  admissions = new TaskAdmissions(db);
  new TaskDispatch(db);
  installTaskLifecycleSchema(db);
  conversations = new Conversations(db);
  closures = new HomeTaskClosures(db);
});
afterEach(() => { db.close(); rmSync(root, { recursive: true, force: true }); });

const admission = (more: { title?: string; submissionId?: string } = {}) => {
  const conversation = conversations.add(undefined, { message: "Real work", reply: "", modelUsed: "fake/main", onDevice: false, context: [], files: [] })!;
  const submissionId = more.submissionId ?? "submission-1";
  const input: TaskAdmissionRequest = { submissionId, title: more.title ?? "Compare reports", request, conversationId: conversation.id,
    plan: { main: route(main, direct(submissionId)), workers: [
      { ...route(first, direct(submissionId)), id: "a", role: "Part a", instruction: "a", dependsOn: [], deadlineMs: 1000 },
      { ...route(second, direct(submissionId)), id: "b", role: "Part b", instruction: "b", dependsOn: [], deadlineMs: 1000 },
    ], maxConcurrent: 2, localOnly: false } };
  return { run: admissions.admit(input), conversationId: conversation.id };
};
/** The start has ended and its answer is (or is not) in the chat. */
const finish = (run: { id: string; recordId: string; conversationId?: string }, { answer = "model" as "model" | "plain" | "due" | "none", turn = true, workers = { a: "succeeded", b: "succeeded" } }: { answer?: "model" | "plain" | "due" | "none"; turn?: boolean; workers?: Record<string, string> } = {}) => {
  const at = new Date().toISOString();
  db.transaction(() => {
    db.sqlite.prepare("INSERT INTO task_api_starts(run_id, workspace, state, reserved_cost, started_at, finished_at, answer_state) VALUES(?, ?, 'finished', 0, ?, ?, ?)")
      .run(run.id, workspaceKey(db), at, at, answer);
    Object.entries(workers).forEach(([worker, state], index) =>
      db.sqlite.prepare("INSERT INTO task_dispatch_workers(run_id, worker_id, ordinal, state) VALUES(?, ?, ?, ?)").run(run.id, worker, index, state));
    if (turn && run.conversationId) conversations.addInTransaction(run.conversationId, { message: "", reply: "Answer", modelUsed: "fake/main", onDevice: false, context: [], files: [], tools: [
      { server: "Solum", tool: "task_results", input: { title: "Compare reports" }, outcome: "answered", text: "", taskAnswer: { runId: run.id, recordId: run.recordId, title: "Compare reports", workers: [] } },
    ] } as never, () => true);
  });
};

const noted = (recordId: string) => new RecordTrash(db).history(recordId).filter(({ receipt }) => receipt !== undefined);
const outcome = (runId: string) => db.sqlite.prepare("SELECT outcome FROM home_task_closures WHERE run_id = ?").get(runId)?.outcome;

describe("the record of a Task, after its answer is in the chat", () => {
  it("has the result in its notes and is done, with a receipt in its history, and an undo keeps it open", () => {
    const { run } = admission();
    finish(run);
    const decided = closures.answered(run.id, result);
    expect(decided).toMatchObject({ runId: run.id, recordId: run.recordId, outcome: "done" });
    expect(db.getRecord(run.recordId)).toMatchObject({ status: "done", body: `${request}\n\n${result}` });
    const receipts = new ChangeReceipts(db), change = noted(run.recordId).find(({ receipt }) => receipt?.id === decided!.receiptId)!;
    expect(change).toMatchObject({ actor: "assistant", action: "edit", before: { status: "todo", body: request }, receipt: { from: { by: "home" } } });
    expect(receipts.look(run.recordId, decided!.receiptId!).state).toBe("current");

    // Undo brings it back, and it stays open: the decision is kept, also when the start is looked at again.
    expect(receipts.undo(run.recordId, decided!.receiptId!, "desktop_ui").state).toBe("undone");
    expect(closures.answered(run.id, result)).toBeUndefined();
    expect(closures.settle(() => result)).toBe(0);
    expect(db.getRecord(run.recordId)).toMatchObject({ status: "todo", body: request });
  });

  it("keeps what came and stays open when a part did not come back, and the next end takes the place of that", () => {
    const { run } = admission();
    db.updateOwnRecord(run.recordId, { properties: { ...db.getRecord(run.recordId)!.properties, taskMissing: "From an older version" } });
    finish(run, { workers: { a: "succeeded", b: "failed" } });
    const decided = closures.answered(run.id, `${result}\n\nMissing: Part b (failed)`);
    expect(decided).toMatchObject({ outcome: "partial" });
    expect(db.getRecord(run.recordId)).toMatchObject({ status: "todo", body: `${request}\n\n${result}\n\nMissing: Part b (failed)`, properties: { taskAdmissionId: run.id } });
    expect(db.getRecord(run.recordId)!.properties.taskMissing).toBeUndefined();
    expect(closures.answered(run.id, result)).toBeUndefined();
    expect(noted(run.recordId)).toHaveLength(1);

    // The user writes below it and has it run again.
    db.updateRecord(run.recordId, { body: db.getRecord(run.recordId)!.body + "\n\nAsk Mina too." }, "desktop_ui");
    db.sqlite.prepare("UPDATE task_dispatch_workers SET state = 'succeeded' WHERE run_id = ?").run(run.id);
    closures.forget(run.id);
    expect(closures.answered(run.id, "## Result · later\n\nAll of it.")).toMatchObject({ outcome: "done" });
    expect(db.getRecord(run.recordId)).toMatchObject({ status: "done", body: `${request}\n\nAsk Mina too.\n\n## Result · later\n\nAll of it.` });
  });

  it("changes nothing when nothing came", () => {
    const { run } = admission();
    finish(run, { answer: "plain", workers: { a: "failed", b: "cancelled" } });
    expect(closures.answered(run.id, undefined)).toMatchObject({ outcome: "partial" });
    expect(db.getRecord(run.recordId)).toMatchObject({ status: "todo", body: request });
    expect(noted(run.recordId)).toEqual([]);
  });

  it("waits while a turn of Home is being answered and is decided once it is over", () => {
    const { run } = admission();
    finish(run);
    db.sqlite.exec("CREATE TABLE home_conversation (singleton INTEGER PRIMARY KEY CHECK(singleton=1), active_id TEXT, active_phase TEXT)");
    db.sqlite.prepare("INSERT INTO home_conversation VALUES(1, 'turn-1', 'asking')").run();
    expect(closures.answered(run.id, result)).toBeUndefined();
    expect(db.getRecord(run.recordId)!.status).toBe("todo");
    expect(closures.pending()).toEqual([run.id]);
    db.sqlite.prepare("UPDATE home_conversation SET active_id = NULL, active_phase = NULL WHERE singleton = 1").run();
    // Another one goes on beside it.
    db.sqlite.exec("CREATE TABLE home_aside (active_id TEXT PRIMARY KEY, active_phase TEXT); INSERT INTO home_aside VALUES('turn-0', 'running')");
    expect(closures.answered(run.id, result)).toBeUndefined();
    db.sqlite.exec("UPDATE home_aside SET active_phase = 'interrupted'");
    expect(closures.settle(() => result)).toBe(1);
    expect(db.getRecord(run.recordId)!.status).toBe("done");
  });

  it("keeps the result also when the chat is gone", () => {
    const { run } = admission();
    finish(run, { answer: "none", turn: false });
    expect(closures.answered(run.id, result)).toMatchObject({ outcome: "done" });
    expect(db.getRecord(run.recordId)).toMatchObject({ status: "done", body: `${request}\n\n${result}` });
    expect(noted(run.recordId)).toMatchObject([{ receipt: { from: { by: "task" } } }]);
    expect(closures.pending()).toEqual([]);
  });

  it("is not decided while the answer is on its way", () => {
    const { run } = admission();
    finish(run, { answer: "due" });
    expect(closures.answered(run.id, result)).toBeUndefined();
    expect(db.getRecord(run.recordId)!.status).toBe("todo");
  });

  it("stays as it is when it was put away, and keeps the result when the user had set it to done", () => {
    const archived = admission({ submissionId: "submission-1", title: "Stopped" });
    finish(archived.run);
    db.updateRecord(archived.run.recordId, { status: "archived" });
    expect(closures.answered(archived.run.id, result)).toMatchObject({ outcome: "left" });
    expect(db.getRecord(archived.run.recordId)).toMatchObject({ status: "archived", body: request });

    const done = admission({ submissionId: "submission-2", title: "Already done" });
    finish(done.run);
    db.updateRecord(done.run.recordId, { status: "done" });
    expect(closures.answered(done.run.id, result)).toMatchObject({ outcome: "done" });
    expect(db.getRecord(done.run.recordId)).toMatchObject({ status: "done", body: `${request}\n\n${result}` });
    // The person opens it again: Solum does not close it a second time.
    db.updateRecord(done.run.recordId, { status: "todo" });
    expect(closures.settle(() => result)).toBe(0);
    expect(db.getRecord(done.run.recordId)!.status).toBe("todo");
  });

  it("is decided once for each Task from before the update, and one without a result stays open", () => {
    const old = admission({ submissionId: "old-1", title: "Old with a result" }), waiting = admission({ submissionId: "old-2", title: "Old without" });
    finish(old.run);
    finish(waiting.run, { answer: "due" });
    expect(closures.settle(() => result)).toBe(1);
    expect(db.getRecord(old.run.recordId)!.status).toBe("done");
    expect(db.getRecord(waiting.run.recordId)!.status).toBe("todo");
    expect(new ChangeReceipts(db).undo(old.run.recordId, noted(old.run.recordId)[0]!.receipt!.id, "desktop_ui").state).toBe("undone");
    expect(closures.settle(() => result)).toBe(0);
    expect(db.getRecord(old.run.recordId)!.status).toBe("todo");
  });

  it("waits while the start of a run says it is still going, and is decided once it is marked over", () => {
    const { run } = admission();
    finish(run);
    db.sqlite.prepare("UPDATE task_api_starts SET state = 'running' WHERE run_id = ?").run(run.id);
    expect(closures.answered(run.id, result)).toBeUndefined();
    expect(db.getRecord(run.recordId)!.status).toBe("todo");
    expect(closures.pending()).toEqual([run.id]);
    // As the start of the next solumd marks what a restart cut off.
    db.sqlite.prepare("UPDATE task_api_starts SET state = 'uncertain', cut_off = 1 WHERE run_id = ?").run(run.id);
    expect(closures.settle(() => result)).toBe(1);
    expect(db.getRecord(run.recordId)!.status).toBe("done");
    expect(admissions.read(run.id)).toMatchObject({ state: "admitted" });
  });

  it("keeps the status that the user gave it after the answer had come", () => {
    const { run } = admission();
    finish(run);
    db.sqlite.prepare("UPDATE conversation_turns SET created_at = '2027-01-01T00:00:00.000Z'").run();
    db.updateRecord(run.recordId, { status: "done" }, "desktop_ui");
    db.updateRecord(run.recordId, { status: "in_progress" }, "desktop_ui");
    expect(closures.settle(() => result)).toBe(1);
    expect(db.getRecord(run.recordId)).toMatchObject({ status: "in_progress", body: `${request}\n\n${result}` });
    expect(outcome(run.id)).toBe("partial");
  });
});

describe("a task that the user had before", () => {
  const mine = (more: Partial<Parameters<OneDb["createRecord"]>[0]> = {}) => db.createRecord({ type: "task", title: "Mine", body: "Write the report", status: "todo", provenance: "user_direct", ...more });
  /** One run of it that is over. */
  const ran = (recordId: string, complete: boolean) => {
    const ref = { kind: "record" as const, id: recordId };
    const run = admissions.admitOwn(recordId, { main: { ...route(main), inputs: [ref] }, maxConcurrent: 1, localOnly: false,
      workers: [{ ...route(first), inputs: [ref], id: "a", role: "Solum", instruction: "a", dependsOn: [], deadlineMs: 1000 }] });
    admissions.begin(run.id);
    db.sqlite.prepare("INSERT INTO task_api_starts(run_id, workspace, state, reserved_cost, started_at, finished_at, answer_state) VALUES(?, ?, 'finished', 0, ?, ?, 'none')")
      .run(run.id, workspaceKey(db), new Date().toISOString(), new Date().toISOString());
    db.sqlite.prepare("INSERT INTO task_dispatch_workers(run_id, worker_id, ordinal, state, complete) VALUES(?, 'a', 0, 'succeeded', ?)").run(run.id, Number(complete));
    return run.id;
  };

  it("is done only when the worker says that nothing is left for the user", () => {
    const open = mine(), whole = mine();
    expect(closures.answered(ran(open.id, false), result)).toMatchObject({ outcome: "partial" });
    expect(db.getRecord(open.id)).toMatchObject({ status: "todo", body: `Write the report\n\n${result}` });
    expect(noted(open.id)).toMatchObject([{ actor: "assistant", receipt: { from: { by: "task" } } }]);
    expect(closures.answered(ran(whole.id, true), result)).toMatchObject({ outcome: "done" });
    expect(db.getRecord(whole.id)).toMatchObject({ status: "done", body: `Write the report\n\n${result}` });
  });

  it("gives the next worker only what the user wrote, and shows the newest result", () => {
    const { id } = mine();
    closures.answered(ran(id, false), result);
    expect(ownNotes(db, db.getRecord(id)!)).toBe("Write the report");
    const second = ran(id, false);
    expect(admissions.read(second)!.plan!.order).toEqual({ title: "Mine", text: "Write the report" });
    closures.answered(second, "## Result · later\n\nBetter.");
    expect(db.getRecord(id)!.body).toBe("Write the report\n\n## Result · later\n\nBetter.");

    // A model that gets these notes does not get the result a second time.
    db.sqlite.prepare("UPDATE task_dispatch_workers SET result = 'Better.' WHERE run_id = ?").run(second);
    expect(taskResultsText(db, id, db.getRecord(id)!.body)).toBeUndefined();
    expect(taskResultsText(db, id, "Write the report")).toContain("Better.");

    // A result that the user has worked on is theirs.
    db.updateRecord(id, { body: "Write the report\n\n## Result · later\n\nBetter, and mine." });
    expect(ownNotes(db, db.getRecord(id)!)).toBe("Write the report\n\n## Result · later\n\nBetter, and mine.");
    closures.answered(ran(id, false), result);
    expect(db.getRecord(id)!.body).toBe(`Write the report\n\n## Result · later\n\nBetter, and mine.\n\n${result}`);
  });

  it("leaves the result of this time out of the next time of one that repeats", () => {
    const { id } = mine({ dueAt: "2027-03-01", repeat: { rule: "FREQ=WEEKLY" } });
    closures.answered(ran(id, true), result);
    expect(db.getRecord(id)).toMatchObject({ status: "done", body: `Write the report\n\n${result}` });
    const next = db.getRecord(db.getRecord(id)!.repeat!.next!)!;
    expect(next).toMatchObject({ status: "todo", body: "Write the report" });
  });
});
