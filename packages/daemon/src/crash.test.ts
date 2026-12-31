import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runnable } from "../../../scripts/testing/stand-in.mjs";
import { signal as send, stoppable, surroundings } from "../../../scripts/testing/stoppable.mjs";

/** The real solumd as the app starts it, so that it can be ended in every way (#724). */
vi.setConfig({ hookTimeout: 30_000, testTimeout: 90_000 });

let dir: string, bin: string, port: number, token: string, workspaceKey: string, daemon: ChildProcess | undefined, log: string;
const NAME = "Ada Example", KEY = "sk-made-up-0123456789abcdef";

async function start() {
  log = "";
  const challenge = randomBytes(32).toString("hex");
  token = createHash("sha256").update("solum-managed-http-v1\0").update(challenge, "ascii").digest("hex");
  daemon = spawn(process.execPath, ["--no-warnings", ...stoppable.args, "--import", "tsx", "src/server.ts"], {
    cwd: join(import.meta.dirname, ".."), stdio: ["pipe", "pipe", "pipe", ...stoppable.stdio],
    env: { ...surroundings, PATH: bin, HOME: dir, USERPROFILE: dir, TMPDIR: dir, TEMP: dir, SOLUM_WORKSPACE_DIR: join(dir, "workspace"), SOLUM_PORT: String(port), OLLAMA_HOST: "127.0.0.1:1", SOLUM_MANAGED_LAUNCH: "1", SOLUM_CREDENTIALS: "file" },
  });
  for (const stream of [daemon.stdout!, daemon.stderr!]) stream.on("data", (part) => { log += part; });
  daemon.stdin!.on("error", () => {});
  daemon.stdin!.end(challenge + "\n");
  const running = daemon;
  await vi.waitFor(() => { if (!log.includes("listening on") && running.exitCode === null) throw new Error(`solumd is not ready: ${log}`); }, { timeout: 20_000, interval: 50 });
  if (running.exitCode !== null) return false;
  workspaceKey = (await call("GET", "/api/bootstrap")).data.workspaceKey;
  return true;
}
const over = () => !daemon || daemon.exitCode !== null || daemon.signalCode !== null;
async function end(signal: NodeJS.Signals) {
  if (over()) return;
  const gone = once(daemon!, "exit");
  send(daemon!, signal);
  await gone;
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-crash-"));
  bin = join(dir, "bin");
  mkdirSync(bin);
  // It says that it was asked, and never answers.
  for (const name of ["claude", "codex"]) {
    writeFileSync(join(bin, name), `#!${process.execPath}
      const fs = require("node:fs");
      if (process.argv.some((word) => /^(--help|--version|auth|login)$/.test(word))) { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }
      fs.appendFileSync(${JSON.stringify(join(bin, "asked"))}, fs.readFileSync(0, "utf8").replaceAll("\\n", " ") + "\\n");
      setTimeout(() => {}, 60_000);`);
    runnable(join(bin, name));
  }
  const free = createServer().listen(0, "127.0.0.1");
  await once(free, "listening");
  port = (free.address() as AddressInfo).port;
  await new Promise((done) => free.close(done));
});
afterEach(async () => {
  await end("SIGKILL");
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

/** On the one connection that solumd has proved itself on. */
async function call(method: string, route: string, body?: unknown): Promise<{ status: number; data: any }> {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const send = (method: string, path: string, headers: Record<string, string>, text?: string) => new Promise<{ status: number; text: string }>((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port, method, path, agent, headers }, (response) => {
      let answer = "";
      response.setEncoding("utf8").on("data", (part) => { answer += part; }).on("end", () => resolve({ status: response.statusCode!, text: answer })).on("error", reject);
    });
    request.on("error", reject).end(text);
  });
  try {
    await send("GET", "/api/managed-proof", { "X-Solum-Managed-Nonce": randomBytes(32).toString("hex") });
    const answer = await send(method, route, {
      "X-Solum-Managed-Token": token, "Content-Type": "application/json", "X-Solum-Request": "1", ...(workspaceKey && { "X-Solum-Workspace": workspaceKey }),
    }, body === undefined ? undefined : JSON.stringify(body));
    return { status: answer.status, data: answer.text ? JSON.parse(answer.text) : undefined };
  } finally { agent.destroy(); }
}
const ok = async (method: string, route: string, body?: unknown) => {
  const { status, data } = await call(method, route, body);
  expect(status, `${method} ${route}: ${JSON.stringify(data)}`).toBe(200);
  return data;
};
const recovery = async () => (await ok("GET", "/api/recovery")).recovery;
const asked = () => (existsSync(join(bin, "asked")) ? readFileSync(join(bin, "asked"), "utf8").trim().split("\n") : []);
const bell = async () => (await ok("GET", "/api/notices")).notices as { id: string; kind: string; seen: boolean; work?: unknown[] }[];
const files = () => readdirSync(join(dir, "workspace", "recovery")).map((name) => readFileSync(join(dir, "workspace", "recovery", name), "utf8")).join("\n");

