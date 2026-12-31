import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { Notices } from "../notices.js";
import { updateSettings } from "../settings/settings.js";
import type { OwnJobChat } from "./ownJobs.js";
import type { OwnJobReach } from "./ownRun.js";
import { SchedulerEngine } from "./scheduler.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

let dir: string, bin: string, db: OneDb, engine: SchedulerEngine, hub: MemoryHub;

/** Local time in Seoul. */
const at = (local: string) => vi.setSystemTime(new Date(local + "+09:00"));
const asked = () => (existsSync(join(bin, "asked")) ? readFileSync(join(bin, "asked"), "utf8").split("\0").filter(Boolean) : []);
const answers = (text: string) => writeFileSync(join(bin, "answer"), text);
const wish = (more: object = {}) => ({
  name: "Watch", prompt: "Tell me when my appointments change.", modelId: "claude", onDevice: false, schedule: "0 8 * * *", timeZone: "Asia/Seoul",
  reads: { records: true, memory: false }, result: { note: true, notice: true }, ...more,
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
    expect(await doneNotices(id)).toEqual([]);
    // The text it would have sent is kept with the run, without the last line.
    expect(engine.runDetail(id, second.id)!.steps[0]).toMatchObject({ state: "ok", log: "Dentist is at 15:00." });
    // The next run gets what reached the user before, as already told.
    const prompt = asked()[1]!;
    expect(prompt).toContain("What you have already told the user");
    expect(prompt).toContain(`"toldAt":"2026-12-31 08:00","text":"Dentist is at 15:00."`);
    expect(prompt).not.toContain("NEW: yes");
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

    // Not told: the next run is not told that it was.
    fails = false;
    answers("The appointment moved.\nNEW: yes");
    const again = await day("2027-01-01");
    expect(again).toMatchObject({ status: "ok", metrics: { chat: "sent" } });
    expect(asked()[1]).not.toContain("already told");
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
    expect((await day("2026-12-31")).metrics.noteId).toBeTypeOf("string");
    updateSettings(db, { privacy: { excludeNotificationKeywords: ["12345"] } });
    answers("Nothing new.\nNEW: no");
    const second = await day("2027-01-01");
    expect(second.status).toBe("ok");
    expect(asked()[1]).not.toContain("12345");
    expect(second.summary).toBe("Nothing new");
    expect(second.metrics).toMatchObject({ nothingNew: 1, keptBack: 1 });
    expect(await doneNotices(id)).toEqual([]);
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

    const other = make({ stop: { when: "The parcel is here." } });
    answers("Nothing changed.\nEND: yes\nNEW: no");
    const end = await day("2027-01-02");
    expect(end).toMatchObject({ jobId: other, summary: "Nothing new\nThat was the last run: the model says that what you wait for is true.", metrics: { nothingNew: 1 } });
    expect(end.metrics.noteId).toBeUndefined();
    expect(notes()).toHaveLength(1);
    expect(await doneNotices(other)).toMatchObject([{ run: end.id, ended: true }]);
    expect(await engine.getJob(other)).toMatchObject({ enabled: false });
  });
});
