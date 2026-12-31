import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";
import { OneDb } from "../db/oneDb.js";
import type { HomeDoing } from "../db/homeConversationState.js";
import { PrivateCover } from "../privacy/privateMode.js";
import { updateSettings } from "../settings/settings.js";
import { API_VENDORS } from "./apiVendors.js";
import { askApi } from "./apiProviders.js";
import { ANSWERS, ModelCompanies, streamed, TEST_KEYS, TEST_MODELS, type TestVendor } from "./apiKeys.testServer.js";
import type { AnswerLive } from "./liveAnswer.js";
import { OPENCODE_MODELS } from "./openCode.js";
import { askModel, type AskOptions } from "./providers.js";
import { answerChat } from "./routing.js";
import { SentLog } from "./sentLog.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-live-"));
  vi.stubEnv("PATH", dir);
  vi.stubEnv("OLLAMA_HOST", "127.0.0.1:9");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

const request = { system: "Be brief.", prompt: "What is Heron?" };
/** Everything that a window could have seen, in its order. */
class Seen implements AnswerLive {
  readonly all: (string | HomeDoing | undefined)[] = [];
  acted = 0;
  text(read: (() => string) | undefined) { this.all.push(read?.() ?? ""); }
  doing(what: HomeDoing | undefined) { this.all.push(what && { ...what }); }
  acts() { this.acted++; }
}
/** A stand-in that writes one line after the other, some of them only when it is asked for the pieces. */
function install(command: string, lines: Record<string, unknown>[]) {
  writeFileSync(join(dir, command), `#!${process.execPath}
const fs = require("node:fs"); fs.readFileSync(0); fs.writeFileSync(${JSON.stringify(join(dir, "args.json"))}, JSON.stringify(process.argv.slice(2)));
const pieces = process.argv.includes("--include-partial-messages");
(async () => { for (const { piece, ...line } of ${JSON.stringify(lines)}) if (!piece || pieces) { process.stdout.write(JSON.stringify(line) + "\\n"); await new Promise((next) => setTimeout(next, 2)); } })();`);
  runnable(join(dir, command));
}
const args = () => JSON.parse(readFileSync(join(dir, "args.json"), "utf8")) as string[];
/** With and without being shown: what comes back has to be the same. */
async function both(model: string, options: AskOptions = {}) {
  const seen = new Seen(), plain = await askModel(model, request, options), plainArgs = args();
  const live = await askModel(model, request, { ...options, live: seen });
  expect(live).toEqual(plain);
  return { answer: live, seen: seen.all, more: args().filter((arg) => !plainArgs.includes(arg)) };
}
const piece = (event: object) => ({ type: "stream_event", event, piece: true as const });
const delta = (text: string) => piece({ type: "content_block_delta", delta: { type: "text_delta", text } });

it("shows what Claude writes piece by piece, and what counts is what it says at the end", async () => {
  install("claude", [
    { type: "system", subtype: "init", tools: [] }, { type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "five_hour", utilization: 0.25, resetsAt: 1_900_000_000 } },
    piece({ type: "message_start", message: {} }), piece({ type: "content_block_start", content_block: { type: "thinking", thinking: "" } }), piece({ type: "content_block_stop" }),
    piece({ type: "content_block_start", content_block: { type: "text", text: "" } }), delta("A "), delta("bird. 🐦"),
    { type: "assistant", message: { content: [{ type: "text", text: "A bird. 🐦" }] } }, { type: "result", is_error: false, result: "A bird. 🐦", total_cost_usd: 0.01, usage: { input_tokens: 3, output_tokens: 2 } },
  ]);
  const { answer, seen, more } = await both("claude");
  expect(answer).toMatchObject({ text: "A bird. 🐦", usage: { inputTokens: 3, outputTokens: 2, costUsd: 0.01 } });
  expect(seen).toEqual([{ kind: "thinking" }, "A ", undefined, "A bird. 🐦"]);
  expect(more).toEqual(["--include-partial-messages"]);
});

