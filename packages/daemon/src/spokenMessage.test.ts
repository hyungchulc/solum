import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { AUDIO, beginIncognito, endIncognito, findPlaces, OneDb, Recordings, updateSettings, wavHeader, workspaceKey } from "@solum/core";
import { afterEach, beforeEach, expect, it as test, vi } from "vitest";
import { createSolumContext, createSolumServer } from "./app.js";
import { DaemonSpeechOwner, NativeSpeechService } from "./nativeSpeechOwner.js";
import { clearSpeechCopies } from "./speechCopies.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

/** Such as the words of a message. No test has a real helper, a microphone or a voice. */
const WORDS = "invented words of a message";
let dir: string, workspace: string, db: OneDb, service: NativeSpeechService, helper: string, control: string, calls: string, asked: string;
const say = (command: string) => writeFileSync(control, command);
const wav = (seconds: number, bytes = seconds * AUDIO.bytesPerSecond) => Buffer.concat([wavHeader(bytes), Buffer.alloc(bytes, 7)]);
const got = () => existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { path: string; locale: string; mode: number; folder: number; bytes: number; pid: number }) : [];
const left = (root = workspace) => readdirSync(root).filter((name) => name.startsWith(".solum-"));
const owner = (of = db, timeout = 8000) => new DaemonSpeechOwner(of, { path: helper, current: () => existsSync(helper) }, () => true, undefined, timeout);
const never = new AbortController().signal;
const gone = (pid: number) => expect(() => process.kill(pid, 0)).toThrow();

