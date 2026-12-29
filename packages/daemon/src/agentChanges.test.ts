import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import type http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AGENT_ASK_LIMITS, type AgentAsk, beginRun, createBackup, endRun, getSettings, type NoticeList, openMcp, type PermissionList, type PermissionLogEntry, prepareRestore } from "@solum/core";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { callerName } from "./agentChanges.js";

let dir: string, ctx: SolumContext, server: http.Server, programs: ChildProcess[];
const workspace = () => join(dir, "workspace");
async function start() {
  ctx = await createSolumContext({ workspaceDir: workspace(), port: 0, finishRestore: true });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  // solumd does this when it takes the workspace. solum-mcp sees by it that somebody can be asked.
  beginRun(workspace());
}
async function stop() {
  endRun(workspace());
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
}
beforeEach(async () => { dir = mkdtempSync(join(tmpdir(), "solum-agent-changes-")); programs = []; vi.stubEnv("PATH", dir); await start(); });
afterEach(async () => {
  for (const program of programs) { const gone = new Promise((resolve) => program.once("close", resolve)); if (program.exitCode === null) { program.kill(); await gone; } }
  await stop(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = { "X-Solum-Request": "1" }) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
type Told = { isError: boolean; content: { text: string }[]; structuredContent: Record<string, any> };
const requestOf = (name: string, args: object) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
const tool = async (name: string, args: object = {}) => { const { data } = await call("POST", "/mcp", requestOf(name, args)); expect(data.error, JSON.stringify(data)).toBeUndefined(); return data.result as Told; };
const status = async (name: string, args: object) => (await tool(name, args)).structuredContent.status as string | undefined;
const asks = async () => (await call("GET", "/api/agent-asks")).data.asks as AgentAsk[];
const answer = ({ id, digest }: AgentAsk, choice: string, headers?: Record<string, string>) => call("POST", `/api/agent-asks/${id}`, { answer: choice, digest }, headers);
const titled = (title: string) => ctx.db.listRecords().filter((record) => record.title === title);
const note = (title: string, agent?: string) => ({ type: "note", title, ...(agent && { agent }) });
const log = async () => ((await call("GET", "/api/permissions/log?limit=200")).data.entries as PermissionLogEntry[]).reverse().map(({ event, name, target, level, by }) => [event, name, target, level, by].filter(Boolean).join(" · "));
const list = async () => ((await call("GET", "/api/permissions")).data as PermissionList).permissions;

/** The real program, as an agent starts it. */
async function stdio(name?: string) {
  const program = spawn(process.execPath, ["--no-warnings", "--import", "tsx", "src/mcpStdio.ts"], { cwd: join(import.meta.dirname, ".."), stdio: ["pipe", "pipe", "ignore"], env: { PATH: dir, HOME: dir, TMPDIR: dir, SOLUM_WORKSPACE_DIR: workspace() } });
  programs.push(program);
  const lines = createInterface({ input: program.stdout! })[Symbol.asyncIterator]();
  const say = async (message: object) => { program.stdin!.write(JSON.stringify(message) + "\n"); return JSON.parse((await lines.next()).value as string); };
  await say({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name, version: "1" } } });
  return async (tool: string, args: object) => (await say(requestOf(tool, args))).result as Told;
}

