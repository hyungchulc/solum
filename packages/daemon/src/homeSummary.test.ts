import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Conversations } from "@solum/core";
import { runnable } from "../../../scripts/testing/stand-in.mjs";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let dir: string, ctx: SolumContext, server: Server;
const sent = (): { prompt: string; system: string }[] => existsSync(join(dir, "log")) ? JSON.parse(readFileSync(join(dir, "log"), "utf8")) : [];
const summaries = () => sent().filter(({ system }) => system.includes("Roll the previous synopsis"));
/** A stand-in for a model that writes `summary` when it is asked for a synopsis, and else an answer. */
function model(summary: string) {
  runnable(join(dir, "claude"), `#!${process.execPath}
const fs=require("node:fs"),log=${JSON.stringify(join(dir, "log"))},calls=fs.existsSync(log)?JSON.parse(fs.readFileSync(log,"utf8")):[];
const system=fs.readFileSync("instructions.txt","utf8");calls.push({prompt:fs.readFileSync(0,"utf8"),system});fs.writeFileSync(log,JSON.stringify(calls));
console.log(JSON.stringify({type:"result",is_error:false,result:system.includes("Roll the previous synopsis")?${JSON.stringify(summary)}:JSON.stringify({answer:"Fine."})}));
`);
}
async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}${route}`, {
    method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey }, ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  return { status: response.status, data: await response.json() };
}
async function ask(message: string) {
  const { data } = await call("GET", "/api/home/conversation"), rest = { modelId: "claude", onDevice: false, attachmentIds: [] };
  const draft = await call("PATCH", "/api/home/draft", { value: message, ...rest, expectedRevision: data.draft.revision });
  const answer = await call("POST", "/api/home/ask", { message, ...rest, expectedRevision: draft.data.draft.revision });
  expect(answer.status, answer.data.error).toBe(200);
  return answer.data;
}
/** Older turns that do not fit any more, before the shared conversation. */
async function longTalk() {
  const { conversation } = await ask("First question"), chats = new Conversations(ctx.db);
  for (let i = 0; i < 20; i++) chats.add(conversation.id, { message: `Older ${i} ${"x".repeat(800)}`, reply: `Yes ${"y".repeat(800)}`, modelUsed: "claude", onDevice: false, context: [], files: [] });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-home-summary-"));
  for (const [key, value] of [["HOME", dir], ["PATH", dir], ["OLLAMA_HOST", "127.0.0.1:1"], ["SOLUM_CREDENTIALS", "file"]] as const) vi.stubEnv(key, value);
  model("");
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0, finishRestore: true });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => { server.close(() => resolve()); });
  ctx.db.close();
  vi.restoreAllMocks(); vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

it("keeps a summary of 3,400 characters shortened, has it in the answer, and does not pay for the same turns again", async () => {
  const sentence = "The user decided to paint the boat in OLDER-NAVY and to ask Mina first. ";
  await longTalk();
  model(sentence.repeat(Math.ceil(3400 / sentence.length)));
  await ask("What did we decide?");
  expect(summaries()).toHaveLength(1);
  expect(summaries()[0]!.system).toContain("at most 2000 characters");
  expect(sent().at(-1)!.prompt).toContain("OLDER-NAVY");
  await ask("And then?");
  expect(sent().at(-1)!.prompt).toContain("OLDER-NAVY");
  // What is new since is at most the one turn that has become old meanwhile, never the turns from before.
  const [first, ...more] = summaries().map(({ prompt }) => (JSON.parse(prompt.slice(prompt.indexOf("{"), prompt.lastIndexOf("}") + 1)) as { next: { id: number }[] }).next.map(({ id }) => id));
  for (const next of more) expect(next.some((id) => first!.includes(id))).toBe(false);
  const uses = (await call("GET", "/api/sent?usedFor=chat_summary")).data.entries;
  expect(uses).toHaveLength(summaries().length);
  expect(uses[0]).toMatchObject({ usedFor: "chat_summary", parts: [expect.objectContaining({ kind: "earlier" })] });
});

it("asks no third time for a summary that never comes, says so in the answer, and tries again once there are new older turns", async () => {
  await longTalk();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const first = await ask("One");
  expect(first.tools).toContainEqual(expect.objectContaining({ tool: "summarize_earlier_turns", outcome: "unused" }));
  expect(sent().at(-1)!.prompt).toContain("could not be summarized");
  const tries = [summaries().length];
  for (const question of ["Two", "Three", "Four", "Five"]) { await ask(question); tries.push(summaries().length); }
  // A short question makes room for no older turn, so the same ones are waited with.
  expect(tries).toEqual([1, 2, 2, 2, 2]);
  await ask("Long ".repeat(400));
  await ask("Six");
  expect(summaries()).toHaveLength(3);
});
