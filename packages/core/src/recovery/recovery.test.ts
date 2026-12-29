import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  CRASH_LOG_LIMIT, RECOVERY_FOLDER, SAFE_MODE_ENV, beginRun, clearCrashLog, endRun, isSafeMode, readCrashLog, recoveryStatus, safeModeStatus, setSafeMode,
} from "./recovery.js";

const source = fileURLToPath(new URL("./recovery.ts", import.meta.url));
let dir: string;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

const recoveryDir = (ws: string) => join(ws, RECOVERY_FOLDER);
const runFile = (ws: string) => join(recoveryDir(ws), "run.json");
const safeModeFile = (ws: string) => join(recoveryDir(ws), "safe-mode.json");
const crashFile = (ws: string) => join(recoveryDir(ws), "crashes.jsonl");
const files = (ws: string) => readdirSync(recoveryDir(ws)).sort();
const mode = (path: string) => statSync(path).mode & 0o777;
const deadPid = () => {
  const child = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
  expect(child.pid).toBeTypeOf("number");
  return child.pid!;
};

describe("safe mode", () => {
  it("is on from SOLUM_SAFE_MODE or a file, and a damaged file still keeps it on", () => {
    dir = mkdtempSync(join(tmpdir(), "solum-recovery-"));
    const ws = join(dir, "workspace");
    expect(safeModeStatus(ws, {})).toEqual({ on: false });
    expect(isSafeMode(ws, {})).toBe(false);

    for (const value of ["1", "true", " TRUE ", "yes", "on"]) expect(safeModeStatus(ws, { [SAFE_MODE_ENV]: value })).toEqual({ on: true, source: "environment" });
    for (const value of ["", "0", "false", "off", "no"]) expect(safeModeStatus(ws, { [SAFE_MODE_ENV]: value })).toEqual({ on: false });

    expect(setSafeMode(ws, true, new Date("2026-01-02T03:04:05Z"))).toEqual({ on: true, source: "file", requestedAt: "2026-01-02T03:04:05.000Z" });
    expect(readFileSync(safeModeFile(ws), "utf8")).toBe(JSON.stringify({ requestedAt: "2026-01-02T03:04:05.000Z" }) + "\n");
    expect(isSafeMode(ws, {})).toBe(true);
    expect(safeModeStatus(ws, { [SAFE_MODE_ENV]: "1" })).toEqual({ on: true, source: "environment", requestedAt: "2026-01-02T03:04:05.000Z" });
    if (process.platform !== "win32") {
      expect(mode(recoveryDir(ws))).toBe(0o700);
      expect(mode(safeModeFile(ws))).toBe(0o600);
    }
    expect(files(ws)).toEqual(["safe-mode.json"]);

    expect(setSafeMode(ws, false)).toEqual({ on: false });
    expect(existsSync(safeModeFile(ws))).toBe(false);
    expect(isSafeMode(ws, {})).toBe(false);

    mkdirSync(recoveryDir(ws), { recursive: true });
    writeFileSync(safeModeFile(ws), "{not json", "utf8");
    expect(safeModeStatus(ws, {})).toEqual({ on: true, source: "file" });
    expect(isSafeMode(ws, { [SAFE_MODE_ENV]: "0" })).toBe(true);
    writeFileSync(safeModeFile(ws), "", "utf8");
    expect(safeModeStatus(ws, {})).toEqual({ on: true, source: "file" });
    expect(recoveryStatus(ws, { [SAFE_MODE_ENV]: "1" }).safeMode).toEqual({ on: true, source: "environment" });
  });
});