const plan = () => {
  const request = "Synthetic direct task", ref = { kind: "direct_request", id: "one", digest: createHash("sha256").update(request).digest("hex") };
  const route = (model: string, name: string) => ({ destination: { model, place: { at: "provider", name } }, fallback: [], inputs: [ref], budget: { maxTokens: 100, maxCostMicros: 1000 } });
  return {
    submissionId: "one", title: "Compare the offers", request,
    plan: { main: route("claude", "Claude"), workers: [{ id: "0", role: "fixture", instruction: "Synthetic instruction", dependsOn: [], deadlineMs: 60_000, ...route("claude", "Claude") }], maxConcurrent: 1, budget: { maxTokens: 300, maxCostMicros: 3000 }, localOnly: false },
  };
};

describe("after solumd was killed", () => {
  it("the next start names the question, the Task and the jobs that were cut off once, and starts none of them again", async () => {
    await start();
    await ok("PATCH", "/api/settings", { general: { onboardingCompleted: true }, models: { monthlyBudgetUsd: 1 } });
    // A Task.
    const task = await ok("POST", "/api/task-runs", plan()), run = await ok("GET", `/api/task-runs/${task.id}`);
    void call("POST", `/api/task-runs/${task.id}/start`, { payloadDigests: run.payloads.map(({ digest }: { digest: string }) => digest), acceptsSoftBudget: true }).catch(() => {});
    await vi.waitFor(() => expect(asked()).toHaveLength(1), { timeout: 15_000 });
    // A job with a step that asks a model.
    const { pipeline } = await ok("GET", "/api/scheduler/nightly_maintenance/pipeline");
    await ok("PUT", "/api/scheduler/nightly_maintenance/pipeline", { version: pipeline.version, steps: [{ kind: "prompt", enabled: true, onFailure: "stop", prompt: { name: "Words", prompt: "One kind sentence.", modelId: "claude" } }] });
    void call("POST", "/api/scheduler/nightly_maintenance/run", {}).catch(() => {});
    await vi.waitFor(() => expect(asked()).toHaveLength(2), { timeout: 15_000 });
    // A job of the user.
    const wish = { name: "Look at the lease", prompt: "What is due?", modelId: "claude", onDevice: false, schedule: "0 8 * * *", timeZone: "", reads: { records: false, memory: false }, result: { note: true, notice: true } };
    const { job: own } = await ok("POST", "/api/scheduler/own", { job: wish, yes: (await ok("POST", "/api/scheduler/own/preview", { job: wish })).preview.yes });
    void call("POST", `/api/scheduler/${own.id}/run`, {}).catch(() => {});
    await vi.waitFor(() => expect(asked()).toHaveLength(3), { timeout: 15_000 });
    // A question in Home.
    const { draft } = await ok("GET", "/api/home/conversation"), question = "What did we agree with the landlord?";
    const saved = await ok("PATCH", "/api/home/draft", { value: question, onDevice: false, attachmentIds: [], expectedRevision: draft.revision, modelId: "claude" });
    void call("POST", "/api/home/ask", { message: question, onDevice: false, attachmentIds: [], expectedRevision: saved.draft.revision, modelId: "claude" }).catch(() => {});
    await vi.waitFor(() => expect(asked()).toHaveLength(4), { timeout: 15_000 });

    await end("SIGKILL");
    const before = asked().length;
    await start();
    const { stop, crashes, safeMode, errors } = await recovery();
    expect(stop).toMatchObject({ tell: true, closed: false, at: expect.any(String) });
    expect(stop.work).toEqual([
      { kind: "home", title: question },
      { kind: "task", recordId: task.recordId, title: "Compare the offers" },
      { kind: "job", job: { id: "nightly_maintenance", type: "nightly_maintenance", name: expect.any(String) } },
      { kind: "job", job: { id: own.id, type: "own", name: "Look at the lease" } },
    ]);
    // A kill leaves no reason, and one alone is no question about safe mode.
    expect(crashes).toHaveLength(1);
    expect(crashes[0]).not.toHaveProperty("reason");
    expect({ safeMode, errors }).toEqual({ safeMode: { on: false }, errors: [] });
    // The bell has one entry for all of it, and the failed run is not told a second time.
    expect(await bell()).toMatchObject([{ id: `stop:${stop.id}`, kind: "stopped", seen: false, work: stop.work }]);
    // The names stay in One DB.
    expect(files()).not.toMatch(/landlord|offers|lease/);
    // The question is back in the field, and is not sent by itself.
    expect(await ok("GET", "/api/home/conversation")).toMatchObject({ draft: { value: question }, active: { phase: "interrupted" } });
    await ok("PUT", "/api/recovery/stop", { id: stop.id, as: "told" });
    // The scheduler has looked by then.
    await new Promise((done) => setTimeout(done, 1500));
    expect(asked()).toHaveLength(before);
    expect((await recovery()).stop.tell).toBe(true);

    // It was told in that run. A later start keeps it behind the bell only.
    await end("SIGTERM");
    await start();
    expect((await recovery()).stop).toMatchObject({ id: stop.id, tell: false });
    expect((await recovery()).crashes).toHaveLength(1);
    expect((await bell()).filter(({ kind }) => kind === "stopped")).toMatchObject([{ seen: false }]);
    await ok("PUT", "/api/recovery/stop", { id: stop.id, as: "closed" });
    expect((await bell()).filter(({ kind }) => kind === "stopped")).toMatchObject([{ seen: true }]);
    expect(asked()).toHaveLength(before);
  });

  it("a stop in good order leaves nothing to tell, also when it ends work or takes too long", async () => {
    await start();
    await ok("PATCH", "/api/settings", { general: { onboardingCompleted: true } });
    await end("SIGTERM");
    await start();
    expect(await recovery()).toMatchObject({ uncleanShutdown: false, crashes: [] });
    expect((await recovery()).stop).toBeUndefined();
    expect(await bell()).toEqual([]);
    // Asked to end, and killed right after by an app that does not wait. Only the marker itself counts, not the file it is made from.
    send(daemon!, "SIGTERM");
    await vi.waitFor(() => expect(over() || /"quit": ?true/.test(readFileSync(join(dir, "workspace", "recovery", "run.json"), "utf8"))).toBe(true), { interval: 1 });
    await end("SIGKILL");
    await start();
    expect(await recovery()).toMatchObject({ uncleanShutdown: false, crashes: [] });
    expect((await recovery()).stop).toBeUndefined();
  });
});

