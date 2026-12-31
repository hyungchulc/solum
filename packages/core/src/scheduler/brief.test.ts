import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";
import { OneDb } from "../db/oneDb.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { Notices } from "../notices.js";
import { updateSettings } from "../settings/settings.js";
import type { OneDbRecord } from "../types.js";
import { briefNow, dropFromBrief } from "./brief.js";
import { SchedulerEngine } from "./scheduler.js";

let dir: string, bin: string, db: OneDb, engine: SchedulerEngine, hub: MemoryHub;
const at = (iso: string) => vi.setSystemTime(new Date(iso));
/** Eight in the morning in Seoul on this day of January 2027. */
const morning = (day: number) => new Date(Date.UTC(2027, 0, day, -1));
const asked = () => (existsSync(join(bin, "asked")) ? readFileSync(join(bin, "asked"), "utf8").split("\0").filter(Boolean) : []);
const add = (record: Partial<OneDbRecord> & Pick<OneDbRecord, "type" | "title">) => db.createRecord({ provenance: "user_direct", ...record });
const failed = (job: string, when: string, summary = "The folder is gone.") => db.sqlite.prepare(
  "INSERT INTO scheduler_runs (id, job_id, job_name, job_type, owner, started_at, finished_at, status, summary, metrics) VALUES (?, ?, ?, ?, 'solum_daemon', ?, ?, 'error', ?, '{}')").run(`run-${job}-${when}`, job, job, job, when, when, summary);
