import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import type http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AGENT_ASK_LIMITS, type AgentAsk, AgentAsks, beginRun, createBackup, endRun, getSettings, type ExpiredAsk, type NoticeList, type UnclearAsk, updateSettings, openMcp, type PermissionList, type PermissionLogEntry, prepareRestore } from "@solum/core";
import { surroundings } from "../../../scripts/testing/stoppable.mjs";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { answerAsk, callerName, changeFor } from "./agentChanges.js";
import { forestGrantsOf } from "./forestGrants.js";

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

const unclear = async () => (await call("GET", "/api/agent-asks")).data.unclear as UnclearAsk[];
const expired = async () => { const { expired = [], moreExpired } = (await call("GET", "/api/agent-asks")).data as { expired?: ExpiredAsk[]; moreExpired?: number }; return { expired, moreExpired }; };
/** As if all that waits had come so much earlier. */
const age = (minutes: number) => ctx.db.sqlite.exec(`UPDATE agent_asks SET at = at - ${minutes * 60_000}, until = until - ${minutes * 60_000}`);
const agentNotices = async () => ((await call("GET", "/api/notices")).data as NoticeList).notices.filter(({ kind }) => kind === "agent_change");
const NIGHTLY = "nightly_maintenance";
/** Each version of the steps has one that is on, so what ran says which version it was. */
const saveStep = (kind: string) => { const { version } = ctx.scheduler.pipeline(NIGHTLY)!; ctx.scheduler.savePipeline(NIGHTLY, version, [{ kind, enabled: true, onFailure: "stop" }]); return version + 1; };
const ran = async (jobId = NIGHTLY) => (await ctx.scheduler.listRuns(undefined, jobId)).map(({ id }) => ctx.scheduler.runDetail(jobId, id)!.steps.map(({ kind }) => kind).join());
const ticks = async (count: number) => { for (let tick = 0; tick < count; tick++) await null; };

/** The real program, as an agent starts it. */
async function stdio(name?: string) {
  const program = spawn(process.execPath, ["--no-warnings", "--import", "tsx", "src/mcpStdio.ts"], { cwd: join(import.meta.dirname, ".."), stdio: ["pipe", "pipe", "ignore"], env: { ...surroundings, PATH: dir, HOME: dir, TMPDIR: dir, TEMP: dir, SOLUM_WORKSPACE_DIR: workspace() } });
  programs.push(program);
  const lines = createInterface({ input: program.stdout! })[Symbol.asyncIterator]();
  const say = async (message: object) => { program.stdin!.write(JSON.stringify(message) + "\n"); return JSON.parse((await lines.next()).value as string); };
  await say({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name, version: "1" } } });
  return async (tool: string, args: object) => (await say(requestOf(tool, args))).result as Told;
}

