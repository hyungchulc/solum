import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runnable } from "../../../scripts/testing/stand-in.mjs";
import { signal as send, stoppable, surroundings } from "../../../scripts/testing/stoppable.mjs";

// beforeEach starts the real solumd, which start() waits up to 15 s for to listen (and afterEach ends it): the
// 10 s hook default cuts that wait short when the runner is busy.
vi.setConfig({ hookTimeout: 30_000 });

let dir: string, bin: string, url: string, port: number, daemon: ChildProcess | undefined, log: string;

/** The real solumd, so that it can be ended in every way. */
async function start() {
  log = "";
  daemon = spawn(process.execPath, ["--no-warnings", ...stoppable.args, "--import", "tsx", "src/server.ts"], {
    cwd: join(import.meta.dirname, ".."), stdio: ["ignore", "pipe", "pipe", ...stoppable.stdio],
    env: { ...surroundings, PATH: bin, HOME: dir, USERPROFILE: dir, TMPDIR: dir, TEMP: dir, SOLUM_WORKSPACE_DIR: join(dir, "workspace"), SOLUM_PORT: String(port), OLLAMA_HOST: "127.0.0.1:1" },
  });
  for (const stream of [daemon.stdout!, daemon.stderr!]) stream.on("data", (part) => { log += part; });
  await vi.waitFor(() => { if (!log.includes("listening on")) throw new Error(`solumd is not ready: ${log}`); }, { timeout: 15_000, interval: 50 });
}
async function end(signal: NodeJS.Signals) {
  if (!daemon || daemon.exitCode !== null || daemon.signalCode !== null) return;
  const gone = once(daemon, "exit");
  send(daemon, signal);
  await gone;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-pipeline-routes-"));
  bin = join(dir, "bin");
  mkdirSync(bin);
  // Waits as long as there is the file `hold`.
  writeFileSync(join(bin, "claude"), `#!${process.execPath}
    const fs = require("node:fs"), dir = ${JSON.stringify(bin)};
    fs.appendFileSync(dir + "/asked", fs.readFileSync(0, "utf8") + "\\n");
    while (fs.existsSync(dir + "/hold")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    console.log(JSON.stringify({ type: "result", is_error: false, result: "PRIVATE ANSWER" }));`);
  runnable(join(bin, "claude"));
  const free = createServer().listen(0, "127.0.0.1");
  await once(free, "listening");
  port = (free.address() as AddressInfo).port;
  await new Promise((done) => free.close(done));
  url = `http://127.0.0.1:${port}`;
  await start();
});
afterEach(async () => {
  rmSync(join(bin, "hold"), { force: true });
  await end("SIGKILL");
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(url + route, { method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() as any };
}
/** The brief of the morning comes at eight, also in the middle of a test. */
const notices = async () => (await call("GET", "/api/notices")).data.notices.filter(({ kind }: any) => kind !== "brief");
const NIGHTLY = "/api/scheduler/nightly_maintenance";
const step = (kind: string, more: object = {}) => ({ kind, enabled: true, onFailure: "stop", ...more });
const prompt = step("prompt", { prompt: { name: "Words", prompt: "One kind sentence.", modelId: "claude" } });
const save = async (...steps: object[]) => call("PUT", `${NIGHTLY}/pipeline`, { version: (await call("GET", `${NIGHTLY}/pipeline`)).data.pipeline.version, steps });
const asked = () => (existsSync(join(bin, "asked")) ? readFileSync(join(bin, "asked"), "utf8").trim().split("\n") : []);
const hold = () => writeFileSync(join(bin, "hold"), "");

it("shows, changes and resets the steps, and refuses what is wrong or from before", async () => {
  const { data: { pipeline, catalog } } = await call("GET", `${NIGHTLY}/pipeline`);
  expect(pipeline).toMatchObject({ version: 1, isDefault: true, running: null });
  expect(catalog.map(({ kind }: { kind: string }) => kind)).toContain("forest_check");
  expect((await call("GET", "/api/scheduler/brief/pipeline")).status).toBe(404);
  expect((await call("PUT", "/api/scheduler/missing/pipeline", { version: 1, steps: [] })).status).toBe(404);
  const moved = [...pipeline.steps.slice(1), pipeline.steps[0]];
  expect((await call("PUT", `${NIGHTLY}/pipeline`, { version: 1, steps: moved })).data.pipeline).toMatchObject({ version: 2, isDefault: false });
  expect(await call("PUT", `${NIGHTLY}/pipeline`, { version: 1, steps: [] })).toMatchObject({ status: 409, data: { text: { key: expect.stringMatching(/^Stale steps/) } } });
  expect(await call("PUT", `${NIGHTLY}/pipeline`, { version: 2, steps: [step("propose_highlights")] })).toMatchObject({ status: 400, data: { text: { params: { step: { key: "Propose highlights" } } } } });
  for (const body of [{ steps: [] }, { version: 2 }, { version: "x", steps: [] }, { version: 2, steps: [step("shell")] }]) expect((await call("PUT", `${NIGHTLY}/pipeline`, body)).status).toBe(400);
  expect((await call("POST", `${NIGHTLY}/pipeline/reset`, { version: 1 })).status).toBe(409);
  expect((await call("POST", `${NIGHTLY}/pipeline/reset`, { version: 2 })).data.pipeline).toMatchObject({ version: 3, isDefault: true });
  expect((await call("POST", `${NIGHTLY}/stop`)).status).toBe(409);
  // It lasts.
  await save(step("old_trash")); await end("SIGTERM"); await start();
  expect((await call("GET", `${NIGHTLY}/pipeline`)).data.pipeline).toMatchObject({ version: 4, steps: [{ kind: "old_trash" }] });
}, 40_000);

it("keeps the answer of a prompt with its run, where no list and no agent has it, and stops a run", async () => {
  expect((await save(prompt, step("old_trash"))).status).toBe(200);
  const { data: { run } } = await call("POST", `${NIGHTLY}/run`);
  expect(run).toMatchObject({ status: "ok", steps: 2 });
  expect((await call("GET", `${NIGHTLY}/runs/${run.id}`)).data.detail.steps[0]).toMatchObject({ log: "PRIVATE ANSWER", state: "ok" });
  expect((await call("GET", `/api/scheduler/brief/runs/${run.id}`)).status).toBe(404);
  const agent = await call("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "scheduler_list", arguments: {} } });
  expect(agent.data.result.structuredContent.runs).toHaveLength(1);
  for (const data of [agent.data, (await call("GET", "/api/bootstrap")).data, (await call("GET", `${NIGHTLY}/runs`)).data]) expect(JSON.stringify(data)).not.toMatch(/PRIVATE|kind sentence/);
  expect((await call("GET", "/api/sent?usedFor=scheduled_prompt")).data.entries).toMatchObject([{ name: "claude", parts: [{ kind: "message" }] }]);

  hold();
  const running = call("POST", `${NIGHTLY}/run`);
  await vi.waitFor(() => expect(asked()).toHaveLength(2), { timeout: 20_000 });
  expect((await call("GET", `${NIGHTLY}/pipeline`)).data.pipeline.running.steps).toMatchObject([{ state: "running" }, { state: "skipped" }]);
  expect((await call("POST", `${NIGHTLY}/stop`)).data).toEqual({ stopping: true });
  expect((await running).data.run).toMatchObject({ status: "stopped" });
  expect(await notices()).toEqual([]);
}, 40_000);

it.each([["is killed", "SIGKILL", "interrupted"], ["is asked to end", "SIGTERM", "interrupted"]] as const)("says which steps were done when solumd %s in the middle, and repeats nothing", async (_, signal, state) => {
  // Two programs of models work at one time in a night, so the third prompt is still waiting.
  await save(step("answer_eval"), prompt, prompt, prompt);
  hold();
  void call("POST", `${NIGHTLY}/run`).catch(() => {});
  await vi.waitFor(() => expect(asked()).toHaveLength(2), { timeout: 5000 });
  await end(signal);
  rmSync(join(bin, "hold"));
  await start();
  const { data: { runs } } = await call("GET", `${NIGHTLY}/runs`);
  expect(runs).toMatchObject([{ status: "error", steps: 4, summary: expect.stringMatching(/in the middle of this run\.\nFinished steps: 1 of 4\./) }]);
  expect((await call("GET", `${NIGHTLY}/runs/${runs[0].id}`)).data.detail.steps.map((item: { state: string }) => item.state)).toEqual(["ok", state, state, "not_run"]);
  expect((await call("GET", `${NIGHTLY}/pipeline`)).data.pipeline.running).toBeNull();
  // One notice either way. After a kill it is the one about the stop, which names everything that this has cut off.
  expect(await notices()).toMatchObject([signal === "SIGKILL" ? { kind: "stopped", work: [{ kind: "job", job: { id: "nightly_maintenance" } }] } : { kind: "job_failed", id: `run:${runs[0].id}` }]);
  expect(asked()).toHaveLength(2);
}, 40_000);

it("does not start a job of an agent a second time when solumd is killed in the middle of it, and says that it is unclear", async () => {
  await save(prompt); hold();
  const wanted = async () => (await call("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "scheduler_run", arguments: { jobId: "nightly_maintenance", agent: "codex" } } })).data.result.structuredContent.status;
  expect(await wanted()).toBe("waiting");
  const { id, digest } = (await call("GET", "/api/agent-asks")).data.asks[0];
  void call("POST", `/api/agent-asks/${id}`, { answer: "once", digest }).catch(() => {});
  await vi.waitFor(() => expect(asked()).toHaveLength(1), { timeout: 5000 });
  expect(await wanted()).toBe("doing");
  await end("SIGKILL"); rmSync(join(bin, "hold")); await start();
  expect([await wanted(), asked().length, (await call("GET", `${NIGHTLY}/runs`)).data.runs.length]).toEqual(["unclear", 1, 1]);
  expect((await call("GET", "/api/agent-asks")).data).toMatchObject({ asks: [], unclear: [{ id, agent: "codex", job: { id: "nightly_maintenance" } }] });
}, 40_000);

it("asks nobody after a restore whom the user had taken off the list by then, and refuses an editor from before it", async () => {
  const folder = join(dir, "backups"), models = (providerPriority: string[]) => call("PATCH", "/api/settings", { models: { providerPriority } });
  mkdirSync(folder);
  await call("PATCH", "/api/settings", { advanced: { backupDir: folder } });
  await models(["claude", "solum-local"]);
  const mine = step("prompt", { prompt: { name: "Words", prompt: "One kind sentence.", modelId: "auto" } });
  await save(mine);
  expect((await call("POST", "/api/backups", {})).status).toBe(200);
  await models(["solum-local"]);
  const { data: { workspaceKey } } = await call("GET", "/api/bootstrap"), { pipeline } = (await call("GET", `${NIGHTLY}/pipeline`)).data;
  const { data: { workspace, backups: [{ name, digest }] } } = await call("GET", "/api/backups");
  expect((await call("POST", "/api/backups/restore", { name, digest, workspace, folder, confirm: true })).status).toBe(200);
  await end("SIGTERM"); await start();

  // The list of now stays, so the step can go on as it would have without the restore.
  const { restore } = (await call("GET", "/api/backups")).data;
  expect(restore).toMatchObject({ done: true, settingsKept: ["models.providerPriority"] });
  expect(restore.stepsOff).toBeUndefined();
  expect((await call("GET", "/api/bootstrap")).data.settings.models.providerPriority).toEqual(["solum-local"]);
  const body = JSON.stringify({ version: pipeline.version, steps: pipeline.steps }), put = (headers: Record<string, string>) => fetch(`${url}${NIGHTLY}/pipeline`, { method: "PUT", body, headers: { "Content-Type": "application/json", ...headers } });
  // The app says which workspace it shows. A script need not, and is stopped by the version.
  expect([(await put({ "X-Solum-Workspace": workspaceKey })).status, (await put({})).status]).toEqual([409, 409]);
  expect((await call("POST", `${NIGHTLY}/run`)).data.run).toMatchObject({ status: "error", steps: 1, summary: expect.stringContaining("Auto") });
  expect(asked()).toEqual([]);
}, 40_000);

it("leaves no half backup when solumd is quit or killed in the middle of one, and says that there is none", async () => {
  const folder = join(dir, "backups"), pages = join(dir, "workspace", "memory-forest", "many"), job = "/api/scheduler/backup";
  mkdirSync(folder); mkdirSync(pages, { recursive: true });
  for (let i = 0; i < 3000; i++) writeFileSync(join(pages, `${i}.md`), `page ${i}`);
  expect((await call("PATCH", "/api/settings", { advanced: { backupDir: folder } })).status).toBe(200);
  expect((await call("POST", `${job}/toggle`, { enabled: true })).status).toBe(200);
  const partial = () => readdirSync(folder).filter((name) => name.endsWith(".partial"));
  const failed = async () => (await notices()).filter(({ kind, job }: any) => kind === "job_failed" && job.id === "backup").map(({ summary }: any) => summary);
  const cut = async (signal: NodeJS.Signals) => {
    const run = call("POST", `${job}/run`).catch(() => undefined);
    await vi.waitFor(() => expect(partial().some((name) => existsSync(join(folder, name, "memory-forest")))).toBe(true), { timeout: 10_000, interval: 5 });
    await end(signal);
    await run;
  };
  await cut("SIGTERM");
  expect(partial()).toEqual([]);
  await start();
  expect(await failed()).toEqual(["Solum was stopped in the middle of this run."]);
  await cut("SIGKILL");
  expect(partial()).toHaveLength(1);
  // One of another computer stays, and is named.
  const other = ".solum-backup-20300101-000000-0a1b2c3d.partial";
  mkdirSync(join(folder, other));
  await start();
  // The notice about the stop names it, so there is no second one. The history has the run as failed.
  expect(await failed()).toEqual([]);
  expect(await notices()).toMatchObject([{ kind: "stopped", work: [{ kind: "job", job: { id: "backup" } }] }]);
  expect((await call("GET", `${job}/runs`)).data.runs[0]).toMatchObject({ status: "error", summary: "Solum was stopped or could not go on in the middle of this run." });
  await vi.waitFor(() => expect(partial()).toEqual([other]), { timeout: 10_000 });
  expect((await call("GET", "/api/backups")).data).toMatchObject({ backups: [], unfinished: [other] });
}, 60_000);