it("makes nothing before a yes, shows exactly what it is, and does it once, whoever says yes or asks again", async () => {
  const wanted = { type: "task", title: "Water the ferns", body: "Twice", tags: ["home"], agent: "codex" };
  const first = await tool("db_create_record", wanted);
  expect(first).toMatchObject({ isError: true, structuredContent: { status: "waiting" } }); expect(first.content[0]!.text).toContain("Nothing was changed yet.");
  expect(await status("db_create_record", wanted)).toBe("waiting");
  const [ask, ...more] = await asks();
  expect([ask, more, titled("Water the ferns")]).toMatchObject([{ way: "mcp_http", agent: "codex", change: { kind: "record", record: { type: "task", title: "Water the ferns", body: "Twice", tags: ["home"] } } }, [], []]);
  expect(((await call("GET", "/api/notices")).data as NoticeList).notices).toContainEqual(expect.objectContaining({ kind: "agent_change", agent: "codex", tool: "db_create_record", seen: false }));

  expect((await answer({ ...ask!, digest: "another" }, "once")).status).toBe(409); expect((await answer(ask!, "sure")).status).toBe(400);
  expect((await answer(ask!, "once", {})).status).toBe(403); expect((await answer(ask!, "once", { "X-Solum-Request": "1", "X-Solum-Workspace": "another" })).status).toBe(409);
  expect(titled("Water the ferns")).toEqual([]);
  // Two windows at the same moment.
  expect((await Promise.all([answer(ask!, "once"), answer(ask!, "once")])).map(({ status }) => status).sort()).toEqual([200, 409]);
  expect(titled("Water the ferns")).toMatchObject([{ body: "Twice", tags: ["home"], provenance: "agent_service" }]);

  const again = await tool("db_create_record", wanted);
  expect(again).toMatchObject({ isError: false, structuredContent: { status: "done", record: { id: titled("Water the ferns")[0]!.id } } }); expect(again.content[0]!.text).toContain("has done nothing again");
  // The yes was for this one and nothing else.
  expect([await status("db_create_record", { ...wanted, body: "Never" }), await status("db_create_record", { ...wanted, agent: "other" }), titled("Water the ferns").length]).toEqual(["waiting", "waiting", 1]);
  expect(await log()).toEqual(["granted · codex · create_record · once · user", "used · db_create_record · mcp_http"]);
  expect(ctx.db.listAudit()[0]).toMatchObject({ allowed: true, provenance: "approved_plan", action: "create_record", actor: "mcp_http" });
  // What the user deletes is not kept here either.
  await call("DELETE", `/api/records/${titled("Water the ferns")[0]!.id}`);
  expect(JSON.stringify(ctx.db.sqlite.prepare("SELECT * FROM agent_asks WHERE state = 'done'").all())).not.toMatch(/fern/i);
  expect((await tool("db_create_record", wanted)).structuredContent).toMatchObject({ status: "done", record: null });
});

it("tells the agent of a no, and asks for the same no second time", async () => {
  await tool("db_create_record", note("Buy it", "codex"));
  expect((await answer((await asks())[0]!, "refuse")).data).toEqual({ done: false, asks: [] });
  const told = await tool("db_create_record", note("Buy it", "codex"));
  expect(told).toMatchObject({ isError: true, structuredContent: { status: "refused" } }); expect([await asks(), titled("Buy it")]).toEqual([[], []]);
  expect(await log()).toEqual(["denied · codex · create_record · user"]);
});

it("lets one name on one way in do one kind for good, and takes that back with the switch", async () => {
  await tool("db_create_record", note("No name"));
  expect((await answer((await asks())[0]!, "always")).status).toBe(400);
  await answer((await asks())[0]!, "refuse");
  for (const title of ["First", "Second"]) await tool("db_create_record", note(title, "codex"));
  const [first, second] = await asks();
  expect((await answer(first!, "always")).data.asks).toEqual([second]);
  // The one that still waited is made by the agent now, and its question is gone, so that it cannot be made twice.
  expect((await tool("db_create_record", note("Second", "codex"))).structuredContent.record).toBeTruthy();
  expect([(await answer(second!, "once")).status, titled("First").length, titled("Second").length]).toEqual([409, 1, 1]);
  expect(await status("db_create_record", note("Third", "codex"))).toBeUndefined(); expect(titled("Third")).toHaveLength(1);
  expect([await status("db_create_record", note("Third", "claude")), await status("scheduler_run", { jobId: "brief", agent: "codex" })]).toEqual(["waiting", "waiting"]);
  expect((await list()).find(({ kind }) => kind === "rule")).toMatchObject({ name: "codex", way: "mcp_http", capability: "change_solum", place: "create_record", level: "always", lastUsed: expect.any(String) });

  const write = (await list()).find(({ kind }) => kind === "agents-write")!;
  const { data } = await call("POST", "/api/permissions/revoke", { items: [{ id: write.id, revision: write.revision }] });
  expect([data.failed, data.permissions.map(({ kind }: { kind: string }) => kind)]).toEqual([[], ["agents", "agents-http"]]);
  await call("PATCH", "/api/settings", { privacy: { gateStrictness: "standard" } });
  expect([await asks(), await status("db_create_record", note("Fourth", "codex"))]).toEqual([[], "waiting"]);
});