describe("run marker and unclean stops", () => {
  it("marks a run, removes the marker on a clean end, and leaves another process's marker alone", () => {
    dir = mkdtempSync(join(tmpdir(), "solum-recovery-"));
    const ws = join(dir, "workspace"), at = new Date("2026-01-02T03:04:05Z");
    expect(beginRun(ws, { now: at, safeMode: false })).toEqual({ uncleanShutdown: false, safeMode: false });
    expect(JSON.parse(readFileSync(runFile(ws), "utf8"))).toEqual({ pid: process.pid, startedAt: at.toISOString(), safeMode: false, uncleanShutdown: false });
    expect(files(ws)).toEqual(["run.json"]);
    if (process.platform !== "win32") expect(mode(runFile(ws))).toBe(0o600);
    expect(recoveryStatus(ws, {})).toEqual({ safeMode: { on: false }, running: true, uncleanShutdown: false, crashes: [] });

    expect(endRun(ws, process.pid + 1)).toBe(false);
    expect(existsSync(runFile(ws))).toBe(true);
    expect(endRun(ws)).toBe(true);
    expect(existsSync(runFile(ws))).toBe(false);
    expect(endRun(ws)).toBe(false);
    expect(recoveryStatus(ws, {})).toEqual({ safeMode: { on: false }, running: false, uncleanShutdown: false, crashes: [] });
  });

  it("records a marker left behind as one unclean stop, with only fixed fields and no user content", () => {
    dir = mkdtempSync(join(tmpdir(), "solum-recovery-"));
    const ws = join(dir, "workspace");
    const first = new Date("2026-01-02T03:04:05Z"), second = new Date("2026-01-02T04:00:00Z");
    beginRun(ws, { pid: 4242, now: first, safeMode: true });
    const started = beginRun(ws, { now: second });
    expect(started).toEqual({
      uncleanShutdown: true, safeMode: false,
      previous: { pid: 4242, startedAt: first.toISOString(), safeMode: true },
    });
    expect(JSON.parse(readFileSync(runFile(ws), "utf8"))).toEqual({ pid: process.pid, startedAt: second.toISOString(), safeMode: false, uncleanShutdown: true });
    const crashes = readCrashLog(ws);
    expect(crashes).toEqual([{ at: second.toISOString(), kind: "unclean_stop", pid: 4242, startedAt: first.toISOString(), safeMode: true }]);
    expect(Object.keys(crashes[0]!).sort()).toEqual(["at", "kind", "pid", "safeMode", "startedAt"]);
    expect(readFileSync(crashFile(ws), "utf8")).toBe(JSON.stringify(crashes[0]) + "\n");
    if (process.platform !== "win32") expect(mode(crashFile(ws))).toBe(0o600);

    expect(recoveryStatus(ws, {})).toEqual({
      safeMode: { on: false }, running: true, uncleanShutdown: true,
      crashes: [{ at: second.toISOString(), kind: "unclean_stop", pid: 4242, startedAt: first.toISOString(), safeMode: true }],
    });
    expect(endRun(ws)).toBe(true);
    // The clean run that follows a cleaned one starts without a warning; the crash log stays as it was.
    expect(beginRun(ws, { now: new Date("2026-01-02T05:00:00Z"), safeMode: false })).toEqual({ uncleanShutdown: false, safeMode: false });
    expect(recoveryStatus(ws, {}).crashes).toHaveLength(1);
    expect(endRun(ws)).toBe(true);
  });

  it("reports a marker whose process is gone as an unclean stop before the next run reads it", () => {
    dir = mkdtempSync(join(tmpdir(), "solum-recovery-"));
    const ws = join(dir, "workspace"), gone = deadPid();
    beginRun(ws, { pid: gone, now: new Date("2026-01-02T03:04:05Z"), safeMode: false });
    expect(recoveryStatus(ws, {})).toMatchObject({ running: false, uncleanShutdown: true, crashes: [] });
    const started = beginRun(ws, { now: new Date("2026-01-02T04:00:00Z") });
    expect(started.uncleanShutdown).toBe(true);
    expect(started.previous).toMatchObject({ pid: gone, safeMode: false });
    expect(readCrashLog(ws)).toHaveLength(1);
    expect(readCrashLog(ws)[0]).toMatchObject({ kind: "unclean_stop", pid: gone });
    endRun(ws);
  });

  it("treats a damaged marker as an unclean stop without guessing its details, and does not delete it on another process's end", () => {
    dir = mkdtempSync(join(tmpdir(), "solum-recovery-"));
    const ws = join(dir, "workspace");
    mkdirSync(recoveryDir(ws), { recursive: true });
    writeFileSync(runFile(ws), "{not json", "utf8");
    expect(recoveryStatus(ws, {})).toMatchObject({ running: false, uncleanShutdown: true, crashes: [] });
    expect(endRun(ws)).toBe(false);
    expect(readFileSync(runFile(ws), "utf8")).toBe("{not json");

    const at = new Date("2026-01-02T04:00:00Z");
    expect(beginRun(ws, { now: at })).toEqual({ uncleanShutdown: true, safeMode: false });
    expect(readCrashLog(ws)).toEqual([{ at: at.toISOString(), kind: "unclean_stop" }]);
    expect(endRun(ws)).toBe(true);
    expect(existsSync(runFile(ws))).toBe(false);
  });

  it("keeps only the newest entries of the local crash log, skips damaged lines, and clears it", () => {
    dir = mkdtempSync(join(tmpdir(), "solum-recovery-"));
    const ws = join(dir, "workspace"), base = Date.parse("2026-01-02T00:00:00Z");
    for (let index = 0; index <= CRASH_LOG_LIMIT + 4; index++) {
      beginRun(ws, { pid: 1000 + index, now: new Date(base + index * 1000), safeMode: false });
    }
    const crashes = readCrashLog(ws);
    expect(crashes).toHaveLength(CRASH_LOG_LIMIT);
    expect(crashes.map((entry) => entry.pid)).toEqual(Array.from({ length: CRASH_LOG_LIMIT }, (_, offset) => 1000 + 4 + offset));
    expect(readFileSync(crashFile(ws), "utf8").trimEnd().split("\n")).toHaveLength(CRASH_LOG_LIMIT);
    expect(files(ws).sort()).toEqual(["crashes.jsonl", "run.json"]);

    writeFileSync(crashFile(ws), readFileSync(crashFile(ws), "utf8") + "{broken\n", "utf8");
    expect(readCrashLog(ws)).toHaveLength(CRASH_LOG_LIMIT);
    clearCrashLog(ws);
    expect(readCrashLog(ws)).toEqual([]);
    expect(recoveryStatus(ws, {}).crashes).toEqual([]);
    clearCrashLog(ws);
    // The running marker is its own; the test process takes it away at exit or here.
    expect(endRun(ws, 1000 + CRASH_LOG_LIMIT + 4)).toBe(true);
  });
});