it("does not take what Claude says between two tools for its answer", async () => {
  install("claude", [
    piece({ type: "message_start" }), delta("I look."), piece({ type: "content_block_start", content_block: { type: "tool_use", name: "Read" } }),
    piece({ type: "message_start" }), piece({ type: "content_block_start", content_block: { type: "text", text: "" } }), delta("Done."), { type: "result", is_error: false, result: "Done." },
  ]);
  expect((await both("claude")).seen).toEqual(["I look.", { kind: "tool", name: "Read" }, "", "Done.", undefined]);
});

it("shows the steps of Codex as they come, and its text only when it is there", async () => {
  install("codex", [
    { type: "thread.started" }, { type: "item.completed", item: { type: "reasoning", text: "Hm" } }, { type: "item.started", item: { type: "web_search" } }, { type: "item.completed", item: { type: "web_search", query: "heron" } },
    { type: "item.completed", item: { type: "agent_message", text: "A bird." } }, { type: "turn.completed", usage: { input_tokens: 5, output_tokens: 2 } },
  ]);
  const { seen, more } = await both("codex");
  expect(seen).toEqual([{ kind: "thinking" }, { kind: "web" }, undefined, "A bird."]);
  expect(more).toEqual([]);
});

it("shows what Gemini writes, step by step", async () => {
  const step = (step_update: object) => ({ event: "step_update", step_update });
  install("agy", [
    { event: "init", init: {} }, step({ step_index: 1, state: "ACTIVE", step_type: "tool", tool_name: "view" }), step({ step_index: 1, state: "DONE", step_type: "tool", tool_name: "view" }),
    step({ step_index: 2, state: "ACTIVE", step_type: "agent_response", text_delta: "A " }), step({ step_index: 2, state: "DONE", step_type: "agent_response", text_delta: "bird." }),
    { event: "result", result: { status: "SUCCESS", response: "A bird.", usage: { input_tokens: 4, output_tokens: 2 } } },
  ]);
  expect((await both("agy")).seen).toEqual([{ kind: "tool", name: "view" }, undefined, "A ", "A bird."]);
});

it("shows what OpenCode writes, and throws it away with a forbidden tool as before", async () => {
  const text = (words: string) => ({ type: "text", part: { text: words } }), model = `opencode/${Object.keys(OPENCODE_MODELS)[0]}`;
  install("opencode", [{ type: "step_start" }, { type: "reasoning", part: { text: "Hm" } }, text("A "), text("bird."), { type: "step_finish", part: { tokens: { input: 1, output: 1 }, cost: 0 } }]);
  expect((await both(model)).seen).toEqual([{ kind: "thinking" }, "A ", undefined, "A bird."]);
  install("opencode", [text("A bird."), { type: "tool_use", part: { tool: "read", state: { status: "completed" } } }]);
  await expect(askModel(model, request, { live: new Seen() })).rejects.toThrow("It used a tool although it has none here");
});

