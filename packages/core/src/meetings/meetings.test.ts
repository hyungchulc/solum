import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { RecordTrash } from "../db/recordTrash.js";
import { AUDIO, Recordings, RECORDING_LIMITS } from "./recordings.js";
import { clockOf, readTranscript, renameSpeaker, transcriptOf, withTranscript } from "./transcript.js";

describe("a transcript", () => {
  it("is read as people and programs write it", () => {
    expect(readTranscript("Ana: Hello\nand welcome.\n\n[01:02:03] 민수: 안녕하세요\n0:09 No name\nJust text")).toEqual([
      { speaker: "Ana", text: "Hello and welcome." }, { ms: 3_723_000, speaker: "민수", text: "안녕하세요" }, { ms: 9000, speaker: "", text: "No name Just text" },
    ]);
    expect(readTranscript("WEBVTT - Title\n\nNOTE made by hand\n\n1\n00:00:01.500 --> 00:00:03.000 align:start\n<v Ana Kim>Hello <i>you</i>\nall</v>\n\n00:05.000 --> 00:06.000\nBob: Hi\r\n")).toEqual([
      { ms: 1500, speaker: "Ana Kim", text: "Hello you all" }, { ms: 5000, speaker: "Bob", text: "Hi" },
    ]);
    expect(readTranscript("1\n00:00:01,250 --> 00:00:02,000\nHello\n\n2\n00:00:02,000 --> 00:00:03,000\n- 12 people")).toEqual([
      { ms: 1250, speaker: "", text: "Hello" }, { ms: 2000, speaker: "", text: "- 12 people" },
    ]);
    // Neither an address nor a time in the middle of a sentence is a speaker or a start.
    expect(readTranscript("See https://a.example/b\n\nWe meet at 10:30 today")).toEqual([{ speaker: "", text: "See https://a.example/b" }, { speaker: "", text: "We meet at 10:30 today" }]);
    expect([readTranscript(" \n\n"), readTranscript("WEBVTT\n")]).toEqual([[], []]);
    expect([0, 59_999, 3_600_000, 36_061_000].map(clockOf)).toEqual(["00:00", "00:59", "1:00:00", "10:01:01"]);
  });

  it("keeps the speakers and the signs of subtitles when it is saved", () => {
    const lines = readTranscript("WEBVTT\n\n00:01.000 --> 00:02.000\n<v Kim, Minsu>Q&amp;A at 5 &lt; 6, not &amp;lt;\n\n00:03.000 --> 00:04.000\n<v R&amp;D / Ana>&lt;b&gt; is a tag");
    expect(lines.map(({ text }) => text)).toEqual(["Q&A at 5 < 6, not &lt;", "<b> is a tag"]);
    expect(transcriptOf(withTranscript("", lines, "Transcript"))).toEqual([
      { ms: 1000, speaker: "Kim Minsu", text: "Q&A at 5 < 6, not &lt;" }, { ms: 3000, speaker: "R D Ana", text: "<b> is a tag" },
    ]);
    const odd = ["@ana", "Jose\u0301", "x".repeat(60), "?!"].map((name) => `00:01.000 --> 00:02.000\n<v ${name}>Hi`).join("\n\n");
    expect(transcriptOf(withTranscript("", readTranscript(odd), "Transcript")).map(({ speaker }) => speaker)).toEqual(["ana", "José", "x".repeat(40), ""]);
    // Outside of subtitles, it is what the person wrote.
    expect(readTranscript("Ana: Write &amp; there")).toEqual([{ speaker: "Ana", text: "Write &amp; there" }]);
    expect(readTranscript("Ana: If a < 5 and b > 3, stop\n[00:12] Bob: Mail <team@example.com>")).toEqual([
      { speaker: "Ana", text: "If a < 5 and b > 3, stop" }, { ms: 12_000, speaker: "Bob", text: "Mail <team@example.com>" },
    ]);
  });

  it("is read in a moment, also when a very long one is a single paragraph", () => {
    const row = "We talk about the plan today", began = performance.now();
    const [line, ...more] = readTranscript(`${row}\n`.repeat(40_000));
    expect(performance.now() - began).toBeLessThan(2000);
    expect([line!.text.length, more.length]).toEqual([40_000 * (row.length + 1) - 1, 0]);
  });

  it("knows who speaks when that stands above the words or right behind the time", () => {
    const said = [{ ms: 0, speaker: "참석자 1", text: "안녕하세요. 시작할까요?" }, { ms: 5000, speaker: "참석자 2", text: "네, 좋습니다" }, { ms: 3_723_000, speaker: "참석자 1", text: "비고: 다음 주에 다시" }];
    // As transcription apps such as ClovaNote write it, with and without empty lines.
    expect(readTranscript("참석자 1 00:00 \r\n안녕하세요. 시작할까요?\r\n\r\n참석자 2 00:05 \r\n네, 좋습니다\r\n\r\n참석자 1 01:02:03 \r\n비고: 다음 주에 다시\r\n")).toEqual(said);
    expect(readTranscript("참석자 1  0:00\n안녕하세요. 시작할까요?\n참석자 2 (0:05)\n\n네, 좋습니다\n참석자 1  1:02:03\n비고: 다음 주에 다시")).toEqual(said);
    expect(readTranscript("[00:12]김민수: 안녕하세요\n[00:15]이영희: 네\n[00:17] - 좋아요")).toEqual([
      { ms: 12_000, speaker: "김민수", text: "안녕하세요" }, { ms: 15_000, speaker: "이영희", text: "네" }, { ms: 17_000, speaker: "", text: "좋아요" },
    ]);
    // One line that ends with a time is a sentence, and so is what stands in subtitles.
    expect(readTranscript("We meet at 10:30\nBring cake")).toEqual([{ speaker: "", text: "We meet at 10:30 Bring cake" }]);
    expect(readTranscript("1\n00:00:01,000 --> 00:00:02,000\nFrom 10:30\nto 11:30\nor so")).toEqual([{ ms: 1000, speaker: "", text: "From 10:30 to 11:30 or so" }]);
  });

  it("is a part of the record that can be replaced alone, in any language", () => {
    const lines = [{ ms: 1000, speaker: "Ana", text: "Hello" }, { speaker: "", text: "Hi there" }, { ms: 3_700_000, speaker: "Bob", text: "Bye: see you" }];
    const body = withTranscript("What I noted\n\n- a point", lines, "대화 내용");
    expect(body).toBe("What I noted\n\n- a point\n\n## 대화 내용\n\n- [00:01] Ana: Hello\n- Hi there\n- [1:01:40] Bob: Bye: see you\n");
    expect(transcriptOf(body)).toEqual(lines);
    const more = `${body}\n## After\n\n- kept\n`;
    expect(transcriptOf(more)).toEqual(lines);
    expect(withTranscript(more, lines.slice(0, 1), "Transcript")).toBe("What I noted\n\n- a point\n\n## Transcript\n\n- [00:01] Ana: Hello\n\n## After\n\n- kept\n");
    expect(withTranscript("", lines.slice(1, 2), "Transcript")).toBe("## Transcript\n\n- Hi there\n");
    expect([transcriptOf("- [00:01] Ana: Hello"), transcriptOf("## Transcripts\n- a")]).toEqual([[], []]);
  });

  it("keeps what somebody wrote under it, when a speaker gets another name or it is replaced", () => {
    const lines = readTranscript("[00:01] A: Hello\n[00:05] B: Bye");
    const body = `${withTranscript("Before", lines, "Transcript")}\nCall Kim about the budget.\n\n### Mine\n\nSecond thoughts\n\n## After\n\n- kept\n`;
    const renamed = withTranscript(body, renameSpeaker(lines, "A", "Ana")!, "Transcript");
    expect(renamed).toBe("Before\n\n## Transcript\n\n- [00:01] Ana: Hello\n- [00:05] B: Bye\n\nCall Kim about the budget.\n\n### Mine\n\nSecond thoughts\n\n## After\n\n- kept\n");
    // And again, without anything that grows.
    expect(withTranscript(renamed, transcriptOf(renamed), "Transcript")).toBe(renamed);
    expect(withTranscript(renamed, lines.slice(0, 1), "대화 내용")).toContain("- [00:01] A: Hello\n\nCall Kim about the budget.\n");
  });

  it("has other names for its speakers, but none that could not be read again", () => {
    const lines = readTranscript("A: one\nB: two\nA: three");
    expect(renameSpeaker(lines, "A", " Ana  Kim ")!.map(({ speaker }) => speaker)).toEqual(["Ana Kim", "B", "Ana Kim"]);
    expect([renameSpeaker(lines, "A", ""), renameSpeaker(lines, "A", "a: b"), renameSpeaker(lines, "A", "x".repeat(50))]).toEqual([null, null, null]);
  });
});

