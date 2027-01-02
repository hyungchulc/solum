import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AgentInbox } from "../adapters/agentInbox.js";
import { OneDb } from "../db/oneDb.js";
import { workspaceKey } from "../db/workspaceKey.js";
import { SchedulerEngine } from "../scheduler/scheduler.js";
import { TaskDispatch } from "../scheduler/taskDispatch.js";
import { installTaskLifecycleSchema } from "../scheduler/taskLifecycleSchema.js";
import { finishedTasks, finishedWork } from "./finishedWork.js";

let dir: string, db: OneDb;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-finished-")); db = new OneDb({ workspaceDir: dir }); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const at = (minute: number) => new Date(Date.UTC(2030, 0, 1, 0, minute)).toISOString();
/** A Task with its workers, as the daemon leaves it. */
function task(title: string, minute: number, workers: string[], { state = "finished", admission = "admitted", workspace = workspaceKey(db) } = {}) {
  const record = db.createRecord({ type: "task", title, body: "", provenance: "user_direct" }), run = `run-${title}`;
  db.sqlite.prepare("INSERT INTO task_admissions (id, submission_id, workspace_key, request_digest, record_id, policy_revision, plan, state, created_at, updated_at) VALUES (?, ?, ?, 'd', ?, '1', ?, ?, ?, ?)")
    .run(run, run, workspace, record.id, JSON.stringify({ workers: [{ destination: { model: "claude" } }] }), admission, at(0), at(minute));
  db.sqlite.prepare("INSERT INTO task_api_starts (run_id, workspace, state, reserved_cost, started_at, finished_at) VALUES (?, ?, ?, 1, ?, ?)").run(run, workspace, state, at(0), at(minute));
  workers.forEach((worker, index) => db.sqlite.prepare("INSERT INTO task_dispatch_workers (run_id, worker_id, ordinal, state, sent_at) VALUES (?, ?, ?, ?, ?)").run(run, `w${index}`, index, worker, worker === "held" ? null : 1));
}

it("reads what is over after a restart, one row for each Task, and never one of another workspace", async () => {
  expect(finishedWork(db)).toEqual({ items: [] });
  await new SchedulerEngine(db).init(); new TaskDispatch(db); installTaskLifecycleSchema(db);
  const { agent } = new AgentInbox(db).add("pickle", "Pickle");
  db.sqlite.prepare("INSERT INTO inbox_tasks (id, agent_id, post_key, text, created_at, state, finished_at, claims) VALUES ('i', ?, 'k', 'Book a table', ?, 'done', ?, 1)").run(agent.id, Date.parse(at(1)), Date.parse(at(30)));
  db.sqlite.prepare("INSERT INTO inbox_tasks (id, agent_id, post_key, text, created_at, state, finished_at, claims) VALUES ('never', ?, 'n', 'Nobody got it', ?, 'failed', ?, 0)").run(agent.id, Date.parse(at(1)), Date.parse(at(31)));
  db.sqlite.prepare("INSERT INTO scheduler_runs (id, job_id, job_name, job_type, owner, started_at, finished_at, status, summary, metrics) VALUES ('r', 'brief', 'Brief', 'brief', 'solum_daemon', ?, ?, 'ok', '', '{}')").run(at(1), at(20));
  task("all", 50, ["succeeded", "succeeded"]); task("some", 40, ["succeeded", "failed"]); task("none", 35, ["failed"]);
  task("unknown", 10, ["held"], { state: "uncertain" }); task("stopped", 5, ["cancelled"], { admission: "cancelled", state: "uncertain" });
  task("running", 60, ["sending"], { state: "running" }); task("elsewhere", 55, ["succeeded"], { workspace: "other" });
  db.close(); db = new OneDb({ workspaceDir: dir });

  const { items, next } = finishedWork(db);
  expect(items.map(({ task, status, partial }) => [task, status, partial])).toEqual([
    ["all", "done", undefined], ["some", "done", true], ["none", "failed", undefined], ["Book a table", "done", undefined],
    ["Brief", "done", undefined], ["unknown", "interrupted", undefined], ["stopped", "cancelled", undefined]]);
  expect(items[0]).toMatchObject({ kind: "task", taskRunId: "run-all", taskRecordId: expect.any(String), workers: 2, startedAt: at(0), finishedAt: at(50) });
  expect(items[2]).toMatchObject({ model: "claude" });
  expect(items[3]).toMatchObject({ kind: "inbox", agent: "Pickle", inboxTaskId: "i" });
  expect(items[4]).toMatchObject({ kind: "job", jobId: "brief", jobRunId: "r" });
  expect(next).toBeUndefined();

  expect(finishedTasks(db, { after: at(35), limit: 9 }).map(({ task }) => task)).toEqual(["all", "some", "none"]);

  const first = finishedWork(db, { limit: 3 });
  expect(first.items.map(({ task }) => task)).toEqual(["all", "some", "none"]);
  expect(finishedWork(db, { limit: 10, before: first.next }).items.map(({ task }) => task)).toEqual(["Book a table", "Brief", "unknown", "stopped"]);
});
