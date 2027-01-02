import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OneDb, workspaceKey, type TaskAdmissionRequest } from "@solum/core";
import { freePort } from "../../../scripts/testing/free-port.mjs";
import { runnable } from "../../../scripts/testing/stand-in.mjs";
import { signal as send, stoppable, surroundings } from "../../../scripts/testing/stoppable.mjs";
import { MANAGED_HTTP_HEADER, MANAGED_NONCE_HEADER } from "./managedLaunch.js";

vi.setConfig({ hookTimeout: 30_000, testTimeout: 60_000 });

let dir: string, bin: string, workspace: string, port: number, token: string, key: string, log: string, daemon: ChildProcess | undefined;
const cwd = join(import.meta.dirname, "..");
const env = () => ({ ...surroundings, PATH: bin, HOME: dir, USERPROFILE: dir, TMPDIR: dir, TZ: "Asia/Seoul", SOLUM_WORKSPACE_DIR: workspace, SOLUM_PORT: String(port), OLLAMA_HOST: "127.0.0.1:1" });

/** The real solumd, begun as the app begins it. The file `asleep` says how long its computer has slept, which it reads each time that it looks at a clock. */
async function start() {
  log = "";
  const challenge = randomBytes(32).toString("hex");
  token = createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex");
  daemon = spawn(process.execPath, ["--no-warnings", ...stoppable.args, "--import", pathToFileURL(join(dir, "clock.mjs")).href, "--import", "tsx", "src/server.ts"], { cwd, stdio: ["pipe", "pipe", "pipe", ...stoppable.stdio], env: { ...env(), SOLUM_MANAGED_LAUNCH: "1" } });
  for (const stream of [daemon.stdout!, daemon.stderr!]) stream.on("data", (part) => { log += part; });
  daemon.stdin!.end(challenge + "\n");
  await vi.waitFor(() => { if (!log.includes("listening on")) throw new Error(`solumd is not ready: ${log}`); }, { timeout: 20_000, interval: 50 });
}
async function end(signal: NodeJS.Signals) {
  if (!daemon || daemon.exitCode !== null || daemon.signalCode !== null) return;
  const gone = once(daemon, "exit");
  send(daemon, signal);
  await gone;
}
/** With the proof of the app, which counts for one connection. */
async function call(method: string, path: string, body?: unknown): Promise<{ status?: number; data: any }> {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const ask = (method: string, path: string, headers: Record<string, string>, text?: string) => new Promise<{ status?: number; data: any }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method, headers, agent }, (res) => {
      let said = "";
      res.on("data", (chunk) => { said += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, data: said ? JSON.parse(said) : undefined }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(text);
  });
  try {
    expect((await ask("GET", "/api/managed-proof", { [MANAGED_NONCE_HEADER]: randomBytes(32).toString("hex") })).status).toBe(204);
    const text = body === undefined ? undefined : JSON.stringify(body);
    return await ask(method, path, { [MANAGED_HTTP_HEADER]: token, "X-Solum-Request": "1", "X-Solum-Workspace": key, ...(text !== undefined && { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(text)) }) }, text);
  } finally { agent.destroy(); }
}
const request = (submissionId: string, deadlineMs: number, chain = false): TaskAdmissionRequest => {
  const said = `Synthetic task ${submissionId}`, inputs = [{ kind: "direct_request" as const, id: submissionId, digest: createHash("sha256").update(said).digest("hex") }];
  const route = { destination: { model: "claude", place: { at: "provider" as const, name: "Claude" } }, fallback: [], inputs, budget: { maxTokens: 100, maxCostMicros: 1000 } };
  const workers = ["one", "two"].slice(0, chain ? 2 : 1).map((id, index) => ({ id, role: id, instruction: `${submissionId} ${id}`, dependsOn: index ? ["one"] : [], deadlineMs, ...route }));
  return { submissionId, title: said, request: said, plan: { main: route, workers, maxConcurrent: 1, budget: { maxTokens: 300, maxCostMicros: 3000 }, localOnly: false } };
};
const admit = async (name: string, deadlineMs = 60_000, chain = false): Promise<string> => { const { status, data } = await call("POST", "/api/task-runs", request(name, deadlineMs, chain)); expect(status, JSON.stringify(data)).toBe(200); return data.run?.id ?? data.id; };
const look = async (id: string) => (await call("GET", `/api/task-runs/${id}`)).data;
const begin = async (id: string) => call("POST", `/api/task-runs/${id}/start`, { payloadDigests: (await look(id)).payloads.map(({ digest }: any) => digest), acceptsSoftBudget: true });
/** Every request that a stand-in got, by what it was asked to do. */
const asked = () => existsSync(join(bin, "asked")) ? readFileSync(join(bin, "asked"), "utf8").split("\n").filter(Boolean) : [];
const told = async () => (await call("GET", "/api/notices")).data.notices.filter(({ kind }: any) => kind === "task_ended" || kind === "stopped");
const pids = () => existsSync(join(bin, "pids")) ? readFileSync(join(bin, "pids"), "utf8").split("\n").filter(Boolean).map(Number) : [];
const lives = (pid: number) => { try { process.kill(pid, 0); return !/^State:\s+Z/m.test(existsSync(`/proc/${pid}/status`) ? readFileSync(`/proc/${pid}/status`, "utf8") : ""); } catch { return false; } };
/** Straight from the disk, while solumd is not there. */
function rows(id: string) {
  const db = new OneDb({ workspaceDir: workspace });
  try {
    return { start: db.sqlite.prepare("SELECT * FROM task_api_starts WHERE run_id = ?").get(id)!, tokens: db.sqlite.prepare("SELECT model, reserved_tokens FROM task_api_tokens WHERE run_id = ?").all(id), workers: db.sqlite.prepare("SELECT * FROM task_dispatch_workers WHERE run_id = ? ORDER BY ordinal").all(id) };
  } finally { db.close(); }
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-task-recovery-"));
  bin = join(dir, "bin"); workspace = join(dir, "workspace");
  mkdirSync(bin);
  writeFileSync(join(dir, "clock.mjs"), `import os from "node:os"; import { readFileSync } from "node:fs";
const slept = () => { try { return Number(readFileSync(${JSON.stringify(join(dir, "asleep"))}, "utf8")) || 0; } catch { return 0; } };
const Real = Date, up = os.uptime;
os.uptime = () => up() + slept() / 1000;
globalThis.Date = class extends Real { constructor(...args) { args.length ? super(...args) : super(Real.now() + slept()); } static now() { return Real.now() + slept(); } };`);
  // It writes down that it was asked, and answers once the file with the name of the Task is there. Nothing but SIGKILL ends it before.
  writeFileSync(join(bin, "claude"), `#!${process.execPath}
if (process.argv.includes("--help")) { console.log("--model <model>"); process.exit(0); }
const fs = require("node:fs"), dir = ${JSON.stringify(bin)}, said = JSON.parse(fs.readFileSync(0, "utf8")).instruction, name = said.split(" ")[0];
process.on("SIGTERM", () => {});
fs.appendFileSync(dir + "/pids", process.pid + "\\n"); fs.appendFileSync(dir + "/asked", said + "\\n");
const lost = dir + "/lost-" + name;
const look = setInterval(() => {
  if (fs.existsSync(lost)) {
    const reason = fs.readFileSync(lost, "utf8"); fs.rmSync(lost); clearInterval(look);
    console.log(JSON.stringify({ type: "result", is_error: true, result: reason, usage: { input_tokens: 0, output_tokens: 0 }, total_cost_usd: 0 })); process.exitCode = 1;
  } else if (fs.existsSync(dir + "/go-" + name)) { clearInterval(look); console.log(JSON.stringify({ type: "result", is_error: false, result: "Done: " + said, usage: { input_tokens: 2, output_tokens: 1 }, total_cost_usd: 0.000002 })); }
}, 20);
setTimeout(() => process.exit(9), 60_000).unref();`);
  runnable(join(bin, "claude"));
  port = await freePort();
  const db = new OneDb({ workspaceDir: workspace });
  key = workspaceKey(db);
  db.close();
  await start();
});
afterEach(async () => {
  await end("SIGKILL");
  // Only programs that this test has started.
  for (const pid of pids()) if (lives(pid)) process.kill(pid, "SIGKILL");
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

it("settles a Task that was cut off by a crash: interrupted, told once, nothing sent twice, others start, and the user can have it run again", async () => {
  const old = await admit("old", 9_000, true), running = begin(old).catch(() => "gone");
  await vi.waitFor(() => expect(asked()).toEqual(["old one"]), { timeout: 10_000 });
  await end("SIGKILL");
  expect(await running).toBe("gone");
  const before = rows(old);
  expect(before.start).toMatchObject({ state: "running", reserved_cost: 3000, finished_at: null });

  await start();
  const seen = await look(old);
  expect(seen).toMatchObject({ start: "finished", interrupted: true, again: true, workerSummary: { sending: 0, held: 2 }, dispatch: { workers: [{ state: "held", reason: "interrupted" }, { state: "held", reason: "interrupted" }] } });
  // The notice about the crash names it, so it has none of its own.
  const [stop, ...more] = await told();
  expect(stop).toMatchObject({ kind: "stopped", seen: false, work: [{ kind: "task", title: "Synthetic task old" }] });
  expect(more).toEqual([]);
  // Another Task does not wait, although the program of the old one still goes on.
  // On Windows Node ends what it has started itself when it is ended, though not in the same moment.
  if (process.platform !== "win32") expect(lives(pids()[0]!)).toBe(true);
  else await vi.waitFor(() => expect(lives(pids()[0]!)).toBe(false), { timeout: 10_000 });
  writeFileSync(join(bin, "go-new"), "");
  const next = await admit("new");
  expect((await look(next)).startBlocker).toBeUndefined();
  expect((await begin(next)).data).toMatchObject({ start: "finished", dispatch: { workers: [{ state: "succeeded", result: "Done: new one" }] } });
  // What the old program still says reaches nobody.
  writeFileSync(join(bin, "go-old"), "");
  await vi.waitFor(() => expect(lives(pids()[0]!)).toBe(false), { timeout: 5_000 });
  expect(await look(old)).toMatchObject({ interrupted: true, workerSummary: { succeeded: 0 } });

  // The app shows the notice about the crash, and the user closes it.
  for (const as of ["told", "closed"]) expect((await call("PUT", "/api/recovery/stop", { id: stop.id.slice("stop:".length), as })).status).toBe(200);
  await call("POST", "/api/notices/seen", { ids: [`task:${next}`] });
  await end("SIGKILL");
  const after = rows(old);
  expect(after.start).toMatchObject({ state: "finished", cut_off: 1, reserved_cost: 3000 });
  expect(after.tokens).toEqual(before.tokens);
  expect(after.workers.map(({ reserved_tokens, reserved_cost_micros }) => [reserved_tokens, reserved_cost_micros])).toEqual(before.workers.map(({ reserved_tokens, reserved_cost_micros }) => [reserved_tokens, reserved_cost_micros]));
  await start();
  // The second stop has cut nothing off and takes the place of the first. The old Task is in the bell now, and no news.
  expect((await told()).filter(({ seen }: any) => !seen)).toMatchObject([{ kind: "stopped", work: [] }]);
  expect((await told()).find(({ id }: any) => id === `task:${old}`)).toMatchObject({ outcome: "interrupted", seen: true, at: after.start.finished_at });

  expect(asked()).toEqual(["old one", "new one"]);
  // Two stops one after the other have Solum ask about safe mode, in which no Task starts.
  expect((await call("POST", `/api/task-runs/${old}/again`, {})).data.error).toContain("safe mode");
  await call("PUT", "/api/recovery/safe-mode", { on: false });
  expect((await call("POST", `/api/task-runs/${old}/again`, {})).data).toMatchObject({ start: "running" });
  await vi.waitFor(async () => expect(await look(old)).toMatchObject({ start: "finished", workerSummary: { succeeded: 2 } }), { timeout: 10_000 });
  expect((await told()).filter(({ kind }: any) => kind === "task_ended").map(({ id, outcome }: any) => [id, outcome]).sort()).toEqual([[`task:${next}`, "done"], [`task:${old}:1`, "done"]].sort());
  expect(asked()).toEqual(["old one", "new one", "old one", "old two"]);
});

it("says the same after an ordinary quit while a program ignores that it should end, and leaves no program behind", async () => {
  const old = await admit("old"), running = begin(old).catch(() => "gone");
  await vi.waitFor(() => expect(asked()).toEqual(["old one"]), { timeout: 10_000 });
  await end("SIGTERM");
  await running;
  await vi.waitFor(() => expect(lives(pids()[0]!)).toBe(false), { timeout: 5_000 });
  await start();
  expect(await look(old)).toMatchObject({ start: "finished", interrupted: true, again: true });
  expect(await told()).toMatchObject([{ id: `task:${old}`, outcome: "interrupted" }]);
  writeFileSync(join(bin, "go-new"), "");
  expect((await begin(await admit("new"))).data.start).toBe("finished");
  expect(asked()).toEqual(["old one", "new one"]);
});

it("goes on after an hour of sleep, and a program without the lock changes nothing meanwhile", async () => {
  const run = await admit("night", 30_000, true), running = begin(run);
  await vi.waitFor(() => expect(asked()).toEqual(["night one"]), { timeout: 10_000 });
  writeFileSync(join(dir, "asleep"), String(3_600_000));
  // `solum-mcp` opens the same workspace, for another program of the user.
  const mcp = spawn(process.execPath, ["--no-warnings", "--import", pathToFileURL(join(dir, "clock.mjs")).href, "--import", "tsx", "src/mcpStdio.ts"], { cwd, stdio: ["pipe", "pipe", "inherit"], env: env() });
  try {
    let said = "";
    mcp.stdout.on("data", (part) => { said += part; });
    mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } }) + "\n");
    await vi.waitFor(() => expect(said).toContain('"id":1'), { timeout: 20_000 });
    expect(rows(run).start).toMatchObject({ state: "running", cut_off: 0 });
    expect(rows(run).workers[0]).toMatchObject({ state: "sending" });
  } finally { const gone = once(mcp, "exit"); mcp.kill("SIGKILL"); await gone; }
  expect((await look(run)).dispatch.workers[0].state).toBe("sending");
  writeFileSync(join(bin, "go-night"), "");
  const { data } = await running;
  expect(data).toMatchObject({ start: "finished", dispatch: { workers: [{ state: "succeeded", late: false, asleep: { to: expect.any(Number) } }, { state: "succeeded" }] } });
  expect(data.dispatch.workers[0].asleep.to - data.dispatch.workers[0].asleep.from).toBeGreaterThanOrEqual(3_600_000);
  expect(asked()).toEqual(["night one", "night two"]);
});

it("asks again after a sleep only when the name of the service was not found, and says so when the connection broke off", async () => {
  const lost = async (name: string, reason: string) => {
    const run = await admit(name, 60_000), running = begin(run);
    await vi.waitFor(() => expect(asked()).toContain(`${name} one`), { timeout: 10_000 });
    writeFileSync(join(dir, "asleep"), String((Number(existsSync(join(dir, "asleep")) && readFileSync(join(dir, "asleep"), "utf8")) || 0) + 600_000));
    writeFileSync(join(bin, "lost-" + name), reason);
    writeFileSync(join(bin, "go-" + name), "");
    return (await running).data;
  };
  expect(await lost("nobody", "API Error: Unable to connect to API (ENOTFOUND)")).toMatchObject({ start: "finished", dispatch: { workers: [{ state: "succeeded", askedAgain: true, reserved: { tokens: 100, costMicros: 1000 } }] } });
  expect(await lost("maybe", "API Error: Connection error (ECONNRESET)")).toMatchObject({ start: "finished", again: true, dispatch: { workers: [{ state: "failed", reason: "no_answer", asleep: { from: expect.any(Number) } }] } });
  expect(asked()).toEqual(["nobody one", "nobody one", "maybe one"]);
});