it("runs a job only as it was shown, and changes the looks only from what they are", async () => {
  expect((await tool("scheduler_run", { jobId: "gone" })).content[0]!.text).toContain("Unknown scheduler job");
  await tool("scheduler_run", { jobId: "brief", agent: "codex" });
  const [before] = await asks();
  expect(before!.change).toMatchObject({ kind: "job", job: { id: "brief", type: "brief" } });
  ctx.db.sqlite.exec("UPDATE scheduler_jobs SET description = 'Something else' WHERE id = 'brief'");
  expect((await answer(before!, "once")).status).toBe(409); expect(await ctx.scheduler.listRuns()).toEqual([]);
  expect((await answer((await asks())[0]!, "once")).status).toBe(200);
  expect((await tool("scheduler_run", { jobId: "brief", agent: "codex" })).structuredContent).toMatchObject({ status: "done", run: { jobId: "brief", status: "ok" } });
  expect(await ctx.scheduler.listRuns()).toHaveLength(1);

  const dark = { patch: { appearance: { theme: "dark" } }, agent: "codex" };
  expect(await status("settings_update", dark)).toBe("waiting"); expect((await asks())[0]!.change).toEqual({ kind: "settings", changes: [{ path: "appearance.theme", from: "system", to: "dark" }] });
  await answer((await asks())[0]!, "once");
  // It is so already, so there is nothing to ask, also when it was changed back in between.
  expect((await tool("settings_update", dark)).structuredContent).toMatchObject({ settings: { appearance: { theme: "dark" } } });
  await call("PATCH", "/api/settings", { appearance: { theme: "light" } });
  expect([await status("settings_update", dark), getSettings(ctx.db).appearance.theme]).toEqual(["waiting", "light"]);
  // What is never an agent's to change is refused, and nobody is asked.
  expect((await call("POST", "/mcp", requestOf("settings_update", { patch: { appearance: { theme: "dark" }, privacy: { excludeApps: [] } } }))).data.error.code).toBe(-32001);
  expect(await asks()).toHaveLength(1);
});

it("ends what waits when agents are switched off, also for a moment, and with a restart or a restore", async () => {
  const wait = async (title: string) => { expect(await status("db_create_record", note(title, "codex"))).toBe("waiting"); return (await asks())[0]!; };
  for (const patch of [[{ connections: { mcpServerEnabled: false } }, { connections: { mcpServerEnabled: true } }], [{ connections: { mcpHttpEnabled: false } }, { connections: { mcpHttpEnabled: true } }], [{ privacy: { gateStrictness: "strict" } }, { privacy: { gateStrictness: "standard" } }]]) {
    const ask = await wait("Later");
    for (const step of patch) await call("PATCH", "/api/settings", step);
    expect([await asks(), (await answer(ask, "once")).status]).toEqual([[], 409]);
  }
  const ask = await wait("Later");
  const { name } = await createBackup(ctx.db, join(dir, "backups"));
  await stop(); await start();
  expect([await asks(), (await answer(ask, "once")).status]).toEqual([[], 409]);
  await prepareRestore(ctx.db, join(dir, "backups"), name);
  await stop(); await start();
  expect([await asks(), ctx.db.sqlite.prepare("SELECT * FROM agent_asks").all(), titled("Later")]).toEqual([[], [], []]);
});