it("shows how a task would repeat, and refuses what could not be made before it asks", async () => {
  const wanted = { type: "task", title: "Bins", dueAt: "2030-01-04", repeat: { rule: "INTERVAL=2;FREQ=WEEKLY" }, agent: "codex" };
  for (const bad of [{ repeat: { rule: "FREQ=HOURLY" } }, { dueAt: undefined }, { type: "note" }, { repeat: "weekly" }]) await expect(tool("db_create_record", { ...wanted, ...bad }).then(({ isError, content }) => { if (isError) throw new Error(content[0]!.text); })).rejects.toThrow();
  expect(await asks()).toEqual([]);
  expect(await status("db_create_record", wanted)).toBe("waiting");
  const [ask] = await asks();
  expect(ask).toMatchObject({ change: { record: { repeat: { rule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=FR", at: "2030-01-04" } } } });
  await answer(ask!, "once");
  const [made] = titled("Bins");
  expect(made!.repeat).toMatchObject({ rule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=FR", series: made!.id });
});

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
  expect(titled("Water the ferns")).toMatchObject([{ body: "Twice", tags: ["home"], provenance: "agent_service", properties: { agent: "codex" } }]);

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
  expect((await answer((await asks())[0]!, "refuse")).data).toEqual({ done: false, asks: [], unclear: [] });
  const told = await tool("db_create_record", note("Buy it", "codex"));
  expect(told).toMatchObject({ isError: true, structuredContent: { status: "refused" } }); expect([await asks(), titled("Buy it")]).toEqual([[], []]);
  expect(await log()).toEqual(["denied · codex · create_record · user"]);
});

it("takes no yes for good, and a rule that a database has from a test allows nothing and is not listed", async () => {
  await list();
  const old = ctx.db.sqlite.prepare("INSERT INTO permission_grants (id, subject_kind, subject_id, capability, scope, mode, created_at) VALUES (?, 'agent', ?, 'change_solum', ?, 'always', '2026-12-29T10:00:00Z')");
  for (const way of ["mcp_http", "mcp_stdio"]) for (const scope of ["create_record", "settings_change", "run_job:brief"]) old.run(`${way} ${scope}`, `${way}:codex`, scope);
  // Two programs that say the same name are asked about one by one, and so is each change of the same one.
  expect([await status("db_create_record", note("First", "codex")), await status("scheduler_run", { jobId: "brief", agent: "codex" }), await status("settings_update", { patch: { appearance: { theme: "dark" } }, agent: "codex" })]).toEqual(["waiting", "waiting", "waiting"]);
  const [first] = await asks();
  expect((await answer(first!, "always")).status).toBe(400); expect(titled("First")).toEqual([]);
  expect((await answer(first!, "once")).status).toBe(200);
  expect([await status("db_create_record", { ...note("First", "codex"), body: "Once more" }), titled("First").length, (await list()).filter(({ kind }) => kind === "rule")]).toEqual(["waiting", 1, []]);
});

it("moves, finishes and opens a task after a yes that shows what it is and what it would be, goes on with one that repeats, and takes it back", async () => {
  const task = ctx.db.createRecord({ type: "task", title: "Pay rent", dueAt: "2030-01-31", provenance: "user_direct" }), bins = ctx.db.createRecord({ type: "task", title: "Bins", dueAt: "2030-01-04", repeat: { rule: "FREQ=WEEKLY;BYDAY=FR" }, provenance: "user_direct" });
  const say = async (args: object) => tool("db_change_task", { agent: "codex", ...args }), yes = async () => { const { data } = await answer((await asks())[0]!, "once"); expect(data.done).toBe(true); return data.made[0] as { receiptId: string; recordId: string }; };
  const undo = async ({ receiptId, recordId }: { receiptId: string; recordId: string }) => (await call("POST", `/api/records/${recordId}/changes/${receiptId}/undo`, {}, { "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey })).data;
  for (const [args, words] of [[{ id: "none", done: true }, "no task"], [{ id: task.id }, "Give dueAt"], [{ id: task.id, dueAt: "soon" }, "dueAt"], [{ id: bins.id, dueAt: "2030-01-05" }, "Give scope"], [{ id: bins.id, dueAt: "" }, "needs a due date"]] as const) {
    const { data } = await call("POST", "/mcp", requestOf("db_change_task", { agent: "codex", ...args })); expect(JSON.stringify(data)).toContain(words);
  }
  expect(await asks()).toEqual([]);
  const wish = { id: task.id, dueAt: "2030-02-01T09:00:00+09:00", done: true };
  expect(await status("db_change_task", { agent: "codex", ...wish })).toBe("waiting");
  expect((await asks())[0]).toMatchObject({ agent: "codex", change: { kind: "task", task: { id: task.id, title: "Pay rent", dueAt: "2030-01-31" }, sends: false, changes: [{ field: "dueAt", from: "2030-01-31", to: "2030-02-01T00:00:00.000Z" }, { field: "status", from: "inbox", to: "done" }] } });
  expect(ctx.db.getRecord(task.id)).toMatchObject({ status: "inbox", dueAt: "2030-01-31" });
  const paid = await yes();
  expect([ctx.db.getRecord(task.id)!.status, (await say(wish)).structuredContent.status]).toEqual(["done", "done"]);
  // It is so already, and that asks nobody.
  expect((await say({ id: task.id, done: true })).structuredContent).toMatchObject({ record: { status: "done" } });
  expect([await undo(paid), ctx.db.getRecord(task.id)]).toMatchObject([{ state: "undone" }, { status: "inbox", dueAt: "2030-01-31" }]);

  // One that repeats says when the next one comes, and a yes makes exactly that.
  await say({ id: bins.id, done: true });
  expect((await asks())[0]!.change).toMatchObject({ kind: "task", next: "2030-01-11", changes: [{ field: "status" }] });
  const done = await yes(), all = () => titled("Bins").map(({ dueAt, status }) => `${dueAt} ${status}`).sort();
  expect(all()).toEqual(["2030-01-04 done", "2030-01-11 todo"]);
  await say({ id: bins.id, done: false });
  expect((await asks())[0]!.change).toMatchObject({ takesNext: true, changes: [{ field: "status", from: "done", to: "todo" }] });
  await answer((await asks())[0]!, "refuse");
  expect([(await undo(done)).state, all()]).toEqual(["undone", ["2030-01-04 inbox"]]);
  // The whole row on another day, or only this one.
  await say({ id: bins.id, dueAt: "2030-01-05", scope: "series" });
  expect((await asks())[0]!.change).toMatchObject({ scope: "series", changes: [{ field: "dueAt", from: "2030-01-04", to: "2030-01-05" }] });
  const moved = await yes(); expect(ctx.db.getRecord(bins.id)!.repeat).toMatchObject({ rule: "FREQ=WEEKLY;BYDAY=SA", at: "2030-01-05" });
  await undo(moved); expect(ctx.db.getRecord(bins.id)).toMatchObject({ dueAt: "2030-01-04", repeat: { rule: "FREQ=WEEKLY;BYDAY=FR", at: "2030-01-04" } });
  await say({ id: bins.id, dueAt: "2030-01-05", scope: "one", done: true });
  expect((await asks())[0]!.change).toMatchObject({ scope: "one", next: "2030-01-11" }); await yes(); expect(all()).toEqual(["2030-01-05 done", "2030-01-11 todo"]);

  // Another date by then is another question, nothing waits for ever, and an agent that may change nothing asks for nothing.
  await say({ id: task.id, dueAt: "2030-03-01" }); const [old] = await asks(); ctx.db.updateRecord(task.id, { dueAt: "2030-01-30" }, "desktop_ui");
  expect((await answer(old!, "once")).status).toBe(409);
  age(61); expect((await expired()).expired).toMatchObject([{ change: { kind: "task", title: "Pay rent" } }]);
  expect(await status("db_change_task", { agent: "codex", id: task.id, dueAt: "2030-03-01" })).toBe("expired");
  await call("PUT", "/api/incognito", {});
  expect((await call("POST", "/mcp", requestOf("db_change_task", { id: task.id, done: true }))).data.error.message).toContain("takes no changes from agents");
  await call("DELETE", "/api/incognito", { mark: (await call("GET", "/api/incognito")).data.incognito.mark });
  await call("PATCH", "/api/settings", { privacy: { gateStrictness: "strict" } });
  expect((await call("POST", "/mcp", requestOf("db_change_task", { id: task.id, done: true }))).data.error).toBeTruthy(); expect(await asks()).toEqual([]);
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

it("starts a job only in the version that was shown, whenever its steps change, and with those steps to the end", async () => {
  // At each step on the way from the answer to the start.
  for (let count = 0; count < 16; count++) {
    const version = saveStep("old_trash"), wanted = { jobId: NIGHTLY, agent: `codex ${count}` }, before = (await ran()).length;
    expect(await status("scheduler_run", wanted)).toBe("waiting");
    const ask = (await asks())[0]!; expect(ask.change).toMatchObject({ version });
    const answered = answerAsk(ctx, ask.id, { answer: "once", digest: ask.digest }).then(() => true, (error: Error) => error.message);
    await ticks(count); saveStep("old_sound");
    const said = await answered, now = await ran();
    expect([count, said, ...now.slice(before)].length).toBe(said === true ? 3 : 2);
    expect([true, "It has changed since you saw it, so nothing was done. Look at it again."]).toContain(said);
    expect(now).not.toContain("old_sound");
    if (said !== true) await answer((await asks())[0]!, "refuse");
  }
  // By another program on the workspace, in the last moment before the scheduler takes the job.
  const real = ctx.scheduler.runJobNow.bind(ctx.scheduler), run = vi.spyOn(ctx.scheduler, "runJobNow");
  const late = async (change: () => void) => {
    saveStep("old_trash"); await tool("scheduler_run", { jobId: NIGHTLY, agent: "late" });
    run.mockImplementationOnce((...args) => { change(); return real(...args); });
    const { status, data } = await answer((await asks())[0]!, "once"); return [status, data.error];
  };
  const changed = [409, "It has changed since you saw it, so nothing was done. Look at it again."], before = (await ran()).length, set = (what: string) => () => ctx.db.sqlite.exec(`UPDATE scheduler_jobs SET ${what} WHERE id = '${NIGHTLY}'`);
  expect(await late(() => { saveStep("old_sound"); })).toEqual(changed);
  // Nothing was done, so it still waits, now with what it would be.
  expect((await asks())[0]!.change).toMatchObject({ version: ctx.scheduler.pipeline(NIGHTLY)!.version });
  for (const what of ["description = 'Another'", "name = 'Another'", "enabled = 0", "enabled = 1, owner = 'external_mcp'"]) { expect(await late(set(what)), what).toEqual(changed); set("enabled = 1, owner = 'solum_daemon'")(); }
  expect((await ran()).length).toBe(before);
}, 30_000);

it("changes the looks only from what they are at that moment, and nothing that is so already", async () => {
  for (let count = 0; count < 8; count++) {
    updateSettings(ctx.db, { appearance: { theme: "system" } });
    await tool("settings_update", { patch: { appearance: { theme: "dark" } }, agent: `codex ${count}` });
    const ask = (await asks())[0]!, answered = answerAsk(ctx, ask.id, { answer: "once", digest: ask.digest }).catch(() => undefined);
    await ticks(count); updateSettings(ctx.db, { appearance: { theme: "light" } });
    await answered; expect(getSettings(ctx.db).appearance.theme, `${count}`).toBe("light");
    // Nobody was asked for this one, so it may not undo what the user does meanwhile.
    updateSettings(ctx.db, { appearance: { theme: "dark" } });
    const told = (async () => changeFor(ctx, "settings_update", { appearance: { theme: "dark" } }, "mcp_http", "another"))().catch(() => undefined);
    await ticks(count); updateSettings(ctx.db, { appearance: { theme: "light" } });
    await told; expect(getSettings(ctx.db).appearance.theme, `${count}`).toBe("light");
    for (const left of await asks()) await answer(left, "refuse");
  }
});

it("keeps what a stop left unclear, tells the agent and the user, and does nothing twice", async () => {
  const wanted = { jobId: "brief", agent: "codex" };
  await tool("scheduler_run", wanted); await tool("db_create_record", note("Waits", "codex"));
  const job = (await asks()).find(({ change }) => change.kind === "job")!;
  let goOn = () => {}; const hub = vi.spyOn(ctx.memoryHub.getAdapter("memory-forest"), "listProposals").mockImplementation(() => new Promise((_, reject) => { goOn = () => reject(new Error("gone")); }));
  const answered = answer(job, "once").catch(() => undefined);
  await vi.waitFor(() => expect(hub).toHaveBeenCalled());
  expect(await status("scheduler_run", wanted)).toBe("doing");
  // Solum ends in the middle of the job.
  await stop(); goOn(); await answered; await start();
  const told = await tool("scheduler_run", wanted);
  expect(told).toMatchObject({ isError: true, structuredContent: { status: "unclear", message: expect.stringContaining("may have been done") } });
  // The run that was cut off is in the history as that, and there is no other one.
  const cut = [expect.objectContaining({ jobId: "brief", status: "error", summary: "Solum was stopped or could not go on in the middle of this run." })];
  expect([(await asks()).map(({ change }) => change.kind), await ctx.scheduler.listRuns()]).toEqual([["record"], cut]);
  expect(await unclear()).toEqual([{ id: job.id, at: job.at, way: "mcp_http", agent: "codex", job: { id: "brief", type: "brief", name: job.change.kind === "job" && job.change.job.name } }]);
  expect(((await call("GET", "/api/notices")).data as NoticeList).notices).toContainEqual(expect.objectContaining({ kind: "agent_change", unclear: true, agent: "codex", seen: false }));
  // An old window can no longer say yes to it, and another start forgets nothing.
  expect((await answer(job, "once")).status).toBe(409); await stop(); await start(); expect(await status("scheduler_run", wanted)).toBe("unclear");
  // The user has looked. The same call is a new question then.
  expect((await call("DELETE", `/api/agent-asks/${job.id}`)).data).toMatchObject({ asks: [{ change: { kind: "record" } }], unclear: [] });
  expect([await status("scheduler_run", wanted), await ctx.scheduler.listRuns()]).toEqual(["waiting", cut]);
  // Only what is unclear goes that way.
  expect((await call("DELETE", `/api/agent-asks/${(await asks())[0]!.id}`)).data.asks).toHaveLength(2);
});

it("uses up no yes for what did not begin: a record that cannot be written, a job that runs already, or a start while Solum ends", async () => {
  await tool("db_create_record", note("Whole", "codex")); await tool("scheduler_run", { jobId: "brief", agent: "codex" });
  const [record, job] = await asks();
  // The record and the word that it is made are one step, so it is never there without the other.
  ctx.db.sqlite.exec("CREATE TRIGGER cut BEFORE UPDATE ON agent_asks WHEN NEW.state = 'done' BEGIN SELECT RAISE(ABORT, 'Cut'); END");
  expect((await answer(record!, "once")).status).toBeGreaterThanOrEqual(400); expect(titled("Whole")).toEqual([]);
  ctx.db.sqlite.exec("DROP TRIGGER cut");
  let goOn = () => {}; const hub = vi.spyOn(ctx.memoryHub.getAdapter("memory-forest"), "listProposals").mockImplementation(() => new Promise((_, reject) => { goOn = () => reject(new Error("gone")); }));
  const running = ctx.scheduler.runJobNow("brief", ctx.memoryHub); await vi.waitFor(() => expect(hub).toHaveBeenCalled());
  expect((await answer(job!, "once")).data.error).toBe("Job is already running"); goOn(); await running; hub.mockRestore();
  ctx.scheduler.halt();
  expect(await answer(job!, "once")).toMatchObject({ status: 409, data: { error: "Job is not started any more, because Solum is closing." } });
  expect([await asks(), (await ctx.scheduler.listRuns()).length, await log()]).toEqual([[record, job], 1, []]);
  expect((await answer(record!, "once")).status).toBe(200); expect(titled("Whole")).toHaveLength(1);
});

it("ends what waits when agents are switched off, also for a moment, and with a restore", async () => {
  const wait = async (title: string) => { expect(await status("db_create_record", note(title, "codex"))).toBe("waiting"); return (await asks())[0]!; };
  for (const patch of [[{ connections: { mcpServerEnabled: false } }, { connections: { mcpServerEnabled: true } }], [{ connections: { mcpHttpEnabled: false } }, { connections: { mcpHttpEnabled: true } }], [{ privacy: { gateStrictness: "strict" } }, { privacy: { gateStrictness: "standard" } }]]) {
    const ask = await wait("Later");
    for (const step of patch) await call("PATCH", "/api/settings", step);
    expect([await asks(), (await answer(ask, "once")).status]).toEqual([[], 409]);
  }
  // One that nobody answered, and that the agent has not heard of, comes back as little.
  await wait("Old"); age(61); expect((await expired()).expired).toHaveLength(1);
  const ask = await wait("Later");
  const { name } = await createBackup(ctx.db, join(dir, "backups"));
  await prepareRestore(ctx.db, join(dir, "backups"), name);
  await stop(); await start();
  expect([await asks(), ctx.db.sqlite.prepare("SELECT * FROM agent_asks").all(), titled("Later")]).toEqual([[], [], []]);
  expect((await answer(ask, "once")).status).toBe(409);
});

it("keeps what waits through a restart, and a yes then counts for exactly that", async () => {
  const wanted = { ...note("Lunch", "codex"), body: "At noon" };
  await tool("db_create_record", wanted); await tool("settings_update", { patch: { appearance: { theme: "dark" } }, agent: "codex" }); age(5);
  const [ask, looks] = await asks();
  await stop(); await start();
  expect([await asks(), await status("db_create_record", wanted)]).toEqual([[ask, looks], "waiting"]);
  // What it is about has changed meanwhile, so it is shown again.
  updateSettings(ctx.db, { appearance: { theme: "light" } });
  expect(await answer(looks!, "once")).toMatchObject({ status: 409, data: { error: "It has changed since you saw it, so nothing was done. Look at it again." } });
  expect([(await asks())[1]!.change, getSettings(ctx.db).appearance.theme]).toEqual([{ kind: "settings", changes: [{ path: "appearance.theme", from: "light", to: "dark" }] }, "light"]);
  expect((await answer({ ...ask!, digest: looks!.digest }, "once")).status).toBe(409);
  expect((await answer(ask!, "once")).status).toBe(200); expect(titled("Lunch")).toMatchObject([{ body: "At noon" }]);
  // Its time goes on while Solum is closed.
  age(56); await stop(); await start(); expect([(await asks()).length, (await expired()).expired.length]).toEqual([0, 1]);
});

it("says after its time that nobody answered: to the user for a day, and to the agent once", async () => {
  const wanted = { ...note("Ferns", "codex"), body: "A long text" };
  await tool("db_create_record", wanted); await tool("scheduler_run", { jobId: "brief" });
  const [ask, job] = await asks(); expect((await agentNotices()).length).toBe(2);
  age(61);
  expect(await answer(ask!, "once")).toMatchObject({ status: 409, data: { error: expect.stringContaining("This was not answered in time, so nothing was done.") } });
  expect([await asks(), titled("Ferns")]).toEqual([[], []]);
  const { expired: list } = await expired();
  expect(list).toEqual(expect.arrayContaining([
    { id: ask!.id, at: expect.any(String), way: "mcp_http", agent: "codex", change: { kind: "record", type: "note", title: "Ferns" } },
    { id: job!.id, at: expect.any(String), way: "mcp_http", change: { kind: "job", job: { id: "brief", type: "brief", name: job!.change.kind === "job" && job!.change.job.name } } },
  ])); expect(list).toHaveLength(2);
  expect(JSON.stringify(ctx.db.sqlite.prepare("SELECT * FROM agent_asks").all())).not.toContain("A long text");
  expect(await agentNotices()).toMatchObject([{ expired: 2, seen: false }]); expect((await agentNotices())[0]).not.toHaveProperty("agent");

  // In incognito an agent hears what it always does then, and that uses up nothing.
  await call("PUT", "/api/incognito", {});
  expect((await call("POST", "/mcp", requestOf("db_create_record", wanted))).data.error.message).toBe("Solum takes no changes from agents at the moment. Try again later.");
  await call("DELETE", "/api/incognito", { mark: (await call("GET", "/api/incognito")).data.incognito.mark });
  const told = await tool("db_create_record", wanted);
  expect(told).toMatchObject({ isError: true, structuredContent: { status: "expired" } }); expect(told.content[0]!.text).toMatch(/did not answer this in time.+nothing was changed.+call again with the same arguments.+your own chat/);
  expect([await asks(), (await expired()).expired.find(({ id }) => id === ask!.id)?.told]).toEqual([[], true]);
  // The call after that is a new question, for which the old one makes room. The old yes is good for nothing.
  expect(await status("db_create_record", wanted)).toBe("waiting"); expect((await answer(ask!, "once")).status).toBe(409);
  expect([(await asks()).length, (await expired()).expired.map(({ id }) => id), titled("Ferns")]).toEqual([1, [job!.id], []]);
  // The user lets the job be asked again. That starts nothing, and the agent is not told of the time that is over.
  expect((await call("DELETE", `/api/agent-asks/${job!.id}`)).data).not.toHaveProperty("expired"); expect((await asks()).length).toBe(1);
  expect([await status("scheduler_run", { jobId: "brief" }), await ctx.scheduler.listRuns()]).toEqual(["waiting", []]);
  // A day later nothing is left of what ended.
  age(61); expect((await expired()).expired).toHaveLength(2); age(24 * 60);
  expect([await expired(), ctx.db.sqlite.prepare("SELECT * FROM agent_asks").all(), await agentNotices()]).toEqual([{ expired: [], moreExpired: undefined }, [], []]);
});

it("has one notice for all that ended, which is news only when another one ends, and shows only the newest of one name", async () => {
  const seen = async () => { const all = await agentNotices(); await call("POST", "/api/notices/seen", { ids: all.map(({ id }) => id) }); return all; };
  for (const [round, count] of [[1, 5], [2, 4]] as const) { for (let one = 0; one < count; one++) await tool("db_create_record", note(`${round}.${one}`, "codex")); age(61); await call("GET", "/api/agent-asks"); }
  await tool("db_create_record", note("Another", "pickle")); age(61);
  const list = await expired();
  expect([list.expired.map(({ agent }) => agent).sort(), list.moreExpired]).toEqual([["codex", "codex", "codex", "codex", "codex", "pickle"], 4]);
  expect(await seen()).toMatchObject([{ expired: 10, seen: false }]); expect(await agentNotices()).toMatchObject([{ seen: true }]);
  // The newest is let go, and it is still no news that the others are there.
  await call("DELETE", `/api/agent-asks/${list.expired[0]!.id}`); expect(await agentNotices()).toMatchObject([{ expired: 9, agent: "codex", seen: true }]);
  await tool("db_create_record", note("One more", "codex")); age(61); expect(await agentNotices()).toMatchObject([{ expired: 10, seen: false }]);
});

it("waits for as long as the user has chosen from then on, and never as long as a caller says", async () => {
  const minutes = async (title: string) => { await tool("db_create_record", note(title, title)); const { at, until } = (await asks()).at(-1)!; return (Date.parse(until) - Date.parse(at)) / 60_000; };
  expect(await minutes("a")).toBe(60);
  await call("PATCH", "/api/settings", { privacy: { agentAskWait: "day" } });
  expect([(await asks()).length, await minutes("b")]).toEqual([1, 1440]);
  await call("PATCH", "/api/settings", { privacy: { agentAskWait: "evening" } });
  const evening = await minutes("c"); expect(evening).toBeGreaterThanOrEqual(60); expect(evening).toBeLessThanOrEqual(21 * 60);
  expect((await call("PATCH", "/api/settings", { privacy: { agentAskWait: "week" } })).status).toBe(400);
  // It is no setting that an agent may ask for.
  expect((await call("POST", "/mcp", requestOf("settings_update", { patch: { privacy: { agentAskWait: "day" } } }))).data.error.code).toBe(-32001);
});

it("asks for solum-mcp too, by the name that the program gives, and only while Solum is open", async () => {
  const say = await stdio("claude-code\u202e");
  expect((await say("db_create_record", note("From the terminal", "another"))).structuredContent.status).toBe("waiting");
  const [ask] = await asks();
  expect(ask).toMatchObject({ way: "mcp_stdio", agent: "claude-code" });
  await answer(ask!, "once");
  expect((await say("db_create_record", note("From the terminal"))).structuredContent).toMatchObject({ status: "done", record: { title: "From the terminal" } });
  // Nor does another program get anything by saying the same name.
  const other = await stdio("claude-code");
  for (const one of [say, other]) expect((await one("db_create_record", note("Another one"))).structuredContent.status).toBe("waiting");
  expect((await other("db_create_record", { ...note("From the terminal"), body: "More" })).structuredContent.status).toBe("waiting");
  expect(titled("From the terminal")).toHaveLength(1);
  endRun(workspace());
  expect((await say("scheduler_run", { jobId: "brief" })).structuredContent).toMatchObject({ status: "not_asked", message: expect.stringContaining("Solum is not open") });
  expect(await asks()).toHaveLength(2);
  // Time that goes by while Solum is closed uses up nothing: the agent hears that it is closed, and then that nobody answered.
  age(61); const another = note("Another one");
  for (let count = 0; count < 2; count++) expect((await say("db_create_record", another)).structuredContent).toMatchObject({ status: "not_asked", message: expect.stringContaining("Solum is not open") });
  expect(new AgentAsks(ctx.db).expired()).toEqual([]);
  beginRun(workspace());
  expect([(await say("db_create_record", another)).structuredContent.status, (await other("db_create_record", another)).structuredContent.status]).toEqual(["expired", "waiting"]);
}, 30_000);

it("knows a client of 2026-07-28 by the name in its request, and never asks twice about a memory", async () => {
  const session = await openMcp({ url: new URL(`http://127.0.0.1:${ctx.port}/mcp`) }, AbortSignal.timeout(15_000));
  try { await session.call("db_create_record", note("Modern", "a name in the arguments")); } finally { session.close(); }
  expect(await asks()).toMatchObject([{ agent: "solum", change: { record: { title: "Modern" } } }]);
  forestGrantsOf(ctx.db).grant("solum", { scope: { kind: "all" }, mode: "propose", agentName: "solum" });
  expect((await tool("memory_propose_write", { path: "02-ltm/a.md", layer: "ltm", content: "x", agent: "solum" })).structuredContent.proposal.status).toBe("pending");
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

it("changes nothing when the log cannot take the yes, and does not know how a job ended whose end could not be written", async () => {
  const wanted = { jobId: "brief", agent: "codex" };
  await tool("db_create_record", note("Full", "codex")); await tool("scheduler_run", wanted);
  const [full, job] = await asks();
  ctx.db.sqlite.exec("CREATE TRIGGER full BEFORE INSERT ON permission_audit BEGIN SELECT RAISE(ABORT, 'The disk is full'); END");
  for (const ask of [full!, job!]) expect((await answer(ask, "once")).status).toBeGreaterThanOrEqual(400);
  ctx.db.sqlite.exec("DROP TRIGGER full");
  expect([titled("Full"), await ctx.scheduler.listRuns(), await asks()]).toEqual([[], [], [full, job]]);

  ctx.db.sqlite.exec("CREATE TRIGGER full BEFORE INSERT ON scheduler_runs BEGIN SELECT RAISE(ABORT, 'The disk is full'); END");
  expect((await answer(job!, "once")).status).toBeGreaterThanOrEqual(400);
  ctx.db.sqlite.exec("DROP TRIGGER full");
  expect([await status("scheduler_run", wanted), (await unclear()).length]).toEqual(["unclear", 1]);
});

it("notes the records that look like the one an agent asks to add, still adds it, and returns the existing one to the agent (#903)", async () => {
  const existing = ctx.db.createRecord({ type: "task", title: "Renew the passport", dueAt: "2030-02-20", provenance: "user_direct" });
  const wanted = { type: "task", title: "Renew the passport", dueAt: "2030-02-20", agent: "codex" };
  expect(await status("db_create_record", wanted)).toBe("waiting");
  const [ask] = await asks();
  // The question to the person shows what looks like it, with the id and why; nothing is merged or dropped.
  expect(ask!.change).toMatchObject({ kind: "record", record: { title: "Renew the passport" } });
  expect(ask!.similar?.candidates).toContainEqual({ recordId: existing.id, title: "Renew the passport", reasons: expect.arrayContaining(["same-title", "same-day"]) });
  // Another record of the look changing does not change what the yes is for: the same yes still counts.
  ctx.db.updateRecord(existing.id, { dueAt: "2030-02-21" });
  expect((await answer(ask!, "once")).data.done).toBe(true);
  expect(titled("Renew the passport")).toHaveLength(2);
  const created = titled("Renew the passport").find(({ id }) => id !== existing.id)!;
  // The agent hears that it was added, and gets the one that was there already back by id so that it changes that one instead.
  const again = await tool("db_create_record", wanted);
  expect(again.structuredContent).toMatchObject({ status: "done", record: { id: created.id } });
  expect(again.structuredContent.similar.candidates).toContainEqual({ recordId: existing.id, title: "Renew the passport", reasons: expect.arrayContaining(["same-title"]) });
  expect(again.structuredContent.similar.candidates.map(({ recordId }: { recordId: string }) => recordId)).not.toContain(created.id);
});

it("writes the record with no note when nothing looks like it, and keeps a record the user hides from agents out of what an agent hears (#903)", async () => {
  const other = ctx.db.createRecord({ type: "task", title: "Call the dentist", dueAt: "2030-03-01", provenance: "user_direct" });
  expect(await status("db_create_record", { type: "task", title: "Buy milk", dueAt: "2030-03-01", agent: "codex" })).toBe("waiting");
  const [plain] = await asks();
  // A shared day alone is not a sign of the same matter.
  expect(plain!.similar).toBeUndefined();
  await answer(plain!, "once");
  expect((await tool("db_create_record", { type: "task", title: "Buy milk", dueAt: "2030-03-01", agent: "codex" })).structuredContent).not.toHaveProperty("similar");
  // A record that the user keeps from agents is not even named to the agent.
  const hidden = ctx.db.createRecord({ type: "task", title: "Renew the passport", dueAt: "2030-04-01", provenance: "user_direct" });
  updateSettings(ctx.db, { privacy: { excludeNotificationKeywords: ["passport"] } });
  const wanted = { type: "task", title: "Renew the passport", dueAt: "2030-04-01", agent: "codex" };
  await status("db_create_record", wanted);
  const [ask] = (await asks()).filter((one) => one.change.kind === "record" && one.change.record.title === "Renew the passport");
  // The person sees it on their own screen; the agent does not get it back.
  expect(ask!.similar?.candidates).toContainEqual({ recordId: hidden.id, title: "Renew the passport", reasons: expect.any(Array) });
  await answer(ask!, "once");
  const again = await tool("db_create_record", wanted);
  expect(again.structuredContent.record).toBeNull();
  expect(JSON.stringify(again)).not.toContain(hidden.id);
  expect(again.structuredContent).not.toHaveProperty("similar");
});