describe("a recording", () => {
  let dir: string, db: OneDb, recordings: Recordings;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-recording-")); db = new OneDb({ workspaceDir: dir }); recordings = new Recordings(db); });
  afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const audio = (seconds: number, value = 1) => new Uint8Array(seconds * AUDIO.bytesPerSecond).fill(value);
  const at = (seconds: number) => new Date(Date.UTC(2026, 11, 1, 9, 0, seconds));
  const live = () => join(dir, "recordings", readdirSync(join(dir, "recordings"))[0]!);
  const wave = (path: string) => { const file = readFileSync(path); return { size: file.length, data: file.readUInt32LE(40), riff: file.readUInt32LE(4), rate: file.readUInt32LE(24), last: file.at(-1) }; };

  it("is a whole file at every moment, and an attachment of its record in the end", () => {
    const { record, lease } = recordings.start("Weekly", at(0));
    expect(record).toMatchObject({ type: "event", title: "Weekly", startAt: at(0).toISOString(), properties: { kind: "meeting" }, provenance: "user_direct" });
    // Windows has no file modes.
    if (process.platform !== "win32") expect([statSync(live()).mode & 0o777, statSync(join(dir, "recordings")).mode & 0o777]).toEqual([0o600, 0o700]);
    expect(recordings.add(lease, 0, audio(2), at(2))).toEqual({ bytes: 64_000 });
    expect(wave(live())).toEqual({ size: 64_044, data: 64_000, riff: 64_036, rate: 16_000, last: 1 });
    // The answer was lost, so the piece comes again, with more behind it. What is kept is not replaced, and not taken for something else.
    expect(recordings.add(lease, 0, audio(2), at(3))).toEqual({ bytes: 64_000 });
    expect(recordings.add(lease, 32_000, Buffer.concat([audio(1), audio(1, 2)]), at(4))).toEqual({ bytes: 96_000 });
    for (const other of [audio(1, 9), Buffer.concat([audio(1, 9), audio(1, 2), audio(1, 3)])]) expect(() => recordings.add(lease, 32_000, other, at(4))).toThrow("Stale piece of the recording");
    expect([readFileSync(live())[44 + 40_000], wave(live())]).toEqual([1, { size: 96_044, data: 96_000, riff: 96_036, rate: 16_000, last: 2 }]);
    expect(recordings.state(at(5).getTime())).toEqual({ recordId: record.id, title: "Weekly", startedAt: at(0).toISOString(), ms: 3000, alive: true });
    const done = recordings.stop(lease, at(6))!;
    expect([done.endAt, done.attachments]).toEqual([at(6).toISOString(), [expect.objectContaining({ name: "Weekly.wav", mimeType: "audio/wav", sizeBytes: 96_044 })]]);
    expect([wave(join(dir, done.attachments[0]!.relativePath)).data, readdirSync(join(dir, "recordings")), recordings.state()]).toEqual([96_000, [], null]);
  });

  it("is the only one, and only for the window that made it", () => {
    const { record, lease } = recordings.start("First", at(0));
    recordings.add(lease, 0, audio(1), at(1));
    expect(() => recordings.start("Second", at(30))).toThrow("Another recording is still running.");
    expect(() => recordings.add("other", 32_000, audio(1), at(2))).toThrow("Stale recording");
    expect(() => recordings.add(lease, 64_000, audio(1), at(2))).toThrow("before this one is missing");
    for (const wrong of [new Uint8Array(3), new Uint8Array(RECORDING_LIMITS.pieceBytes + 2)]) expect(() => recordings.add(lease, 32_000, wrong, at(2))).toThrow("not audio");
    expect(() => new RecordTrash(db).put(record.id, "user")).toThrow("is being recorded");
    expect(db.getRecord(record.id)).toBeTruthy();
    // A user ends it from another window. The first one learns of it with its next piece.
    expect(recordings.end(record.id, at(3))!.endAt).toBe(at(3).toISOString());
    expect(() => recordings.add(lease, 32_000, audio(1), at(4))).toThrow("Stale recording");
    expect(() => recordings.end(record.id)).toThrow("Stale recording");
  });

  it("is kept when its window is gone, and finished before the next one", () => {
    const { record, lease } = recordings.start("Lost", at(0));
    recordings.add(lease, 0, audio(1), at(1));
    // The file got more than was confirmed when the computer stopped.
    appendFileSync(live(), audio(1, 7));
    db.close(); db = new OneDb({ workspaceDir: dir }); recordings = new Recordings(db);
    expect(recordings.state(at(90).getTime())).toMatchObject({ recordId: record.id, alive: false, ms: 1000 });
    const next = recordings.start("Next", at(90));
    const lost = db.getRecord(record.id)!;
    expect([lost.endAt, wave(join(dir, lost.attachments[0]!.relativePath))]).toEqual([at(1).toISOString(), { size: 32_044, data: 32_000, riff: 32_036, rate: 16_000, last: 1 }]);
    // It pauses, and only says that it is there.
    recordings.add(next.lease, 0, new Uint8Array(), at(140));
    expect(recordings.state(at(190).getTime())).toMatchObject({ recordId: next.record.id, alive: true, ms: 0 });
  });

  it("can be ended again when that was interrupted, and leaves nothing behind without audio", () => {
    const { record, lease } = recordings.start("Half done", at(0));
    recordings.add(lease, 0, audio(1), at(1));
    // The file was moved, and the database did not get to know.
    const { attachment_id: id } = db.sqlite.prepare("SELECT attachment_id FROM recordings").get()!;
    db.storeFile({ name: "x", bytes: new Uint8Array() });
    renameSync(live(), join(dir, "uploads", `${id as string}-recording.wav`));
    expect(recordings.stop(lease, at(2))!.attachments).toHaveLength(1);
    expect(recordings.state()).toBeNull();

    const empty = recordings.start("Nothing", at(10));
    expect(recordings.stop(empty.lease, at(11))).toBeNull();
    expect([db.getRecord(empty.record.id), db.getRecord(record.id)?.id, readdirSync(join(dir, "recordings"))]).toEqual([null, record.id, []]);
    const noted = recordings.start("With a note", at(20));
    db.updateRecord(noted.record.id, { body: "Written meanwhile" });
    expect(recordings.stop(noted.lease, at(21))).toMatchObject({ body: "Written meanwhile", attachments: [] });
    // Its file is gone, such as after a restore of a backup from the middle of a recording.
    const gone = recordings.start("Gone", at(30));
    recordings.add(gone.lease, 0, audio(1), at(31));
    rmSync(live());
    expect(recordings.stop(gone.lease, at(32))).toMatchObject({ title: "Gone", attachments: [], properties: { kind: "meeting", missingRecordingMs: 1000 } });
    // Half of it is there, or nothing that is a recording.
    const cut = recordings.start("Cut", at(40));
    recordings.add(cut.lease, 0, audio(2), at(42));
    truncateSync(live(), 44 + 32_000);
    for (const [offset, piece] of [[0, audio(2)], [64_000, audio(1)], [0, new Uint8Array(2)]] as const) expect(() => recordings.add(cut.lease, offset, piece, at(43))).toThrow("missing on the disk");
    expect(statSync(live()).size).toBe(44 + 32_000);
    expect(recordings.stop(cut.lease, at(43))).toMatchObject({ attachments: [{ sizeBytes: 32_044 }], properties: { missingRecordingMs: 1000 } });
    const broken = recordings.start("Broken", at(50));
    recordings.add(broken.lease, 0, audio(1), at(51));
    writeFileSync(live(), "x");
    expect(recordings.end(broken.record.id, at(52))).toMatchObject({ title: "Broken", attachments: [], properties: { missingRecordingMs: 1000 } });
    expect(existsSync(join(dir, "recordings"))).toBe(true);
  });

  it("does not confirm silence that is not on the disk, and puts nothing behind a gap", () => {
    const { lease } = recordings.start("Silence", at(0)), silence = audio(1, 0);
    recordings.add(lease, 0, silence, at(1));
    truncateSync(live(), 44);
    expect(() => recordings.add(lease, 0, silence, at(2))).toThrow("missing on the disk");
    expect(() => recordings.add(lease, 32_000, silence, at(2))).toThrow("missing on the disk");
    expect(statSync(live()).size).toBe(44);
    expect(recordings.stop(lease, at(3))).toMatchObject({ attachments: [], properties: { missingRecordingMs: 1000 } });
  });

  it("is started once, however often its window asks", () => {
    const mine = "a-lease-that-the-window-made";
    const { record } = recordings.start("Asked twice", at(0), mine);
    recordings.add(mine, 0, audio(1), at(1));
    expect(recordings.start("Asked twice", at(2), mine)).toMatchObject({ record: { id: record.id }, lease: mine });
    expect([db.listRecords().length, recordings.state()!.ms]).toEqual([1, 1000]);
    expect(() => recordings.start("x", at(3), "short")).toThrow(TypeError);
  });

  it("waits for another program that ends it, and then changes nothing", () => {
    const { record, lease } = recordings.start("Two programs", at(0));
    recordings.add(lease, 0, audio(1), at(1));
    const other = new OneDb({ workspaceDir: dir });
    try {
      other.sqlite.exec("PRAGMA busy_timeout = 1");
      db.transaction(() => {
        // Nothing of it is looked at or written while the other one works on it.
        const file = readFileSync(live());
        expect(() => new Recordings(other).add(lease, 32_000, audio(1), at(2))).toThrow(/locked|busy/);
        expect(() => new Recordings(other).end(record.id, at(2))).toThrow(/locked|busy/);
        expect(readFileSync(live()).equals(file)).toBe(true);
      });
      new Recordings(other).end(record.id, at(3));
      expect(() => recordings.add(lease, 32_000, audio(1), at(4))).toThrow("Stale recording");
      expect(statSync(join(dir, db.getRecord(record.id)!.attachments[0]!.relativePath)).size).toBe(32_044);
    } finally {
      other.close();
    }
  });

  it("ends at four hours", () => {
    const { lease } = recordings.start("Long", at(0));
    const most = RECORDING_LIMITS.seconds * AUDIO.bytesPerSecond;
    db.sqlite.prepare("UPDATE recordings SET bytes = ?").run(most - 32_000);
    truncateSync(live(), 44 + most - 32_000);
    expect(recordings.add(lease, most - 32_000, audio(1), at(1)).bytes).toBe(most);
    expect(() => recordings.add(lease, most, audio(1), at(2))).toThrow("A recording can be 4 hours long.");
  });
});
