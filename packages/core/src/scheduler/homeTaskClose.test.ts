import { createHash } from "node:crypto";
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
import { TaskAdmissions, type TaskAdmissionAuthority, type TaskAdmissionRequest, type TaskModelPlan } from "./taskAdmission.js";
import { TaskDispatch } from "./taskDispatch.js";
import { installTaskLifecycleSchema } from "./taskLifecycleSchema.js";
import { HomeTaskClosures, TASK_MISSING_PROPERTY } from "./homeTaskClose.js";

const request = "Compare two synthetic reports and produce a summary.";
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const destination = (model: string): Destination => ({ model, place: { at: "provider", name: "Fixture" } });
const main = destination("fake/main"), first = destination("fake/a"), second = destination("fake/b");
const budget = { maxTokens: 100, maxCostMicros: 1000 };
const direct = (submissionId: string) => ({ kind: "direct_request" as const, id: submissionId, digest: digest(request) });
const route = (to: Destination, input = direct("submission-1")): TaskModelPlan => ({ destination: to, fallback: [], inputs: [input], budget: { ...budget } });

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

const authority = (submissionId: string, all = [main, first, second]): TaskAdmissionAuthority =>
  ({ provenance: "user_direct", workspace: workspaceKey(db), policyRevision: "policy-1", localOnly: false,
    recipients: all.map((to) => ({ destination: to, inputs: [direct(submissionId)] })), maxWorkers: 2, maxConcurrent: 2, budget: { maxTokens: 1000, maxCostMicros: 10_000 } });
const admission = (more: { title?: string; submissionId?: string } = {}) => {
  const conversation = conversations.add(undefined, { message: "Real work", reply: "", modelUsed: "fake/main", onDevice: false, context: [], files: [] })!;
  const submissionId = more.submissionId ?? "submission-1";
  const input: TaskAdmissionRequest = { submissionId, title: more.title ?? "Compare reports", request, conversationId: conversation.id,
    plan: { main: route(main, direct(submissionId)), workers: [
      { ...route(first, direct(submissionId)), id: "a", role: "Part a", instruction: "a", dependsOn: [], deadlineMs: 1000 },
      { ...route(second, direct(submissionId)), id: "b", role: "Part b", instruction: "b", dependsOn: [], deadlineMs: 1000 },
    ], maxConcurrent: 2, budget: { maxTokens: 1000, maxCostMicros: 10_000 }, localOnly: false } };
  return { run: admissions.admit(input, authority(submissionId)), conversationId: conversation.id };
};
/** The start has ended and its answer is (or is not) in the chat. */
const finish = (run: { id: string; recordId: string; conversationId?: string }, { answer = "model" as "model" | "plain" | "due" | "none", turn = true, workers = { a: "succeeded", b: "succeeded" } }: { answer?: "model" | "plain" | "due" | "none"; turn?: boolean; workers?: Record<string, string> } = {}) => {
  const at = new Date().toISOString();
  db.transaction(() => {
    db.sqlite.prepare("INSERT INTO task_api_starts(run_id, workspace, state, reserved_cost, started_at, finished_at, answer_state) VALUES(?, ?, 'finished', 0, ?, ?, ?)")
      .run(run.id, workspaceKey(db), at, at, answer === "none" ? null : answer);
    Object.entries(workers).forEach(([worker, state], index) =>
      db.sqlite.prepare("INSERT INTO task_dispatch_workers(run_id, worker_id, ordinal, state) VALUES(?, ?, ?, ?)").run(run.id, worker, index, state));
    if (turn && run.conversationId) conversations.addInTransaction(run.conversationId, { message: "", reply: "Answer", modelUsed: "fake/main", onDevice: false, context: [], files: [], tools: [
      { server: "Solum", tool: "task_results", input: { title: "Compare reports" }, outcome: "answered", text: "", taskAnswer: { runId: run.id, recordId: run.recordId, title: "Compare reports", workers: [] } },
    ] } as never, () => true);
  });
};

