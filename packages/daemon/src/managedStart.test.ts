import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { Agent, get } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createBackup, OneDb, prepareRestore, recoveryStatus, type StartProgress } from "@solum/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { acquireDaemonWorkspace } from "./daemonOwnership.js";
import { callOffRestore } from "./callOffRestore.js";
import { MANAGED_HTTP_HEADER, MANAGED_NONCE_HEADER, managedProgress } from "./managedLaunch.js";

/** The real solumd as a child of a stand-in for the app, which can be killed (#725, #726). */
vi.setConfig({ hookTimeout: 30_000, testTimeout: 90_000 });

/** Starts solumd as the app does, keeps its end of the pipe open, and passes on what solumd writes into a file, so that it is there after its own end too. */
const APP = `
  import { spawn } from "node:child_process";
  import { appendFileSync } from "node:fs";
  const [log, challenge, ...command] = process.argv.slice(2);
  const child = spawn(process.execPath, command, { stdio: ["pipe", "pipe", "pipe"] });
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (part) => appendFileSync(log, part));
  child.stdin.write(challenge + "\\n" + (process.env.WITH_IT ?? ""));
  child.on("exit", (code, signal) => { appendFileSync(log, "\\nENDED " + (code ?? signal) + "\\n"); process.exit(0); });
  appendFileSync(log, "PID " + child.pid + "\\n");
  process.on("message", (wish) => wish.startsWith("SIG") ? child.kill(wish) : child.stdin.write(wish));`;
/** Goes before solumd in its own process: a slow disk, one long step at a signal, a slow end, and a program that solumd has started and that has all that solumd has. */
const BEFORE = `
  import fs from "node:fs";
  import { spawn } from "node:child_process";
  import { syncBuiltinESMExports } from "node:module";
  const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const { SLOW_READ, SLOW_END, READS, KEEP } = process.env;
  if (SLOW_READ) {
    const { createReadStream } = fs;
    fs.createReadStream = (path, options) => { wait(Number(SLOW_READ)); fs.appendFileSync(READS, path + "\\n"); return createReadStream(path, options); };
    syncBuiltinESMExports();
  }
  process.on("SIGUSR2", () => wait(7000));
  if (SLOW_END) process.on("exit", () => wait(Number(SLOW_END)));
  if (KEEP) spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { stdio: "inherit" }).unref();`;

let dir: string, workspace: string, apps: App[];
interface App { process: ChildProcess; port: number; token: string; log: () => string; pid: () => number; says: () => StartProgress[] }

