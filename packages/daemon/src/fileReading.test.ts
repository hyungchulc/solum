import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beginIncognito, endIncognito, OneDb, updateSettings, wavHeader, type AttachmentMeta } from "@solum/core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { madePdf, madePicture, madeRtf, madeSound, readingProgram, smallPng } from "./fileHelper.testProgram.js";
import { FileReading } from "./fileReading.js";
import type { NativeSpeechService, Spoken } from "./nativeSpeechOwner.js";

// Only the Mac app has the program that most of it is about.
const it = test.skipIf(process.platform === "win32");
let dir: string, db: OneDb;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-file-reading-")); db = new OneDb({ workspaceDir: join(dir, "workspace") }); });
// Words in a picture are still looked for when the picture can be shown already, and then they are kept.
afterEach(async () => { await Promise.all(opened.splice(0).map((files) => files.close())); db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

const attach = (name: string, bytes: Buffer, mimeType?: string, kind?: AttachmentMeta["kind"]) => ({ meta: db.addAttachment({ name, mimeType, kind, bytes }) });
const opened: FileReading[] = [], open = (files: FileReading) => { opened.push(files); return files; };
const reading = () => open(new FileReading(db, (id) => { const meta = db.getAttachment(id); return meta ? { meta } : undefined; }));
const kept = () => db.sqlite.prepare("SELECT count(*) AS n FROM attachment_texts").get()!.n;
const settled = (files: FileReading, file: { meta: AttachmentMeta }) => vi.waitFor(async () => { const state = await files.state(file); expect(state.reading).toBeUndefined(); return state; }, 5000);

it("begins to read a file when somebody asks how far it is, once, and keeps what it has read with the file", async () => {
  const program = readingProgram(join(dir, "app")), files = reading();
  files.readWith(program.helper);
  const report = attach("Report.pdf", madePdf(["Erste Seite", { looked: "둘째 쪽" }], { waits: "go" }), "application/pdf");
  expect(await files.state(report)).toEqual({ kind: "pdf", reading: true });
  expect(await files.state(report)).toEqual({ kind: "pdf", reading: true });
  // A message that goes meanwhile waits for it, and does not begin again.
  const [asked] = await Promise.all([files.seen([report]), new Promise((next) => setTimeout(next, 50)).then(() => program.go("go"))]);
  expect(asked).toMatchObject([{ kind: "pdf", text: "[Page 1]\nErste Seite\n\n[Page 2]\n둘째 쪽", note: "[It has 2 pages.]", pictures: [2] }]);
  expect(await files.state(report)).toEqual({ kind: "pdf" });
  // After a new start, too.
  const later = reading(); later.readWith(program.helper);
  expect(await later.text(report)).toMatchObject({ text: "[Page 1]\nErste Seite\n\n[Page 2]\n둘째 쪽" });
  expect(program.log()).toHaveLength(1); expect(kept()).toBe(1);
});

it("gives what it has read also when that cannot be kept, and says at the file that it is done", async () => {
  const program = readingProgram(join(dir, "app")), files = reading(), full = vi.spyOn(db, "writing").mockRejectedValue(new Error("database or disk is full")), told = vi.spyOn(console, "error").mockImplementation(() => {});
  files.readWith(program.helper);
  const report = attach("Report.pdf", madePdf(["a"]));
  expect(await files.state(report)).toEqual({ kind: "pdf", reading: true }); expect(await settled(files, report)).toEqual({ kind: "pdf" });
  // Not again and again while a window looks how far it is, but once more for a message.
  await files.state(report); expect(program.log()).toHaveLength(1);
  expect(await files.seen([report])).toMatchObject([{ text: "[Page 1]\na" }]); expect([program.log().length, kept()]).toEqual([2, 0]);
  expect(told.mock.calls[0]).toEqual(["What was read in a file could not be kept: database or disk is full"]);
  full.mockRestore(); told.mockRestore();
  await files.seen([report]); expect(kept()).toBe(1);
});

it("has a picture ready before the words in it, and makes one of each page that is only a picture", async () => {
  const program = readingProgram(join(dir, "app")), files = reading();
  files.readWith(program.helper);
  const photo = attach("boat.heic", madePicture({ shows: "a boat", words: "Hafen 7", waits: "go" }), "image/heic", "image"), scan = attach("scan.pdf", madePdf([{ looked: "Eins" }, { looked: "Zwei" }]));
  const [boat] = await files.seen([photo]);
  expect(await files.state(photo)).toEqual({ kind: "picture", reading: true });
  expect(await boat!.looks([1])).toEqual([{ mimeType: "image/jpeg", dataBase64: Buffer.concat([Buffer.from([255, 216, 255, 224]), Buffer.from("Upright: a boat")]).toString("base64") }]);
  expect(await files.state(photo)).toEqual({ kind: "picture" });
  program.go("go");
  expect(await boat!.words!()).toEqual({ text: "Hafen 7" });
  const [pages] = await files.seen([scan]);
  expect((await pages!.looks([2, 1])).map((page) => Buffer.from(page!.dataBase64, "base64").toString("latin1", 4))).toEqual(["Page 2", "Page 1"]);
});

it("says of a file why it cannot be read, and tries again only what can be different the next time", async () => {
  const program = readingProgram(join(dir, "app")), files = reading();
  files.readWith(program.helper);
  const locked = attach("secret.pdf", madePdf(["a"], { end: "locked" })), film = attach("unknown.bin", Buffer.from([0, 1, 2, 3, 250, 251]));
  await files.seen([locked, film]);
  expect(await files.state(locked)).toEqual({ kind: "pdf", why: "locked" }); expect(await files.state(film)).toEqual({ kind: "other", why: "unknown" });
  await files.seen([locked]); expect(program.log()).toHaveLength(1);
  // The program of the app was being exchanged at that moment.
  const letter = attach("letter.rtf", madeRtf("An old letter")), gone = reading(), swapped = readingProgram(join(dir, "other"));
  swapped.swap(); gone.readWith(swapped.helper);
  expect(await gone.seen([letter])).toMatchObject([{ why: "failed", text: "" }]);
  gone.readWith(program.helper);
  expect(await gone.seen([letter])).toMatchObject([{ text: "An old letter" }]);
});

it("reads text, Office and archives without that program, gives a picture as it is but for its place, and says of the rest that it needs the app", async () => {
  const files = reading(), png = smallPng(), photo = attach("shot.png", png, "image/png", "image");
  expect(await files.state(photo)).toEqual({ kind: "picture", reading: true }); expect(await settled(files, photo)).toEqual({ kind: "picture" });
  const [shot] = await files.seen([photo]), [look] = await shot!.looks([1]), shown = Buffer.from(look!.dataBase64, "base64");
  expect(look!.mimeType).toBe("image/png"); expect(png.includes("37.57")).toBe(true); expect(shown.includes("37.57")).toBe(false); expect(shown.length).toBeLessThan(png.length);
  // A model that cannot see it is told that nobody here can say what is written in it.
  expect(await shot!.words!()).toEqual({ text: "", why: "elsewhere" });
  const report = attach("Report.pdf", madePdf(["a"]), "application/pdf"), notes = attach("노트.md", Buffer.from("# 회의\n금요일 출시"));
  expect(await files.seen([report, notes])).toMatchObject([{ why: "elsewhere" }, { kind: "text", text: "# 회의\n금요일 출시" }]);
  // Neither is kept: the one is there as it is, and the other is for the day when the app reads it.
  expect(kept()).toBe(0);
  const program = readingProgram(join(dir, "app")); files.readWith(program.helper);
  expect(await files.seen([report])).toMatchObject([{ text: "[Page 1]\na" }]);
});

it("writes nothing down while Solum is incognito, and has what it read for as long as the file is held", async () => {
  const program = readingProgram(join(dir, "app")), held = { meta: { id: "held", name: "a.pdf", mimeType: "application/pdf", kind: "file", sizeBytes: 5, relativePath: "", uploadedAt: "" } satisfies AttachmentMeta, bytes: madePdf(["Nur hier"]) };
  const files = open(new FileReading(db, () => held)), before = attach("b.pdf", madePdf(["Von vorher"]));
  files.readWith(program.helper);
  beginIncognito(db, true);
  expect(await files.seen([held])).toMatchObject([{ text: "[Page 1]\nNur hier" }]); expect(await files.seen([held])).toMatchObject([{ text: "[Page 1]\nNur hier" }]);
  expect(program.log()).toHaveLength(1);
  expect(await files.seen([before])).toMatchObject([{ text: "[Page 1]\nVon vorher" }]);
  expect(kept()).toBe(0);
});

it("gives a folder as the list of its files and then each of them, by where it is in there", async () => {
  const program = readingProgram(join(dir, "app")), files = reading();
  files.readWith(program.helper);
  const inside = [["trip/plan.txt", Buffer.from("Zug um 9:40")], ["trip/boat.png", madePicture({ shows: "a boat" })], ["trip/old/letter.rtf", madeRtf("An old letter")]] as const;
  const list = []; for (const [path, bytes] of inside) list.push({ path, id: attach(path.split("/").at(-1)!, bytes).meta.id });
  const folder = attach("trip", Buffer.from(JSON.stringify([...list, { path: "trip/gone.txt", id: "gone" }])), "application/json", "folder");
  expect((await files.state(folder)).kind).toBe("folder");
  const seen = await files.seen([folder]);
  expect(seen.map(({ meta, folder, text }) => [folder, meta.name, text])).toEqual([[undefined, "trip", expect.stringMatching(/^\[4 files are in it\.\]\n- trip\/plan\.txt \(\d+ bytes\)\n- trip\/boat\.png .*\n- trip\/old\/letter\.rtf .*\n- trip\/gone\.txt$/)],
    ["trip", "trip/plan.txt", "Zug um 9:40"], ["trip", "trip/boat.png", ""], ["trip", "trip/old/letter.rtf", "An old letter"]]);
  expect(seen[2]!.pictures).toEqual([1]);
  await settled(files, folder); expect(await files.state(folder)).toEqual({ kind: "folder" });
});

it("says which of the files of a message is still read, until none is", async () => {
  const program = readingProgram(join(dir, "app")), files = reading(), said: (string | undefined)[] = [];
  files.readWith(program.helper);
  const report = attach("Report.pdf", madePdf(["a"], { waits: "report" })), letter = attach("letter.rtf", madeRtf("Dear all")), notes = attach("notes.txt", Buffer.from("x"));
  const asked = files.seen([notes, report, letter], undefined, (file) => said.push(file?.name));
  await vi.waitFor(() => expect(program.log()).toHaveLength(1), 5000); expect(said.at(-1)).toBe("Report.pdf");
  program.go("report"); await asked; expect(said.at(-1)).toBeUndefined(); expect(said).toContain("letter.rtf");
  // What is known already needs no such line.
  said.length = 0; await files.seen([report, letter], undefined, (file) => said.push(file?.name)); expect(said).toEqual([]);
});

it("lets the one who asked go, and reads on for the next one", async () => {
  const program = readingProgram(join(dir, "app")), files = reading(), stop = new AbortController();
  files.readWith(program.helper);
  const report = attach("Report.pdf", madePdf(["a"], { waits: "go" })), asked = files.seen([report], stop.signal);
  asked.catch(() => undefined);
  await vi.waitFor(() => expect(program.log()).toHaveLength(1), 5000);
  stop.abort(new Error("Stopped by the user."));
  await expect(asked).rejects.toThrow("Stopped by the user.");
  program.go("go");
  expect(await files.seen([report])).toMatchObject([{ text: "[Page 1]\na" }]); expect(program.log()).toHaveLength(1);
});

/** Who writes down what is said, with what it hears piece by piece. */
function ears(...answers: (string | Spoken)[]) {
  const speech = {
    writes: true, languages: vi.fn(async (_: string): Promise<string[] | string> => ["ko-KR"]),
    hear: vi.fn(async (_sound: Buffer, _language: string, _signal: AbortSignal): Promise<Spoken> => { const one = answers.shift() ?? "Mm."; return typeof one === "string" ? { lines: [one], gaps: 0, heard: { language: "ko-KR", confidence: 0.9 } } : one; }),
  };
  return speech;
}
const hearing = (speech: ReturnType<typeof ears> | undefined) => { const files = open(new FileReading(db, (id) => { const meta = db.getAttachment(id); return meta ? { meta } : undefined; }, () => speech as unknown as NativeSpeechService | undefined)); files.waits = { waitMs: 1000, lookMs: 5 }; return files; };

it("writes down what is said in a sound as soon as somebody asks how far it is, and keeps that with the file", async () => {
  const program = readingProgram(join(dir, "app")), speech = ears("첫 번째.", { reason: "busy" }, { reason: "timedOut" }, "세 번째."), files = hearing(speech);
  files.readWith(program.helper);
  const memo = attach("memo.m4a", madeSound(130), "audio/mp4");
  expect(await files.state(memo)).toEqual({ kind: "sound", reading: true });
  const [heard] = await files.seen([memo]);
  expect(heard).toMatchObject({ kind: "sound", note: "[It is 02:10 long. What is said in it was written down by Solum, which can have misheard a word.]", pictures: [], text: "[00:00] 첫 번째.\n[01:00] (This part could not be transcribed.)\n[02:00] 세 번째." });
  expect(await files.state(memo)).toEqual({ kind: "sound" }); expect(await files.text(memo)).toMatchObject({ seconds: 130, language: "ko-KR" });
  expect([kept(), program.log().length, speech.languages.mock.calls]).toEqual([1, 1, [["auto"]]]);
  // Without times where it is short. And one who has chosen a language gets that one.
  updateSettings(db, { general: { voiceLanguage: "de-DE" } });
  expect(await files.seen([attach("kurz.m4a", madeSound(8), "audio/mp4")])).toMatchObject([{ text: "Mm." }]); expect(speech.hear.mock.calls.at(-1)![1]).toBe("de-DE");
});

it("says how much of a long sound is written down, and stops when nobody wants it any more", async () => {
  const program = readingProgram(join(dir, "app")), speech = ears(), files = hearing(speech), lecture = attach("lecture.mp3", madeSound(1200), "audio/mpeg");
  files.readWith(program.helper);
  let signal: AbortSignal | undefined;
  speech.hear.mockImplementationOnce(async () => ({ lines: ["One."], gaps: 0 })).mockImplementationOnce(async (_sound, _language, mine) => { signal = mine; await new Promise((resolve) => mine.addEventListener("abort", resolve)); return { reason: "cancelled" }; });
  await files.state(lecture); await vi.waitFor(async () => expect(await files.state(lecture)).toEqual({ kind: "sound", reading: true, doneMs: 60_000, totalMs: 1_200_000 }), 5000);
  files.stop(lecture);
  await vi.waitFor(() => expect(signal!.aborted).toBe(true)); await new Promise((next) => setTimeout(next, 50));
  expect([kept(), speech.hear.mock.calls.length]).toEqual([0, 2]);
});

it("gives a film as what is said in it and a few of its moments, also when it has no sound", async () => {
  const program = readingProgram(join(dir, "app")), files = hearing(ears("Welcome.")), clip = attach("clip.mp4", madeSound(30, { film: true }), "video/mp4"), still = attach("still.mov", madeSound(6, { film: true, silent: true }), "video/quicktime");
  files.readWith(program.helper);
  const [film, quiet] = await files.seen([clip, still]);
  expect(film).toMatchObject({ kind: "film", text: "Welcome.", pictures: [2.5, 7.5, 12.5, 17.5, 22.5, 27.5] }); expect(quiet).toMatchObject({ kind: "film", text: "", why: "empty", pictures: [1, 3, 5] });
  expect((await film!.looks([7.5])).map((look) => Buffer.from(look!.dataBase64, "base64").toString("latin1", 4))).toEqual(["At 7.5"]);
});

it("says why nobody could write a sound down, and does it once that has changed or in the language that somebody says", async () => {
  const program = readingProgram(join(dir, "app")), speech = ears("안녕하세요", "Hello"), files = hearing(speech), memo = attach("memo.m4a", madeSound(8), "audio/mp4");
  files.readWith(program.helper);
  speech.languages.mockResolvedValueOnce("authorizationNotDetermined");
  expect(await files.seen([memo])).toMatchObject([{ why: "unheard", text: "" }]); expect(await files.state(memo)).toEqual({ kind: "sound", why: "unheard", speech: "authorizationNotDetermined" }); expect(kept()).toBe(0);
  expect(await files.again(memo)).toEqual({ kind: "sound", reading: true }); expect(await files.seen([memo])).toMatchObject([{ text: "안녕하세요" }]);
  await files.again(memo, "en-US"); expect(await files.seen([memo])).toMatchObject([{ text: "Hello" }]); expect(speech.hear.mock.calls.map(([, language]) => language)).toEqual(["auto", "en-US"]);
  const nobody = hearing(undefined); nobody.readWith(program.helper);
  expect(await nobody.seen([attach("b.m4a", madeSound(8), "audio/mp4")])).toMatchObject([{ why: "unheard" }]);
});

it("writes down no sound while Solum is incognito, because that needs a file, and does it after that", async () => {
  const program = readingProgram(join(dir, "app")), files = hearing(ears("Hello")), memo = attach("memo.m4a", madeSound(8), "audio/mp4");
  files.readWith(program.helper); beginIncognito(db, true);
  expect(await files.seen([memo])).toMatchObject([{ why: "incognito" }]); expect(await files.state(memo)).toEqual({ kind: "sound", why: "incognito" }); expect(program.log()).toEqual([]);
  endIncognito(db); expect(await files.state(memo)).toEqual({ kind: "sound", reading: true }); expect(await files.seen([memo])).toMatchObject([{ text: "Hello" }]);
});

it("hears a WAV without the program of the Mac app, and says of every other sound that it needs that", async () => {
  const files = hearing(ears("Hello")), bytes = Buffer.alloc(32_000 * 3, 1);
  expect(await files.seen([attach("a.wav", Buffer.concat([wavHeader(bytes.length), bytes]), "audio/wav"), attach("b.m4a", madeSound(8), "audio/mp4")])).toMatchObject([{ kind: "sound", text: "Hello" }, { kind: "sound", why: "elsewhere" }]);
});

it("writes down only the first sounds of a large folder", async () => {
  const program = readingProgram(join(dir, "app")), speech = ears(), files = hearing(speech);
  files.readWith(program.helper);
  const list = Array.from({ length: 12 }, (_, at) => ({ path: `talks/${at}.m4a`, id: attach(`${at}.m4a`, madeSound(5), "audio/mp4").meta.id })), folder = attach("talks", Buffer.from(JSON.stringify(list)), "application/json", "folder");
  const seen = await files.seen([folder]); expect(seen).toHaveLength(11); expect(seen[0]!.text).toContain("talks/11.m4a"); expect(speech.hear).toHaveBeenCalledTimes(10);
});