it("asks for solum-mcp too, by the name that the program gives, and only while Solum is open", async () => {
  const say = await stdio("claude-code\u202e");
  expect((await say("db_create_record", note("From the terminal", "another"))).structuredContent.status).toBe("waiting");
  const [ask] = await asks();
  expect(ask).toMatchObject({ way: "mcp_stdio", agent: "claude-code" });
  await answer(ask!, "always");
  expect((await say("db_create_record", note("From the terminal"))).structuredContent).toMatchObject({ status: "done", record: { title: "From the terminal" } });
  expect((await say("db_create_record", note("Another one"))).structuredContent.record.title).toBe("Another one");
  // The same name on the other way in is another one.
  expect(await status("db_create_record", note("Another two", "claude-code"))).toBe("waiting");
  endRun(workspace());
  expect((await say("scheduler_run", { jobId: "brief" })).structuredContent).toMatchObject({ status: "not_asked", message: expect.stringContaining("Solum is not open") });
  expect(await asks()).toHaveLength(1);
}, 30_000);

it("knows a client of 2026-07-28 by the name in its request, and never asks twice about a memory", async () => {
  const session = await openMcp({ url: new URL(`http://127.0.0.1:${ctx.port}/mcp`) }, AbortSignal.timeout(15_000));
  try { await session.call("db_create_record", note("Modern", "a name in the arguments")); } finally { session.close(); }
  expect(await asks()).toMatchObject([{ agent: "solum", change: { record: { title: "Modern" } } }]);
  expect((await tool("memory_propose_write", { path: "02-ltm/a.md", layer: "ltm", content: "x" })).structuredContent.proposal.status).toBe("pending");
  expect(await asks()).toHaveLength(1);
  expect([undefined, null, "x", { name: 1 }, { name: " \n\u200b" }, { name: ` a\u0000b\n c ` }, { name: "x".repeat(300) }].map(callerName)).toEqual([undefined, undefined, undefined, undefined, undefined, "ab c", "x".repeat(100)]);
});

it("does not let agents flood the user, and says so", async () => {
  for (let count = 0; count < AGENT_ASK_LIMITS.waiting; count++) expect(await status("db_create_record", note(`${count}`, "codex"))).toBe("waiting");
  expect(await status("db_create_record", note("more", "codex"))).toBe("not_asked");
  for (let count = 0; count < AGENT_ASK_LIMITS.waitingAll; count++) await tool("db_create_record", note("more", `name ${count}`));
  expect(await asks()).toHaveLength(AGENT_ASK_LIMITS.waitingAll);
  for (const ask of await asks()) await answer(ask, "refuse");
  const long = await tool("db_create_record", { ...note("long"), body: "x".repeat(AGENT_ASK_LIMITS.content) });
  expect(long.structuredContent.status).toBe("not_asked"); expect(await asks()).toEqual([]);
});

it("changes nothing when the log cannot take the yes, and tells the agent what did not work", async () => {
  await tool("db_create_record", note("Full", "codex")); await tool("scheduler_run", { jobId: "brief", agent: "codex" });
  const [full, job] = await asks();
  ctx.db.sqlite.exec("CREATE TRIGGER full BEFORE INSERT ON permission_audit BEGIN SELECT RAISE(ABORT, 'The disk is full'); END");
  for (const choice of ["once", "always"]) expect((await answer(full!, choice)).status).toBeGreaterThanOrEqual(400);
  expect(titled("Full")).toEqual([]);
  ctx.db.sqlite.exec("DROP TRIGGER full");
  expect((await list()).some(({ kind }) => kind === "rule")).toBe(false);
  expect((await tool("db_create_record", note("Full", "codex"))).structuredContent).toMatchObject({ status: "failed", message: expect.stringContaining("The disk is full") });
  expect(await status("db_create_record", note("Full", "codex"))).toBe("waiting");

  const run = vi.spyOn(ctx.scheduler, "runJobNow").mockImplementation(async () => { expect(await status("scheduler_run", { jobId: "brief", agent: "codex" })).toBe("doing"); throw new Error("Job is already running"); });
  expect((await answer(job!, "once")).status).toBe(409); expect(run).toHaveBeenCalledTimes(1);
  expect((await tool("scheduler_run", { jobId: "brief", agent: "codex" })).structuredContent.status).toBe("failed");
});
