import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Conversations } from "../db/conversations.js";
import { installHomeConversationSchema } from "../db/homeConversationSchema.js";
import { OneDb } from "../db/oneDb.js";
import { Recordings } from "../meetings/recordings.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { Notices } from "../notices.js";
import { SchedulerEngine } from "../scheduler/scheduler.js";
import { beginRun, keepAlive, noteQuit } from "./recovery.js";
import { markStop, noteImport, noteStop, stopNotice } from "./stopped.js";

const at = (hours: number, minutes = 0) => new Date(Date.UTC(2026, 0, 2, hours, minutes));
let dir: string, db: OneDb;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-stopped-"));
  db = new OneDb({ workspaceDir: dir });
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});
/** A run that is killed, and the start after it. */
const crash = (from: Date, until: Date, meanwhile: () => void) => {
  beginRun(dir, { pid: 4242, now: from });
  meanwhile();
  keepAlive(dir, until);
};
const start = (now: Date) => { beginRun(dir, { now }); noteStop(db); return stopNotice(db); };
const record = (started: Date, title = "Talk with the bank") => {
  const recordings = new Recordings(db), { record: made, lease } = recordings.start(title, started);
  recordings.add(lease, 0, new Uint8Array(3200), started);
  return made.id;
};

it("names a recording and an import, says about when it was, and keeps only kinds and ids in the file", () => {
  let id = "";
  crash(at(1), at(2), () => { id = record(at(1, 30)); noteImport(dir, "reprise", at(1, 40)); noteImport(dir, "notes", at(1, 50))(); });
  expect(start(at(9))).toEqual({
    id: at(9).toISOString(), at: at(2).toISOString(), tell: true, closed: false,
    work: [{ kind: "recording", recordId: id, title: "Talk with the bank" }, { kind: "import", what: "reprise" }],
  });
  expect(readFileSync(join(dir, "recovery", "stop.json"), "utf8")).not.toContain("bank");
  expect(existsSync(join(dir, "recovery", "import-reprise.json"))).toBe(false);
  // Under the name that it has now, and not at all when the user has removed it.
  db.sqlite.prepare("UPDATE records SET title = 'Bank' WHERE id = ?").run(id);
  expect(stopNotice(db)!.work[0]).toMatchObject({ title: "Bank" });
  db.sqlite.exec("DELETE FROM recordings");
  db.deleteRecord(id);
  expect(stopNotice(db)!.work).toEqual([{ kind: "import", what: "reprise" }]);
});

it("does not name what an earlier stop has cut off, unless nobody was told of that", () => {
  crash(at(1), at(2), () => { record(at(1, 30)); });
  // The next run stops too, before the app could say anything.
  const first = start(at(9))!;
  crash(at(10), at(11), () => { noteImport(dir, "chats", at(10, 30)); });
  const second = start(at(12))!;
  expect(second.id).not.toBe(first.id);
  expect(second.work.map(({ kind }) => kind)).toEqual(["recording", "import"]);
  markStop(dir, second.id, "told");
  // The recording is still there and not ended, and it was told.
  crash(at(13), at(14), () => {});
  expect(start(at(15))!.work).toEqual([]);
});

it("names a job of the user, says when it had only one time, and names the reading of a Notion workspace", async () => {
  const engine = new SchedulerEngine(db);
  await engine.init();
  const make = (name: string, schedule: string) => {
    const wish = { name, prompt: "Sort my plans.", modelId: "claude", onDevice: false, schedule, timeZone: "", reads: { records: false, memory: false }, result: { note: true, notice: true } };
    return engine.createOwnJob(wish, engine.previewOwnJob(wish, at(1)).yes, undefined, at(1));
  };
  const daily = make("Plan of the day", "0 8 * * *"), once = make("Look at the lease", "@once 2026-06-01T08:00");
  crash(at(1), at(2), () => {
    for (const [index, { id }] of [daily, once].entries()) db.sqlite.prepare("INSERT INTO scheduler_open_runs (job_id, run_id, started_at) VALUES (?, ?, ?)").run(id, `r${index}`, at(1, 30 + index).toISOString());
    noteImport(dir, "notion", at(1, 40));
  });
  // Its only time is used up when it is taken.
  await engine.toggleJob(once.id, false);
  const { id, work } = start(at(9))!;
  expect(work).toEqual([{ kind: "import", what: "notion" }, { kind: "job", job: { id: daily.id, name: "Plan of the day", type: "own" } }, { kind: "job", job: { id: once.id, name: "Look at the lease", type: "own" }, over: true }]);
  expect(readFileSync(join(dir, "recovery", "stop.json"), "utf8")).not.toMatch(/plan|lease/i);
  // The run is over, and the notice names it. So it is not a failed job as well.
  await new SchedulerEngine(db).init();
  const hub = new MemoryHub(dir);
  await hub.init();
  expect((await new Notices(db, hub).list(at(10))).notices.map(({ id }) => id)).toEqual([`stop:${id}`]);
  engine.deleteOwnJob(daily.id, 1);
  expect(stopNotice(db)!.work).toHaveLength(2);
});

