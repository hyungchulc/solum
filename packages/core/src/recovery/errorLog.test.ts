import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearErrorLog, describeError, ERROR_LOG_LIMIT, noteError, readErrorLog } from "./errorLog.js";
import { beginRun, CRASH_LOOP_MS, endRun, isSafeMode, keepAlive, noteQuit, readCrashLog, recoveryStatus, safeModeStatus, setSafeMode } from "./recovery.js";

const version = "0.1.0", NAME = "Ada Example", KEY = "sk-made-up-0123456789";
let ws: string;
beforeEach(() => { ws = mkdtempSync(join(tmpdir(), "solum-errors-")); });
afterEach(() => { rmSync(ws, { recursive: true, force: true }); });
const log = () => readFileSync(join(ws, "recovery", "errors.jsonl"), "utf8");

describe("what is kept of an error", () => {
  it("is its class, a fixed code and the place in Solum's code, and nothing of its message", () => {
    class NoteError extends Error {}
    const error = new NoteError(`${NAME} could not be read with ${KEY}\n    at ${KEY} (/Users/ada/${NAME}.md:1:2)`);
    expect(describeError(error)).toEqual({ kind: "NoteError", place: expect.stringMatching(/^core\/src\/recovery\/errorLog\.test\.ts:\d+:\d+$/) });
    error.message = "Another text than the one in the stack";
    error.name = NAME;
    // The old text is still in the stack, and its last line looks like one of it. It names nothing all the same.
    expect(describeError(error)).toEqual({ kind: "Error", place: "outside" });

    let missing: unknown;
    try { readFileSync(join(ws, NAME)); } catch (failure) { missing = failure; }
    expect(describeError(missing)).toEqual({ kind: "Error", code: "ENOENT", place: expect.stringMatching(/^core\/src\/recovery\/errorLog\.test\.ts:\d+:\d+$/) });
    expect(describeError(Object.assign(new Error("x"), { code: KEY })).code).toBeUndefined();
    expect(describeError(Object.assign(new Error("x"), { code: "SECRET" })).code).toBeUndefined();
  });

  it("names no file outside Solum, such as one of a plugin, and no class of it", async () => {
    const file = join(ws, `${NAME.replace(" ", "")}.mjs`);
    writeFileSync(file, "export class AdaError extends Error {}\nexport const fail = (kind) => { throw new (kind ?? AdaError)('no'); };\n");
    const { fail } = await import(/* @vite-ignore */ pathToFileURL(file).href) as { fail(kind?: typeof Error): never };
    const thrown = (kind?: typeof Error) => { try { return fail(kind); } catch (error) { return describeError(error); } };
    expect(thrown()).toEqual({ kind: "Error", place: "outside" });
    expect(thrown(TypeError)).toEqual({ kind: "TypeError", place: "outside" });
  });

  it("has a word for what has no place, and for what is no error", () => {
    expect(describeError(NAME)).toEqual({ kind: "NotAnError", place: "unknown" });
    expect(describeError(undefined)).toEqual({ kind: "NotAnError", place: "unknown" });
    const bare = new Error("x");
    bare.stack = `Error: x\nat ${NAME}`;
    expect(describeError(bare)).toEqual({ kind: "Error", place: "unknown" });
    bare.stack = "Error: x\n    at node:internal/main/run:1:2";
    expect(describeError(bare)).toEqual({ kind: "Error", place: "node" });
    // A file that is not there is no place, also when it looks like one of Solum's.
    bare.stack = `Error: x\n    at a (${join(import.meta.dirname, `${KEY}.ts`)}:1:2)`;
    expect(describeError(bare)).toEqual({ kind: "Error", place: "outside" });
  });
});

