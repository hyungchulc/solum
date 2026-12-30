import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { endTree, inGroup, taskkillPath } from "./processTree.js";

let dir: string, started: ChildProcess[];
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-tree-")); started = []; });
afterEach(() => { for (const { pid } of started) try { process.kill(-pid!, "SIGKILL"); } catch { /* Gone. */ } rmSync(dir, { recursive: true, force: true }); });

/** A program that starts a second one, which writes a file later. Always a group of its own here, so that a test leaves nothing behind. */
const start = (rest = "wait") => { const child = spawn("/bin/sh", ["-c", `(sleep 1; touch "${dir}/late") & ${rest}`], { detached: true, stdio: ["ignore", "pipe", "ignore"] }); started.push(child); return child; };
const over = (child: ChildProcess) => new Promise((resolve) => child.once("close", resolve));
/** Stands for the tool of Windows. It says how it was started, and ends all or nothing. */
const taskkill = (does: string) => { const path = join(dir, "taskkill"); writeFileSync(path, `#!/bin/sh\necho "$@" >> "${dir}/asked"\n${does}\n`); chmodSync(path, 0o755); return path; };
const asked = () => existsSync(join(dir, "asked")) ? readFileSync(join(dir, "asked"), "utf8").trim().split("\n") : [];
const later = () => new Promise((resolve) => setTimeout(resolve, 1300));

it("names the tool of Windows with its whole path, and only from the folder of the system", () => {
  expect(taskkillPath({ SystemRoot: "C:\\Windows" })).toBe("C:\\Windows\\System32\\taskkill.exe");
  expect(taskkillPath({ windir: "D:\\Win" })).toBe("D:\\Win\\System32\\taskkill.exe");
  for (const env of [{}, { SystemRoot: "" }, { SystemRoot: "Windows" }]) expect(taskkillPath(env)).toBeUndefined();
  expect((["darwin", "linux", "win32"] as const).map(inGroup)).toEqual([true, true, false]);
});

describe("a program and what it has started", () => {
  it("end together as a group", async () => {
    const child = start(); endTree(child); await over(child); await later();
    expect(child.signalCode).toBe("SIGKILL"); expect(existsSync(join(dir, "late"))).toBe(false);
  });

  it.each([false, true])("end together on Windows through its own tool, also when Solum is ending: %s", async (atExit) => {
    const child = start(), ended = over(child);
    endTree(child, { platform: "win32", taskkill: taskkill('kill -9 "-$2"'), atExit });
    await ended; await later();
    expect(asked()).toEqual([`/PID ${child.pid} /T /F`]); expect(existsSync(join(dir, "late"))).toBe(false);
  });

  it.each([["fails", () => taskkill("exit 1")], ["is not there", () => join(dir, "nothing")], ["has no known place", () => ""]])("lose at least the program itself when the tool %s", async (_, tool) => {
    // The second one still holds the output, and nobody waits for that.
    const child = start(), ended = over(child);
    endTree(child, { platform: "win32", taskkill: tool() });
    await ended; expect(child.signalCode).toBe("SIGKILL"); expect(existsSync(join(dir, "late"))).toBe(false);
  });

  it("are not looked for on Windows by the number of a program that has ended, because it can belong to another one", async () => {
    const child = start("exit 0"), ended = over(child);
    await vi.waitFor(() => expect(child.exitCode).toBe(0));
    endTree(child, { platform: "win32", taskkill: taskkill("exit 0") }); await ended;
    expect(asked()).toEqual([]);
  });

  it("are nothing when it never started", async () => {
    const child = spawn(join(dir, "nothing")); await new Promise((resolve) => child.once("error", resolve));
    expect(() => endTree(child)).not.toThrow(); expect(() => endTree(child, { platform: "win32", taskkill: taskkill("exit 0") })).not.toThrow(); expect(asked()).toEqual([]);
  });
});
