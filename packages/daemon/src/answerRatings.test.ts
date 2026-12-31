import { mkdir, mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { ConversationTurn, HomeConversationState, RatedAnswer, SavedEvalCase, SchedulerJob, SchedulerRunRecord } from "@solum/core";
import { SentLog, updateSettings } from "@solum/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

let root: string, ctx: SolumContext, server: http.Server;
async function start() {
  ctx = await createSolumContext({ workspaceDir: path.join(root, "workspace"), port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
}
async function stop() {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
}
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "solum-ratings-"));
  const bin = path.join(root, "bin");
  await mkdir(bin);
  runnable(path.join(bin, "claude"), `#!${process.execPath}
    if (["auth", "login"].includes(process.argv[2])) process.exit(0);
    require("node:fs").readFileSync(0);
    console.log(JSON.stringify({ type: "result", is_error: false, result: "The heron flies on Monday.", usage: { input_tokens: 30, output_tokens: 7 } }));`);
  vi.stubEnv("PATH", bin); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
  await start();
  await ctx.memoryHub.importEntries([{ path: "03-mtm/heron.md", layer: "mtm", title: "Heron", content: "# Heron\nThe heron flies over the harbour on Friday.", updatedAt: "2030-01-02T00:00:00Z" }], "test");
});
afterEach(async () => { await stop(); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true, maxRetries: 10 }); });