// Only the app on a Mac has this helper, and its files are private by modes that Windows does not have.
const it = test.skipIf(process.platform === "win32");

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "solum-spoken-"))); workspace = join(dir, "workspace");
  helper = join(dir, "helper"); control = join(dir, "control"); calls = join(dir, "calls"); asked = join(dir, "asked");
  // In the order of the real one: the permission of macOS, the language, and only then the file.
  writeFileSync(helper, `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path"), [, what, file, locale] = JSON.parse(fs.readFileSync(0, "utf8"));
const command = fs.readFileSync(${JSON.stringify(control)}, "utf8"), answer = (object) => { console.log(JSON.stringify({ version: 1, ...object })); process.exit(0); };
if (what === "spokenLanguages") { fs.appendFileSync(${JSON.stringify(asked)}, "any of " + file + "\\n"); answer(command === "denied" ? { status: "failed", code: "authorizationDenied" } : { status: "languages", languages: ["en-US", "ko-KR"] }); }
if (!fs.existsSync(file)) fs.appendFileSync(${JSON.stringify(asked)}, locale + " " + file + "\\n");
if (command === "denied") answer({ status: "failed", code: "authorizationDenied" });
if (locale === "fr-FR") answer({ status: "failed", code: "onDeviceUnsupported" });
if (!fs.existsSync(file)) answer({ status: "failed", code: "invalidFile" });
const stat = fs.statSync(file);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ path: file, locale, mode: stat.mode & 511, folder: fs.statSync(path.dirname(file)).mode & 511, bytes: stat.size, pid: process.pid }) + "\\n");
const count = fs.readFileSync(${JSON.stringify(calls)}, "utf8").trim().split("\\n").length;
if (command === "hold") setInterval(() => { if (fs.readFileSync(${JSON.stringify(control)}, "utf8") === "go on") answer({ status: "transcribed", text: ${JSON.stringify(WORDS)} }); }, 20);
else if (command === "crash") process.exit(3);
else if (command === "ko-KR" || command === "en-US") answer({ status: "transcribed", text: "in " + locale, confidence: command === locale ? 0.9 : 0.3, spokenMs: 800 });
else if (command === "empty") answer({ status: "failed", code: "emptyTranscript" });
else if (command === "second fails" && count > 1) answer({ status: "failed", code: "recognitionFailed" });
else answer({ status: "transcribed", text: ${JSON.stringify(WORDS)} + (count > 1 ? " " + count : "") });
`);
  runnable(helper); say("words");
  db = new OneDb({ workspaceDir: workspace });
  // Made with the first look at it.
  workspaceKey(db);
  service = new NativeSpeechService(db, owner());
});
afterEach(async () => { await service.close(); db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

it("gives the helper a private file with the sound, and leaves neither that nor anything else", async () => {
  const before = readdirSync(workspace).sort(), rows = () => db.sqlite.prepare("SELECT (SELECT COUNT(*) FROM records) records, (SELECT COUNT(*) FROM attachments) attachments, (SELECT COUNT(*) FROM recordings) recordings, (SELECT COUNT(*) FROM settings) settings").get();
  const counted = rows();
  expect(await service.hear(wav(1), "ko-KR", never)).toEqual({ lines: [WORDS], gaps: 0 });
  const [call] = got();
  expect([got().length, dirname(dirname(call!.path)), /^\.solum-speech-\w{6}$/.test(basename(dirname(call!.path))), call]).toEqual([1, workspace, true, expect.objectContaining({ locale: "ko-KR", mode: 0o400, folder: 0o700, bytes: 32_044 })]);
  // Nothing but the folder for the note of such a copy, and the note is gone.
  expect([readdirSync(workspace).filter((name) => name !== "locks").sort(), readdirSync(join(workspace, "locks")), rows()]).toEqual([before, [], counted]);
  db.sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  expect(readFileSync(join(workspace, "solum.db")).includes(WORDS)).toBe(false);
  // Silence is no failure.
  say("empty"); expect(await service.hear(wav(1), "ko-KR", never)).toEqual({ lines: [], gaps: 0 });
});

it.each([
  ["a helper that crashes", "crash", "recognitionFailed", () => {}], ["macOS that does not allow it", "denied", "authorizationDenied", () => {}],
  ["Escape", "hold", "cancelled", (stop: AbortController) => stop.abort()], ["incognito that begins", "hold", "cancelled", () => { beginIncognito(db, true); }],
  ["another workspace", "hold", "cancelled", () => { db.setSetting("workspace.generation", "restored"); }], ["the end of solumd", "hold", "cancelled", () => { void service.close(); }],
] as const)("removes the file after %s, and ends the helper", async (_, command, reason, end) => {
  say(command); const stop = new AbortController(), heard = service.hear(wav(1), "ko-KR", stop.signal);
  if (command === "hold") {
    await vi.waitFor(() => expect(got()).toHaveLength(1), { timeout: 5000 });
    expect(left()).toHaveLength(1);
    // While it is there, the list of what Solum has stored shows it, and offers nothing with it for removal.
    expect((await findPlaces(db, { platform: process.platform, home: dir, temporary: dir, env: {} })).places.find(({ kind }) => kind === "workspace")!.unsure).toEqual(left());
  }
  end(stop);
  expect(await heard).toEqual({ reason });
  expect(left()).toEqual([]);
  for (const { pid } of got()) gone(pid);
});

it("gives up on a helper that never answers", async () => {
  say("hold"); service = new NativeSpeechService(db, owner(db, 300));
  expect(await service.hear(wav(1), "ko-KR", never)).toEqual({ reason: "timedOut" });
  expect(left()).toEqual([]); gone(got()[0]!.pid);
});

it("recognizes two minutes in pieces, says when one is missing, and takes nothing that is longer or something else", async () => {
  expect(await service.hear(wav(120), "ja-JP", never)).toEqual({ lines: [WORDS, `${WORDS} 2`], gaps: 0 });
  expect([got().map(({ bytes, locale }) => [bytes, locale]), left()]).toEqual([[[1_920_044, "ja-JP"], [1_920_044, "ja-JP"]], []]);
  rmSync(calls); say("second fails");
  expect(await service.hear(wav(120), "ja-JP", never)).toEqual({ lines: [WORDS], gaps: 1 });
  rmSync(calls);
  for (const sound of [wav(120, 120 * AUDIO.bytesPerSecond + 2), wav(0), wav(0, 3), Buffer.from("OggS".repeat(20)), wav(1).subarray(0, 1000), Buffer.concat([wav(1), Buffer.alloc(2)])]) expect(await service.hear(sound, "ko-KR", never)).toEqual({ reason: "invalidFile" });
  expect([got(), left()]).toEqual([[], []]);
}, 20_000);

it("finds out what somebody speaks, and goes on with that until it is something else", async () => {
  const spoken = async (language: string) => { say(language); rmSync(calls, { force: true }); return [await service.hear(wav(1), "auto", never), got().map(({ locale }) => locale)]; };
  const heard = (language: string) => ({ lines: [`in ${language}`], gaps: 0, heard: { language, confidence: 0.9 } });
  expect(await spoken("ko-KR")).toEqual([heard("ko-KR"), ["en-US", "ko-KR"]]);
  expect(await spoken("ko-KR")).toEqual([heard("ko-KR"), ["ko-KR"]]);
  expect(await spoken("en-US")).toEqual([heard("en-US"), ["ko-KR", "en-US"]]);
  // The language of the captions and that of the app are looked for first, and only once.
  expect(readFileSync(asked, "utf8")).toBe("any of en-US\n");
  updateSettings(db, { appearance: { captionSpoken: "ja-JP" } }); await spoken("en-US");
  expect(readFileSync(asked, "utf8")).toBe("any of en-US\nany of ja-JP,en-US\n");
  say("denied"); expect(await service.languages("auto")).toBe("authorizationDenied");
});

it("lets somebody who speaks go before a file, whose piece can be given again", async () => {
  say("hold"); const piece = service.hear(wav(1), "ko-KR", never, { file: true });
  await vi.waitFor(() => expect(got()).toHaveLength(1)); say("words");
  expect(await service.hear(wav(1), "ko-KR", never)).toMatchObject({ gaps: 0 });
  expect(await piece).toEqual({ reason: "busy" }); gone(got()[0]!.pid);
  expect(await service.hear(wav(1), "ko-KR", never, { file: true })).toMatchObject({ gaps: 0 });
});

it("does one at a time, and a recording waits for a message instead of failing", async () => {
  updateSettings(db, { privacy: { meetingAutoSummary: "solum-local" } });
  const recorded = () => { const recordings = new Recordings(db), { lease } = recordings.start("Invented"); recordings.add(lease, 0, Buffer.alloc(4)); return recordings.stop(lease, undefined, true)!.id; };
  say("hold"); const first = service.hear(wav(1), "ko-KR", never);
  await vi.waitFor(() => expect(got()).toHaveLength(1));
  expect(await service.hear(wav(1), "ko-KR", never)).toEqual({ reason: "busy" });
  const meeting = recorded(); expect(service.offer(meeting)).toMatchObject({ state: "waiting_transcript" }); const running = service.running();
  await new Promise((done) => setTimeout(done, 100)); expect(got()).toHaveLength(1);
  say("go on"); expect(await first).toEqual({ lines: [WORDS], gaps: 0 });
  await vi.waitFor(() => expect(got()).toHaveLength(2)); say("hold");
  expect(await running).toMatchObject({ state: "no_summary" });
  // The other way round, whoever speaks is told before.
  const next = recorded(); service.offer(next); await vi.waitFor(() => expect(got()).toHaveLength(3));
  expect([await service.hear(wav(1), "ko-KR", never), await service.languages("ko-KR")]).toEqual([{ reason: "busy" }, "busy"]);
  service.cancel(next); await service.running(); say("words");
  expect(await service.hear(wav(1), "ko-KR", never)).toEqual({ lines: [`${WORDS} 4`], gaps: 0 });
});

it("knows without any sound whether this Mac recognizes a language, and asks again after a failure", async () => {
  expect([await service.languages("ko-KR"), await service.languages("ko-KR"), await service.languages("fr-FR")]).toEqual([["ko-KR"], ["ko-KR"], "onDeviceUnsupported"]);
  expect([readFileSync(asked, "utf8").trim().split("\n").map((line) => line.split(" ")[0]), got(), left()]).toEqual([["ko-KR", "fr-FR"], [], []]);
  say("denied"); expect([await service.hear(wav(1), "ko-KR", never), await service.languages("ko-KR")]).toEqual([{ reason: "authorizationDenied" }, "authorizationDenied"]);
  say("words"); beginIncognito(db, true);
  // What was not asked is not known.
  expect([await service.languages("ko-KR"), await service.hear(wav(1), "ko-KR", never), got()]).toEqual(["helperUnavailable", { reason: "invalidFile" }, []]);
  const without = new NativeSpeechService(db);
  expect([without.hears, without.writes, await without.languages("ko-KR"), await without.hear(wav(1), "ko-KR", never)]).toEqual([false, false, "helperUnavailable", { reason: "helperUnavailable" }]);
});

it("removes at the next start what a crash has left of a message, as of a recording, and only when its helper is gone too", async () => {
  say("hold");
  const script = join(dir, "hear.mts"), at = (path: string) => JSON.stringify(new URL(path, import.meta.url).href);
  writeFileSync(script, `import { OneDb } from ${at("../../core/dist/index.js")};
import { DaemonSpeechOwner } from ${at("./nativeSpeechOwner.ts")};
const db = new OneDb({ workspaceDir: ${JSON.stringify(workspace)} }), sound = Buffer.from(${JSON.stringify(wav(1).toString("base64"))}, "base64");
await new DaemonSpeechOwner(db, { path: ${JSON.stringify(helper)}, current: () => true }, () => true).hear(sound, "ko-KR", new AbortController().signal);`);
  const other = spawn(process.execPath, ["--no-warnings", "--import", "tsx", script], { cwd: join(import.meta.dirname, ".."), stdio: ["ignore", "ignore", "inherit"] });
  try {
    await vi.waitFor(() => expect(got()).toHaveLength(1), { timeout: 15_000 });
    const over = once(other, "exit"); other.kill("SIGKILL"); await over;
    // The program of the Mac can live longer than its solumd, and reads the sound.
    expect([await clearSpeechCopies(db), left().length]).toEqual([{ left: 0, inUse: 1 }, 1]);
    const { pid } = got()[0]!; process.kill(pid, "SIGKILL");
    await vi.waitFor(() => gone(pid), { timeout: 5000 });
    expect([await clearSpeechCopies(db), left()]).toEqual([{ left: 0, inUse: 0 }, []]);
  } finally { other.kill("SIGKILL"); }
}, 30_000);

it("takes the sound only from the app itself, for the workspace that is open, and not in incognito", async () => {
  const ctx = await createSolumContext({ workspaceDir: join(dir, "served"), port: 0, seedDemo: false });
  const serve = async (managed: boolean) => {
    const server = createSolumServer(ctx, http.createServer(), managed ? () => true : undefined);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const at = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const call = async (path: string, body?: object, headers: Record<string, string> = {}) => {
      const response = await fetch(at + path, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey, ...headers }, ...(body && { body: JSON.stringify(body) }) });
      return [response.status, await response.json()] as const;
    };
    return { call, stop: () => { server.closeAllConnections(); return new Promise<void>((resolve) => server.close(() => resolve())); } };
  };
  const message = { language: "ko-KR", wavBase64: wav(1).toString("base64") }, log = vi.spyOn(console, "error").mockImplementation(() => {});
  let { call, stop } = await serve(true);
  try {
    expect((await call("/api/bootstrap"))[1]).not.toHaveProperty("speaksHere");
    expect((await call("/api/speech", message))[0]).toBe(403);
    ctx.nativeSpeech = new NativeSpeechService(ctx.db, owner(ctx.db));
    expect((await call("/api/bootstrap"))[1].speaksHere).toBe(true);
    expect(await call("/api/speech/language", { language: "ko-KR" })).toEqual([200, { languages: ["ko-KR"] }]);
    // Without a language that somebody has chosen, it is for the helper to say which ones there are.
    expect(await call("/api/speech/language", { language: "auto" })).toEqual([200, { languages: ["en-US", "ko-KR"] }]);
    say("ko-KR"); expect(await call("/api/speech", { ...message, language: "auto" })).toEqual([200, { lines: ["in ko-KR"], gaps: 0, heard: { language: "ko-KR", confidence: 0.9 } }]);
    say("words"); rmSync(calls);
    expect(await call("/api/speech/language", { language: "fr-FR" })).toEqual([200, { reason: "onDeviceUnsupported" }]);
    expect(await call("/api/speech", message)).toEqual([200, { lines: [WORDS], gaps: 0 }]);
    const refused = async (status: number, body: object, headers?: Record<string, string>, path = "/api/speech") => expect([body, (await call(path, body, headers))[0]]).toEqual([body, status]);
    for (const [body, path] of [[message, "/api/speech"], [{ language: "ko-KR" }, "/api/speech/language"]] as const) {
      await refused(403, body, { "X-Solum-Request": "0" }, path); await refused(409, body, { "X-Solum-Workspace": "another" }, path);
      await refused(400, { ...body, path: "/invented" }, {}, path); await refused(400, { ...body, language: "ko" }, {}, path);
      beginIncognito(ctx.db, true); await refused(409, body, {}, path); endIncognito(ctx.db);
    }
    await refused(415, { ...message, wavBase64: Buffer.from("OggS").toString("base64") });
    // One that is too long does not get as far as that.
    expect((await call("/api/speech", { ...message, wavBase64: wav(121).toString("base64") }))[0]).toBe(413);
    expect(got()).toHaveLength(1);
    // Whoever asked has gone away, such as after Escape.
    say("hold"); const leave = new AbortController(), address = ctx.port;
    const asking = fetch(`http://127.0.0.1:${address}/api/speech`, { method: "POST", signal: leave.signal, headers: { "Content-Type": "application/json", "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey }, body: JSON.stringify(message) }).catch(() => "left");
    await vi.waitFor(() => expect(got()).toHaveLength(2)); leave.abort(); expect(await asking).toBe("left");
    await vi.waitFor(() => expect(left(ctx.workspaceDir)).toEqual([])); gone(got()[1]!.pid); say("words");
    await stop();
    // Any program on this computer can send the headers, so without the app they are not enough.
    ({ call, stop } = await serve(false)); expect((await call("/api/speech", message))[0]).toBe(403);
    expect([got().length, log.mock.calls]).toEqual([2, []]);
  } finally { await ctx.nativeSpeech?.close(); await stop(); ctx.db.close(); log.mockRestore(); }
}, 20_000);