describe("the Task that Home made, after its answer is in the chat", () => {
  it("sets the record to done with a receipt in its history, and an undo keeps it open", () => {
    const { run } = admission();
    finish(run);
    const decided = closures.answered(run.id);
    expect(decided).toMatchObject({ runId: run.id, recordId: run.recordId, outcome: "done" });
    const record = db.getRecord(run.recordId)!;
    expect(record.status).toBe("done");
    const receipts = new ChangeReceipts(db), history = new RecordTrash(db).history(run.recordId);
    const change = history.find(({ receipt }) => receipt?.id === decided!.receiptId)!;
    expect(change).toMatchObject({ actor: "assistant", action: "edit", before: { status: "todo" }, receipt: { from: { by: "home" } } });
    expect(receipts.look(run.recordId, decided!.receiptId!).state).toBe("current");

    // Undo brings it back, and it stays open: the decision is kept, also when the start is looked at again.
    expect(receipts.undo(run.recordId, decided!.receiptId!, "desktop_ui").state).toBe("undone");
    expect(db.getRecord(run.recordId)!.status).toBe("todo");
    expect(closures.answered(run.id)).toBeUndefined();
    expect(closures.settle()).toBe(0);
    expect(db.getRecord(run.recordId)!.status).toBe("todo");
  });

  it("leaves the record open and names what is missing when a part did not come back", () => {
    const { run } = admission();
    finish(run, { workers: { a: "succeeded", b: "failed" } });
    const decided = closures.answered(run.id);
    expect(decided).toMatchObject({ outcome: "partial", missing: [{ workerId: "b", role: "Part b", outcome: "failed" }] });
    const record = db.getRecord(run.recordId)!;
    expect(record.status).toBe("todo");
    expect(String(record.properties[TASK_MISSING_PROPERTY])).toContain("Part b");
    expect(String(record.properties[TASK_MISSING_PROPERTY])).toContain("failed");
    expect(record.properties.taskAdmissionId).toBe(run.id);
    expect(new ChangeReceipts(db).look(run.recordId, decided!.receiptId!).state).toBe("current");
    // Partly decided is decided: nothing is added a second time.
    expect(closures.answered(run.id)).toBeUndefined();
    expect(new RecordTrash(db).history(run.recordId).filter(({ receipt }) => receipt !== undefined)).toHaveLength(1);
    // Undo takes what is missing back off the record.
    expect(new ChangeReceipts(db).undo(run.recordId, decided!.receiptId!, "desktop_ui").state).toBe("undone");
    expect(db.getRecord(run.recordId)!.properties.taskMissing).toBeUndefined();
    expect(db.getRecord(run.recordId)!.properties.taskAdmissionId).toBe(run.id);
  });

  it("waits while a turn of Home is being answered and decides once it is over", () => {
    const { run } = admission();
    finish(run);
    db.sqlite.exec("CREATE TABLE home_conversation (singleton INTEGER PRIMARY KEY CHECK(singleton=1), active_id TEXT, active_phase TEXT)");
    db.sqlite.prepare("INSERT INTO home_conversation VALUES(1, 'turn-1', 'asking')").run();
    expect(closures.answered(run.id)).toBeUndefined();
    expect(db.getRecord(run.recordId)!.status).toBe("todo");
    expect(closures.pending()).toEqual([run.id]);
    db.sqlite.prepare("UPDATE home_conversation SET active_id = NULL, active_phase = NULL WHERE singleton = 1").run();
    // Another one goes on beside it.
    db.sqlite.exec("CREATE TABLE home_aside (active_id TEXT PRIMARY KEY, active_phase TEXT); INSERT INTO home_aside VALUES('turn-0', 'running')");
    expect(closures.answered(run.id)).toBeUndefined();
    db.sqlite.exec("UPDATE home_aside SET active_phase = 'interrupted'");
    expect(closures.settle()).toBe(1);
    expect(db.getRecord(run.recordId)!.status).toBe("done");
  });

  it("closes nothing while the answer is not in the chat", () => {
    const { run } = admission();
    finish(run, { turn: false });
    expect(closures.answered(run.id)).toMatchObject({ outcome: "left" });
    expect(db.getRecord(run.recordId)!.status).toBe("todo");
    expect(closures.pending()).toEqual([]);
    // No change and no receipt were written to the record.
    expect(new RecordTrash(db).history(run.recordId).filter(({ receipt }) => receipt !== undefined)).toEqual([]);
  });

  it("does nothing while the start only waits for its answer", () => {
    const { run } = admission();
    finish(run, { answer: "due" });
    expect(closures.answered(run.id)).toBeUndefined();
    expect(db.getRecord(run.recordId)!.status).toBe("todo");
  });

  it("never closes a task that the user wrote themselves", () => {
    const record = db.createRecord({ type: "task", title: "Mine", body: "Write the report", status: "todo", provenance: "user_direct" });
    const ref = { kind: "record" as const, id: record.id, digest: digest("x") };
    const plan = { main: { ...route(main), inputs: [ref] }, workers: [{ ...route(first), inputs: [ref], id: "a", role: "Part a", instruction: "a", dependsOn: [], deadlineMs: 1000 }],
      maxConcurrent: 1, budget: { maxTokens: 1000, maxCostMicros: 10_000 }, localOnly: false };
    const approved = { ...authority("own", [main, first]), recipients: [main, first].map((to) => ({ destination: to, inputs: [ref] })) };
    const run = admissions.admitOwn(record.id, plan, approved, () => undefined);
    db.sqlite.prepare("INSERT INTO task_api_starts(run_id, workspace, state, reserved_cost, started_at, finished_at, answer_state) VALUES(?, ?, 'finished', 0, ?, ?, 'plain')")
      .run(run.id, workspaceKey(db), new Date().toISOString(), new Date().toISOString());
    db.sqlite.prepare("INSERT INTO task_dispatch_workers(run_id, worker_id, ordinal, state) VALUES(?, 'a', 0, 'succeeded')").run(run.id);
    expect(closures.answered(run.id)).toBeUndefined();
    expect(db.getRecord(record.id)!.status).toBe("todo");
    expect(closures.pending()).toEqual([]);
  });

  it("leaves a record that was already closed or archived as it is, also when the person opens it later", () => {
    const archived = admission({ submissionId: "submission-1", title: "Stopped" });
    finish(archived.run);
    db.updateRecord(archived.run.recordId, { status: "archived" });
    expect(closures.answered(archived.run.id)).toMatchObject({ outcome: "left" });
    expect(db.getRecord(archived.run.recordId)!.status).toBe("archived");

    const done = admission({ submissionId: "submission-2", title: "Already done" });
    finish(done.run);
    db.updateRecord(done.run.recordId, { status: "done" });
    expect(closures.answered(done.run.id)).toMatchObject({ outcome: "left" });
    // The person opens it again: Solum does not close it a second time.
    db.updateRecord(done.run.recordId, { status: "todo" });
    expect(closures.settle()).toBe(0);
    expect(db.getRecord(done.run.recordId)!.status).toBe("todo");
  });

  it("closes each Task from before the update once, and leaves one without a result open", () => {
    const old = admission({ submissionId: "old-1", title: "Old with a result" }), waiting = admission({ submissionId: "old-2", title: "Old without" });
    finish(old.run);
    finish(waiting.run, { answer: "due" });
    expect(closures.settle()).toBe(1);
    expect(db.getRecord(old.run.recordId)!.status).toBe("done");
    expect(db.getRecord(waiting.run.recordId)!.status).toBe("todo");
    expect(closures.settle()).toBe(0);
    const receiptId = new RecordTrash(db).history(old.run.recordId).find(({ receipt }) => receipt !== undefined)!.receipt!.id;
    expect(new ChangeReceipts(db).undo(old.run.recordId, receiptId, "desktop_ui").state).toBe("undone");
    expect(closures.settle()).toBe(0);
    expect(db.getRecord(old.run.recordId)!.status).toBe("todo");
  });

  it("keeps the admission of a run that ended well when its Task is closed, and still holds one that is edited while it runs", () => {
    const { run } = admission({ submissionId: "ended", title: "Ended well" });
    finish(run);
    expect(closures.answered(run.id)).toMatchObject({ outcome: "done" });
    expect(db.getRecord(run.recordId)!.status).toBe("done");
    // Neither the closing nor a later edit takes back what the run was admitted for.
    expect(admissions.read(run.id)).toMatchObject({ state: "admitted" });
    db.updateRecord(run.recordId, { title: "Renamed" }, "desktop_ui");
    expect(admissions.read(run.id)).toMatchObject({ state: "admitted" });

    // A run that is still going is held when its Task record is edited.
    const running = admission({ submissionId: "running", title: "Still running" });
    db.sqlite.prepare("INSERT INTO task_api_starts(run_id, workspace, state, reserved_cost, started_at) VALUES(?, ?, 'running', 0, ?)")
      .run(running.run.id, workspaceKey(db), new Date().toISOString());
    db.updateRecord(running.run.recordId, { title: "Edited while running" }, "desktop_ui");
    expect(admissions.read(running.run.id)).toMatchObject({ state: "held", reason: "record_changed" });
  });

  it("makes the trigger again for a workspace whose trigger is the older one, so closing does not hold the run", () => {
    const { run } = admission();
    db.sqlite.exec(`DROP TRIGGER task_admission_record_changed;
      CREATE TRIGGER task_admission_record_changed AFTER UPDATE OF type,title,body,status ON records
      WHEN OLD.type <> NEW.type OR OLD.title <> NEW.title OR OLD.body <> NEW.body OR OLD.status <> NEW.status
      BEGIN UPDATE task_admissions SET state='held',reason='record_changed',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE record_id=OLD.id AND state='admitted' AND begun=0; END`);
    new TaskAdmissions(db);
    const sql = String(db.sqlite.prepare("SELECT sql FROM sqlite_schema WHERE type='trigger' AND name='task_admission_record_changed'").get()!.sql);
    expect(sql).toContain("task_api_starts");
    finish(run);
    expect(closures.answered(run.id)).toMatchObject({ outcome: "done" });
    expect(admissions.read(run.id)).toMatchObject({ state: "admitted" });
  });

  it("waits with the closing while the start of a run says it is still going, and closes once it is marked over", () => {
    const { run } = admission();
    finish(run);
    db.sqlite.prepare("UPDATE task_api_starts SET state = 'running' WHERE run_id = ?").run(run.id);
    expect(closures.answered(run.id)).toBeUndefined();
    expect(db.getRecord(run.recordId)!.status).toBe("todo");
    expect(closures.pending()).toEqual([run.id]);
    // As the start of the next solumd marks what a restart cut off.
    db.sqlite.prepare("UPDATE task_api_starts SET state = 'uncertain', cut_off = 1 WHERE run_id = ?").run(run.id);
    expect(closures.settle()).toBe(1);
    expect(db.getRecord(run.recordId)!.status).toBe("done");
    expect(admissions.read(run.id)).toMatchObject({ state: "admitted" });
  });

  it("leaves a Task from before the update open when its history shows the person changed its status", () => {
    const reopened = admission({ submissionId: "reopened", title: "Done by hand, opened again" });
    finish(reopened.run);
    db.updateRecord(reopened.run.recordId, { status: "done" }, "desktop_ui");
    db.updateRecord(reopened.run.recordId, { status: "todo" }, "desktop_ui");
    expect(closures.settle()).toBe(1);
    expect(db.getRecord(reopened.run.recordId)!.status).toBe("todo");
    expect(db.sqlite.prepare("SELECT outcome FROM home_task_closures WHERE run_id = ?").get(reopened.run.id)).toEqual({ outcome: "left" });
    // Nothing was written on the record by the decision.
    expect(new RecordTrash(db).history(reopened.run.recordId).filter(({ receipt }) => receipt !== undefined)).toEqual([]);
    expect(closures.settle()).toBe(0);

    // A part that did not come back is not put on such a Task either.
    const partly = admission({ submissionId: "partly", title: "Taken in hand" });
    finish(partly.run, { workers: { a: "succeeded", b: "failed" } });
    db.updateRecord(partly.run.recordId, { status: "in_progress" }, "desktop_ui");
    expect(closures.settle()).toBe(1);
    const record = db.getRecord(partly.run.recordId)!;
    expect(record.status).toBe("in_progress");
    expect(record.properties[TASK_MISSING_PROPERTY]).toBeUndefined();
    expect(db.sqlite.prepare("SELECT outcome FROM home_task_closures WHERE run_id = ?").get(partly.run.id)).toEqual({ outcome: "left" });
  });
});
