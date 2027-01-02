import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type SavedEvalCase, SentLog, updateSettings, UsageLog } from "@solum/core";
import { runnable } from "../../../scripts/testing/stand-in.mjs";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let dir: string, ctx: SolumContext, server: Server;
type Sent = { system: string; prompt: string };
const sent = (): Sent[] => existsSync(join(dir, "log")) ? JSON.parse(readFileSync(join(dir, "log"), "utf8")) : [];
const answer = (text: string) => ({ answer: text });
/** A stand-in for a model on a stubbed PATH: says these one after another and keeps what it was sent. */
function script(...replies: object[]) {
  rmSync(join(dir, "log"), { force: true });
  writeFileSync(join(dir, "claude"), `#!${process.execPath}
const fs=require("node:fs"),log=${JSON.stringify(join(dir, "log"))},replies=${JSON.stringify(replies)};
const calls=fs.existsSync(log)?JSON.parse(fs.readFileSync(log,"utf8")):[];
calls.push({prompt:fs.readFileSync(0,"utf8"),system:fs.readFileSync("instructions.txt","utf8")});fs.writeFileSync(log,JSON.stringify(calls));
console.log(JSON.stringify({type:"result",is_error:false,result:JSON.stringify(replies[calls.length-1]??{answer:"UNEXPECTED"}),usage:{input_tokens:3,output_tokens:4}}));
`);
  runnable(join(dir, "claude"));
}
async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}${route}`, {
    method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey }, ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const data = await response.json() as any;
  expect(response.status, data.error).toBe(200);
  return data;
}
async function ask(message: string) {
  const { draft } = await call("GET", "/api/home/conversation");
  const kept = await call("PATCH", "/api/home/draft", { value: message, modelId: "claude", onDevice: false, attachmentIds: [], expectedRevision: draft.revision });
  return call("POST", "/api/home/ask", { message, modelId: "claude", onDevice: false, attachmentIds: [], expectedRevision: kept.draft.revision });
}
const page = (path: string, text: string) => { const at = join(ctx.memoryHub.rootDir, path); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text); };
const note = (title: string, body: string) => ctx.db.createRecord({ type: "note", title, body, provenance: "user_direct" });
/** Rates the answer that Home has just given, and saves it as a case. */
async function saveCase(turnId: number, expectation: object, more: object = {}): Promise<SavedEvalCase> {
  const { conversation } = await call("GET", "/api/home/conversation");
  const { rated } = await call("PUT", `/api/conversations/${conversation.id}/answers/${turnId}/rating`, { rating: "down" });
  return (await call("POST", "/api/eval-cases", { ratingId: rated.id, expectation, runWith: "claude", ...more })).case;
}
const runCases = async () => (await call("POST", "/api/scheduler/answer_eval/run")).run;
const resultOf = async (id: string) => (await call("GET", "/api/eval-cases")).cases.find((one: SavedEvalCase) => one.id === id).results[0];
/** Everything that a chat, or something that the model does for it, would leave. */
const left = () => ["conversations", "conversation_turns", "records", "record_changes", "dashboards", "scheduler_own_jobs", "task_admissions", "agent_asks", "project_profiles", "notices_seen"].map((table) =>
  [table, ctx.db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(table) ? ctx.db.sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n : 0]);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-like-home-"));
  for (const [key, value] of [["HOME", dir], ["PATH", dir], ["OLLAMA_HOST", "127.0.0.1:1"], ["SOLUM_CREDENTIALS", "file"]] as const) vi.stubEnv(key, value);
  script();
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0, finishRestore: true });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => { server.close(() => resolve()); });
  ctx.db.close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

const QUESTION = "When is the launch, and who said so?";
const SEARCHES = [{ tool: "search_everything", queries: ["launch day", "출시일"] }, { tool: "read_memory", source: "M1" }];
function workspace() {
  page("02-ltm/launch.md", "# Launch\n\nThe launch day is agreed with marketing.\nIt was Jiyoung who wanted it.\n");
  return note("Launch memo", "First line\nThe launch day moved to 27 January");
}

describe("a saved case", () => {
  it("is asked with the searches and gets the sources that the same question gets on Home", async () => {
    const memo = workspace();
    script(...SEARCHES, answer("27 January [R1], as Jiyoung wanted [M1]."));
    const home = await ask(QUESTION), onHome = sent();
    expect(home.recordContext.sources).toMatchObject([{ recordId: memo.id, cited: true }]);
    const made = await saveCase(home.turnId, { kind: "cites", recordIds: [memo.id], pageIds: ["02-ltm/launch.md"] });
    expect(made.cited).toEqual({ recordIds: [memo.id], pageIds: ["02-ltm/launch.md"] });
    script(...SEARCHES, answer("27 January [R1], as Jiyoung wanted [M1]."));
    expect(await runCases()).toMatchObject({ status: "ok", metrics: { savedCases: 1, savedPassed: 1, savedNotRun: 0 } });
    const again = sent(), of = ({ prompt }: Sent) => { const { capabilities, ...rest } = JSON.parse(prompt); const { memory, web } = capabilities; return { ...rest, memory, web }; };
    // Word for word what Home has sent, also what each search has brought. Only offers that belong to a chat are missing.
    expect(again).toHaveLength(3);
    expect(again.map(of)).toEqual(onHome.map(of));
    // Home tells the live turn what else Home is running, waiting and just ended; a saved case is no chat and has none of that.
    const nothing = "\n\nNothing is running, waiting or just ended on Home.", withoutWork = (system: string) => system.replace(nothing, "");
    expect(onHome[0]!.system).toContain(nothing);
    expect(again[0]!.system).not.toContain(nothing);
    expect(again.map(({ system }) => system)).toEqual(onHome.map(({ system }) => withoutWork(system)));
    expect(JSON.parse(again[0]!.prompt).capabilities).toMatchObject({ considerTask: false, considerJob: false, saveNote: false, changeRecords: false });
    expect(again[0]!.prompt).not.toContain('"location"');
    expect(again[2]!.prompt).toContain("It was Jiyoung who wanted it.");
  });

  it("passes when the record that it needs is cited, and fails when it is not", async () => {
    const memo = workspace();
    script(SEARCHES[0]!, answer("27 January [R1]."));
    const { turnId } = await ask(QUESTION), { id } = await saveCase(turnId, { kind: "cites", recordIds: [memo.id], pageIds: [] });
    script(SEARCHES[0]!, answer("27 January [R1]."));
    await runCases(); expect(await resultOf(id)).toMatchObject({ outcome: "pass", answer: "27 January [R1]." });
    // Found, and not what the answer goes by.
    script(SEARCHES[0]!, answer("It is agreed with marketing [M1]."));
    await runCases(); expect(await resultOf(id)).toMatchObject({ outcome: "fail" });
    // A label that stands for nothing is no source.
    script(answer("27 January [R1]."));
    await runCases(); expect(await resultOf(id)).toMatchObject({ outcome: "fail", answer: "27 January [?]." });
    const { records } = await call("GET", "/api/eval-cases");
    expect(records).toEqual({ [memo.id]: "Launch memo" });
  });

  it("leaves nothing but its result, what it sent and what that used", async () => {
    workspace();
    script(answer("Soon."));
    const { turnId } = await ask(QUESTION), { id } = await saveCase(turnId, { kind: "expected-answer", text: "27 January" });
    const before = left(), pages = await ctx.memoryHub.exportEntries(), used = new UsageLog(ctx.db).list().length, turns = (await call("GET", "/api/home/conversation")).turns;
    for (const wants of [{ tool: "consider_task" }, { tool: "consider_job" }, { tool: "consider_save_note" }, { tool: "consider_change" }, { tool: "current_location" }, { tool: "search_web" }, { tool: "create_dashboard" }, SEARCHES[0]!]) {
      script(wants, answer("27 January."));
      await runCases();
      expect((await resultOf(id)).outcome, JSON.stringify(wants)).toMatch(/pass|fail/);
    }
    expect(left()).toEqual(before);
    expect(await ctx.memoryHub.exportEntries()).toEqual(pages);
    expect((await call("GET", "/api/home/conversation")).turns).toEqual(turns);
    const log = new SentLog(ctx.db).list({}, { limit: 100 }).entries;
    expect(log.filter(({ usedFor }) => usedFor === "chat")).toHaveLength(1);
    expect(log.filter(({ usedFor }) => usedFor === "answer_eval").length).toBe(log.length - 1);
    expect(new UsageLog(ctx.db).list().length - used).toBe(log.length - 1);
  });

  it("makes no dashboard, whatever the question asks for", async () => {
    script(answer("Here."));
    const { turnId } = await ask("Which day is it?"), { id } = await saveCase(turnId, { kind: "says-it-does-not-know" }, { question: "Create a dashboard of my tasks" });
    script({ tool: "create_dashboard" });
    const before = ctx.db.listDashboards().length;
    await runCases();
    expect(await resultOf(id)).toMatchObject({ outcome: "fail" });
    expect(ctx.db.listDashboards()).toHaveLength(before);
  });
});

describe("a run of the saved cases at night", () => {
  it("sends nothing while Home stays on this computer, while the budget is used up, or for Solum Local", async () => {
    script(answer("Soon."));
    const { turnId } = await ask(QUESTION), { id } = await saveCase(turnId, { kind: "says-it-does-not-know" });
    script(answer("I do not know."));
    updateSettings(ctx.db, { privacy: { homeLocalOnly: true } });
    await runCases(); expect(await resultOf(id)).toMatchObject({ outcome: "error", problem: { key: "This message may only go to a model on this computer. Choose one of those." } });
    updateSettings(ctx.db, { privacy: { homeLocalOnly: false }, models: { monthlyBudgetUsd: 1 } });
    new UsageLog(ctx.db).record({ at: new Date().toISOString(), model: "claude", task: "chat", reason: "", inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, usageSource: "measured", costUsd: 2, durationMs: 1, status: "ok" } as Parameters<UsageLog["record"]>[0]);
    await runCases(); expect(await resultOf(id)).toMatchObject({ outcome: "error", problem: { key: "This month's budget of ${limit} is used up." } });
    updateSettings(ctx.db, { models: { monthlyBudgetUsd: 0 } });
    await call("PATCH", `/api/eval-cases/${id}`, { runWith: "solum-local" });
    await runCases(); expect(await resultOf(id)).toMatchObject({ outcome: "error", problem: { key: "Solum Local cannot answer as Home does. Pick an AI for this case." } });
    expect(sent()).toEqual([]);
    await call("PATCH", `/api/eval-cases/${id}`, { runWith: "claude" });
    await runCases(); expect(await resultOf(id)).toMatchObject({ outcome: "pass" });
  });
});

it("gives what a case can go by, and the questions of the search with where the page came", async () => {
  const memo = workspace();
  script(SEARCHES[0]!, answer("27 January [R1]."));
  const { turnId } = await ask(QUESTION), { conversation } = await call("GET", "/api/home/conversation");
  const { rated } = await call("PUT", `/api/conversations/${conversation.id}/answers/${turnId}/rating`, { rating: "down" });
  expect(await call("GET", `/api/rated-answers/${rated.id}/sources`)).toEqual({ model: "claude", records: { [memo.id]: "Launch memo" } });
  await call("POST", "/api/eval-cases", { ratingId: rated.id, expectation: { kind: "cites", recordIds: [], pageIds: ["02-ltm/launch.md"] }, runWith: "claude" });
  expect((await call("POST", "/api/scheduler/retrieval_eval/run")).run).toMatchObject({ status: "ok", metrics: { cases: 1, top1Pct: 100, fromCases: 1 } });
  const { questions } = await call("GET", "/api/retrieval-questions");
  expect(questions).toMatchObject([{ question: QUESTION, path: "02-ltm/launch.md", rank: 1, otherLanguage: false }]);
});