async function call<T>(method: string, route: string, body?: unknown, status = 200): Promise<T> {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, { method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  const data = await response.json() as T & { error?: string };
  expect(response.status, data.error).toBe(status);
  return data;
}
type Turns = { turns: (ConversationTurn & { rated?: { id: string; rating: string; reason?: string } })[] };

it("takes a rated answer from the chat to a saved case, and its result into the history", async () => {
  const chat = await call<{ conversation: { id: string }; turnId: number; pages: string[] }>("POST", "/api/chat", { message: "When does the heron fly?", modelId: "claude" });
  expect(chat).toMatchObject({ turnId: expect.any(Number), pages: ["03-mtm/heron.md"] });
  const rating = `/api/conversations/${chat.conversation.id}/answers/${chat.turnId}/rating`;
  await call("PUT", rating, { rating: "sideways" }, 400);
  await call("PUT", rating, { rating: "down", reason: "a text of the user" }, 400);
  await call("PUT", `/api/conversations/another/answers/${chat.turnId}/rating`, { rating: "up" }, 400);
  const { rated } = await call<{ rated: { id: string } }>("PUT", rating, { rating: "down", reason: "wrong" });

  // The rating outlives solumd, and is on the answer when the chat is opened again.
  await stop(); await start();
  expect((await call<Turns>("GET", `/api/conversations/${chat.conversation.id}`)).turns).toMatchObject([{ id: chat.turnId, rated: { id: rated.id, rating: "down", reason: "wrong" } }]);
  const { answers } = await call<{ answers: RatedAnswer[] }>("GET", "/api/rated-answers?rating=down");
  expect(answers).toMatchObject([{ question: "When does the heron fly?", answer: "The heron flies on Monday.", model: "claude", pages: ["03-mtm/heron.md"], reason: "wrong" }]);
  expect((await call<{ answers: RatedAnswer[] }>("GET", "/api/rated-answers?rating=up")).answers).toEqual([]);
  // It leads to the call that wrote it, and to what went out for that.
  const usageId = answers[0]!.usageId!;
  expect(ctx.db.sqlite.prepare("SELECT model, input_tokens FROM model_usage WHERE id = ?").get(usageId)).toEqual({ model: "claude", input_tokens: 30 });
  expect(ctx.db.sqlite.prepare("SELECT used_for FROM sent_requests WHERE usage_id = ?").all(usageId)).toEqual([{ used_for: "chat" }]);

  const { case: saved } = await call<{ case: SavedEvalCase }>("POST", "/api/eval-cases", { ratingId: rated.id, expectation: { kind: "expected-answer", text: "on Friday" }, runWith: "claude" });
  await call("POST", "/api/eval-cases", { ratingId: rated.id, expectation: { kind: "cites", recordIds: [], pageIds: [] } }, 400);
  await call("POST", "/api/eval-cases", { ratingId: "gone", expectation: { kind: "says-it-does-not-know" } }, 400);
  const { jobs } = await call<{ jobs: SchedulerJob[] }>("GET", "/api/bootstrap"), job = jobs.find(({ type }) => type === "answer_eval")!;
  await call("POST", `/api/scheduler/${job.id}/run`);
  const [run] = (await call<{ runs: SchedulerRunRecord[] }>("GET", `/api/scheduler/${job.id}/runs?limit=1`)).runs;
  expect(run).toMatchObject({ status: "ok", metrics: { savedCases: 1, savedPassed: 0, savedNotRun: 0 } });
  expect((await call<{ cases: SavedEvalCase[] }>("GET", "/api/eval-cases")).cases).toMatchObject([{ id: saved.id, results: [{ outcome: "fail", model: "claude", answer: "The heron flies on Monday." }] }]);
  expect((await call<{ notices: { kind: string }[] }>("GET", "/api/notices")).notices).toMatchObject([{ kind: "case_failed", failed: 1, cases: 1 }]);
  // As on Home, where a model that has not kept to the form of a plan is asked for the answer alone.
  expect(new SentLog(ctx.db).list({ usedFor: "answer_eval" }).entries).toHaveLength(2);

  expect((await call<{ case: SavedEvalCase }>("PATCH", `/api/eval-cases/${saved.id}`, { expectation: { kind: "expected-answer", text: "on Monday" } })).case).toMatchObject({ results: [], runWith: "claude" });
  await call("PATCH", "/api/eval-cases/gone", { question: "x" }, 404);
  await call("DELETE", `/api/eval-cases/${saved.id}`); await call("DELETE", `/api/eval-cases/${saved.id}`, undefined, 404);
  await call("DELETE", rating);
  expect((await call<Turns>("GET", `/api/conversations/${chat.conversation.id}`)).turns[0]).not.toHaveProperty("rated");
});

it("has the rating of an answer in the one conversation of Home, also after a restart", async () => {
  const home = () => call<HomeConversationState>("GET", "/api/home/conversation");
  const { draft } = await call<{ draft: HomeConversationState["draft"] }>("PATCH", "/api/home/draft", { value: "When does the heron fly?", onDevice: false, modelId: "claude", attachmentIds: [], expectedRevision: (await home()).draft.revision });
  await call("POST", "/api/home/ask", { message: draft.value, modelId: "claude", attachmentIds: [], onDevice: false, expectedRevision: draft.revision });
  const { conversation, turns: [turn] } = await home(), rating = `/api/conversations/${conversation!.id}/answers/${turn!.id}/rating`;
  expect(turn).toMatchObject({ reply: "The heron flies on Monday." }); expect(turn).not.toHaveProperty("rated");
  const { rated } = await call<{ rated: { id: string } }>("PUT", rating, { rating: "down", reason: "wrong" });
  await stop(); await start();
  expect((await home()).turns).toMatchObject([{ id: turn!.id, rated: { id: rated.id, rating: "down", reason: "wrong" } }]);
  await call("DELETE", rating);
  expect((await home()).turns[0]).not.toHaveProperty("rated");
});

it("writes a file for other tools with the words only while the user has them kept", async () => {
  const chat = await call<{ conversation: { id: string }; turnId: number }>("POST", "/api/chat", { message: "When does the heron fly?", modelId: "claude" });
  const { rated } = await call<{ rated: { id: string } }>("PUT", `/api/conversations/${chat.conversation.id}/answers/${chat.turnId}/rating`, { rating: "down" });
  const file = async () => JSON.parse((await call<{ jsonl: string }>("POST", "/api/rated-answers/export", { ids: [rated.id] })).jsonl) as { attributes: Record<string, unknown> };
  const { attributes } = await file();
  expect(attributes).toMatchObject({ "gen_ai.operation.name": "chat", "gen_ai.request.model": "claude", "gen_ai.usage.input_tokens": 30, "gen_ai.usage.output_tokens": 7, "solum.feedback.rating": "down" });
  expect(JSON.stringify(attributes)).not.toContain("heron");
  updateSettings(ctx.db, { privacy: { keepSentText: true } });
  expect((await file()).attributes["gen_ai.output.messages"]).toEqual([{ role: "assistant", content: "The heron flies on Monday." }]);
});
