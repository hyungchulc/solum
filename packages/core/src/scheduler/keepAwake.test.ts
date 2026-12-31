import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { KeepAwake } from "./keepAwake.js";

let dir: string, wanted: boolean, awake: KeepAwake;
const lines = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8").trim().split("\n") : []);
const started = () => lines("started").map((line) => JSON.parse(line) as { pid: number; args: string[]; env: string[] });
const lives = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const power = (says: string) => writeFileSync(join(dir, "power"), says);
/** Stand-ins for the two programs of macOS. */
function program(name: string, script: string) {
  writeFileSync(join(dir, name), `#!${process.execPath}\nconst fs = require("node:fs"), dir = ${JSON.stringify(dir)};\n${script}`);
  chmodSync(join(dir, name), 0o755);
  return join(dir, name);
}
const make = (platform: NodeJS.Platform = "darwin") => (awake = new KeepAwake(() => wanted, { platform, caffeinate: join(dir, "caffeinate"), pmset: join(dir, "pmset"), everyMs: 60_000 }));
const pmsetRuns = () => lines("asked").length;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-awake-"));
  wanted = false;
  program("caffeinate", `fs.appendFileSync(dir + "/started", JSON.stringify({ pid: process.pid, args: process.argv.slice(2), env: Object.keys(process.env) }) + "\\n"); if (fs.existsSync(dir + "/broken")) process.exit(1); setInterval(() => {}, 1000);`);
  program("pmset", `fs.appendFileSync(dir + "/asked", process.argv.slice(2).join(" ") + "\\n"); const said = fs.readFileSync(dir + "/power", "utf8"); if (!said) process.exit(1); console.log(said);`);
  power("Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t80%; charging;");
});
afterEach(() => {
  awake.stop();
  for (const { pid } of started()) if (lives(pid)) process.kill(pid, "SIGKILL");
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

/** What it starts is a part of macOS, and a stand-in for it gets no signal on Windows. */
const itMac = it.skipIf(process.platform === "win32");

itMac("runs while a Task works and ends when none does, tied to this solumd and without the sleep of a closed lid", async () => {
  make().start();
  await awake.look();
  // Nobody is even asked about the power.
  expect([awake.on, pmsetRuns()]).toEqual([false, 0]);
  wanted = true;
  await awake.look();
  expect(awake.on).toBe(true);
  await vi.waitFor(() => expect(started()).toHaveLength(1));
  expect(started()[0]).toMatchObject({ args: ["-i", "-w", String(process.pid)] });
  expect(started()[0]!.env.filter((name) => !name.startsWith("__"))).toEqual([]);
  await Promise.all([awake.look(), awake.look()]);
  expect(started()).toHaveLength(1);
  wanted = false;
  await awake.look();
  expect(awake.on).toBe(false);
  await vi.waitFor(() => expect(lives(started()[0]!.pid)).toBe(false));
});

itMac("only on power that is certain, and ends on battery", async () => {
  make().start(); wanted = true;
  for (const says of ["Now drawing from 'Battery Power'", "Now drawing from 'UPS Power'", "", "something else"]) {
    power(says); await awake.look();
    expect(awake.on, says).toBe(false);
  }
  power("Now drawing from 'AC Power'"); await awake.look();
  expect(awake.on).toBe(true);
  power("Now drawing from 'Battery Power'"); await awake.look();
  expect(awake.on).toBe(false);
  await vi.waitFor(() => expect(started().every(({ pid }) => !lives(pid))).toBe(true));
});

itMac("starts nothing when the work is over or solumd ends while the power is asked for", async () => {
  make().start(); wanted = true;
  const look = awake.look(); wanted = false; await look;
  expect(awake.on).toBe(false);
  wanted = true;
  const last = awake.look(); awake.stop(); await last; await awake.look();
  expect([awake.on, started()]).toEqual([false, []]);
});

itMac("does not say that it is awake when the program is not there or does not stay, and tries again only for the next work", async () => {
  writeFileSync(join(dir, "broken"), "");
  make().start(); wanted = true;
  await awake.look();
  await vi.waitFor(() => expect([awake.on, started().length]).toEqual([false, 1]));
  await awake.look(); await awake.look();
  expect(started()).toHaveLength(1);
  rmSync(join(dir, "broken")); wanted = false; await awake.look(); wanted = true; await awake.look();
  expect(awake.on).toBe(true);
  wanted = false; await awake.look();
  rmSync(join(dir, "caffeinate")); wanted = true; await awake.look();
  await vi.waitFor(() => expect(awake.on).toBe(false));
});

it("does nothing on Linux and Windows", async () => {
  wanted = true;
  for (const platform of ["linux", "win32"] as const) {
    make(platform).start(); await awake.look();
    expect([awake.on, pmsetRuns(), started()]).toEqual([false, 0, []]);
  }
});
