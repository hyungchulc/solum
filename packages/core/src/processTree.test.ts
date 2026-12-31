import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runnable } from "../../../scripts/testing/stand-in.mjs";
import { endTree, inGroup, taskkillPath } from "./processTree.js";

const WINDOWS = process.platform === "win32";
let dir: string, started: ChildProcess[];
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-tree-")); started = []; });
afterEach(() => { for (const { pid } of started) try { process.kill(-pid!, "SIGKILL"); } catch { /* Gone. */ } rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

/** A program that has started a second one, which writes a file later. It is started as Solum starts one, so on macOS and Linux as a group. */
const start = async (rest = "setInterval(() => {}, 1000)") => {
  const second = `setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(join(dir, "late"))}, ""), 1000); console.log("here");`;
  const child = spawn(process.execPath, ["-e", `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(second)}], { stdio: ["ignore", "inherit", "ignore"], windowsHide: true }); ${rest}`],
    { detached: inGroup(), windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  started.push(child); await new Promise((resolve) => child.stdout!.once("data", resolve)); return child;
};
const over = (child: ChildProcess) => new Promise((resolve) => child.once("close", resolve));
/** Stands for the tool of Windows. It says how it was started, and ends all or nothing. */
const taskkill = (does: string) => runnable(join(dir, "taskkill"), `#!${process.execPath}\nconst args = process.argv.slice(2); require("node:fs").appendFileSync(${JSON.stringify(join(dir, "asked"))}, args.join(" ") + "\\n");\n${does}\n`);
const asked = () => existsSync(join(dir, "asked")) ? readFileSync(join(dir, "asked"), "utf8").trim().split("\n") : [];
const later = () => new Promise((resolve) => setTimeout(resolve, 1300));

it("names the tool of Windows with its whole path, and only from the folder of the system", () => {
  expect(taskkillPath({ SystemRoot: "C:\\Windows" })).toBe("C:\\Windows\\System32\\taskkill.exe");
  expect(taskkillPath({ windir: "D:\\Win" })).toBe("D:\\Win\\System32\\taskkill.exe");
  for (const env of [{}, { SystemRoot: "" }, { SystemRoot: "Windows" }]) expect(taskkillPath(env)).toBeUndefined();
  expect((["darwin", "linux", "win32"] as const).map(inGroup)).toEqual([true, true, false]);
});

describe("a program and what it has started", () => {
  it.each([false, true])("end together, with what this system has for it, also when Solum is ending: %s", async (atExit) => {
    const child = await start(), ended = over(child); endTree(child, { atExit }); await ended; await later();
    // Windows has no signals. Its tool lets the program end with 1.
    expect([child.signalCode, child.exitCode]).toEqual(WINDOWS ? [null, 1] : ["SIGKILL", null]); expect(existsSync(join(dir, "late"))).toBe(false);
  });

  // The stand-in ends a group, which Windows does not have. There the test above has the real tool.
  it.skipIf(WINDOWS).each([false, true])("end together on Windows through its own tool, also when Solum is ending: %s", async (atExit) => {
    const child = await start(), ended = over(child);
    endTree(child, { platform: "win32", taskkill: taskkill('process.kill(-args[1], "SIGKILL");'), atExit });
    await ended; await later();
    expect(asked()).toEqual([`/PID ${child.pid} /T /F`]); expect(existsSync(join(dir, "late"))).toBe(false);
  });

  it.each([["fails", () => taskkill("process.exit(1);")], ["is not there", () => join(dir, "nothing")], ["has no known place", () => ""]])("lose at least the program itself when the tool %s", async (_, tool) => {
    // The second one still holds the output, and nobody waits for that.
    const child = await start(), ended = over(child);
    endTree(child, { platform: "win32", taskkill: tool() });
    await ended; expect(child.signalCode).toBe("SIGKILL"); expect(existsSync(join(dir, "late"))).toBe(false);
  });

  it("are not looked for on Windows by the number of a program that has ended, because it can belong to another one", async () => {
    const child = await start("setTimeout(() => process.exit(0), 100);"), ended = over(child);
    await vi.waitFor(() => expect(child.exitCode).toBe(0));
    endTree(child, { platform: "win32", taskkill: taskkill("") }); await ended;
    expect(asked()).toEqual([]);
  });

  it("are nothing when it never started", async () => {
    const child = spawn(join(dir, "nothing")); await new Promise((resolve) => child.once("error", resolve));
    expect(() => endTree(child)).not.toThrow(); expect(() => endTree(child, { platform: "win32", taskkill: taskkill("") })).not.toThrow(); expect(asked()).toEqual([]);
  });
});
