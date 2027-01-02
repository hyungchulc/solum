import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { Notices } from "../notices.js";
import { SentLog } from "../models/sentLog.js";
import { updateSettings } from "../settings/settings.js";
import type { OwnJobChat } from "./ownJobs.js";
import type { OwnJobReach } from "./ownRun.js";
import { SchedulerEngine } from "./scheduler.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

let dir: string, bin: string, db: OneDb, engine: SchedulerEngine, hub: MemoryHub;

/** Local time in Seoul. */
const at = (local: string) => vi.setSystemTime(new Date(local + "+09:00"));
const asked = () => (existsSync(join(bin, "asked")) ? readFileSync(join(bin, "asked"), "utf8").split("\0").filter(Boolean) : []);
/** The system prompt of each call, as the model was given it. */
const rules = () => (existsSync(join(bin, "rules")) ? readFileSync(join(bin, "rules"), "utf8").split("\0").filter(Boolean) : []);
const answers = (text: string) => writeFileSync(join(bin, "answer"), text);
const wish = (more: object = {}) => ({
  name: "Watch", prompt: "Tell me when my appointments change.", modelId: "claude", onDevice: false, schedule: "0 8 * * *", timeZone: "Asia/Seoul",
  reads: { records: true, memory: false }, result: { note: true, notice: true }, watch: true, ...more,
});
const make = (more: object = {}) => engine.createOwnJob(wish(more), engine.previewOwnJob(wish(more)).yes).id;
const day = async (date: string) => { at(date + "T08:00:10"); return (await engine.runDue(hub))[0]!; };
const notes = () => db.listRecords({ type: "note" });
const doneNotices = async (id: string) => (await new Notices(db, hub).list()).notices.filter((notice) => notice.kind === "job_done" && notice.job.id === id);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at("2026-12-30T10:00:00");
  dir = mkdtempSync(join(tmpdir(), "solum-own-new-"));
  bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), `#!${process.execPath}
const fs = require("node:fs"), text = fs.readFileSync(0, "utf8");
fs.appendFileSync(${JSON.stringify(join(bin, "asked"))}, text + "\\0");
fs.appendFileSync(${JSON.stringify(join(bin, "rules"))}, (fs.existsSync("instructions.txt") ? fs.readFileSync("instructions.txt", "utf8") : "") + "\\0");
console.log(JSON.stringify({ type: "result", is_error: false, result: fs.readFileSync(${JSON.stringify(join(bin, "answer"))}, "utf8") }));`);
  runnable(join(bin, "claude"));
  answers("THE ANSWER");
  vi.stubEnv("PATH", bin);
  vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
  engine = new SchedulerEngine(db);
  hub = new MemoryHub(join(dir, "workspace"));
  await Promise.all([engine.init(), hub.init()]);
  for (const { id, enabled } of await engine.listJobs()) if (enabled) await engine.toggleJob(id, false);
});
afterEach(() => {
  db.close();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe("nothing new", () => {
  it("tells once, stays silent when the model says NEW: no, and remembers what was told", async () => {
    const id = make();
    db.createRecord({ type: "event", title: "Dentist", startAt: "2026-12-31T06:00:00Z", provenance: "user_direct" });
    answers("Dentist is at 15:00.\nNEW: yes");
    const first = await day("2026-12-31");
    expect(first).toMatchObject({ jobId: id, status: "ok", metrics: { noteId: expect.any(String) } });
    expect(first.metrics.nothingNew).toBeUndefined();
    expect(first.summary).toContain("The answer is a new note in One DB.");
    expect(notes()).toMatchObject([{ body: "Dentist is at 15:00." }]);
    expect(await doneNotices(id)).toMatchObject([{ run: first.id, noteId: first.metrics.noteId }]);
    // The answer it was given has neither the last line nor what was told before.
    expect(asked()[0]).not.toContain("already told");
    expect(asked()[0]).not.toContain("NEW: yes");

    // The same records, and nothing new to say.
    answers("Dentist is at 15:00.\nNEW: no");
    const second = await day("2027-01-01");
    expect(second).toMatchObject({ jobId: id, status: "ok", summary: "Nothing new", metrics: { nothingNew: 1, answerCharacters: "Dentist is at 15:00.".length } });
    expect(second.metrics.noteId).toBeUndefined();
    expect(notes()).toHaveLength(1);
    // The notice of what was told before is still there: a silent run takes nothing away.
    expect(await doneNotices(id)).toMatchObject([{ run: first.id, noteId: first.metrics.noteId }]);
    // The text it would have sent is kept with the run, without the last line.
    expect(engine.runDetail(id, second.id)!.steps[0]).toMatchObject({ state: "ok", log: "Dentist is at 15:00." });
    // The next run gets what reached the user before, as already told.
    const prompt = asked()[1]!;
    expect(prompt).toContain("What you have already told the user");
    expect(prompt).toContain(`"toldAt":"2026-12-31 08:00","text":"Dentist is at 15:00."`);
    expect(prompt).not.toContain("NEW: yes");
  });

  it("on a watch's first run says what it found and that it will be silent from now on until something changes", async () => {
    const id = make();
    db.createRecord({ type: "event", title: "Dentist", startAt: "2026-12-31T06:00:00Z", provenance: "user_direct" });
    answers("Dentist is at 15:00. From now on I will write only when something changes.\nNEW: yes");
    const first = await day("2026-12-31");
    // The first run is told that nothing has reached the user yet: it gives what it found and says that it will stay silent until something changes.
    expect(asked()[0]).toContain("This is the first run of this watch");
    expect(asked()[0]).not.toContain("already told");
    expect(rules()[0]).toContain("This is the first run of this watch");
    expect(rules()[0]).toContain("from now on this watch writes only when something changes");
    expect(first).toMatchObject({ status: "ok", metrics: { noteId: expect.any(String) } });
    expect(first.metrics.nothingNew).toBeUndefined();
    expect(notes()).toMatchObject([{ body: "Dentist is at 15:00. From now on I will write only when something changes." }]);
    expect(await doneNotices(id)).toMatchObject([{ run: first.id }]);

    // Once it has told, the next run is an ordinary watch run: what it told, no first-run rule, and silent on NEW: no.
    answers("Dentist is at 15:00.\nNEW: no");
    const second = await day("2027-01-01");
    expect(asked()[1]).not.toContain("first run of this watch");
    expect(asked()[1]).toContain(`"toldAt":"2026-12-31 08:00","text":"Dentist is at 15:00. From now on I will write only when something changes."`);
    expect(rules()[1]).toContain("NEW: no");
    expect(rules()[1]).not.toContain("first run of this watch");
    expect(second).toMatchObject({ summary: "Nothing new", metrics: { nothingNew: 1 } });
    expect(notes()).toHaveLength(1);
    expect(await doneNotices(id)).toMatchObject([{ run: first.id }]);
  });

  it("still tells on a watch's first run when the model writes NEW: no, and never calls a report a watch's first run", async () => {
    const id = make();
    answers("Dentist is at 15:00.\nNEW: no");
    const first = await day("2026-12-31");
    // The first run cannot be silent, even when the model wrote NEW: no: the user hears what it found.
    expect(first).toMatchObject({ status: "ok", metrics: { noteId: expect.any(String) } });
    expect(first.metrics.nothingNew).toBeUndefined();
    expect(notes()).toMatchObject([{ body: "Dentist is at 15:00." }]);
    expect(await doneNotices(id)).toMatchObject([{ run: first.id }]);

    // It has told now, so the next run is an ordinary watch run that may stay silent.
    answers("Dentist is at 15:00.\nNEW: no");
    const second = await day("2027-01-01");
    expect(rules()[1]).not.toContain("first run of this watch");
    expect(second).toMatchObject({ summary: "Nothing new", metrics: { nothingNew: 1 } });

    // A report is not a watch: no watch rule, no first-run rule, and it tells every time.
    await engine.toggleJob(id, false);
    const report = make({ watch: false, schedule: "0 9 * * *" });
    answers("Today: one appointment.\nNEW: no");
    at("2027-01-02T09:00:10");
    const third = (await engine.runDue(hub))[0]!;
    expect(third).toMatchObject({ jobId: report, status: "ok", metrics: { noteId: expect.any(String) } });
    expect(third.metrics.nothingNew).toBeUndefined();
    expect(notes().map(({ body }) => body)).toContain("Today: one appointment.\nNEW: no");
    expect(asked()[2]).not.toContain("first run of this watch");
    expect(asked()[2]).not.toContain("already told");
    expect(rules()[2]).not.toContain("first run of this watch");
    expect(rules()[2]).not.toContain("NEW: yes");
  });

  it("counts a watch's silent runs since yesterday, and only while every run since then found nothing new", async () => {
    const id = make();
    expect(engine.ownJobs()[0]).not.toHaveProperty("silentRuns");
    // The first run tells, so it is not counted as a silent run.
    answers("Dentist is at 09:00.\nNEW: yes");
    await day("2026-12-31");
    expect(engine.ownJobs()[0]).not.toHaveProperty("silentRuns");
    answers("Still the same.\nNEW: no");
    await day("2027-01-01");
    // Yesterday also has the run that told, so not every run since then found nothing new.
    expect(engine.ownJobs()[0]).not.toHaveProperty("silentRuns");
    await day("2027-01-02");
    expect(engine.ownJobs()[0]).toMatchObject({ id, silentRuns: 2 });
    // A run that told something leaves the count out; the next silent run starts it again inside the new day.
    answers("It changed.\nNEW: yes");
    await day("2027-01-03");
    expect(engine.ownJobs()[0]).not.toHaveProperty("silentRuns");
    answers("Still the same.\nNEW: no");
    await day("2027-01-04");
    expect(engine.ownJobs()[0]).not.toHaveProperty("silentRuns");
    await day("2027-01-05");
    expect(engine.ownJobs()[0]).toMatchObject({ id, silentRuns: 2 });
    // A job that is not a watch does not count, even when a run said it had nothing new.
    const report = make({ watch: false, schedule: "0 9 * * *" });
    expect(engine.ownJobs().find((job) => job.id === report)).not.toHaveProperty("silentRuns");
  });

  it("tells a change after a silent run, and not the silent run itself", async () => {
    const id = make();
    answers("Dentist is at 09:00.\nNEW: yes");
    const first = await day("2026-12-31");
    expect(notes()).toHaveLength(1);
    answers("Dentist is at 09:00. Still as before.\nNEW: no");
    const second = await day("2027-01-01");
    expect(second.summary).toBe("Nothing new");
    expect(notes()).toHaveLength(1);
    answers("Dentist moved to 15:00.\nNEW: yes");
    const third = await day("2027-01-02");
    expect(third.status).toBe("ok");
    expect(notes().map(({ body }) => body).sort()).toEqual(["Dentist is at 09:00.", "Dentist moved to 15:00."]);
    expect(third.metrics.noteId).toBeTypeOf("string");
    const prompt = asked()[2]!;
    expect(prompt).toContain(`"toldAt":"2026-12-31 08:00","text":"Dentist is at 09:00."`);
    expect(prompt).not.toContain("Still as before.");
    expect(prompt).not.toContain(`"toldAt":"2027-01-01 08:00"`);
    expect(engine.runDetail(id, first.id)!.steps[0]).toMatchObject({ log: "Dentist is at 09:00." });
  });

  it("tells every time when the model does not write the line, and reads the line only at the very end", async () => {
    make();
    answers("Plain answer, no last line.");
    const first = await day("2026-12-31");
    expect(first.metrics.nothingNew).toBeUndefined();
    expect(notes()).toMatchObject([{ body: "Plain answer, no last line." }]);
    // The words of a text are not the line of the model.
    answers("The note says NEW: no and more\nafter it.\nNEW: yes");
    const second = await day("2027-01-01");
    expect(second.metrics.nothingNew).toBeUndefined();
    expect(notes()).toHaveLength(2);
    expect(notes().map(({ body }) => body)).toContain("The note says NEW: no and more\nafter it.");
  });

  it("leaves out of what was told the run whose message did not arrive", async () => {
    const chat: OwnJobChat = { id: "c1", messenger: "Telegram", name: "Me", people: ["owner"], on: true };
    const sent: string[] = [];
    let fails = true;
    const send: OwnJobReach["send"] = async (_, text, { may }) => {
      may();
      if (fails) throw Object.assign(new Error("gone"), { unclear: true });
      sent.push(text);
    };
    engine.reachFor({ chats: () => [chat], send: (...args) => send(...args), checkTask: () => {}, putTask: () => undefined });
    const id = make({ reads: { records: false, memory: false }, result: { note: false, notice: false, chat: "c1" } });

    answers("The appointment moved.\nNEW: yes");
    const lost = await day("2026-12-31");
    expect(lost).toMatchObject({ status: "error", metrics: { chat: "unclear" } });
    expect(sent).toEqual([]);

    // Not told: the next run is not told that it was, and is still a first run that announces itself.
    fails = false;
    answers("The appointment moved.\nNEW: yes");
    const again = await day("2027-01-01");
    expect(again).toMatchObject({ status: "ok", metrics: { chat: "sent" } });
    expect(asked()[1]).not.toContain("already told");
    expect(rules()[1]).toContain("This is the first run of this watch");
    expect(sent).toEqual(["The appointment moved."]);

    answers("The appointment moved.\nNEW: no");
    const silent = await day("2027-01-02");
    expect(silent).toMatchObject({ status: "ok", summary: "Nothing new", metrics: { nothingNew: 1 } });
    expect(silent.metrics.chat).toBeUndefined();
    expect(sent).toEqual(["The appointment moved."]);
    expect(asked()[2]).toContain(`"toldAt":"2027-01-01 08:00","text":"The appointment moved."`);
    expect(await doneNotices(id)).toEqual([]);
  });

  it("keeps excluded words and secrets of what was told out of the run, as of all else that it reads", async () => {
    const id = make();
    answers("The code is 12345.\nNEW: yes");
    const first = await day("2026-12-31");
    expect(first.metrics.noteId).toBeTypeOf("string");
    updateSettings(db, { privacy: { excludeNotificationKeywords: ["12345"] } });
    answers("Nothing new.\nNEW: no");
    const second = await day("2027-01-01");
    expect(second.status).toBe("ok");
    expect(asked()[1]).not.toContain("12345");
    expect(second.summary).toBe("Nothing new");
    expect(second.metrics).toMatchObject({ nothingNew: 1, keptBack: 1 });
    expect(await doneNotices(id)).toMatchObject([{ run: first.id, noteId: first.metrics.noteId }]);
  });

  it("asks a job that is not a watch for no line, and tells what it answers each time", async () => {
    const id = make({ watch: false });
    answers("Take your pills.\nNEW: no");
    const run = await day("2026-12-31");
    expect(run.status).toBe("ok");
    expect(run.metrics.nothingNew).toBeUndefined();
    expect(run.metrics.noteId).toBeTypeOf("string");
    expect(notes()).toMatchObject([{ body: "Take your pills.\nNEW: no" }]);
    expect(await doneNotices(id)).toMatchObject([{ run: run.id }]);
    expect(asked()[0]).not.toContain("NEW: yes");
    expect(asked()[0]).not.toContain("already told");
  });

  it("keeps the notice of what was told when a silent run comes after it", async () => {
    const id = make();
    answers("The dentist moved to 15:00.\nNEW: yes");
    const told = await day("2026-12-31");
    expect(await doneNotices(id)).toMatchObject([{ run: told.id, noteId: told.metrics.noteId }]);
    answers("Nothing changed.\nNEW: no");
    const silent = await day("2027-01-01");
    expect(silent.metrics.nothingNew).toBe(1);
    // Still the notice of the run that told it.
    expect(await doneNotices(id)).toMatchObject([{ run: told.id, noteId: told.metrics.noteId }]);
  });

  it("reads the last lines as whole lines only, with blank lines, CRLF and a last line break", async () => {
    const id = make();
    // A word that only ends in one of the flags is not a line of Solum.
    answers("Your plan:\n- Auto-renew: no");
    const first = await day("2026-12-31");
    expect(first.metrics.nothingNew).toBeUndefined();
    expect(notes()).toMatchObject([{ body: "Your plan:\n- Auto-renew: no" }]);
    answers("The mail says NEW: no");
    const second = await day("2027-01-01");
    expect(second.metrics.nothingNew).toBeUndefined();
    expect(notes().map(({ body }) => body)).toContain("The mail says NEW: no");
    expect(await doneNotices(id)).toMatchObject([{ run: second.id }]);
    // A last line break after the line, and the same flag once: the second is part of the answer.
    answers("Dentist is at 15:00.\nNEW: yes\nNEW: no\n");
    const third = await day("2027-01-02");
    expect(third).toMatchObject({ summary: "Nothing new", metrics: { nothingNew: 1 } });
    expect(engine.runDetail(id, third.id)!.steps[0]).toMatchObject({ log: "Dentist is at 15:00.\nNEW: yes" });
  });

  it("gives back an earlier answer only since the job was last changed", async () => {
    const id = make();
    answers("Dentist is at 15:00.\nNEW: yes");
    await day("2026-12-31");
    answers("Dentist is at 15:00.\nNEW: no");
    await day("2027-01-01");
    expect(asked()[1]).toContain("What you have already told the user");
    // The user changes the job, here its words: what ran before is not given back.
    const changed = wish({ prompt: "Tell me when my dentist appointment changes." });
    await engine.changeOwnJob(id, 1, changed, engine.previewOwnJob(changed).yes);
    answers("Dentist is at 15:00.\nNEW: yes");
    await day("2027-01-02");
    expect(asked()[2]).not.toContain("What you have already told the user");
    expect(asked()[2]).not.toContain("Dentist is at 15:00.");
  });

  it("does not give back an answer whose note is gone, or whose record is gone, and names what it is about", async () => {
    const id = make();
    const hall = db.createRecord({ type: "note", title: "Old Landmark", body: "The hall is booked.", provenance: "user_direct" });
    answers("The hall is booked.\nNEW: yes");
    const first = await day("2026-12-31");
    expect(asked()[0]).toContain("Old Landmark");
    // The next run no longer reads the note, and is told what was told about it; what it is about is named among what was sent.
    answers("Still booked.\nNEW: no");
    await day("2027-01-01");
    expect(asked()[1]).toContain(`"text":"The hall is booked."`);
    expect(new SentLog(db).list().entries[0]!.parts).toContainEqual({ kind: "records", names: ["Old Landmark"] });
    // The record it was about is gone: nothing of that answer is given back.
    db.deleteRecord(hall.id);
    answers("Nothing to say.\nNEW: yes");
    await day("2027-01-02");
    expect(asked()[2]).not.toContain("What you have already told the user");
    expect(asked()[2]).not.toContain("The hall is booked.");
    // An answer whose note is gone is not given back either.
    engine.deleteOwnJob(id, 1);
    const other = make({ prompt: "Tell me when my other appointment changes." });
    answers("Dentist is at 15:00.\nNEW: yes");
    const told = await day("2027-01-03");
    expect(told.metrics.noteId).toBeTypeOf("string");
    db.deleteRecord(told.metrics.noteId as string);
    answers("Dentist is at 15:00.\nNEW: yes");
    await day("2027-01-04");
    expect(asked().at(-1)).not.toContain("What you have already told the user");
  });
});

describe("a job with a condition and a last line for each", () => {
  it("ends and tells its last answer, and ends in a silent run that is still told as ended", async () => {
    const id = make({ stop: { when: "The parcel is here." } });
    answers("The parcel is here.\nNEW: yes\nEND: yes");
    const last = await day("2026-12-31");
    expect(last.summary).toContain("That was the last run: the model says");
    expect(notes()).toMatchObject([{ body: "The parcel is here." }]);
    expect(await doneNotices(id)).toMatchObject([{ run: last.id, ended: true }]);
    expect(await engine.getJob(id)).toMatchObject({ enabled: false });

    // A watch tells on its first run; only a run after it can be silent and end the job.
    const other = make({ stop: { when: "The parcel is here." } });
    answers("The parcel is on its way.\nNEW: yes");
    const told = await day("2027-01-01");
    expect(told).toMatchObject({ jobId: other, status: "ok", metrics: { noteId: expect.any(String) } });
    expect(told.metrics.nothingNew).toBeUndefined();
    answers("Nothing changed.\nEND: yes\nNEW: no");
    const end = await day("2027-01-02");
    expect(end).toMatchObject({ jobId: other, summary: "Nothing new\nThat was the last run: the model says that what you wait for is true.", metrics: { nothingNew: 1 } });
    expect(end.metrics.noteId).toBeUndefined();
    expect(notes()).toHaveLength(2);
    expect(await doneNotices(other)).toMatchObject([{ run: end.id, ended: true }]);
    expect(await engine.getJob(other)).toMatchObject({ enabled: false });
  });

  it("does not take a word that ends like END as its line, and reads both lines with a blank line or CRLF between them", async () => {
    const id = make({ stop: { when: "The parcel is here." } });
    answers("You attend: yes\nNEW: yes");
    const first = await day("2026-12-31");
    expect(first.status).toBe("ok");
    expect(await engine.getJob(id)).toMatchObject({ enabled: true });
    expect(notes()).toMatchObject([{ body: "You attend: yes" }]);

    answers("The parcel is here.\r\n\r\nEND: yes\r\n\r\nNEW: yes\r\n");
    const last = await day("2027-01-01");
    expect(last.summary).toContain("That was the last run: the model says");
    expect(notes().map(({ body }) => body)).toContain("The parcel is here.");
    expect(await engine.getJob(id)).toMatchObject({ enabled: false });
    expect(await doneNotices(id)).toMatchObject([{ run: last.id, ended: true }]);
  });
});