async function freePort() {
  const free = createServer().listen(0, "127.0.0.1");
  await once(free, "listening");
  const { port } = free.address() as AddressInfo;
  await new Promise((done) => free.close(done));
  return port;
}
async function open(env: Record<string, string> = {}): Promise<App> {
  const log = join(dir, `app-${apps.length}.log`), port = await freePort(), challenge = randomBytes(32).toString("hex");
  const digest = createHash("sha256").update(challenge, "ascii").digest("hex");
  writeFileSync(log, "");
  const app = spawn(process.execPath, [join(dir, "app.mjs"), log, challenge, "--no-warnings", "--import", pathToFileURL(join(dir, "before.mjs")).href, "--import", "tsx", "src/server.ts"], {
    cwd: join(import.meta.dirname, ".."), stdio: ["ignore", "ignore", "inherit", "ipc"],
    env: { PATH: "", HOME: dir, USERPROFILE: dir, TMPDIR: dir, SOLUM_WORKSPACE_DIR: workspace, SOLUM_PORT: String(port), OLLAMA_HOST: "127.0.0.1:1", SOLUM_MANAGED_LAUNCH: "1", SOLUM_MANAGED_LIFELINE: "1", SOLUM_CREDENTIALS: "file", ...env },
  });
  const text = () => readFileSync(log, "utf8");
  const opened = {
    process: app, port, token: createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex"), log: text, pid: () => Number(/^PID (\d+)$/m.exec(text())?.[1]),
    says: () => [...text().matchAll(/^SOLUM_MANAGED_PROGRESS (.*)$/gm)].map(([, json]) => {
      const { version, digest: of, ...said } = JSON.parse(json!) as StartProgress & { version: number; digest: string };
      expect([version, of]).toEqual([1, digest]);
      return said;
    }),
  };
  apps.push(opened);
  return opened;
}
const until = (what: () => boolean, app: App, ms = 25_000) => vi.waitFor(() => { if (!what()) throw new Error(`Not yet: ${app.log()}`); }, { timeout: ms, interval: 40 });
const isReady = (app: App) => app.log().includes("SOLUM_MANAGED_READY ");
const ended = (app: App) => /^ENDED (.*)$/m.exec(app.log())?.[1];
async function ready(app: App) {
  await until(() => isReady(app) || !!ended(app), app);
  expect(ended(app), app.log()).toBeUndefined();
  return app;
}
const alive = (pid: number) => { try { process.kill(pid, 0); return !/^State:\s+Z/m.test(existsSync(`/proc/${pid}/status`) ? readFileSync(`/proc/${pid}/status`, "utf8") : ""); } catch { return false; } };
async function kill(app: App) {
  if (app.process.exitCode !== null || app.process.signalCode !== null) return;
  const gone = once(app.process, "exit");
  app.process.kill("SIGKILL");
  await gone;
}
const titles = () => {
  const db = new OneDb({ workspaceDir: workspace });
  try { return db.listRecords({ type: "note" }).map(({ title }) => title); } finally { db.close(); }
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-start-"));
  workspace = join(dir, "workspace");
  apps = [];
  writeFileSync(join(dir, "app.mjs"), APP);
  writeFileSync(join(dir, "before.mjs"), BEFORE);
});
afterEach(async () => {
  for (const app of apps) {
    await kill(app);
    const pid = app.pid();
    if (pid && alive(pid)) process.kill(pid, "SIGKILL");
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

// The app does not start solumd on Windows yet, and how it ends there is #757. So the tests of that are only for macOS and Linux.
it.runIf(process.platform !== "win32")("ends within seconds after its app was killed, and the next start opens at the first try", async () => {
  const first = await ready(await open({ KEEP: "1" })), pid = first.pid();
  // An app that is there and does nothing is no reason to end.
  await new Promise((done) => setTimeout(done, 1500));
  expect(alive(pid)).toBe(true);
  await kill(first);
  await until(() => !alive(pid), first, 10_000);
  // It ended in order, and still the run was cut off: nobody had asked for that.
  expect(first.log()).not.toMatch(/could not start|EPIPE/);
  expect(JSON.parse(readFileSync(join(workspace, "recovery", "run.json"), "utf8"))).toMatchObject({ pid });
  const next = await ready(await open());
  expect(next.says().map(({ step }) => step)).toEqual(expect.arrayContaining(["database", "open", "memory", "start"]));
  expect(recoveryStatus(workspace, {}).crashes).toMatchObject([{ kind: "unclean_stop", pid }]);
});

it.runIf(process.platform !== "win32")("counts as a clean stop when the app has asked for it, also if the app is gone before solumd", async () => {
  const app = await ready(await open()), pid = app.pid();
  process.kill(pid, "SIGTERM");
  await new Promise((done) => setTimeout(done, 50));
  await kill(app);
  await until(() => !alive(pid), app);
  expect(existsSync(join(workspace, "recovery", "run.json"))).toBe(false);
});

// The one way on Windows (#757), and the same everywhere.
it("ends in order when the app asks for it through the pipe, also if the app is gone before solumd", async () => {
  const app = await ready(await open());
  app.process.send("quit\n");
  await until(() => !!ended(app), app, 10_000);
  expect(ended(app)).toBe("0");
  expect(existsSync(join(workspace, "recovery", "run.json"))).toBe(false);

  const next = await ready(await open()), pid = next.pid();
  // In two parts, as a pipe can bring it.
  next.process.send("qu");
  await new Promise((done) => setTimeout(done, 200));
  expect(alive(pid)).toBe(true);
  next.process.send("it\n");
  await new Promise((done) => setTimeout(done, 50));
  await kill(next);
  await until(() => !alive(pid), next, 10_000);
  expect(existsSync(join(workspace, "recovery", "run.json"))).toBe(false);
  const db = new OneDb({ workspaceDir: workspace });
  db.close();
  expect(recoveryStatus(workspace, {}).crashes).toEqual([]);
});

it("takes nothing else that comes through the pipe for a wish to end", async () => {
  const app = await ready(await open());
  app.process.send("hello\nquit\n");
  await new Promise((done) => setTimeout(done, 1000));
  expect(ended(app)).toBeUndefined();
  expect((await fetch(`http://127.0.0.1:${app.port}/api/health`)).status).toBe(401);
  await kill(app);
  await until(() => !alive(app.pid()), app, 10_000);
});

it("does not touch the workspace when the start is called off with the challenge, or when there is more in it", async () => {
  const off = await open({ WITH_IT: "quit\n" }), wrong = await open({ WITH_IT: "more" });
  await until(() => !!ended(off) && !!ended(wrong), off);
  expect([ended(off), ended(wrong)]).toEqual(["1", "1"]);
  expect(off.log()).not.toContain("challenge is missing");
  expect(wrong.log()).toContain("challenge is missing, invalid, or timed out");
  expect([isReady(off), isReady(wrong), existsSync(join(workspace, "solum.db"))]).toEqual([false, false, false]);
});

it.runIf(process.platform !== "win32")("waits at the next start for a solumd that is still ending", async () => {
  const first = await ready(await open({ SLOW_END: "2500" })), pid = first.pid();
  await kill(first);
  const next = await open();
  await ready(next);
  expect(next.says()[0]).toEqual({ step: "lock" });
  expect(alive(pid)).toBe(false);
});

it("gives up on a workspace that stays taken, and says what it was waiting for", async () => {
  const release = await acquireDaemonWorkspace(workspace), marker = readFileSync(join(workspace, "recovery", "run.json"), "utf8");
  try {
    const began = Date.now(), app = await open();
    await until(() => ended(app) !== undefined, app);
    expect(Date.now() - began).toBeGreaterThan(9000);
    expect(ended(app)).toBe("1");
    expect(app.log()).toContain("Another daemon owns this workspace.");
    // The app tells "still running" from "ended during the start" by this.
    expect(app.says().at(-1)).toEqual({ step: "lock" });
    expect(readFileSync(join(workspace, "recovery", "run.json"), "utf8")).toBe(marker);
  } finally { release(); }
});

/** A workspace with a restore that waits, whose files count as settled by the time that solumd starts. */
async function restoring(files: number): Promise<{ id: string; copy: string }> {
  const db = new OneDb({ workspaceDir: workspace });
  for (let n = 0; n < files; n++) {
    const { id } = db.createRecord({ type: "note", title: `Note ${n}`, provenance: "user_direct" });
    db.addAttachment({ name: `${n}.txt`, bytes: Buffer.from(`Words of note ${n}`), recordId: id });
  }
  const { name } = await createBackup(db, join(dir, "backups"));
  db.createRecord({ type: "note", title: "Since the backup", provenance: "user_direct" });
  const { id } = await prepareRestore(db, join(dir, "backups"), name);
  db.close();
  await new Promise((done) => setTimeout(done, 3200));
  return { id, copy: join(workspace, "restore", id) };
}

it.runIf(process.platform !== "win32")("says how far a restore is, and goes on where a start was cut off", async () => {
  const { copy } = await restoring(40), READS = join(dir, "reads");
  writeFileSync(READS, "");
  const read = () => readFileSync(READS, "utf8").split("\n").filter((path) => path.startsWith(copy));
  const first = await open({ SLOW_READ: "150", READS });
  await until(() => read().length >= 20, first);
  const pid = first.pid();
  process.kill(pid, "SIGKILL");
  await until(() => !!ended(first), first);
  const before = read(), told = first.says().filter(({ step, percent }) => step === "restore" && percent !== undefined);
  expect(before.length).toBeLessThan(41);
  expect(told.at(-1)).toMatchObject({ step: "restore", total: 41 });
  expect(told.at(-1)!.percent).toBeGreaterThan(told[0]!.percent!);

  writeFileSync(READS, "");
  const next = await ready(await open({ SLOW_READ: "1", READS }));
  // Only what was read in its last second before the end is read again.
  const again = read().filter((path) => before.includes(path));
  expect(again.length).toBeLessThan(before.length - 5);
  expect(new Set([...before, ...read()]).size).toBe(41);
  expect(next.log()).toContain("Restored solum-backup-");
  next.process.send("SIGTERM");
  await until(() => !!ended(next), next);
  expect(titles()).not.toContain("Since the backup");
});

it.runIf(process.platform !== "win32")("starts with the workspace of before when the restore was called off in the window", async () => {
  const { id } = await restoring(3), uploads = () => readdirSync(join(workspace, "uploads"), { recursive: true }).sort(), before = uploads();
  const app = await ready(await open({ SOLUM_CANCEL_RESTORE: id }));
  expect(app.says().map(({ step }) => step)).not.toContain("restore");
  expect(readdirSync(workspace).filter((name) => /^(restore|before-restore-.*)$/.test(name))).toEqual([]);
  app.process.send("SIGTERM");
  await until(() => !!ended(app), app);
  expect(uploads()).toEqual(before);
  expect(titles()).toContain("Since the backup");
});

it("calls off only the restore that the user has seen, and never one that has begun or is done", async () => {
  const { id } = await restoring(1), state = join(workspace, "restore", "state.json"), text = readFileSync(state, "utf8");
  await callOffRestore(workspace, "ready-0f8fad5b-d9cb-469f-a165-70867728950e");
  expect(readFileSync(state, "utf8")).toBe(text);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  for (const step of ["setting_aside", "moving_in", "done"]) {
    const now = JSON.stringify({ ...JSON.parse(text), step });
    writeFileSync(state, now);
    await callOffRestore(workspace, id);
    expect(readFileSync(state, "utf8")).toBe(now);
  }
  expect(log).toHaveBeenCalledTimes(2);
  log.mockRestore();
  writeFileSync(state, text);
  await callOffRestore(workspace, id);
  expect(existsSync(state)).toBe(false);
});

it.runIf(process.platform !== "win32")("still answers a request that came over the proved connection while it was at one long step", async () => {
  const app = await ready(await open()), agent = new Agent({ keepAlive: true, maxSockets: 1 });
  const call = (path: string, headers: Record<string, string>) => new Promise<{ status?: number; again: boolean }>((resolve, reject) => {
    const sent = get({ host: "127.0.0.1", port: app.port, path, headers, agent }, (response) => { response.resume().on("end", () => resolve({ status: response.statusCode, again: sent.reusedSocket })); }).on("error", reject);
  });
  try {
    expect(await call("/api/managed-proof", { [MANAGED_NONCE_HEADER]: randomBytes(32).toString("hex") })).toEqual({ status: 204, again: false });
    // Longer than the 5 seconds after which Node closes a connection that waits, if nobody tells it otherwise.
    process.kill(app.pid(), "SIGUSR2");
    await new Promise((done) => setTimeout(done, 300));
    const asked = Date.now();
    expect(await call("/health", { [MANAGED_HTTP_HEADER]: app.token })).toEqual({ status: 200, again: true });
    expect(Date.now() - asked).toBeGreaterThan(5500);
  } finally { agent.destroy(); }
});

it("says a step at once and its progress twice a second, and nothing of a pipe that is gone", () => {
  const lines: string[] = [], tell = managedProgress("d", (line) => { lines.push(line); });
  for (let done = 0; done < 100; done++) tell({ step: "restore", done, total: 100 });
  tell({ step: "restore", done: 100, total: 100, quiet: 60 });
  tell({ step: "exchange" });
  expect(lines.map((line) => JSON.parse(line.replace("SOLUM_MANAGED_PROGRESS ", "")))).toEqual([
    { version: 1, digest: "d", step: "restore", done: 0, total: 100 }, { version: 1, digest: "d", step: "restore", done: 100, total: 100, quiet: 60 }, { version: 1, digest: "d", step: "exchange" },
  ]);
  expect(() => managedProgress("d", () => { throw new Error("EPIPE"); })({ step: "open" })).not.toThrow();
});