describe("an error that nobody handles", () => {
  /** A memory plugin runs in solumd itself, so it can take that with it. */
  const plugin = (name: string, code: string) => {
    const folder = join(dir, name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "solum-memory.json"), JSON.stringify({ id: "bad", name: "Bad", main: "index.mjs" }));
    writeFileSync(join(folder, "index.mjs"), readFileSync(join(import.meta.dirname, "../../../examples/memory-plugin/index.mjs"), "utf8") + "\n" + code);
    return folder;
  };

  it("in a plugin at every start: the log and the report have its kind and place and nothing of its text, and the third start asks about safe mode before the plugin runs", async () => {
    const folder = plugin(NAME, `import { existsSync } from "node:fs";
      if (existsSync(${JSON.stringify(join(dir, "crash"))})) setTimeout(() => { throw new TypeError(${JSON.stringify(`${NAME} ${KEY}`)}); }, 300);`);
    await start();
    await ok("PATCH", "/api/settings", { general: { onboardingCompleted: true } });
    await ok("POST", "/api/memory/plugins", { dirPath: folder });
    writeFileSync(join(dir, "crash"), "");
    await end("SIGTERM");
    for (let time = 1; time <= 2; time++) {
      await start().catch(() => false);
      await vi.waitFor(() => expect(over()).toBe(true), { timeout: 15_000 });
      expect(daemon!.exitCode).not.toBe(0);
      // Whoever started it by hand still sees everything.
      expect(log).toContain(KEY);
    }

    expect(await start()).toBe(true);
    await new Promise((done) => setTimeout(done, 800));
    const held = await recovery(), reason = { kind: "TypeError", place: "outside", version: "0.1.0" };
    expect(held).toMatchObject({ safeMode: { on: true, source: "question" }, restartRequired: false, crashes: [{ reason }, { reason }], errors: [{ ...reason, fatal: true, count: 2 }] });
    expect(held.stop).toMatchObject({ work: [], reason });
    const { report } = await ok("POST", "/api/problem-report", { parts: ["stops"] });
    expect(report).toContain("Error that ended it: TypeError at outside, version 0.1.0, 2 times");
    expect(report.match(/Stopped without a clean end: .*TypeError at outside/g)).toHaveLength(2);
    for (const text of [report, files(), JSON.stringify(held)]) for (const secret of [NAME, "Ada", KEY, dir]) expect(text).not.toContain(secret);

    // The yes stays for the next starts, and the no starts everything again.
    expect((await ok("PUT", "/api/recovery/safe-mode", { on: true })).recovery.safeMode).toMatchObject({ on: true, source: "file" });
    await end("SIGTERM");
    expect(await start()).toBe(true);
    expect((await recovery()).safeMode).toMatchObject({ on: true, source: "file" });
    rmSync(join(dir, "crash"));
    expect((await ok("PUT", "/api/recovery/safe-mode", { on: false })).recovery.safeMode).toEqual({ on: false });
    expect((await ok("DELETE", "/api/recovery/crashes")).recovery).toMatchObject({ crashes: [], errors: [] });
  });

  it("before solumd is ready leaves its kind and place for the window that says so", async () => {
    await start();
    await end("SIGTERM");
    // One DB is a folder now, so solumd cannot start.
    for (const name of readdirSync(join(dir, "workspace"))) if (name.startsWith("solum.db")) rmSync(join(dir, "workspace", name));
    mkdirSync(join(dir, "workspace", "solum.db"));
    expect(await start()).toBe(false);
    const last = JSON.parse(readFileSync(join(dir, "workspace", "recovery", "last-error.json"), "utf8"));
    expect(last).toEqual({ at: expect.any(String), kind: "Error", code: expect.any(String), place: expect.stringMatching(/^(core|daemon)\/[\w/]+\.ts:\d+:\d+$/), version: "0.1.0" });
  });
});
