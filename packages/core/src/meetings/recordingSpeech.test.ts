import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { updateSettings } from "../settings/settings.js";
import { MeetingCompletion } from "./meetingCompletion.js";
import { AUDIO, Recordings } from "./recordings.js";
import { pieceEnd, RecordingSpeech, speechHelper } from "./recordingSpeech.js";
import { summaryOf, transcriptOf } from "./transcript.js";

const PIECES = { leastMs: 1000, mostMs: 3000, pauseMs: 300 };
let dir: string, db: OneDb, helper: string, speech: RecordingSpeech;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "solum-recording-speech-")));
  db = new OneDb({ workspaceDir: dir });
  helper = join(dir, "helper");
  speech = make();
});
afterEach(async () => { await speech.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
const make = () => new RecordingSpeech(db, helper, () => "en-US", PIECES);

/** Speech is a loud wave here, and a pause is a quiet one, because a room is never silent. */
const wave = (ms: number, loud: number) => {
  const sound = Buffer.alloc(AUDIO.bytesPerSecond * ms / 1000);
  for (let i = 0; i < sound.length; i += 2) sound.writeInt16LE(Math.round(Math.sin(i / 9) * loud), i);
  return sound;
};
const talk = (ms: number) => wave(ms, 9000), pause = (ms: number) => wave(ms, 90), silence = (ms: number) => Buffer.alloc(AUDIO.bytesPerSecond * ms / 1000);

/** A program that answers like the one on a Mac: `answers` in turn, the last one for the rest. "hang" never answers, "die" ends without a word. */
const answers = (...list: (object | "hang" | "die")[]) => {
  writeFileSync(helper, `#!${process.execPath}
const fs = require("node:fs"), log = ${JSON.stringify(join(dir, "asked"))};
const request = JSON.parse(fs.readFileSync(0, "utf8"));
const n = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\\n").length : 0;
fs.appendFileSync(log, JSON.stringify({ request, bytes: fs.statSync(request[2]).size, args: process.argv.length - 2, env: Object.keys(process.env) }) + "\\n");
const list = ${JSON.stringify(list)}, answer = list[Math.min(n, list.length - 1)];
if (answer === "hang") setInterval(() => {}, 1000); else if (answer !== "die") console.log(JSON.stringify(answer));`);
  chmodSync(helper, 0o755);
};
const said = (text: string) => ({ version: 1, status: "transcribed", text }), failed = (code: string) => ({ version: 1, status: "failed", code });
const asked = () => (existsSync(join(dir, "asked")) ? readFileSync(join(dir, "asked"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
const record = (sound: Buffer, { complete = true, language }: { complete?: boolean; language?: string } = {}) => {
  const recordings = new Recordings(db), { record: { id }, lease } = recordings.start("Weekly");
  for (let at = 0; at < sound.length; at += 1024 * 1024) recordings.add(lease, at, sound.subarray(at, at + 1024 * 1024));
  return (complete ? recordings.stop(lease, undefined, true, language) : recordings.end(id))!;
};
const status = (id: string) => new MeetingCompletion(db).status(id);
const left = () => readdirSync(realpathSync(tmpdir())).filter((name) => name.startsWith("solum-speech-"));

describe("a recording that ends", () => {
  it("is transcribed in pieces that end in a pause, with the time of each, and then summarized", async () => {
    answers(said("We decided to ship on Friday."), said("  I will write   to Ana.  "));
    const sound = Buffer.concat([talk(1500), pause(600), talk(1200)]), { id, attachments: [file] } = record(sound, { language: "ko-KR" });
    const before = readFileSync(join(dir, file!.relativePath));
    speech.offer(id); speech.offer(id); await speech.idle();
    const body = db.getRecord(id)!.body, lines = transcriptOf(body);
    expect(lines.map(({ text, speaker }) => [speaker, text])).toEqual([["", "We decided to ship on Friday."], ["", "I will write to Ana."]]);
    expect(lines[0]!.ms).toBe(0); expect(lines[1]!.ms).toBeGreaterThanOrEqual(1000);
    expect(summaryOf(body)).toContain("We decided to ship on Friday.");
    // The app follows the system here, so the headings are in the language that was spoken.
    expect(body).toContain("## 대화 내용");
    expect(status(id)?.state).toBe("done");
    const calls = asked();
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ args: 0, request: [1, "transcribeOnDevice", expect.stringMatching(/^\/.*\.wav$/), "ko-KR", 120_000] });
    expect(calls[0].env.sort()).toEqual(expect.not.arrayContaining(["SOLUM_WORKSPACE_DIR", "ANTHROPIC_API_KEY"]));
    // Nothing is lost at the cuts, the pieces are gone, and the recording is as it was.
    expect(calls.reduce((sum, { bytes }) => sum + bytes - 44, 0)).toBe(sound.length);
    expect(left()).toEqual([]);
    expect(readFileSync(join(dir, file!.relativePath)).equals(before)).toBe(true);
  });

  it("keeps the name and the notes that were written meanwhile", async () => {
    answers(said("Hello there."));
    const { id } = record(talk(500));
    db.updateRecord(id, { title: "Renamed", body: "My notes" });
    speech.offer(id); await speech.idle();
    expect(db.getRecord(id)).toMatchObject({ title: "Renamed", body: expect.stringMatching(/^My notes\n\n## Transcript/) });
  });

  it("waits for the permission, says which, and then goes on with everything that waited", async () => {
    answers(failed("authorizationNotDetermined"), failed("authorizationDenied"), said("One."), said("Two."));
    const one = record(talk(500)), two = record(talk(500));
    speech.offer(one.id); speech.offer(two.id); await speech.idle();
    expect([status(one.id), status(two.id)]).toMatchObject([{ state: "waiting_transcript", problem: "permission" }, { state: "waiting_transcript", problem: "denied" }]);
    expect(new MeetingCompletion(db).ask(one.id)).toMatchObject({ state: "waiting_transcript" });
    speech.again(one.id); await speech.idle();
    expect([one, two].map(({ id }) => transcriptOf(db.getRecord(id)!.body)[0]?.text)).toEqual(["One.", "Two."]);
    expect(status(two.id)).not.toHaveProperty("problem");
  });

  it.each([
    ["language", [failed("onDeviceUnsupported")], talk(500), 1],
    ["silent", [failed("emptyTranscript")], talk(500), 1],
    ["silent", [said("never asked")], silence(2500), 0],
    ["failed", ["die"], talk(500), 2],
    ["failed", [{ version: 1, status: "timedOut" }], talk(500), 2],
    ["failed", [{ version: 2, status: "transcribed", text: "x" }], talk(500), 2],
  ] as const)("says %s, keeps the sound, and can be tried again", async (problem, list, sound, calls) => {
    answers(...list);
    const { id, attachments: [file] } = record(sound);
    speech.offer(id); await speech.idle();
    expect(status(id)).toMatchObject({ state: "failed", problem });
    expect(asked()).toHaveLength(calls);
    expect([db.getRecord(id)!.body, existsSync(join(dir, file!.relativePath)), left()]).toEqual(["", true, []]);
    rmSync(join(dir, "asked"), { force: true }); answers(said("Now it works."));
    expect(new MeetingCompletion(db).ask(id, "ja-JP")).toMatchObject({ language: "ja-JP" });
    speech.again(id); await speech.idle();
    if (calls) expect([transcriptOf(db.getRecord(id)!.body)[0]?.text, asked()[0].request[3]]).toEqual(["Now it works.", "ja-JP"]);
  });

  it("marks a piece that could not be transcribed, and gives up when three in a row cannot", async () => {
    const long = Buffer.concat([talk(1500), pause(600), talk(1500), pause(600), talk(1500), pause(600), talk(1000)]);
    answers(said("First."), "die", "die", said("Third."));
    const one = record(long);
    speech.offer(one.id); await speech.idle();
    expect(transcriptOf(db.getRecord(one.id)!.body).map(({ text }) => text)).toEqual(["First.", "(This part could not be transcribed.)", "Third.", "Third."]);
    expect(summaryOf(db.getRecord(one.id)!.body)).not.toContain("could not be");
    rmSync(join(dir, "asked")); answers("die");
    const two = record(long);
    speech.offer(two.id); await speech.idle();
    expect([status(two.id)?.problem, asked().length, db.getRecord(two.id)!.body]).toEqual(["failed", 6, ""]);
  });

  it("stops at once for the user, and goes on after a restart of solumd", async () => {
    answers("hang");
    const { id } = record(talk(500));
    const begun = async () => { while (!asked().length) await new Promise((done) => setTimeout(done, 20)); };
    speech.offer(id); await begun();
    expect(speech.progress(id)).toEqual({ doneMs: 0, totalMs: 500 });
    expect(speech.cancel(id)).toMatchObject({ state: "cancelled" });
    await speech.idle();
    expect([status(id)?.state, left()]).toEqual(["cancelled", []]);

    rmSync(join(dir, "asked"));
    const next = record(talk(500));
    speech.offer(next.id); await begun(); await speech.close();
    expect(status(next.id)?.state).toBe("transcribing");
    rmSync(join(dir, "asked")); answers(said("After the restart."));
    speech = make(); speech.resume(); await speech.idle();
    expect(transcriptOf(db.getRecord(next.id)!.body)[0]?.text).toBe("After the restart.");
  });

  it("does nothing by itself when that is switched off or the recording did not end normally, and does it when asked", async () => {
    answers(said("Asked for."));
    const cut = record(talk(500), { complete: false });
    updateSettings(db, { privacy: { meetingAutoSummary: "off" } });
    const off = record(talk(500));
    for (const { id } of [cut, off]) { speech.offer(id); await speech.idle(); expect(status(id)).toBeNull(); }
    expect(asked()).toHaveLength(0);
    const completion = new MeetingCompletion(db);
    for (const { id } of [cut, off]) {
      expect(completion.canAsk(id)).toBe(true);
      expect(completion.ask(id)).toMatchObject({ state: "waiting_transcript" });
      speech.again(id); await speech.idle();
      expect(transcriptOf(db.getRecord(id)!.body)[0]?.text).toBe("Asked for.");
      // Not over a transcript that is there.
      expect(completion.canAsk(id)).toBe(false);
    }
  });

  it("starts nothing without the program, or with something else in its place", async () => {
    answers(said("x"));
    expect(speechHelper(helper)).toBe(helper);
    symlinkSync(helper, join(dir, "link"));
    for (const path of [undefined, "", "helper", join(dir, "missing"), join(dir, "link"), dir]) expect(speechHelper(path), String(path)).toBeUndefined();
    chmodSync(helper, 0o777); expect(speechHelper(helper)).toBeUndefined();
    chmodSync(helper, 0o644); expect(speech.available).toBe(false);
    const { id } = record(talk(500));
    speech.offer(id); await speech.idle();
    expect([status(id)?.state, asked()]).toEqual(["waiting_transcript", []]);
  });
});

describe("pieceEnd", () => {
  const ms = (bytes: number) => bytes / AUDIO.bytesPerSecond * 1000;
  it("cuts in the first pause after the least length, and never later than the most", () => {
    expect(ms(pieceEnd(Buffer.concat([talk(500), pause(400), talk(700), pause(500), talk(3000)]), false, PIECES))).toBeGreaterThanOrEqual(1600);
    expect(ms(pieceEnd(Buffer.concat([talk(500), pause(400), talk(700), pause(500), talk(3000)]), false, PIECES))).toBeLessThanOrEqual(2100);
    const noPause = ms(pieceEnd(talk(4500), false, PIECES));
    expect(noPause).toBeGreaterThan(1000); expect(noPause).toBeLessThanOrEqual(3000);
  });
  it("takes a short rest as a whole", () => {
    expect(ms(pieceEnd(talk(1400), true, PIECES))).toBe(1400);
    expect(pieceEnd(Buffer.alloc(2), true, PIECES)).toBe(2);
  });
});