it("is told in one run, and not after it was closed", () => {
  crash(at(1), at(2), () => { record(at(1, 30)); });
  const { id } = start(at(9))!;
  markStop(dir, "another", "closed");
  markStop(dir, id, "told");
  expect(stopNotice(db)).toMatchObject({ tell: true });
  markStop(dir, id, "closed");
  expect(stopNotice(db)).toMatchObject({ tell: false, closed: true });
  rmSync(join(dir, "recovery"), { recursive: true });
  crash(at(10), at(11), () => { noteImport(dir, "chats", at(10, 30)); });
  const again = start(at(12))!;
  markStop(dir, again.id, "told");
  rmSync(join(dir, "recovery", "run.json"));
  expect(start(at(13))).toMatchObject({ id: again.id, tell: false });
});

it("tells of an end that took too long only when it has cut something off", () => {
  beginRun(dir, { now: at(1) });
  noteQuit(dir);
  expect(start(at(2))).toBeUndefined();
  noteImport(dir, "chats", at(3));
  noteQuit(dir);
  expect(start(at(4))).toMatchObject({ work: [{ kind: "import", what: "chats" }] });
});

it("leaves out an answer that was kept right before the stop, and everything after a restore", () => {
  new Conversations(db);
  installHomeConversationSchema(db);
  const turn = (answer: number | null) => db.sqlite.prepare("UPDATE home_conversation SET active_id = 'a', active_message = 'What is due?', active_phase = 'running', active_started = ?, active_answer = ?").run(at(1, 30).toISOString(), answer);
  crash(at(1), at(2), () => { turn(1); });
  expect(start(at(3))!.work).toEqual([]);
  crash(at(1), at(2), () => { turn(null); });
  expect(start(at(3))!.work).toEqual([{ kind: "home", title: "What is due?" }]);
  // Home has another question now.
  db.sqlite.exec("UPDATE home_conversation SET active_id = NULL");
  expect(stopNotice(db)!.work).toEqual([{ kind: "home" }]);
  rmSync(join(dir, "recovery"), { recursive: true });
  crash(at(1), at(2), () => { turn(null); noteImport(dir, "chats", at(1, 30)); });
  beginRun(dir, { now: at(3) });
  noteStop(db, true);
  expect(stopNotice(db)).toBeUndefined();
  expect(existsSync(join(dir, "recovery", "import-chats.json"))).toBe(false);
});

it("names each question that was being answered, also when the workspace is from before there could be several", () => {
  new Conversations(db);
  installHomeConversationSchema(db);
  const began = at(1, 30).toISOString();
  db.sqlite.prepare("UPDATE home_conversation SET active_id = 'b', active_message = 'What is a heron?', active_phase = 'running', active_started = ?").run(at(1, 31).toISOString());
  const aside = db.sqlite.prepare("INSERT INTO home_aside (active_id, active_message, active_phase, active_started, active_answer) VALUES (?, ?, ?, ?, ?)");
  crash(at(1), at(2), () => {
    aside.run("a", "Compare ten tents", "running", began, null);
    aside.run("kept", "It has its answer", "running", began, 7);
    aside.run("stopped", "The user stopped it", "interrupted", began, null);
  });
  expect(start(at(3))!.work).toEqual([{ kind: "home", title: "What is a heron?" }, { kind: "home", title: "Compare ten tents" }]);
  rmSync(join(dir, "recovery"), { recursive: true });
  crash(at(1), at(2), () => { db.sqlite.exec("DROP TABLE home_aside; ALTER TABLE home_conversation DROP COLUMN active_answer"); });
  expect(start(at(3))!.work).toEqual([{ kind: "home", title: "What is a heron?" }]);
});

it("is one entry behind the bell, and a job that it names is no second one", async () => {
  const hub = new MemoryHub(dir), engine = new SchedulerEngine(db), notices = new Notices(db, hub), kinds = async (now: Date) => (await notices.list(now)).notices.map(({ kind }) => kind);
  await Promise.all([hub.init(), engine.init()]);
  // Any job, also one without steps.
  crash(at(1), at(2), () => { db.sqlite.prepare("INSERT INTO scheduler_open_runs (job_id, run_id, started_at) VALUES ('brief', 'r1', ?)").run(at(1, 30).toISOString()); });
  start(at(3));
  await new SchedulerEngine(db).init();
  expect(await engine.listRuns(1, "brief")).toMatchObject([{ id: "r1", status: "error" }]);
  expect((await notices.list(at(4))).notices).toMatchObject([{ kind: "stopped", at: at(2).toISOString(), work: [{ kind: "job", job: { id: "brief", type: "brief" } }] }]);
  // What fails after that is news of its own, and what stood before it stays.
  const failed = (id: string, when: Date) => db.sqlite.prepare("INSERT INTO scheduler_runs (id, job_id, job_type, job_name, owner, started_at, finished_at, status, summary, metrics) VALUES (?, 'brief', 'brief', 'Brief', 'solum', ?, ?, 'error', 'Disk full', '{}')").run(id, when.toISOString(), when.toISOString());
  failed("r2", at(3, 30));
  expect((await notices.list(at(4))).notices).toMatchObject([{ id: "run:r2", kind: "job_failed", runs: 1 }, { kind: "stopped" }]);
  db.sqlite.exec("DELETE FROM scheduler_runs WHERE id = 'r2'");
  // It is over at some time, whether anybody has seen it or not.
  expect(await kinds(new Date(at(3).getTime() + 31 * 86_400_000))).toEqual(["job_failed"]);
});