const propose = async (path: string) => hub.proposeWrite({ path, layer: "ltm", mode: "replace", content: "x", baseRevision: (await hub.status()).currentRevision, authorModel: "claude", provenance: "agent_service", evidenceRefs: [] });
/** The brief of that morning, as the lines that a person reads. */
async function brief(day: number) {
  vi.setSystemTime(morning(day));
  await engine.runJobNow("brief", hub);
  return lines();
}
const lines = async () => (await briefNow(db, hub))?.items.map(({ part, record, notice, when }) => [part, record?.title ?? notice!.kind, ...(when ? [when] : [])].join(" "));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(morning(4));
  dir = mkdtempSync(join(tmpdir(), "solum-brief-")); bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), `#!${process.execPath}
const fs = require("node:fs"), text = fs.readFileSync(0, "utf8");
fs.appendFileSync(${JSON.stringify(join(bin, "asked"))}, text + "\\0");
fs.writeFileSync(${JSON.stringify(join(bin, "rules"))}, fs.readFileSync(process.argv[process.argv.indexOf("--system-prompt-file") + 1], "utf8"));
if (fs.existsSync(${JSON.stringify(join(bin, "fail"))})) { console.log(JSON.stringify({ type: "result", is_error: true, result: "It is broken." })); process.exit(1); }
console.log(JSON.stringify({ type: "result", is_error: false, result: "The review at ten matters most.\\n\\nBring the plan." }));`);
  runnable(join(bin, "claude"));
  vi.stubEnv("PATH", bin); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
  engine = new SchedulerEngine(db); hub = new MemoryHub(join(dir, "workspace"));
  await Promise.all([engine.init(), hub.init()]);
  updateSettings(db, { scheduler: { timeZone: "Asia/Seoul" } });
  for (const id of ["nightly_maintenance", "retrieval_eval", "answer_eval"]) await engine.toggleJob(id, false);
});
afterEach(() => { db.close(); vi.useRealTimers(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

describe("the morning brief", () => {
  it("has the events, what is overdue, what waits and what failed, each with its source, and nothing else", async () => {
    const review = add({ type: "event", title: "Review", startAt: "2027-01-05T10:00:00+09:00", endAt: "2027-01-05T11:00:00+09:00", properties: { location: "Room 2" } });
    add({ type: "event", title: "Dentist", startAt: "2027-01-05T18:00:00+09:00" });
    const rent = add({ type: "task", title: "Pay the rent", dueAt: "2027-01-02" });
    // Not today's: the evening before, tomorrow, next week, done, archived, without a day, and what was on the screen.
    add({ type: "event", title: "Dinner", startAt: "2027-01-04T19:00:00+09:00" }); add({ type: "event", title: "Ended at midnight", startAt: "2027-01-04T22:00:00+09:00", endAt: "2027-01-05T00:00:00+09:00" });
    add({ type: "event", title: "Tomorrow", startAt: "2027-01-06T00:00:00+09:00" }); add({ type: "task", title: "Next week", dueAt: "2027-01-12" });
    add({ type: "task", title: "Done", dueAt: "2027-01-05", status: "done" }); add({ type: "task", title: "Some day" }); add({ type: "note", title: "My own note" });
    add({ type: "capture", title: "Screen", provenance: "ocr", startAt: "2027-01-05T01:00:00Z" });
    await engine.toggleJob("retrieval_eval", true); failed("retrieval_eval", "2027-01-04T17:00:00.000Z");
    const proposal = await propose("02-ltm/kiln.md");
    expect(await brief(5)).toEqual(["today Review", "today Dentist", "due Pay the rent overdue", "waits proposal", "news job_failed"]);
    const { items, day, told } = (await briefNow(db, hub))!;
    expect([day, told]).toEqual(["2027-01-05", 5]);
    expect(items[0]).toEqual({ item: `record:${review.id}`, part: "today", record: { id: review.id, type: "event", title: "Review", startAt: review.startAt, endAt: review.endAt, place: "Room 2" } });
    expect(items.map(({ record, notice }) => record?.id ?? notice!.id)).toEqual([review.id, expect.any(String), rent.id, `proposal:memory-forest:${proposal.id}`, expect.stringMatching(/^run:/)]);
    const [run] = await engine.listRuns(1);
    expect(run).toMatchObject({ status: "ok", summary: "Things for today: 5.\nReview\nDentist\nPay the rent" });
    expect(asked()).toEqual([]);
    // One notice for the day, also when it is made again, and none on the next.
    const notices = async (now?: Date) => (await new Notices(db, hub).list(now)).notices.filter(({ kind }) => kind === "brief");
    expect(await notices()).toMatchObject([{ id: "brief:2027-01-05", count: 5, day: "2027-01-05" }]);
    expect(await brief(5)).toHaveLength(5);
    expect(await notices()).toHaveLength(1);
    expect(await notices(morning(6))).toEqual([]);
    expect(await briefNow(db, hub, morning(6))).toBeUndefined();
  });

  it("is one line and no notice when there is nothing, and never a count of pages", async () => {
    expect(await brief(5)).toEqual([]);
    expect(await briefNow(db, hub)).toMatchObject({ told: 0, items: [], more: {} });
    expect((await engine.listRuns(1))[0]!.summary).toBe("Nothing is due and nothing waits for you today.");
    expect((await new Notices(db, hub).list()).notices).toEqual([]);
  });

  it("does not take the examples of a new workspace for plans, until the user makes one their own", async () => {
    vi.setSystemTime(morning(5)); db.seedDemoDataIfEmpty();
    expect(await brief(5)).toEqual([]);
    const { id } = db.listRecords({ type: "task" }).find(({ title }) => title === "Draft the landing page copy")!;
    vi.setSystemTime(morning(5).getTime() + 1000); db.updateRecord(id, { status: "todo" });
    expect(await brief(6)).toEqual(["due Draft the landing page copy today"]);
  });

  it("tells the same thing once, and again when it is another one or its day comes", async () => {
    vi.setSystemTime(morning(1));
    const report = add({ type: "task", title: "Report", dueAt: "2027-01-08" });
    await propose("02-ltm/kiln.md");
    expect(await brief(3)).toEqual(["waits proposal"]);
    expect(await brief(4)).toEqual([]);
    expect(await brief(5)).toEqual(["due Report soon"]);
    expect([await brief(6), await brief(7)]).toEqual([[], []]);
    expect(await brief(8)).toEqual(["due Report today"]);
    expect([await brief(9), await brief(10)]).toEqual([["due Report overdue"], []]);
    db.updateRecord(report.id, { dueAt: "2027-01-10" });
    expect(await brief(10)).toEqual(["due Report today"]);
  });

  it("never comes back to what was dropped, and leaves out at once what is done or decided", async () => {
    const tax = add({ type: "task", title: "Tax", dueAt: "2027-01-05" }), call = add({ type: "task", title: "Call", dueAt: "2027-01-05" });
    const { id } = await propose("02-ltm/kiln.md");
    expect(await brief(5)).toHaveLength(3);
    expect([dropFromBrief(db, `record:${tax.id}`), dropFromBrief(db, "record:none")]).toEqual([true, false]);
    expect(await lines()).toEqual(["due Call today", "waits proposal"]);
    db.updateRecord(call.id, { status: "done" }); await hub.rejectWrite(id, "user_direct");
    expect(await lines()).toEqual([]);
    expect((await briefNow(db, hub))!.told).toBe(3);
    expect(await brief(6)).toEqual([]);
    db.updateRecord(tax.id, { dueAt: "2027-01-07" });
    expect(await brief(7)).toEqual([]);
  });

  it("says what a calendar or an agent has brought since the last one, and not what the user has written", async () => {
    await brief(5);
    vi.setSystemTime(morning(5).getTime() + 3_600_000);
    add({ type: "event", title: "New: offsite", startAt: "2027-02-10T10:00:00+09:00", provenance: "calendar" }); add({ type: "event", title: "From last year", startAt: "2026-02-10T10:00:00+09:00", provenance: "calendar" });
    add({ type: "note", title: "Findings", provenance: "agent_service" }); add({ type: "note", title: "Answer of a job", provenance: "tool_output", properties: { job: "Plan" } }); add({ type: "note", title: "Mine" });
    expect((await brief(6))!.sort()).toEqual(["news Findings", "news New: offsite"]);
    expect(await brief(7)).toEqual([]);
  });

  it("lists a few of many, what is due now first, and counts the rest", async () => {
    for (let day = 1; day <= 12; day++) add({ type: "task", title: `Old ${day}`, dueAt: `2026-12-${String(day).padStart(2, "0")}` });
    add({ type: "task", title: "Now", dueAt: "2027-01-05T15:00:00+09:00" });
    expect((await brief(5))!.slice(0, 3)).toEqual(["due Now today", "due Old 12 overdue", "due Old 11 overdue"]);
    expect(await briefNow(db, hub)).toMatchObject({ items: { length: 8 }, more: { due: 5 }, told: 13 });
    expect(await brief(6)).toEqual(["due Now overdue"]);
  });

  it("comes once after the computer has slept, and only for the day that it is", async () => {
    add({ type: "event", title: "Walk", startAt: "2027-01-05T18:00:00+09:00" }); add({ type: "event", title: "Swim", startAt: "2027-01-06T18:00:00+09:00" });
    // Due at eight, awake at ten.
    at("2027-01-05T01:00:00Z");
    expect(await engine.runDue(hub)).toMatchObject([{ jobId: "brief", status: "ok", metrics: { day: "2027-01-05", told: 1 } }]);
    expect(await engine.runDue(hub)).toEqual([]);
    // Asleep from then until seven on the day after the next, when the brief of the sixth is over.
    at("2027-01-06T22:00:00Z");
    expect(await engine.runDue(hub)).toMatchObject([{ jobId: "brief", status: "ok", summary: "Skipped. The day of this brief is over." }]);
    expect(await briefNow(db, hub)).toBeUndefined();
    at("2027-01-06T23:00:00Z");
    expect(await engine.runDue(hub)).toMatchObject([{ metrics: { day: "2027-01-07", told: 0 } }]);
  });

  it("goes by the zone of its job", async () => {
    await engine.setTimeZone("brief", "America/Los_Angeles");
    add({ type: "event", title: "Late call", startAt: "2027-01-04T20:00:00-08:00" });
    at("2027-01-04T16:00:00Z");
    await engine.runJobNow("brief", hub);
    expect([await lines(), (await briefNow(db, hub))!.day]).toEqual([["today Late call"], "2027-01-04"]);
  });

  it("has no news of the next one of a task that the user has finished", async () => {
    await brief(5);
    vi.setSystemTime(morning(5).getTime() + 3_600_000);
    const { id } = add({ type: "task", title: "Rent", provenance: "file", dueAt: "2027-01-05", repeat: { rule: "FREQ=MONTHLY" } as never });
    add({ type: "task", title: "Water", provenance: "file", dueAt: "2027-01-25", repeat: { rule: "FREQ=MONTHLY" } as never });
    db.updateRecord(id, { status: "done" });
    expect(await brief(6)).toEqual(["news Water"]);
  });

  it("works while the memory is away", async () => {
    add({ type: "task", title: "Call", dueAt: "2027-01-05" });
    await hub.markUnavailable("memory-forest", "/gone");
    expect(await brief(5)).toEqual(["due Call today"]);
  });
});

describe("the first lines by a model", () => {
  const plan = () => { add({ type: "event", title: "Review", startAt: "2027-01-05T10:00:00+09:00", body: "PRIVATE BODY" }); add({ type: "task", title: "Pay the rent", dueAt: "2027-01-05" }); };

  it("come only from the model that the user has chosen, which gets the lines and no more", async () => {
    plan(); failed("backup", "2027-01-04T17:00:00.000Z", "SECRET PATH"); db.sqlite.exec("UPDATE scheduler_jobs SET enabled = 1 WHERE id = 'backup'");
    updateSettings(db, { scheduler: { briefModel: "claude" }, general: { language: "ko" } });
    await brief(5);
    expect(await briefNow(db, hub)).toMatchObject({ overview: "The review at ten matters most. Bring the plan.", model: "claude", told: 3, items: { length: 3 } });
    const [prompt] = asked();
    expect(prompt).toContain('{"part":"today","type":"event","title":"Review","starts":"2027-01-05 10:00"}');
    expect(prompt).toContain('{"part":"news","kind":"job_failed","job":"Workspace Backup"}');
    expect(prompt).not.toMatch(/PRIVATE BODY|SECRET PATH/);
    expect(asked()).toHaveLength(1);
    // Nothing to say is nothing to ask.
    db.sqlite.exec("DELETE FROM records"); await brief(6);
    expect(asked()).toHaveLength(1);
  });

  it.each([["zh-TW", "Traditional Chinese"], ["zh-CN", "Simplified Chinese"], ["pt-PT", "Brazilian Portuguese"], ["sv-SE", "Swedish"]])("are asked for in the language of the computer: %s", async (locale, language) => {
    const { resolvedOptions } = Intl.DateTimeFormat.prototype;
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (this: Intl.DateTimeFormat) { return { ...resolvedOptions.call(this), locale }; });
    try {
      plan(); updateSettings(db, { scheduler: { briefModel: "claude" } });
      await brief(5);
    } finally { vi.restoreAllMocks(); }
    expect(readFileSync(join(bin, "rules"), "utf8")).toContain(`in ${language}, what matters most today`);
  });

  // macOS gives solumd no locale, and then Node has English.
  it("are asked for in the language that the app names, and in the chosen one before that", async () => {
    plan(); updateSettings(db, { scheduler: { briefModel: "claude" } }); vi.stubEnv("SOLUM_LANGUAGE", "ko-KR");
    await brief(5);
    expect(readFileSync(join(bin, "rules"), "utf8")).toContain("in Korean, what matters most today");
    updateSettings(db, { general: { language: "fr" } });
    await brief(5);
    expect(readFileSync(join(bin, "rules"), "utf8")).toContain("in French, what matters most today");
  });

  it("get nothing that the user keeps out, and nothing at all goes to a service in a workspace that stays here", async () => {
    plan(); add({ type: "task", title: "Call about Project Heron", dueAt: "2027-01-05" });
    updateSettings(db, { scheduler: { briefModel: "claude" }, privacy: { excludeNotificationKeywords: ["Project Heron"] } });
    expect(await brief(5)).toContain("due Call about Project Heron today");
    expect(asked()).toHaveLength(1); expect(asked()[0]).not.toContain("Heron");
    updateSettings(db, { privacy: { homeLocalOnly: true } });
    await brief(5);
    expect(asked()).toHaveLength(1);
    expect(await briefNow(db, hub)).toMatchObject({ told: 3 }); expect(await briefNow(db, hub)).not.toHaveProperty("overview");
    expect((await engine.listRuns(1))[0]).toMatchObject({ status: "ok", summary: expect.stringContaining("The model did not write its lines, so this is the list alone.") });
  });

  it("are missing when the model fails, and the brief is there all the same", async () => {
    plan(); updateSettings(db, { scheduler: { briefModel: "claude" } }); writeFileSync(join(bin, "fail"), "");
    expect(await brief(5)).toEqual(["today Review", "due Pay the rent today"]);
    expect((await engine.listRuns(1))[0]!.status).toBe("ok");
  });

  it("are asked of nobody that cannot write", () => {
    for (const briefModel of ["solum-local", "a model; rm"]) expect(() => updateSettings(db, { scheduler: { briefModel } })).toThrow("cannot run the model");
    expect(updateSettings(db, { scheduler: { briefModel: "" } }).scheduler.briefModel).toBe("");
  });
});