describe("the marker and the process exit", () => {
  const script = (ws: string, code: number, kill: boolean) => {
    const path = join(ws, "child.mts");
    writeFileSync(path, [
      `import { beginRun } from ${JSON.stringify(pathToFileURL(source).href)};`,
      `import { existsSync } from "node:fs";`,
      `const ws = process.argv[2]!;`,
      `beginRun(ws, { safeMode: false });`,
      `console.log(JSON.stringify({ pid: process.pid, marker: existsSync(${JSON.stringify(join(ws, RECOVERY_FOLDER, "run.json"))}) }));`,
      kill ? `setInterval(() => {}, 1000);` : `process.exit(${code});`,
    ].join("\n") + "\n");
    return path;
  };

  it("removes the marker on a clean exit (code 0) of the process", () => {
    dir = mkdtempSync(join(tmpdir(), "solum-recovery-"));
    const ws = join(dir, "workspace");
    mkdirSync(ws, { recursive: true });
    const child = script(ws, 0, false);
    const printed = JSON.parse(execFileSync(process.execPath, ["--experimental-strip-types", child, ws], { encoding: "utf8" })) as { pid: number; marker: boolean };
    expect(printed.marker).toBe(true);
    expect(existsSync(runFile(ws))).toBe(false);
    expect(recoveryStatus(ws, {})).toMatchObject({ running: false, uncleanShutdown: false, crashes: [] });
  });

  it("leaves the marker when the process exits with an error, and the next run records it", () => {
    dir = mkdtempSync(join(tmpdir(), "solum-recovery-"));
    const ws = join(dir, "workspace");
    mkdirSync(ws, { recursive: true });
    const child = script(ws, 3, false);
    let printed: { pid: number; marker: boolean } | undefined;
    try {
      execFileSync(process.execPath, ["--experimental-strip-types", child, ws], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      const failure = error as { status?: number; stdout?: string };
      expect(failure.status).toBe(3);
      printed = JSON.parse(failure.stdout ?? "{}") as { pid: number; marker: boolean };
    }
    expect(printed?.marker).toBe(true);
    expect(existsSync(runFile(ws))).toBe(true);
    expect(recoveryStatus(ws, {})).toMatchObject({ running: false, uncleanShutdown: true, crashes: [] });
    const started = beginRun(ws, { now: new Date("2026-01-02T04:00:00Z") });
    expect(started.uncleanShutdown).toBe(true);
    expect(started.previous).toMatchObject({ pid: printed!.pid, safeMode: false });
    expect(readCrashLog(ws)).toEqual([expect.objectContaining({ kind: "unclean_stop", pid: printed!.pid })]);
    endRun(ws);
  });

  it.skipIf(process.platform === "win32")("leaves the marker when the process is killed", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-recovery-"));
    const ws = join(dir, "workspace");
    mkdirSync(ws, { recursive: true });
    const childFile = script(ws, 0, true);
    const child = spawn(process.execPath, ["--experimental-strip-types", childFile, ws], { stdio: ["ignore", "pipe", "inherit"] });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { output += chunk; });
    await new Promise<void>((resolve, reject) => {
      child.stdout.on("data", () => { if (output.includes("\n")) resolve(); });
      child.on("error", reject);
      child.on("exit", () => resolve());
    });
    const printed = JSON.parse(output) as { pid: number; marker: boolean };
    expect(printed.marker).toBe(true);
    child.kill("SIGKILL");
    await new Promise<void>((resolve) => child.on("exit", () => resolve()));
    expect(existsSync(runFile(ws))).toBe(true);
    expect(recoveryStatus(ws, {})).toMatchObject({ running: false, uncleanShutdown: true, crashes: [] });
    beginRun(ws, { now: new Date("2026-01-02T04:00:00Z") });
    expect(readCrashLog(ws)).toEqual([expect.objectContaining({ kind: "unclean_stop", pid: printed.pid })]);
    endRun(ws);
  });
});
