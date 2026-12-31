import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUDIO, beginIncognito, chooseSpeechProgram, MeetingCompletion, OneDb, Recordings, SPEECH_MODELS, SPEECH_MODELS_AT, SPEECH_PROGRAM_KEY, speechProgramChoice, transcriptOf, updateSettings, type SpeechModel } from "@solum/core";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { LocalSpeech, SPEECH_MODELS_FOLDER, type LocalSpeechTools } from "./localSpeech.js";
import { DaemonSpeechOwner, NativeSpeechService } from "./nativeSpeechOwner.js";
import { fakeWhisper, type WhisperCall } from "./whisper.testProgram.js";
import { signal, stoppable, surroundings } from "../../../scripts/testing/stoppable.mjs";

const content = Buffer.alloc(300_000, "made-up model "), sha256 = createHash("sha256").update(content).digest("hex");
const MODEL: SpeechModel = { id: "tiny", file: "ggml-tiny.bin", name: "Made up", bytes: content.length, sha256 };
let dir: string, db: OneDb, speech: LocalSpeech, service: NativeSpeechService, whisper: ReturnType<typeof fakeWhisper>;
beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "solum-local-speech-test-")));
  db = new OneDb({ workspaceDir: join(dir, "작업 공간") }); updateSettings(db, { privacy: { meetingAutoSummary: "solum-local" }, general: { language: "ko" } });
  whisper = fakeWhisper(join(dir, "프로그램 with space"));
});
afterEach(async () => { await service?.close(); await speech?.close(); db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

const folder = () => join(db.workspaceDir, SPEECH_MODELS_FOLDER);
const put = (bytes = content, name = MODEL.file) => { mkdirSync(folder(), { recursive: true }); writeFileSync(join(folder(), name), bytes); };
/** The temporary folder counts as that of the user, because on Windows a program is used only in there. */
const WHERE = () => ({ platform: process.platform, home: dir, env: process.env });
const make = (tools: Partial<LocalSpeechTools> = {}) => speech = new LocalSpeech(db, { places: [whisper.program], where: WHERE(), models: [MODEL], fetch: () => { throw new Error("No network."); }, ...tools });
/** As the button of the window: a yes to what it shows. */
const yes = async () => { const { program, path, digest } = await speech.setup(); if (program !== "used") await speech.use(path!, digest!); };
/** With the program and the model there, and a yes to the program. */
async function ready(tools: Partial<LocalSpeechTools> = {}) {
  put(); make(tools); await yes();
  service = new NativeSpeechService(db, new DaemonSpeechOwner(db, speech, () => true));
}
/** A tone, so that it is not silent. It has a pause in each half minute, and `quiet` seconds of nothing at the end. */
function recorded(seconds: number, { language = "ko-KR", quiet = 0 } = {}) {
  const recordings = new Recordings(db), { record, lease } = recordings.start("견본 회의"), sound = Buffer.alloc((seconds + quiet) * AUDIO.bytesPerSecond);
  for (let at = 0; at < seconds * AUDIO.bytesPerSecond; at += 2) if (at / AUDIO.bytesPerSecond % 30 < 29) sound.writeInt16LE(at % 64 < 32 ? 4000 : -4000, at);
  for (let at = 0; at < sound.length; at += 1024 * 1024) recordings.add(lease, at, sound.subarray(at, at + 1024 * 1024));
  return recordings.stop(lease, undefined, true, language)!;
}
const calls = () => readFileSync(whisper.calls, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as WhisperCall);
const say = (what: string) => writeFileSync(whisper.control, what);
const copies = () => readdirSync(db.workspaceDir).filter((name) => name.startsWith(".solum-speech-"));
const linesIn = (id: string) => transcriptOf(db.getRecord(id)!.body);
const gone = (pid: number) => { try { process.kill(pid, 0); return false; } catch { return true; } };
const run = async (id: string) => { service.offer(id); return service.running(); };

describe("a recording with whisper.cpp", () => {
  it("becomes a transcript with times and a summary, from a private copy that goes again", async () => {
    await ready();
    const record = recorded(12), before = readFileSync(join(db.workspaceDir, record.attachments[0]!.relativePath));
    expect(await run(record.id)).toMatchObject({ state: "done" });
    expect(linesIn(record.id)).toEqual([{ ms: 0, speaker: "Speech", text: "우리는 이 견본을 내기로 했어요." }, { ms: 5000, speaker: "Speech", text: "네." }, { ms: 9000, speaker: "Speech", text: "We decided to ship it." }]);
    const [call] = calls();
    expect(calls()).toHaveLength(1);
    expect(call!.args).toEqual(["-m", join("..", SPEECH_MODELS_FOLDER, MODEL.file), "-f", "recording.wav", "-l", "auto", "-oj", "-of", "words", "-np", "-sns"]);
    expect(dirname(call!.cwd)).toBe(realpathSync(db.workspaceDir)); expect(basename(call!.cwd)).toMatch(/^\.solum-speech-/);
    expect(call!.env.filter((name) => /proxy|key|token|solum|^HOME$/i.test(name))).toEqual([]);
    expect([copies(), existsSync(call!.cwd), service.progress(record.id)]).toEqual([[], false, undefined]);
    expect(readFileSync(join(db.workspaceDir, record.attachments[0]!.relativePath)).equals(before)).toBe(true);
  });
  it("is told a language only when somebody has chosen one", async () => {
    await ready();
    const languages = async (language: string, retry?: string) => {
      const record = recorded(4, { language });
      say("refuse"); if (retry) { await run(record.id); service.retry(record.id, retry); await service.running(); } else await run(record.id);
      return calls().at(-1)!.args[5];
    };
    // The app gives every recording its own language as long as nobody has chosen one for the captions.
    expect(await languages("ko-KR")).toBe("auto");
    expect(await languages("ko-KR", "ko-KR")).toBe("auto");
    expect(await languages("ko-KR", "ja-JP")).toBe("ja");
    updateSettings(db, { appearance: { captionSpoken: "de-DE" } });
    expect(await languages("de-DE")).toBe("de");
  });
  it("is read in pieces, with times in the whole recording, and nothing is started for silence", async () => {
    await ready();
    const record = recorded(75, { quiet: 60 });
    expect(await run(record.id)).toMatchObject({ state: "done" });
    const lines = linesIn(record.id), times = lines.map(({ ms }) => ms!);
    expect(times).toEqual([...times].sort((a, b) => a - b)); expect(new Set(times).size).toBe(times.length);
    expect(times.at(-1)).toBeGreaterThan(60_000); expect(times.at(-1)).toBeLessThan(80_000);
    // A piece is a minute at most, however long the recording is.
    for (const { args, bytes } of calls()) { expect(args[3]).toBe("piece.wav"); expect(bytes).toBeLessThanOrEqual(44 + 60 * AUDIO.bytesPerSecond); }
    expect(calls().length).toBeLessThan(5); expect(copies()).toEqual([]);
  });
  it("keeps line breaks and half a letter out, and has nothing when there is only music", async () => {
    await ready(); say("cut");
    const cut = recorded(10); await run(cut.id); expect(linesIn(cut.id).map(({ text }) => text)).toEqual(["우리는 이걸 내기로 했어요.", "다음 회의는 금요"]);
    say("music"); const music = recorded(5); expect(await run(music.id)).toMatchObject({ state: "failed", reason: "emptyTranscript" });
    const silent = recorded(0, { quiet: 5 }), before = calls().length;
    expect(await run(silent.id)).toMatchObject({ state: "failed", reason: "emptyTranscript" }); expect(calls()).toHaveLength(before);
  });
  it.each(["refuse", "crash", "nothing", "garbage", "no-memory"])("fails in the open when the program does this: %s", async (how) => {
    await ready(); say(how);
    const record = recorded(5);
    expect(await run(record.id)).toMatchObject({ state: "failed", reason: "recognitionFailed" });
    expect([calls().length, copies(), linesIn(record.id)]).toEqual([2, [], []]);
    say("speak"); expect(service.canRetry(record.id)).toBe(true); service.retry(record.id, "ko-KR"); expect(await service.running()).toMatchObject({ state: "done" });
  });
  it.skipIf(process.platform === "win32")("tries once more without the graphics card", async () => {
    await ready(); say("crash-gpu");
    const record = recorded(5); expect(await run(record.id)).toMatchObject({ state: "done" });
    expect(calls().map(({ args }) => args.includes("-ng"))).toEqual([false, true]);
  });
  it("is stopped by the user, with the program and all that was written", async () => {
    await ready(); say("hold-second");
    const record = recorded(75); service.offer(record.id);
    const work = service.running();
    await vi.waitFor(() => expect(calls()).toHaveLength(2), 10_000);
    const [private_] = copies(); expect(readdirSync(join(db.workspaceDir, private_!)).sort()).toEqual(["piece.wav", "recording.wav", "words.json"]);
    if (process.platform !== "win32") for (const name of ["recording.wav", "words.json"]) expect(statSync(join(db.workspaceDir, private_!, name)).mode & 0o077).toBe(0);
    expect(service.cancel(record.id)).toMatchObject({ state: "cancelled" });
    expect(await work).toMatchObject({ state: "cancelled" }); expect(gone(calls()[1]!.pid)).toBe(true);
    expect([copies(), linesIn(record.id)]).toEqual([[], []]);
  });
  it.each([["incognito", () => beginIncognito(db, false)], ["another model file", () => put(Buffer.alloc(content.length, "x"))], ["no solumd any more", () => service.close()]] as const)("ends at once with %s", async (_, change) => {
    await ready(); say("hold");
    const record = recorded(5); service.offer(record.id); const work = service.running();
    await vi.waitFor(() => expect(calls()).toHaveLength(1), 10_000);
    await change(); await work;
    expect(gone(calls()[0]!.pid)).toBe(true); expect([copies(), linesIn(record.id)]).toEqual([[], []]);
  });
  it("gives up on a piece that takes too long", async () => {
    await ready({ pieceMs: 1000 }); say("hold");
    const record = recorded(5); expect(await run(record.id)).toMatchObject({ state: "failed", reason: "timedOut" });
    expect(calls().every(({ pid }) => gone(pid))).toBe(true); expect(copies()).toEqual([]);
  });
  it("holds its claim while one piece takes longer than that", async () => {
    await ready(); say("slow");
    const renew = vi.spyOn(MeetingCompletion.prototype, "renew"), now = Date.now, start = now();
    // Each look at the clock is a minute later for whoever measures how long ago the last one was.
    let more = 0; const clock = vi.spyOn(Date, "now").mockImplementation(() => now() + (more += calls().length ? 60_000 : 0));
    const record = recorded(5); service.offer(record.id); await vi.waitFor(() => expect(renew.mock.calls.length).toBeGreaterThan(3), 10_000);
    clock.mockRestore(); renew.mockRestore(); expect(now() - start).toBeLessThan(10_000); await service.running();
  });
  it.skipIf(process.platform === "win32")("finds one that was unpacked into the folder that the window names", async () => {
    const home = join(dir, "집"); put(); fakeWhisper(join(home, ".local", "share", "whisper.cpp", "whisper.cpp-1.9.5", "build", "bin"));
    speech = new LocalSpeech(db, { models: [MODEL], where: { platform: "linux", home, env: {} } });
    expect(await speech.setup()).toMatchObject({ ready: false, program: "found", folder: join(home, ".local", "share", "whisper.cpp") });
  });
  it("does no spoken messages, which need an answer at once", async () => {
    await ready(); expect(service.available).toBe(true); expect(service.hears).toBe(false);
    expect(await service.hear(Buffer.alloc(100), "ko-KR", new AbortController().signal)).toEqual({ reason: "helperUnavailable" });
  });
});

describe("the program", () => {
  /** Whatever the user does with a recording while there is no yes. */
  const record = async () => { service = new NativeSpeechService(db, new DaemonSpeechOwner(db, speech, () => true)); const { id } = recorded(5); await run(id); expect(linesIn(id)).toEqual([]); return id; };
  it("is not started before a yes, whatever is looked at or recorded", async () => {
    put(); make(); await speech.look();
    const state = await speech.setup(); await speech.setup(); await speech.state();
    expect(state).toMatchObject({ ready: false, program: "found", path: realpathSync.native(whisper.program), digest: createHash("sha256").update(readFileSync(whisper.program)).digest("hex") });
    expect([speech.current(), state.changed]).toEqual([false, undefined]);
    await record();
    expect([whisper.starts(), calls()]).toEqual([[], []]);
  });
  it("is started only after a yes to that path and that file", async () => {
    put(); make(); const { path, digest } = await speech.setup() as { path: string; digest: string };
    for (const [at, sum] of [[path + "x", digest], [path, "0".repeat(64)], ["", ""]] as const) await expect(speech.use(at, sum)).rejects.toThrow("changed since you saw it");
    await expect(speech.use(path, digest, () => { throw new Error("denied"); })).rejects.toThrow("denied");
    expect([whisper.starts(), speechProgramChoice(db)]).toEqual([[], undefined]);
    await speech.use(path, digest);
    expect(whisper.starts()).toEqual(["-h"]); expect(await speech.setup()).toMatchObject({ ready: true, program: "used", path });
    // The next start of solumd does not even ask for its help again.
    await speech.close(); make(); await speech.look(); expect(speech.current()).toBe(true); expect(whisper.starts()).toEqual(["-h"]);
    // Nobody else starts because of one that comes earlier on the PATH later.
    const other = fakeWhisper(join(dir, "earlier")); await speech.close(); make({ places: [other.program, whisper.program] });
    expect(await speech.setup()).toMatchObject({ program: "used", path }); expect(other.starts()).toEqual([]);
  });
  it("needs a new yes when it is another file, also at the same place and with the same size", async () => {
    await ready(); const { digest } = speechProgramChoice(db)!, path = speech.path;
    writeFileSync(path, readFileSync(path).map((byte, at, all) => at === all.length - 2 ? 32 : byte));
    expect(speech.current()).toBe(false); await record();
    const state = await speech.setup();
    expect(state).toMatchObject({ ready: false, program: "found", path, changed: true }); expect(state.digest).not.toBe(digest);
    expect(whisper.starts()).toEqual(["-h"]);
    await expect(speech.use(path, digest)).rejects.toThrow("changed since you saw it"); expect(whisper.starts()).toEqual(["-h"]);
    await yes(); expect(speech.current()).toBe(true);
  });
  it("is another one too when it is a copy at another place", async () => {
    await ready(); const copy = fakeWhisper(join(dir, "copy")); cpSync(whisper.program, copy.program); rmSync(whisper.program);
    expect(speech.current()).toBe(false); expect(await speech.setup()).toMatchObject({ ready: false, program: "missing" });
    await speech.close(); make({ places: [copy.program] }); expect(await speech.setup()).toMatchObject({ ready: false, program: "found", changed: true });
  });
  it.skipIf(process.platform === "win32")("is neither offered nor started any more where others can change it", async () => {
    await ready(); const folder = dirname(whisper.program); chmodSync(folder, 0o777);
    expect(speech.current()).toBe(false); expect(await speech.setup()).toMatchObject({ ready: false, program: "refused", path: whisper.program, open: folder });
    await expect(speech.use(whisper.program, speechProgramChoice(db)!.digest)).rejects.toThrow("changed since you saw it");
    await record(); expect(whisper.starts()).toEqual(["-h"]);
    // It is the same file, and nobody could change it in the meantime for all that Solum knows, so the yes counts again.
    chmodSync(folder, 0o755); expect(await speech.setup()).toMatchObject({ ready: true });
  });
  it("is not kept when it turns out to be something else", async () => {
    put(); whisper = fakeWhisper(join(dir, "too old"), "whisper-cli", "usage: whisper-cli [options]\n"); make(); await yes();
    expect(await speech.setup()).toMatchObject({ ready: false, program: "unusable", path: realpathSync.native(whisper.program) });
    expect([whisper.starts(), speechProgramChoice(db)]).toEqual([["-h"], undefined]);
  });
  it("ends at once when the yes is taken back, and stays away", async () => {
    await ready(); say("hold"); const { id } = recorded(5); service.offer(id); const work = service.running();
    await vi.waitFor(() => expect(calls()).toHaveLength(1), 10_000);
    // As the list of permissions does it.
    chooseSpeechProgram(db); await work;
    expect(gone(calls()[0]!.pid)).toBe(true); expect([speech.current(), copies(), linesIn(id)]).toEqual([false, [], []]);
    const started = whisper.starts().length; expect(await speech.setup()).toMatchObject({ ready: false, program: "found" }); await record(); expect(whisper.starts()).toHaveLength(started);
    await yes(); expect(speech.current()).toBe(true); await speech.forget(); expect(speech.current()).toBe(false);
  });
  it("has no yes from another workspace, another disk or a broken note", async () => {
    await ready(); const note = db.getSetting<object>(SPEECH_PROGRAM_KEY)!;
    for (const other of [{ ...note, workspace: "other" }, { ...note, folder: "1" }, { ...note, digest: 1 }, {}, "yes", null]) { db.setSetting(SPEECH_PROGRAM_KEY, other); expect(speech.current()).toBe(false); }
    db.setSetting(SPEECH_PROGRAM_KEY, note); expect(speech.current()).toBe(true);
  });
});

describe("the model", () => {
  /** The program is there and may be used. That is another question. */
  beforeEach(() => { const path = realpathSync.native(whisper.program); chooseSpeechProgram(db, { path, digest: createHash("sha256").update(readFileSync(path)).digest("hex"), quiet: true, noGpu: true }); });
  const url = SPEECH_MODELS_AT + MODEL.file;
  type Step = { status?: number; body?: Buffer; to?: string; cut?: number; hold?: boolean };
  /** A made-up Hugging Face. It sends on once, as the real one does, and knows ranges. */
  const site = (steps: Record<string, Step> = {}) => vi.fn(async (address: string | URL | Request, how: RequestInit = {}) => {
    const at = String(address), step = steps[at] ?? (at === url ? { to: "https://cas-bridge.xethub.hf.co/file?key=secret" } : { body: content }), range = /bytes=(\d+)-/.exec(String((how.headers as Record<string, string>).Range ?? ""));
    if (step.to) return new Response(null, { status: 302, headers: { location: step.to } });
    if (step.status && step.status >= 400) return new Response("no", { status: step.status });
    const body = step.body ?? content, from = range ? Number(range[1]) : 0, until = step.cut ?? body.length;
    const stream = new ReadableStream<Uint8Array>({
      start(sink) {
        for (let i = from; i < until; i += 50_000) sink.enqueue(body.subarray(i, Math.min(until, i + 50_000)));
        if (step.hold) how.signal?.addEventListener("abort", () => sink.error(how.signal!.reason)); else sink.close();
      },
    });
    return new Response(stream, { status: range ? 206 : 200, headers: range ? { "content-range": `bytes ${from}-${body.length - 1}/${body.length}` } : {} });
  });
  const over = async () => { await vi.waitFor(async () => expect((await speech.state()).download?.state).not.toBe("running"), 10_000); return speech.state(); };
  const get = async (fetched: ReturnType<typeof site>, tools: Partial<LocalSpeechTools> = {}) => { make({ fetch: fetched as unknown as typeof fetch, ...tools }); await speech.start("tiny", MODEL.bytes); return over(); };

  it("has the names, sizes and checksums of the makers, and none without one", () => {
    expect(SPEECH_MODELS.map(({ file, bytes }) => [file, Math.round(bytes / 1024 / 1024)])).toEqual([["ggml-large-v3-turbo-q5_0.bin", 547], ["ggml-small-q5_1.bin", 181]]);
    for (const model of SPEECH_MODELS) expect(model.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(SPEECH_MODELS_AT.startsWith("https://huggingface.co/ggerganov/whisper.cpp/")).toBe(true);
  });
  it("comes only after a yes to its exact size, from one address, and is used from then on", async () => {
    const fetched = site(); make({ fetch: fetched as unknown as typeof fetch });
    expect(await speech.setup()).toMatchObject({ ready: false, program: "used", models: [{ id: "tiny", bytes: MODEL.bytes, there: false, partBytes: 0 }] });
    for (const [id, bytes] of [["tiny", MODEL.bytes - 1], ["tiny", -1], ["other", MODEL.bytes]] as const) await expect(speech.start(id, bytes)).rejects.toThrow("Stale request");
    await expect(speech.start("tiny", MODEL.bytes, () => { throw new Error("denied"); })).rejects.toThrow("denied");
    expect(fetched).not.toHaveBeenCalled(); expect(speech.current()).toBe(false);
    await speech.start("tiny", MODEL.bytes);
    await expect(speech.start("tiny", MODEL.bytes)).rejects.toThrow("being downloaded already");
    expect(await over()).toMatchObject({ ready: true, models: [{ there: true, partBytes: 0 }] });
    expect((await speech.state()).download).toBeUndefined();
    expect(fetched.mock.calls.map(([address]) => new URL(String(address)).origin)).toEqual(["https://huggingface.co", "https://cas-bridge.xethub.hf.co"]);
    for (const [, how] of fetched.mock.calls) { expect(how!.redirect).toBe("manual"); expect(Object.keys(how!.headers!)).toEqual(["Accept-Encoding"]); }
    expect(readdirSync(folder())).toEqual([MODEL.file]);
  });
  it("goes on where it stopped, also after a restart", async () => {
    const held = site({ [url]: { cut: 100_000, hold: true } }); make({ fetch: held as unknown as typeof fetch });
    await speech.start("tiny", MODEL.bytes);
    await vi.waitFor(async () => expect((await speech.state()).download?.doneBytes).toBe(100_000), 10_000);
    await expect(speech.remove("tiny")).rejects.toThrow("Stale request");
    await speech.stop();
    expect(await speech.state()).toMatchObject({ ready: false, download: { state: "stopped" }, models: [{ partBytes: 100_000 }] });
    await speech.close();
    const next = site(), state = await get(next);
    expect(state).toMatchObject({ ready: false, models: [{ there: true }] });
    expect(next.mock.calls.map(([, how]) => (how!.headers as Record<string, string>).Range)).toEqual(["bytes=100000-", "bytes=100000-"]);
    await speech.look(); expect(speech.current()).toBe(true);
  });
  it("begins again when the server knows no ranges", async () => {
    mkdirSync(folder()); writeFileSync(join(folder(), `${MODEL.file}.part`), Buffer.alloc(1000, "old"));
    const plain = vi.fn(async () => new Response(new Uint8Array(content), { status: 200 }));
    expect(await get(plain as never)).toMatchObject({ models: [{ there: true }] });
  });
  it.each<[string, Record<string, Step>, RegExp, number]>([
    ["another file of the same size", { [url]: { body: Buffer.alloc(content.length, "x") } }, /not the model/, 0],
    ["a longer file", { [url]: { body: Buffer.concat([content, content]) } }, /not the model/, 0],
    ["an end in the middle", { [url]: { cut: 100_000 } }, /could not be reached/, 100_000],
    ["an error of the server", { [url]: { status: 503 } }, /could not be reached/, 0],
    ["no such file", { [url]: { status: 404 } }, /not the model/, 0],
    ["a way to somebody else", { [url]: { to: "https://example.com/model" } }, /not the model/, 0],
    ["a way to a name that only looks like it", { [url]: { to: "https://evilhf.co/model" } }, /not the model/, 0],
    ["a way without encryption", { [url]: { to: "http://huggingface.co/model" } }, /not the model/, 0],
    ["a way in a circle", { [url]: { to: url } }, /not the model/, 0],
  ])("is not used after %s", async (_, steps, why, left) => {
    const state = await get(site(steps));
    expect(state).toMatchObject({ ready: false, download: { state: "failed", error: expect.stringMatching(why) }, models: [{ there: false, partBytes: left }] });
    expect(JSON.stringify(state)).not.toContain("secret"); expect(existsSync(join(folder(), MODEL.file))).toBe(false);
  });
  it("says so when there is no connection, and when nothing more comes", async () => {
    expect((await get(vi.fn(async () => { throw new TypeError("fetch failed"); }) as never)).download?.errorText).toEqual({ key: "{maker} could not be reached. Check the connection and try again.", params: { maker: "Hugging Face" } });
    await speech.close();
    expect((await get(site({ [url]: { cut: 50_000, hold: true } }), { stalledMs: 200 })).download).toMatchObject({ state: "failed", doneBytes: 50_000 });
  });
  it("needs its room first, and nothing begins in incognito", async () => {
    const fetched = site(); make({ fetch: fetched as unknown as typeof fetch, room: async () => ({ free: 1000, total: 1e12 }) });
    await expect(speech.start("tiny", MODEL.bytes)).rejects.toThrow("are free");
    await speech.close(); make({ fetch: fetched as unknown as typeof fetch }); beginIncognito(db, false);
    await expect(speech.start("tiny", MODEL.bytes)).rejects.toThrow("incognito");
    expect(fetched).not.toHaveBeenCalled();
  });
  it("stops when Solum goes incognito meanwhile", async () => {
    make({ fetch: site({ [url]: { cut: 50_000, hold: true } }) as unknown as typeof fetch });
    let send = () => {}; const slow = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({ start(sink) { sink.enqueue(content.subarray(0, 1000)); send = () => sink.enqueue(content.subarray(1000, 2000)); } }), { status: 200 }));
    await speech.close(); make({ fetch: slow as never }); await speech.start("tiny", MODEL.bytes);
    await vi.waitFor(async () => expect((await speech.state()).download?.doneBytes).toBe(1000), 10_000);
    beginIncognito(db, false); send();
    expect((await over()).download).toMatchObject({ state: "stopped", doneBytes: 1000 });
  });
  it("counts when somebody has put it there by hand, and not when it is only called so or without a checksum", async () => {
    put(); make(); expect(await speech.setup()).toMatchObject({ ready: true });
    put(Buffer.alloc(content.length, "x")); expect(speech.current()).toBe(false); expect(await speech.setup()).toMatchObject({ ready: false, models: [{ there: false }] });
    put(); await speech.close(); make({ models: [{ ...MODEL, sha256: "" }] }); expect(await speech.setup()).toMatchObject({ ready: false, models: [] });
    await expect(speech.start("tiny", MODEL.bytes)).rejects.toThrow("Stale request");
  });
  it.skipIf(process.platform === "win32")("is not looked for behind a link", async () => {
    const elsewhere = join(dir, "elsewhere"); mkdirSync(elsewhere); writeFileSync(join(elsewhere, MODEL.file), content); symlinkSync(elsewhere, folder());
    make(); expect(await speech.setup()).toMatchObject({ ready: false }); await expect(speech.start("tiny", MODEL.bytes)).rejects.toThrow();
    expect(readFileSync(join(elsewhere, MODEL.file)).equals(content)).toBe(true);
  });
  it("can be deleted again", async () => { await ready(); expect(speech.current()).toBe(true); await speech.remove("tiny"); expect([speech.current(), readdirSync(folder())]).toEqual([false, []]); await speech.remove("tiny"); });
});

describe("the routes", () => {
  it("answer only the app for the workspace that is open, also in a solumd that runs from its source", async () => {
    const context: SolumContext = await createSolumContext({ workspaceDir: join(dir, "served"), port: 0 }), server = createSolumServer(context);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const api = (path: string, method = "GET", body?: object, headers: Record<string, string> = { "X-Solum-Request": "1", "X-Solum-Workspace": context.workspaceKey }) =>
      fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/${path}`, { method, headers: { "Content-Type": "application/json", ...headers }, ...(body && { body: JSON.stringify(body) }) });
    try {
      expect(await (await api("speech/setup")).json()).toEqual({ setup: null });
      expect((await api("speech/models", "POST", { model: "tiny", bytes: 1 })).status).toBe(403);
      const fetched = vi.fn(async () => new Response(new Uint8Array(content)));
      context.localSpeech = new LocalSpeech(context.db, { places: [whisper.program], where: WHERE(), models: [MODEL], fetch: fetched as never });
      context.nativeSpeech = new NativeSpeechService(context.db, new DaemonSpeechOwner(context.db, context.localSpeech, () => true));
      for (const headers of [{}, { "X-Solum-Request": "1" }, { "X-Solum-Workspace": context.workspaceKey }] as Record<string, string>[]) {
        expect((await api("speech/setup", "GET", undefined, headers)).status).toBe(403);
        expect((await api("speech/models", "POST", { model: "tiny", bytes: MODEL.bytes }, headers)).status).toBeGreaterThanOrEqual(400);
        for (const method of ["POST", "DELETE"]) expect((await api("speech/program", method, method === "POST" ? { path: whisper.program, digest: "x" } : undefined, headers)).status).toBeGreaterThanOrEqual(400);
      }
      const { setup } = await (await api("speech/setup")).json() as { setup: { ready: boolean; program: string; path: string; digest: string } };
      expect(setup).toMatchObject({ ready: false, program: "found" });
      const listed = async () => (await (await api("permissions")).json() as { permissions: { id: string; kind: string; place?: string; revision: string }[] }).permissions.find(({ kind }) => kind === "speech-program");
      expect((await api("speech/program", "POST", { path: setup.path, digest: "0".repeat(64) })).status).toBe(409);
      expect([whisper.starts(), await listed()]).toEqual([[], undefined]);
      expect((await (await api("speech/program", "POST", { path: setup.path, digest: setup.digest })).json() as { setup: object }).setup).toMatchObject({ program: "used", path: setup.path });
      expect(whisper.starts()).toEqual(["-h"]); expect(await listed()).toMatchObject({ name: "whisper.cpp", level: "on", place: setup.path });
      expect(context.db.sqlite.prepare("SELECT COUNT(*) AS n FROM security_audit WHERE target LIKE 'turn recordings into text with %'").get()!.n).toBe(1);
      const can = async () => (await (await api("bootstrap")).json() as { computer: { speech: boolean } }).computer.speech;
      if (process.platform !== "darwin") expect(await can()).toBe(false);
      expect((await api("speech/models", "POST", { model: "tiny", bytes: 5 })).status).toBe(409); expect(fetched).not.toHaveBeenCalled();
      expect((await api("speech/models", "POST", { model: "tiny", bytes: MODEL.bytes })).status).toBe(200);
      await vi.waitFor(async () => expect(((await (await api("speech/setup")).json()) as { setup: { ready: boolean } }).setup.ready).toBe(true), 10_000);
      expect(await can()).toBe(true);
      expect(context.db.sqlite.prepare("SELECT COUNT(*) AS n FROM security_audit WHERE target LIKE 'get the speech model%'").get()!.n).toBe(1);

      const lease = "lease-of-a-made-up-window-1234", post = async (path: string, body: object) => (await api(path, "POST", body)).json() as Promise<any>;
      const { record } = await post("recording", { title: "견본", lease });
      await post("recording/audio", { lease, offset: 0, contentBase64: Buffer.alloc(5 * AUDIO.bytesPerSecond, 1).toString("base64") });
      await post("recording/end", { lease, completed: true, language: "ko-KR" });
      await vi.waitFor(async () => expect(await (await api(`records/${record.id}/auto-summary`)).json()).toMatchObject({ completion: { state: "done" }, speech: { here: true } }), 10_000);
      expect(transcriptOf(context.db.getRecord(record.id)!.body)[0]).toMatchObject({ ms: 0, text: "우리는 이 견본을 내기로 했어요." });
      // The list of what is allowed takes it back too, and both are in its log.
      const { id, revision } = (await listed())!; expect(await (await api("permissions/revoke", "POST", { items: [{ id, revision }] })).json()).toMatchObject({ failed: [] });
      expect([await listed(), await can()]).toEqual([undefined, process.platform === "darwin"]);
      const { entries } = await (await api("permissions/log")).json() as { entries: { subject: string; event: string }[] };
      expect(entries.filter(({ subject }) => subject === "speech-program").map(({ event }) => event).sort()).toEqual(["granted", "revoked"]);
      await api("speech/program", "POST", { path: setup.path, digest: setup.digest }); expect(await listed()).toBeDefined();
      expect((await (await api("speech/program", "DELETE")).json() as { setup: object }).setup).toMatchObject({ program: "found" }); expect(await listed()).toBeUndefined();
      expect((await api("speech/models/tiny", "DELETE")).status).toBe(200); expect(await can()).toBe(process.platform === "darwin");
    } finally {
      await context.nativeSpeech?.close(); await context.localSpeech?.close();
      server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); context.db.close();
    }
  }, 30_000);
});

it("is not started by a real solumd that finds it on its PATH, not at the start and not by what the settings or a meeting ask", async () => {
  const free = createServer().listen(0, "127.0.0.1"); await once(free, "listening");
  const { port } = free.address() as AddressInfo; await new Promise((done) => free.close(done));
  let log = "";
  const daemon = spawn(process.execPath, ["--no-warnings", ...stoppable.args, "--import", "tsx", "src/server.ts"], {
    cwd: join(import.meta.dirname, ".."), stdio: ["ignore", "pipe", "pipe", ...stoppable.stdio],
    env: { ...surroundings, PATH: dirname(whisper.program), HOME: dir, USERPROFILE: dir, TMPDIR: dir, TEMP: dir, SOLUM_WORKSPACE_DIR: join(dir, "real"), SOLUM_PORT: String(port), OLLAMA_HOST: "127.0.0.1:1", SOLUM_CREDENTIALS: "file" },
  });
  for (const stream of [daemon.stdout!, daemon.stderr!]) stream.on("data", (part) => { log += part; });
  try {
    await vi.waitFor(() => expect(log).toContain("listening on"), { timeout: 30_000, interval: 50 });
    let key = ""; const get = async (path: string) => (await fetch(`http://127.0.0.1:${port}/api/${path}`, { headers: { "X-Solum-Request": "1", ...(key && { "X-Solum-Workspace": key }) } })).json() as Promise<any>;
    key = (await get("bootstrap")).workspaceKey;
    const { setup } = await get("speech/setup");
    expect(setup).toMatchObject({ ready: false, program: "found", path: realpathSync.native(whisper.program) });
    await get("settings"); await get("permissions"); await get("bootstrap"); await get("speech/setup");
    expect(whisper.starts()).toEqual([]);
  } finally { if (daemon.exitCode === null) { const gone = once(daemon, "exit"); signal(daemon, "SIGTERM"); await gone; } }
  expect(whisper.starts()).toEqual([]);
}, 60_000);