async function ollama(answer: (res: http.ServerResponse, body: { stream: boolean }) => void, work: () => Promise<void>) {
  const server = http.createServer(async (req, res) => { let text = ""; for await (const chunk of req) text += chunk; answer(res, JSON.parse(text)); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  vi.stubEnv("OLLAMA_HOST", `127.0.0.1:${(server.address() as AddressInfo).port}`);
  try { await work(); } finally { server.closeAllConnections(); server.close(); }
}
it("reads the pieces of Ollama as one answer, also when a character is cut in two", async () => {
  await ollama((res, { stream }) => {
    const end = { done: true, prompt_eval_count: 7, eval_count: 3 };
    if (!stream) return void res.end(JSON.stringify({ message: { content: "새 🐦" }, ...end }));
    const bytes = Buffer.from([{ message: { content: "", thinking: "Hm" }, done: false }, { message: { content: "새 " }, done: false }, { message: { content: "🐦" }, done: false }, { message: { content: "" }, ...end }].map((line) => JSON.stringify(line)).join("\n"));
    const cut = bytes.indexOf(Buffer.from("🐦")) + 2;
    res.write(bytes.subarray(0, cut));
    setTimeout(() => res.end(bytes.subarray(cut)), 20);
  }, async () => {
    const seen = new Seen(), plain = await askModel("ollama/fixture", request);
    expect(await askModel("ollama/fixture", request, { live: seen })).toEqual(plain);
    expect(seen.all).toEqual([{ kind: "thinking" }, "새 ", undefined, "새 🐦"]);
  });
  // It broke off, or says in the middle that it cannot go on. Neither is an answer.
  await ollama((res) => { res.end(JSON.stringify({ message: { content: "Half" }, done: false }) + "\n"); }, async () => { await expect(askModel("ollama/fixture", request, { live: new Seen() })).rejects.toThrow("Ollama"); });
  await ollama((res) => { res.end(JSON.stringify({ message: { content: "Half" }, done: false }) + "\n" + JSON.stringify({ error: "out of memory" })); }, async () => { await expect(askModel("ollama/fixture", request, { live: new Seen() })).rejects.toThrow("out of memory"); });
});

it.each(Object.keys(ANSWERS) as TestVendor[])("shows what %s sends, and answers as without it", async (vendor) => {
  const companies = await new ModelCompanies().open();
  try {
    vi.stubGlobal("fetch", companies.fetch);
    companies.onAsk = (res) => { streamed(res, ANSWERS[vendor]); res.end(); };
    const ask = (live?: AnswerLive) => askApi({ vendor, key: TEST_KEYS[vendor], timeoutMs: 5000 }, { id: TEST_MODELS[vendor] }, request, () => {}, live);
    const seen = new Seen();
    expect(await ask(seen)).toEqual(await ask());
    expect(seen.all.filter((item) => typeof item === "string"), API_VENDORS[vendor].name).toEqual(["Hello ", "Hello there"]);
  } finally { await companies.close(); }
});

it("shows no half of a placeholder, and the real value when the other half is there", () => {
  const cover = new PrivateCover(["Mina Park"]);
  cover.hideRequest("", "Write to Mina Park, mina@example.com");
  const whole = 'Ask [PERSON_1] at [EMAIL_1], see [1] and [AB].', shown = Array.from({ length: whole.length + 1 }, (_, end) => cover.showPart(whole.slice(0, end)));
  for (const text of shown) expect(text).not.toMatch(/\[(P|E|PERSON|EMAIL)[A-Z_\d]*\]?$|PERSON|EMAIL/);
  expect(shown.at(-1)).toBe(cover.show(whole));
  expect(shown.at(-1)).toContain("Ask Mina Park at mina@example.com, see [1] and [AB].");
});

it("covers the pieces in private mode, takes back what another model wrote, and keeps none of it in the log", async () => {
  const db = new OneDb({ workspaceDir: join(dir, "workspace") });
  try {
    updateSettings(db, { privacy: { privateMode: true, privateNames: ["Mina Park"] }, models: { routingMode: "auto", providerPriority: ["claude", "codex"], autoFallbackOnRateLimit: true } });
    install("claude", [piece({ type: "message_start" }), delta("Half an answer"), { type: "result", is_error: true, result: "Claude usage limit reached" }]);
    install("codex", [{ type: "item.completed", item: { type: "agent_message", text: "Mail [PERSON_1]." } }, { type: "turn.completed" }]);
    const seen = new Seen();
    const answer = await answerChat(db, { message: "What about Mina Park?", modelId: "auto", contextSnippets: [], recordStats: { total: 0, tasks: 0, projects: 0, events: 0 } }, { live: seen });
    expect(answer).toMatchObject({ reply: "Mail Mina Park.", modelUsed: "codex" });
    expect(seen.all.filter((item) => typeof item === "string")).toEqual(["", "Half an answer", "", "Mail Mina Park."]);
    expect(JSON.stringify(new SentLog(db).list())).not.toMatch(/Half an answer/);
  } finally { db.close(); }
});

it("takes no refusal for proof when pieces of an answer came before it", async () => {
  const end = { type: "result", is_error: true, result: "Can't reach the API server — check your internet or DNS (ENOTFOUND)", total_cost_usd: 0 }, start = { type: "system", subtype: "init", tools: [] };
  const unsent = async () => (await askModel("claude", request, { once: true, live: new Seen() }).catch((error: unknown) => error) as { unsent?: true }).unsent;
  install("claude", [start, end]);
  expect(await unsent()).toBe(true);
  for (const before of [piece({ type: "message_start", message: {} }), delta("Half")]) { install("claude", [start, before, end]); expect(await unsent()).toBeUndefined(); }
});
