import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Calendars } from "../calendar/calendars.js";
import { LAST_READ_NOTE } from "../connectors/outages.js";
import { OneDb } from "../db/oneDb.js";
import { beginIncognito } from "../incognito/session.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { UsageLog } from "../models/usage.js";
import { Notices } from "../notices.js";
import { DEFAULT_EXCLUSION_RULES } from "../security/ingestFilter.js";
import { updateSettings } from "../settings/settings.js";
import { SchedulerEngine } from "./scheduler.js";
import { readOwnJob } from "./ownJobs.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

let dir: string, bin: string, db: OneDb, engine: SchedulerEngine, hub: MemoryHub;

const at = (iso: string) => vi.setSystemTime(new Date(iso));
const asked = () => (existsSync(join(bin, "asked")) ? readFileSync(join(bin, "asked"), "utf8").split("\0").filter(Boolean) : []);
const wish = (more: object = {}) => ({
  name: "Plan of the day", prompt: "Sort my plans for today.", modelId: "claude", onDevice: false, schedule: "0 8 * * *", timeZone: "Asia/Seoul",
  reads: { records: true, memory: false }, result: { note: true, notice: true }, ...more,
});
const make = (more: object = {}, proposal?: string) => engine.createOwnJob(wish(more), engine.previewOwnJob(wish(more)).yes, proposal);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at("2026-12-30T01:00:00Z"); // Ten in the morning in Seoul.
  dir = mkdtempSync(join(tmpdir(), "solum-own-jobs-"));
  bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), `#!${process.execPath}
const fs = require("node:fs"), text = fs.readFileSync(0, "utf8");
fs.appendFileSync(${JSON.stringify(join(bin, "asked"))}, text + "\\0");
if (fs.existsSync(${JSON.stringify(join(bin, "fail"))})) { console.log(JSON.stringify({ type: "result", is_error: true, result: "It is broken." })); process.exit(1); }
console.log(JSON.stringify({ type: "result", is_error: false, result: "THE ANSWER" }));`);
  runnable(join(bin, "claude"));
  vi.stubEnv("PATH", bin);
  vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
  engine = new SchedulerEngine(db);
  hub = new MemoryHub(join(dir, "workspace"));
  await Promise.all([engine.init(), hub.init()]);
  // Only the job of the test.
  for (const { id, enabled } of await engine.listJobs()) if (enabled) await engine.toggleJob(id, false);
});
afterEach(() => {
  db.close();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

describe("the yes", () => {
  it("shows the next three times in the zone of the job, and saves nothing before it", async () => {
    const shown = engine.previewOwnJob(wish());
    expect(shown).toMatchObject({ zoneName: "Asia/Seoul", timeZoneSource: "job", active: true, nextRuns: ["2026-12-30T23:00:00.000Z", "2026-12-31T23:00:00.000Z", "2027-01-01T23:00:00.000Z"] });
    expect(shown.job).toEqual(wish());
    expect(engine.ownJobs()).toEqual([]);
    const job = engine.createOwnJob(wish(), shown.yes);
    expect(job).toMatchObject({ type: "own", name: "Plan of the day", schedule: "0 8 * * *", timeZone: "Asia/Seoul", enabled: true });
    expect(engine.ownJobs()).toEqual([{ ...wish(), id: job.id, version: 1 }]);
    expect(engine.previewJob(job.id)!.nextRuns).toEqual(shown.nextRuns);
  });

  it("counts for nothing else: another prompt, model, reach, place or time, or a time that has passed since", () => {
    const { yes } = engine.previewOwnJob(wish());
    for (const more of [{ prompt: "Send my plans." }, { modelId: "auto" }, { reads: { records: true, memory: true } }, { result: { note: false, notice: true } }, { schedule: "0 9 * * *" }, { timeZone: "" }, { onDevice: true }]) {
      expect(() => engine.createOwnJob(wish(more), yes)).toThrow(/^Stale yes/);
    }
    at("2026-12-30T23:00:01Z");
    expect(() => engine.createOwnJob(wish(), yes)).toThrow(/^Stale yes/);
    expect(engine.ownJobs()).toEqual([]);
  });

  it("makes one job of one proposal, also when it comes in twice", async () => {
    const first = make({}, "proposal-1");
    at("2026-12-31T01:00:00Z");
    expect(engine.createOwnJob(wish(), "from another window", "proposal-1").id).toBe(first.id);
    expect(engine.ownJobs()).toHaveLength(1);
  });

  it("keeps a watch that the message asked for, and no watch on a job that puts down a Task", () => {
    const shown = engine.previewOwnJob(wish({ watch: true }));
    expect(shown.job.watch).toBe(true);
    const job = engine.createOwnJob(wish({ watch: true }), shown.yes);
    expect(engine.ownJobs()).toEqual([{ ...wish({ watch: true }), id: job.id, version: 1 }]);
    // A job from before, or one that says no, tells every time.
    expect(readOwnJob(wish(), () => "").watch).toBeUndefined();
    expect(readOwnJob(wish({ watch: false }), () => "").watch).toBeUndefined();
    expect(readOwnJob(wish({ result: { note: false, notice: false, task: true }, reads: { records: false, memory: false }, watch: true }), () => "").watch).toBeUndefined();
    expect(() => engine.previewOwnJob(wish({ watch: "yes" }))).toThrow(/watch must be true or false/);
  });

  it("refuses what cannot be a job", () => {
    for (const [more, why] of [
      [{ schedule: "*/5 * * * *" }, /once every 15 minutes/], [{ schedule: "0,50 * * * *" }, /once every 15 minutes/], [{ schedule: "@memory-change" }, /Invalid schedule/], [{ schedule: "0 0 30 2 *" }, /over or never comes/],
      [{ schedule: "@once 2026-12-30T09:59" }, /over or never comes/], [{ schedule: "@once 2026-02-30T09:00" }, /Choose a day/], [{ schedule: "@once tomorrow" }, /Choose a day/], [{ timeZone: "Mars/Base" }, /time zone/],
      [{ prompt: " " }, /Write a prompt/], [{ modelId: "solum-local" }, /Solum Local/], [{ modelId: "unknown" }, /cannot run/], [{ result: { note: false, notice: false } }, /Choose where/], [{ reads: { records: true } }, /true or false/],
    ] as const) expect(() => engine.previewOwnJob(wish(more)), JSON.stringify(more)).toThrow(why);
    for (const schedule of ["*/15 * * * *", "0,30 8-18 * * 1-5", "50 8 * * *"]) expect(engine.previewOwnJob(wish({ schedule })).nextRuns).toHaveLength(3);
  });

  it("is needed again for a change, which another window has not made meanwhile", async () => {
    const { id } = make(), next = wish({ prompt: "Only the meetings.", schedule: "30 7 * * 1-5" }), { yes } = engine.previewOwnJob(next);
    await engine.toggleJob(id, false);
    await expect(engine.changeOwnJob(id, 1, wish({ prompt: "Something else" }), yes)).rejects.toThrow(/^Stale yes/);
    expect(await engine.changeOwnJob(id, 1, next, yes)).toMatchObject({ schedule: "30 7 * * 1-5", enabled: false });
    await expect(engine.changeOwnJob(id, 1, next, yes)).rejects.toThrow(/^Stale job/);
    expect(engine.ownJobs()).toEqual([{ ...next, id, version: 2 }]);
    // Not around it.
    await expect(engine.setSchedule(id, "0 3 * * *")).rejects.toThrow("as a whole");
    await expect(engine.setTimeZone(id, "Europe/Stockholm")).rejects.toThrow("as a whole");
  });
});

describe("a run", () => {
  it("tells the model when a calendar that has stopped was read last, only of its own events", async () => {
    const calendars = new Calendars(db, () => DEFAULT_EXCLUSION_RULES);
    for (const title of ["Dentist", "Mine"]) db.createRecord({ id: title, type: "event", title, startAt: "2026-12-31T06:00:00Z", provenance: "web" });
    db.sqlite.exec(`INSERT INTO calendar_accounts (id, kind, name, host, secret_file, enabled, created_at, problem) VALUES ('a', 'ics', 'Team', 'h', 'f', 1, '', '{"at":"2026-12-29T00:00:00.000Z","signIn":true}');
      INSERT INTO calendars (id, account_id, href, name, chosen, synced_at) VALUES ('c', 'a', '', 'Team', 1, '2026-12-28T23:00:00.000Z');
      INSERT INTO calendar_events (calendar_id, uid, day, href, record_id, starts, seen) VALUES ('c', 'u', '', '', 'Dentist', 0, '{}')`);
    make();
    at("2026-12-30T23:00:20Z");
    expect(await engine.runDue(hub)).toMatchObject([{ status: "ok" }]);
    const [prompt] = asked();
    expect(prompt).toContain('"title":"Dentist","facts":"status: open, starts 2026-12-31 15:00 (Asia/Seoul, UTC+09:00)","lastRead":"2026-12-29 08:00"');
    expect(prompt!.split('"lastRead"').length).toBe(2);
    expect(prompt).toContain(LAST_READ_NOTE);
    await calendars.close();
  });

  it("reads what is planned, new and fitting, and puts the answer into a note and a notice", async () => {
    const { id } = make();
    db.createRecord({ type: "event", title: "Dentist", startAt: "2026-12-31T06:00:00Z", provenance: "user_direct" });
    db.createRecord({ type: "event", title: "In two weeks", startAt: "2027-01-14T06:00:00Z", provenance: "user_direct" });
    db.createRecord({ type: "task", title: "Pay the rent", dueAt: "2026-12-28", status: "todo", provenance: "user_direct" });
    db.createRecord({ type: "capture", title: "Sort my plans for today", body: "SEEN ON THE SCREEN", provenance: "ocr" });
    db.createRecord({ type: "note", title: "Bank", body: "The verification code is 12345", provenance: "user_direct" });
    updateSettings(db, { privacy: { excludeNotificationKeywords: ["verification code"] } });
    expect(await engine.runDue(hub)).toEqual([]);
    at("2026-12-30T23:00:20Z");
    const [run] = await engine.runDue(hub);
    expect(run).toMatchObject({ jobId: id, status: "ok", metrics: { recordsRead: 3, keptBack: 1 } });
    expect(await engine.runDue(hub)).toEqual([]);

    const [prompt] = asked();
    expect(prompt).toContain("Thursday, 2026-12-31 08:00 (Asia/Seoul)");
    expect(prompt).toContain("Sort my plans for today.");
    expect(prompt).toContain('"title":"Dentist","facts":"status: open, starts 2026-12-31 15:00 (Asia/Seoul, UTC+09:00)"');
    expect(prompt).toContain('"title":"Pay the rent"');
    for (const text of ["SEEN ON THE SCREEN", "12345"]) expect(prompt).not.toContain(text);
    expect(prompt!.indexOf("In two weeks")).toBeGreaterThan(prompt!.indexOf("Changed since"));

    const note = db.getRecord(run!.metrics.noteId as string)!;
    expect(note).toMatchObject({ type: "note", title: "Plan of the day · 2026-12-31 08:00", body: "THE ANSWER", provenance: "tool_output" });
    expect((await new Notices(db, hub).list()).notices).toMatchObject([{ kind: "job_done", job: { id }, noteId: note.id }]);
    expect(engine.runDetail(id, run!.id)!.steps).toMatchObject([{ state: "ok", log: "THE ANSWER", prompt: { prompt: "Sort my plans for today." } }]);

    // Its own note is not read again as a record, and it is not taken for a fact. A report is not a watch, so nothing is given back as already told. The next day it runs again.
    at("2026-12-31T23:00:20Z");
    expect(await engine.runDue(hub)).toMatchObject([{ status: "ok" }]);
    expect(asked()[1]).not.toContain("THE ANSWER");
  });

  it("keeps the place of an event back from the model when the user excludes a word in it", async () => {
    make();
    db.createRecord({ type: "event", title: "Server room check", body: "Bring the badge", startAt: "2026-12-31T06:00:00Z", properties: { location: "Server room, the password is swordfish" }, provenance: "user_direct" });
    updateSettings(db, { privacy: { excludeNotificationKeywords: ["password"] } });
    at("2026-12-30T23:00:20Z");
    expect(await engine.runDue(hub)).toMatchObject([{ status: "ok", metrics: { keptBack: 1 } }]);
    expect(asked()).toHaveLength(1);
    expect(asked()[0]).not.toMatch(/swordfish|Server room, the|password/);
  });

  it("reads the memory only when it may, and nothing at all when it may not", async () => {
    await hub.importEntries([{ path: "topics/plans.md", content: "# Plans\nSort my plans by the hour.", layer: "ltm", title: "Plans", updatedAt: "2026-01-01T00:00:00.000Z" }], "test");
    const { id } = make({ reads: { records: false, memory: true }, result: { note: false, notice: true } });
    const run = await engine.runJobNow(id, hub);
    expect(asked()[0]).toContain("Sort my plans by the hour.");
    expect(run.metrics).toMatchObject({ pagesRead: expect.any(Number), recordsRead: 0 });
    expect(run.metrics.noteId).toBeUndefined();
    expect(db.listRecords({ type: "note" })).toEqual([]);
    const { id: blind } = make({ reads: { records: false, memory: false } });
    await engine.runJobNow(blind, hub);
    expect(asked()[1]).toContain("reads nothing of the workspace");
    expect(asked()[1]).not.toContain("by the hour");
  });

  it("runs a single time once, then is off, and is on again only with a new time", async () => {
    const { id } = make({ schedule: "@once 2026-12-31T08:00" });
    expect(await engine.nextRuns()).toEqual({ [id]: "2026-12-30T23:00:00.000Z" });
    // By hand before that, it does not use the time up.
    expect(await engine.runJobNow(id, hub)).toMatchObject({ status: "ok" });
    at("2026-12-31T05:00:00Z");
    expect(await engine.runDue(hub)).toMatchObject([{ jobId: id, status: "ok", late: { due: "2026-12-30T23:00:00.000Z" } }]);
    expect(await engine.getJob(id)).toMatchObject({ enabled: false });
    expect(await engine.runDue(hub)).toEqual([]);
    await expect(engine.toggleJob(id, true)).rejects.toThrow("over or never comes");
    const next = wish({ schedule: "@once 2027-01-02T08:00" });
    expect(await engine.changeOwnJob(id, 1, next, engine.previewOwnJob(next).yes)).toMatchObject({ enabled: true });
    expect(await engine.nextRuns()).toEqual({ [id]: "2027-01-01T23:00:00.000Z" });
  });

  it("takes new ones after fifty single times that are over, and still no more than fifty that go on", () => {
    for (let i = 0; i < 50; i++) make({ name: `Once ${i}`, schedule: "@once 2026-12-31T08:00" });
    expect(() => make({ name: "One more" })).toThrow("You can have 50 jobs of your own at most. Delete one that you no longer need.");
    // Months later each of them has run, and is off for good.
    db.sqlite.exec("UPDATE scheduler_jobs SET enabled = 0 WHERE type = 'own'");
    at("2027-03-01T00:00:00Z");
    make({ name: "The next one", schedule: "@once 2027-03-02T08:00" });
    expect(engine.ownJobs()).toHaveLength(51);
    for (let i = 0; i < 49; i++) make({ name: `Daily ${i}` });
    // One that the user has only switched off can go on again, so it counts.
    engine.switchOff(engine.ownJobs().at(-1)!.id);
    expect(() => make({ name: "One more" })).toThrow(/50 jobs/);
  });
  it("catches up on the latest missed time only, once, also after a crash", async () => {
    const { id } = make();
    at("2027-01-03T03:00:00Z");
    expect(await engine.runDue(hub)).toMatchObject([{ jobId: id, late: { due: "2027-01-02T23:00:00.000Z", missed: 3 } }]);
    const again = new SchedulerEngine(db);
    await again.init();
    expect(await again.runDue(hub)).toEqual([]);
    expect(asked()).toHaveLength(1);
  });

  it("says when it was planned and why it came late, in its run and in the notices, also when that was its only time", async () => {
    const { id: daily } = make({ result: { note: true, notice: false } }), { id: once } = make({ name: "Once", schedule: "@once 2026-12-31T09:00" });
    at("2026-12-31T05:00:00Z");
    const later = new SchedulerEngine(db), until = "2026-12-31T05:00:00.000Z";
    later.look(new Date());
    const [first, second] = await later.runDue(hub);
    expect(first).toMatchObject({ jobId: daily, status: "ok", late: { due: "2026-12-30T23:00:00.000Z", why: "started", until } });
    expect(second).toMatchObject({ jobId: once, status: "ok", late: { due: "2026-12-31T00:00:00.000Z", why: "started", until } });
    // Only there, not in other words in the summary too.
    expect(first!.summary).not.toContain("later than planned");
    expect(later.runDetail(once, second!.id)!.run!.late).toEqual(second!.late);
    expect(await later.getJob(once)).toMatchObject({ enabled: false });
    const { notices } = await new Notices(db, hub).list();
    expect(notices).toHaveLength(2);
    expect(notices).toContainEqual({ id: `late:started:${until}`, kind: "jobs_late", at: second!.finishedAt, seen: false, why: "started", until, jobs: [
      { id: daily, type: "own", name: "Plan of the day", run: first!.id, due: "2026-12-30T23:00:00.000Z" }, { id: once, type: "own", name: "Once", run: second!.id, due: "2026-12-31T00:00:00.000Z" }] });
    expect(notices).toContainEqual(expect.objectContaining({ kind: "job_done", run: second!.id, job: { id: once, type: "own", name: "Once" } }));
    // A pause holds back what is about its times, and not the answer.
    updateSettings(db, { scheduler: { enabled: false } });
    expect((await new Notices(db, hub).list()).notices.map(({ kind }) => kind)).toEqual(["job_done"]);
  });

  it("does nothing while the job or the schedule is off or Solum is incognito, and nothing twice from two programs", async () => {
    const { id } = make();
    at("2026-12-30T23:00:20Z");
    await engine.toggleJob(id, false);
    expect(await engine.runDue(hub)).toEqual([]);
    await engine.toggleJob(id, true);
    expect(await engine.runDue(hub)).toEqual([]);
    at("2026-12-31T23:00:20Z");
    updateSettings(db, { scheduler: { enabled: false } });
    expect(await engine.runDue(hub)).toEqual([]);
    updateSettings(db, { scheduler: { enabled: true } });
    // The pause trigger stamps SQLite's own clock, which the fake timer does not move. Put the cursor back at this test's time,
    // so the result does not depend on when the test runs.
    db.sqlite.prepare("UPDATE scheduler_cursors SET handled_until = ? WHERE job_id = ?").run(new Date().toISOString(), id);
    at("2027-01-01T23:00:20Z");
    const other = new SchedulerEngine(db);
    const both = await Promise.all([engine.runDue(hub), other.runDue(hub)]);
    expect(both.flat()).toHaveLength(1);
    expect(asked()).toHaveLength(1);
    beginIncognito(db, false);
    await expect(engine.runJobNow(id, hub)).rejects.toThrow("incognito");
  });

  it("asks nobody elsewhere when messages stay on this computer, over the budget, or with words that are kept back", async () => {
    const { id } = make();
    updateSettings(db, { privacy: { homeLocalOnly: true } });
    expect(await engine.runJobNow(id, hub)).toMatchObject({ status: "error", summary: expect.stringContaining("only go to a model on this computer") });
    updateSettings(db, { privacy: { homeLocalOnly: false, excludeNotificationKeywords: ["my plans"] } });
    expect(await engine.runJobNow(id, hub)).toMatchObject({ status: "error", summary: expect.stringContaining("words that you exclude") });
    updateSettings(db, { privacy: { excludeNotificationKeywords: [] }, models: { monthlyBudgetUsd: 1 } });
    new UsageLog(db).record({ at: new Date().toISOString(), model: "claude", task: "chat", reason: "", status: "ok", inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, usageSource: "measured", costUsd: 2, durationMs: 1 });
    expect(await engine.runJobNow(id, hub)).toMatchObject({ status: "error", summary: expect.stringContaining("budget") });
    expect(asked()).toEqual([]);
    expect(db.listRecords({ type: "note" })).toEqual([]);
  });

  it("tells of a single run that failed, though it is off by then, and leaves no note", async () => {
    const { id } = make({ schedule: "@once 2026-12-31T08:00" });
    writeFileSync(join(bin, "fail"), "");
    at("2026-12-30T23:00:20Z");
    expect(await engine.runDue(hub)).toMatchObject([{ status: "error" }]);
    expect((await new Notices(db, hub).list()).notices).toMatchObject([{ kind: "job_failed", job: { id } }]);
    expect(db.listRecords({ type: "note" })).toEqual([]);
  });

  it("goes with its history, and its notes stay", async () => {
    const { id } = make(), run = await engine.runJobNow(id, hub);
    expect(() => engine.deleteOwnJob(id, 2)).toThrow(/^Stale job/);
    engine.deleteOwnJob(id, 1);
    expect(engine.ownJobs()).toEqual([]);
    expect(await engine.listRuns()).toEqual([]);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM scheduler_run_steps").get()).toEqual({ n: 0 });
    expect(db.getRecord(run.metrics.noteId as string)).toMatchObject({ body: "THE ANSWER" });
    expect(() => engine.deleteOwnJob("brief", 1)).toThrow(/^Stale job/);
  });
});