describe("the log of errors", () => {
  it("counts an error that comes again, keeps the last different ones, and stays small", () => {
    noteError(ws, { kind: "TypeError", place: "core/a.js:1:2", version }, { now: new Date("2026-01-02T00:00:00Z") });
    noteError(ws, { kind: "RangeError", code: "ERR_X", place: "core/b.js:1:2", version }, { now: new Date("2026-01-02T00:01:00Z") });
    noteError(ws, { kind: "TypeError", place: "core/a.js:1:2", version }, { now: new Date("2026-01-02T00:02:00Z"), times: 3 });
    expect(readErrorLog(ws)).toEqual([
      { at: "2026-01-02T00:01:00.000Z", kind: "RangeError", code: "ERR_X", place: "core/b.js:1:2", version, count: 1 },
      { at: "2026-01-02T00:02:00.000Z", kind: "TypeError", place: "core/a.js:1:2", version, count: 4 },
    ]);
    if (process.platform !== "win32") expect(statSync(join(ws, "recovery", "errors.jsonl")).mode & 0o777).toBe(0o600);

    for (let line = 1; line <= ERROR_LOG_LIMIT * 3; line++) noteError(ws, { kind: "K".padEnd(60, "x"), code: "ERR_".padEnd(60, "X"), place: `${"a".repeat(110)}:${line}:1`, version });
    expect(readErrorLog(ws)).toHaveLength(ERROR_LOG_LIMIT);
    expect(log().split("\n")).toHaveLength(ERROR_LOG_LIMIT + 1);
    expect(Buffer.byteLength(log())).toBeLessThan(32 * 1024);
    clearErrorLog(ws);
    expect(readErrorLog(ws)).toEqual([]);
  });

  it("writes and reads only the fixed form", () => {
    for (const bad of [
      { kind: NAME, place: "core/a.js:1:2" }, { kind: "TypeError", place: `/Users/${NAME}:1:2` }, { kind: "TypeError", place: "../a.js:1:2" }, { kind: "TypeError", place: "/etc/a.js:1:2" },
    ]) expect(noteError(ws, { ...bad, version })).toBe(false);
    expect(readErrorLog(ws)).toEqual([]);
    mkdirSync(join(ws, "recovery"), { recursive: true });
    const good = { at: "2026-01-02T00:00:00.000Z", kind: "TypeError", place: "core/a.js:1:2", version, count: 1 };
    writeFileSync(join(ws, "recovery", "errors.jsonl"), [JSON.stringify({ ...good, message: KEY, code: "no code" }), "{", "null", JSON.stringify({ ...good, count: "many" }), JSON.stringify({ ...good, at: NAME })].join("\n"));
    expect(readErrorLog(ws)).toEqual([good]);
  });
});

describe("an unclean stop with a reason, and one after the other", () => {
  const at = (minutes: number) => new Date(Date.UTC(2026, 0, 2, 0, minutes));
  const crash = (minutes: number, fatal = false) => {
    beginRun(ws, { pid: 4242, now: at(minutes) });
    if (fatal) noteError(ws, { kind: "TypeError", place: "core/a.js:1:2", version, fatal: true }, { now: at(minutes) });
    else keepAlive(ws, at(minutes));
  };

  it("puts the error that ended the run into the crash log, and only once", () => {
    crash(0, true);
    beginRun(ws, { now: at(1) });
    const reason = { kind: "TypeError", place: "core/a.js:1:2", version };
    expect(readCrashLog(ws)).toEqual([{ at: at(1).toISOString(), kind: "unclean_stop", pid: 4242, startedAt: at(0).toISOString(), stoppedAt: at(0).toISOString(), safeMode: false, reason }]);
    // The next one was a kill, which leaves no reason, and the old one is not taken for it.
    beginRun(ws, { now: at(60) });
    expect(readCrashLog(ws)[1]).not.toHaveProperty("reason");
    endRun(ws);
  });

  it("asks about safe mode after two of them within a few minutes, and holds back what it leaves out until the answer", () => {
    crash(0);
    crash(5);
    expect(safeModeStatus(ws, {})).toEqual({ on: false });
    expect(beginRun(ws, { now: at(6) })).toMatchObject({ uncleanShutdown: true, safeMode: true });
    expect(safeModeStatus(ws, {})).toEqual({ on: true, source: "question" });
    expect(isSafeMode(ws, {})).toBe(true);

    expect(setSafeMode(ws, false)).toEqual({ on: false });
    expect(recoveryStatus(ws, {}).safeMode).toEqual({ on: false });
    // It stops again: the question comes back, and a yes to safe mode is one for the next starts too.
    keepAlive(ws, at(7));
    beginRun(ws, { now: at(8) });
    expect(safeModeStatus(ws, {})).toEqual({ on: true, source: "question" });
    setSafeMode(ws, true);
    expect(safeModeStatus(ws, {})).toMatchObject({ on: true, source: "file" });
    keepAlive(ws, at(9));
    beginRun(ws, { now: at(10) });
    expect(safeModeStatus(ws, {})).toMatchObject({ on: true, source: "file" });
    expect(readCrashLog(ws).at(-1)).toMatchObject({ safeMode: true });
    endRun(ws);
  });

  it("does not ask when they are far from each other, and not again after a clean stop", () => {
    crash(0);
    crash(1 + CRASH_LOOP_MS / 60_000);
    beginRun(ws, { now: at(60) });
    expect(safeModeStatus(ws, {})).toEqual({ on: false });
    keepAlive(ws, at(60));
    beginRun(ws, { now: at(61) });
    keepAlive(ws, at(62));
    beginRun(ws, { now: at(63) });
    expect(safeModeStatus(ws, {}).source).toBe("question");
    endRun(ws);
    beginRun(ws, { now: at(64) });
    expect(safeModeStatus(ws, {})).toEqual({ on: false });
    endRun(ws);
  });

  it("does not call it a crash when the run was asked to end and took too long", () => {
    beginRun(ws, { now: at(0) });
    noteQuit(ws);
    expect(beginRun(ws, { now: at(1) })).toMatchObject({ uncleanShutdown: false, safeMode: false });
    expect(readCrashLog(ws)).toEqual([]);
    endRun(ws);
  });
});
