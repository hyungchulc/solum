import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beginIncognito, MeetingCompletion, OneDb, wavHeader } from "@solum/core";
import { afterEach, beforeEach, expect, it, test } from "vitest";
import { addMeeting } from "./addedMeeting.js";
import { madeSound, readingProgram } from "./fileHelper.testProgram.js";
import type { SoundPart } from "./waveFile.js";

const onMac = test.skipIf(process.platform === "win32");
let dir: string, db: OneDb;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-added-")); db = new OneDb({ workspaceDir: join(dir, "workspace") }); mkdirSync(join(db.workspaceDir, "incoming")); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });
const come = (bytes: Buffer, name = "a.m4a") => { const path = join(db.workspaceDir, "incoming", name); writeFileSync(path, bytes); return path; };
/** Only what was sent is there, and no meeting. */
const nothing = (source: string) => { expect(readdirSync(join(db.workspaceDir, "incoming"))).toEqual([source.slice(-5)]); expect(db.listRecords()).toEqual([]); };
const second = Buffer.alloc(32_000, 1), silence = Buffer.concat([wavHeader(64_000), Buffer.alloc(64_000)]);

onMac("makes a meeting of a sound or a film, which begins when the file says so", async () => {
  const { helper } = readingProgram(join(dir, "app")), now = Date.now(), source = come(madeSound(90, { film: true, made: "2026-12-30T09:00:00Z" }), "a.mov");
  const meeting = await addMeeting(db, helper, source, { title: "Interview", changedAt: now - 60_000, language: "ko-KR" }), { attachments: [sound] } = meeting;
  expect(meeting).toMatchObject({ type: "event", title: "Interview", startAt: "2026-12-30T09:00:00.000Z", endAt: "2026-12-30T09:01:30.000Z", properties: { kind: "meeting" } });
  const file = readFileSync(join(db.workspaceDir, sound!.relativePath));
  expect(file.subarray(0, 44)).toEqual(wavHeader(90 * 32_000)); expect(file).toHaveLength(44 + 90 * 32_000);
  // Transcript and summary come as after a recording of its own.
  expect(new MeetingCompletion(db).status(meeting.id)).toMatchObject({ state: "waiting_transcript", language: "ko-KR" });
  expect(existsSync(source)).toBe(true);
});

it.each<[string, string | undefined, number | undefined, (now: number) => number]>([
  ["the file was written when it was over", undefined, -3_600_000, (now) => now - 3_600_000 - 2000],
  ["the file says something that cannot be", "1904-01-01T00:00:00Z", -3_600_000, (now) => now - 3_600_000 - 2000],
  ["nobody knows when it was", undefined, undefined, (now) => now - 2000],
])("says when a meeting was where %s", async (_, made, changed, at) => {
  const helper = { async *sound(): AsyncGenerator<SoundPart> { yield { facts: { seconds: 2, made } }; yield { bytes: second }; yield { bytes: second }; } }, now = Date.now();
  const meeting = await addMeeting(db, helper, come(Buffer.from("x")), { title: "A", ...(changed !== undefined && { changedAt: now + changed }) });
  expect(Math.abs(Date.parse(meeting.startAt!) - at(now))).toBeLessThan(2000); expect(Date.parse(meeting.endAt!) - Date.parse(meeting.startAt!)).toBe(2000);
});

onMac("says why a file makes no meeting, and leaves nothing of it", async () => {
  const { helper } = readingProgram(join(dir, "app")), add = (bytes: Buffer, more?: AbortSignal) => { const source = come(bytes); return addMeeting(db, helper, source, { title: "A" }, more).finally(() => nothing(source)); };
  await expect(add(madeSound(9, { film: true, silent: true }))).rejects.toThrow("There is no sound in this file.");
  await expect(add(madeSound(0))).rejects.toThrow("There is no sound in this file.");
  await expect(add(madeSound(9, { end: "unreadable" }))).rejects.toThrow("This file is not a recording that Solum can play.");
  await expect(add(madeSound(4 * 3600 + 1))).rejects.toThrow("A recording can be 4 hours long.");
  await expect(add(madeSound(9), AbortSignal.abort())).rejects.toThrow("aborted");
});

it("makes a meeting of a WAV without the program of the Mac app, and says of the others that they need it", async () => {
  const meeting = await addMeeting(db, undefined, come(silence, "a.wav"), { title: "Call" });
  expect(readFileSync(join(db.workspaceDir, meeting.attachments[0]!.relativePath))).toEqual(silence);
  db.deleteRecord(meeting.id); rmSync(join(db.workspaceDir, "incoming", "a.wav"));
  const source = come(Buffer.from("ID3\x03 a song"));
  await expect(addMeeting(db, undefined, source, { title: "A" })).rejects.toThrow("Only the Solum app on a Mac can read this kind of file."); nothing(source);
  await expect(addMeeting(db, undefined, come(Buffer.from("RIFF\0\0\0\0WAVE")), { title: "A" })).rejects.toThrow("This file is not a recording that Solum can play."); nothing(source);
});

it("ends and keeps nothing when Solum goes incognito meanwhile", async () => {
  const source = come(Buffer.from("x")), helper = { async *sound(): AsyncGenerator<SoundPart> { yield { facts: { seconds: 2 } }; yield { bytes: second }; beginIncognito(db, true); yield { bytes: second }; } };
  await expect(addMeeting(db, helper, source, { title: "A" })).rejects.toThrow("Solum is incognito"); nothing(source);
});
