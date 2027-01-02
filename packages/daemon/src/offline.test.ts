import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBackup, LimitLog, prepareRestore, startChatQueue } from "@solum/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { runnable, unstartable } from "../../../scripts/testing/stand-in.mjs";

let dir: string, ctx: SolumContext, server: http.Server, ollama: http.Server, local: { name: string; remote_host?: string; says?: string; fails?: string }[], asked: string[], heard: string[];

async function start() {
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0, finishRestore: true });
  // This computer may have no network where the tests run.
  Object.assign(ctx.chatQueue, { network: () => "10.0.0.2" });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
}
async function stop() {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-offline-"));
  local = []; asked = []; heard = [];
  ollama = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (req.url === "/api/tags") { res.end(JSON.stringify({ models: local })); return; }
    // Such as a question about its window. It is not an answer to a message.
    if (req.url !== "/api/chat") { res.writeHead(404).end("{}"); return; }
    const { model } = JSON.parse(body), { says, fails = "does not support chat" } = local.find(({ name }) => name === model)!;
    asked.push(model); heard.push(body);
    if (says) res.end(JSON.stringify({ message: { content: says } })); else res.writeHead(400).end(JSON.stringify({ error: fails }));
  });
  await new Promise<void>((resolve) => ollama.listen(0, "127.0.0.1", resolve));
  vi.stubEnv("PATH", dir);
  vi.stubEnv("OLLAMA_HOST", `127.0.0.1:${(ollama.address() as { port: number }).port}`);
  // Each says what stands in "connection", or answers, and writes down what it was asked.
  for (const command of ["claude", "codex"]) program(command, `
    const fs = require("node:fs"), input = fs.readFileSync(0, "utf8"), problem = fs.readFileSync(${JSON.stringify(join(dir, "connection"))}, "utf8");
    fs.appendFileSync(${JSON.stringify(join(dir, "tried"))}, "x");
    if (!problem) fs.appendFileSync(${JSON.stringify(join(dir, "got"))}, JSON.stringify(input.split("\\n").findLast((line) => line && !line.startsWith("["))) + "\\n");
    console.log(${command === "claude" ? "JSON.stringify({ type: 'result', is_error: !!problem, result: problem || 'Answer' })"
      : "problem ? JSON.stringify({ type: 'turn.failed', error: { message: problem } }) : [{ type: 'item.completed', item: { type: 'agent_message', text: 'Answer' } }, { type: 'turn.completed' }].map((e) => JSON.stringify(e)).join('\\n')"});`);
  program("ollama", "");
  connection("off");
  await start();
});
afterEach(async () => {
  await stop();
  ollama.closeAllConnections(); ollama.close();
  vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

function program(name: string, script: string) {
  // A question about the sign-in ("claude auth status", "codex login status") asks nobody anything.
  writeFileSync(join(dir, name), `#!${process.execPath}\nconst aboutSignIn = ["auth", "login"].includes(process.argv[2]); if (aboutSignIn) process.exit(0);\n${script}`);
  runnable(join(dir, name));
}
const connection = (now: "on" | "off" | string) => writeFileSync(join(dir, "connection"), now === "on" ? "" : now === "off" ? "API Error: Unable to connect to API (ENOTFOUND)" : now);
const got = () => (existsSync(join(dir, "got")) ? readFileSync(join(dir, "got"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as string) : []);
const tried = () => (existsSync(join(dir, "tried")) ? readFileSync(join(dir, "tried"), "utf8").length : 0);

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
const say = (message: string, extra: object = {}) => call("POST", "/api/chat", { message, modelId: "claude", ...extra });
const choose = (whenOffline: string, more: object = {}) => call("PATCH", "/api/settings", { models: { whenOffline, ...more } });
const read = async (id: string) => (await call("GET", `/api/conversations/${id}`)).data;
const queueOf = async (id: string) => (await read(id)).queue.map(({ message, state, reason }: Record<string, any>) => [message, state, ...(reason ? [reason.key ?? reason] : [])]);
const run = () => { ctx.chatQueue.hint(); return ctx.chatQueue.run(new AbortController().signal); };
const UNSURE = " It may have arrived, so Solum does not send it again by itself.";
const REACH = "Solum could not reach the service of Claude Code. API Error: Unable to connect to API (ENOTFOUND)";

it("only says so at first, and never takes another failure for a missing connection", async () => {
  local = [{ name: "small", says: "Here" }];
  const { status, data } = await say("Hi");
  expect([status, data.error, data.text.key]).toEqual([502, REACH, "Solum could not reach the service of {name}. {reason}"]);
  for (const choice of ["wait", "local"]) {
    await choose(choice);
    for (const [problem, said = problem] of [["Invalid API key · Please run /login"], ["You've hit your usage limit", "Its limit is used up."], ["API Error: 400 too long"], ["API Error: 529 overloaded"]] as const) {
      connection(problem);
      expect(await say("Hi")).toMatchObject({ status: 502, data: { error: "Claude Code: " + said } });
    }
  }
  expect([asked, (await call("GET", "/api/conversations")).data.conversations]).toEqual([[], []]);
  expect((await choose("maybe")).status).toBe(400);
});

it("lets nothing of an incognito chat wait, and nothing that waits go out in an incognito session", async () => {
  const saved = () => ["conversations", "conversation_turns", "chat_queue"].map((table) => ctx.db.sqlite.prepare(`SELECT * FROM ${table}`).all());
  await choose("wait");
  const { data: { conversation: { id } } } = await say("One"), before = saved();
  // Solum is incognito for all of it: Home is the chat that is only in the memory of solumd.
  await call("PUT", "/api/incognito", { reads: true });
  const alone = await say("heron");
  expect([alone.status, alone.data.error]).toEqual([502, REACH + " It does not wait for a connection, because nothing of an incognito chat is kept."]);
  connection("on");
  await run();
  expect([got(), await queueOf(id), saved()]).toEqual([[], [["One", "waiting"]], before]);
  // A model on this computer answers, when the user has chosen that.
  connection("off"); local = [{ name: "small", says: "Here" }];
  await choose("local");
  const { data: { reply, routing, conversation } } = await say("heron");
  expect([reply, routing.reason]).toEqual(["Here", "Solum could not reach the service, so a model on this computer answered, as you chose in Settings."]);
  expect(await read(conversation.id)).toMatchObject({ conversation: { incognito: true }, turns: [{ message: "heron" }], queue: [] });
  expect(JSON.stringify([saved(), ctx.db.sqlite.prepare("SELECT * FROM sent_requests").all(), ctx.db.sqlite.prepare("SELECT * FROM model_usage").all()])).not.toMatch(/heron|a model on this computer answered/);
});

it("lets messages wait in their order, also over a restart, and sends each once when the service answers", async () => {
  await choose("wait");
  const { data: { queued, conversation: { id }, reply } } = await say("One");
  expect([queued, reply]).toEqual([{ id: expect.any(Number), message: "One", chosen: "claude", modelId: "claude", web: false, files: [], state: "waiting", createdAt: expect.any(String) }, undefined]);
  // It goes behind the first without a try of its own.
  expect([(await say("Two", { conversationId: id })).data.queued.message, tried()]).toEqual(["Two", 1]);
  expect((await call("GET", "/api/conversations")).data.conversations).toMatchObject([{ id, title: "One", unsent: true }]);
  await run();
  expect([await queueOf(id), tried()]).toEqual([[["One", "waiting"], ["Two", "waiting"]], 2]);

  await stop(); await start();
  await run();
  expect([await queueOf(id), got()]).toEqual([[["One", "waiting"], ["Two", "waiting"]], []]);
  connection("on");
  // The third comes when the connection is back already. The timer of solumd sends all of them.
  await say("Three", { conversationId: id });
  await call("POST", "/api/online");
  const end = startChatQueue(ctx.chatQueue, { intervalMs: 20 });
  await vi.waitFor(async () => expect(await queueOf(id)).toEqual([]), 10_000);
  await end();
  expect(got()).toEqual(["One", "Two", "Three"]);
  const { turns, conversation } = await read(id);
  expect(turns.map(({ message, reply: said, routing }: Record<string, any>) => [message, said, routing.reason])).toEqual(["One", "Two", "Three"].map((message) =>
    [message, "Answer", "Chosen by you. It waited until the service could be reached, as you chose in Settings."]));
  expect(conversation).toMatchObject({ modelId: "claude", onDevice: false });
  await run();
  expect(got()).toHaveLength(3);
});

it("does not queue or persist an ephemeral composer lookup even after an offline attempt",async()=>{
  await choose("wait");
  const create=async(query:string)=>(await call("POST","/api/search/session",{workspaceKey:ctx.workspaceKey,query,includeMemory:false},{"X-Solum-Request":"1"})).data.sessionId;
  const first=await create("Lookup first")
  expect(await call("POST","/api/chat",{message:"Lookup first",modelId:"claude",localSearchSessionId:first},{"X-Solum-Request":"1"})).toMatchObject({status:409,data:{error:expect.stringContaining("cannot wait")}})
  expect(ctx.db.sqlite.prepare("SELECT count(*) AS n FROM chat_queue").get()!.n).toBe(0)
  const {data:{conversation:{id}}}=await say("Earlier")
  const before=tried(), second=await create("Lookup behind")
  expect(await call("POST","/api/chat",{message:"Lookup behind",modelId:"claude",conversationId:id,localSearchSessionId:second},{"X-Solum-Request":"1"})).toMatchObject({status:409,data:{error:expect.stringContaining("cannot wait")}})
  expect(tried()).toBe(before)
  expect(await queueOf(id)).toEqual([["Earlier","waiting"]])
})

it("lets nothing wait for a yes that was taken back while the message was first tried, also when it was given again", async () => {
  const marker = "trying";
  for (const again of [["tell", "wait"], ["local", "wait"], ["tell"]]) {
    await choose("wait");
    // The program takes its time, and says only then that nobody took the connection.
    program("claude", `const fs = require("node:fs"); fs.readFileSync(0); fs.writeFileSync(${JSON.stringify(join(dir, marker))}, "");
      const end = setInterval(() => { if (!fs.existsSync(${JSON.stringify(join(dir, marker))})) { clearInterval(end); console.log(JSON.stringify({ type: "result", is_error: true, result: "API Error: Unable to connect to API (ENOTFOUND)" })); } }, 10);`);
    const answer = say("Mine");
    await vi.waitFor(() => expect(existsSync(join(dir, marker))).toBe(true), 5_000);
    for (const choice of again) await choose(choice);
    rmSync(join(dir, marker));
    // The app keeps the text in the field, as after any failure.
    expect(await answer).toMatchObject({ status: 502, data: { error: REACH } });
  }
  expect([(await call("GET", "/api/conversations")).data.conversations, ctx.db.sqlite.prepare("SELECT count(*) AS n FROM chat_queue").get()!.n]).toEqual([[], 0]);
});

it("goes by what was chosen when the message came in, also when Solum was busy with a folder or a plugin before it looked at it", async () => {
  const { followSettings } = ctx, started = join(dir, "started");
  program("claude", `const fs = require("node:fs"); fs.readFileSync(0); fs.writeFileSync(${JSON.stringify(started)}, "");
    console.log(JSON.stringify({ type: "result", is_error: true, result: "API Error: Unable to connect to API (ENOTFOUND)" }));`);
  for (const [before, ...then] of [["wait", "tell", "wait"], ["wait", "local", "wait"], ["tell", "wait"], ["local", "wait"], ["wait", "tell"]] as const) {
    await choose(before!);
    let go!: () => void;
    const held = new Promise<void>((resolve) => { go = resolve; }), busy = vi.fn(async () => { await held; await followSettings(); });
    ctx.followSettings = busy;
    const answer = say("Mine");
    await vi.waitFor(() => expect(busy).toHaveBeenCalled());
    ctx.followSettings = followSettings;
    for (const choice of then) await choose(choice);
    expect(existsSync(started)).toBe(false);
    go();
    expect(await answer).toMatchObject({ status: 502, data: { error: REACH } });
    rmSync(started);
  }
  expect(ctx.db.sqlite.prepare("SELECT count(*) AS n FROM chat_queue").get()!.n).toBe(0);
});

it("sends nothing that the user took back, kept here or switched off, and gives back what was written", async () => {
  await choose("wait");
  const { data: { attachment } } = await call("POST", "/api/upload", { name: "a.txt", mimeType: "text/plain", contentBase64: Buffer.from("notes").toString("base64") });
  const first = (await say("Mine", { attachmentIds: [attachment.id] })).data;
  expect((await call("DELETE", `/api/chat/queue/${first.queued.id}`)).data).toMatchObject({ message: "Mine", files: [{ id: attachment.id, kind: "file" }], late: false, conversation: null });
  expect([(await call("DELETE", `/api/chat/queue/${first.queued.id}`)).status, (await call("GET", `/api/conversations/${first.conversation.id}`)).status]).toEqual([404, 404]);

  const kept = (await say("Kept")).data.conversation.id;
  expect((await call("POST", `/api/conversations/${kept}/hold`)).data.queue).toMatchObject([{ message: "Kept", state: "held" }]);
  // An answer from here in the same chat does the same.
  local = [{ name: "small", says: "Here" }];
  const here = (await say("Out")).data.conversation.id;
  expect((await say("In", { conversationId: here, modelId: "ollama/small", onDevice: true })).data.reply).toBe("Here");
  expect(await queueOf(here)).toEqual([["Out", "held", "This chat went on with another model or only on this computer, so Solum does not send this by itself."]]);
  // What is written after a held one goes its own way.
  connection("on"); expect((await say("On", { conversationId: here })).data.reply).toBe("Answer"); connection("off");

  const off = (await say("Off")).data.conversation.id;
  await choose("tell");
  expect((await queueOf(off))[0].slice(0, 2)).toEqual(["Off", "held"]);
  await choose("wait");
  const deleted = (await say("Deleted", { attachmentIds: [attachment.id] })).data.conversation.id;
  await call("DELETE", `/api/conversations/${deleted}`);
  expect(ctx.db.listAttachments()).toEqual([]);
  connection("on");
  await run();
  expect(got()).toEqual(["On"]);
});

it("looks at everything again when it goes out, and at the default model first", async () => {
  await choose("wait", { defaultProvider: "claude" });
  const id = (await say("Default", { modelId: undefined })).data.conversation.id;
  // Solum Local would answer this without a word to anybody.
  await choose("wait", { defaultProvider: "solum-local" });
  const { data: { attachment } } = await call("POST", "/api/upload", { name: "a.txt", mimeType: "text/plain", contentBase64: Buffer.from("notes").toString("base64") });
  const file = (await say("File", { attachmentIds: [attachment.id] })).data.conversation.id;
  rmSync(join(dir, "workspace", attachment.relativePath));
  connection("on");
  await run();
  // The choice was made anew with the default, so that is the reason here.
  expect((await queueOf(id))[0].slice(0, 2)).toEqual(["Default", "held"]);
  expect(await queueOf(file)).toEqual([["File", "held", "A file of this message cannot be read any more, so Solum did not send it."]]);
  connection("off");
  const later = (await say("Default", { modelId: undefined, conversationId: id })).data;
  expect(later.modelUsed).toBe("solum-local");
  await choose("wait", { defaultProvider: "claude" });
  const again = (await say("Next", { modelId: undefined })).data.conversation.id;
  await call("PATCH", "/api/settings", { models: { defaultProvider: "solum-local" } });
  // A service that says something else than before.
  const words = (await say("Words")).data.conversation.id;
  connection("API Error: 401 Unauthorized");
  await run();
  expect(await queueOf(again)).toEqual([["Next", "held", "Another model would get this now than the one that you wrote it for, so Solum does not send it by itself."]]);
  expect(await queueOf(words)).toEqual([["Words", "held", "{name}: {reason}"]]);
  expect((await say("My OTP", {})).data.error).toBe("Claude Code: API Error: 401 Unauthorized");
  connection("off");
  expect((await say("My OTP", {})).data.error).toBe(REACH + " It does not wait for a connection, because it has words that you exclude.");
  expect(got()).toEqual([]);
});

it("sends nothing by itself after a backup was restored", async () => {
  await choose("wait");
  const id = (await say("Before")).data.conversation.id;
  const { name } = await createBackup(ctx.db, join(dir, "backups"));
  await prepareRestore(ctx.db, join(dir, "backups"), name);
  await stop(); await start();
  connection("on");
  await run();
  expect([await queueOf(id), got()]).toEqual([[["Before", "held", "The setting for messages without a connection has changed since, or a backup was restored. Solum does not send this by itself."]], []]);
});

it("lets a model on this computer answer when the user wants that, and says which one and why", async () => {
  await choose("local", { providerPriority: ["codex", "claude", "ollama"] });
  local = [{ name: "far", remote_host: "https://ollama.com", says: "Elsewhere" }];
  expect((await say("Hi")).data.error).toBe(REACH + " There is no model on this computer that could answer instead.");
  local.unshift({ name: "embed" });
  expect((await say("Hi")).data.error).toBe(REACH + " No model on this computer could answer instead. embed (Ollama): does not support chat");
  local.push({ name: "small", says: "Here" });
  const { data } = await say("Hi");
  expect(data).toMatchObject({ reply: "Here", modelUsed: "ollama/small", routing: { reason: "Solum could not reach the service, so a model on this computer answered, as you chose in Settings.", skipped: [{ model: "claude", reason: REACH }] } });
  // The chat goes on with the model that the user picked.
  expect(await read(data.conversation.id)).toMatchObject({ conversation: { modelId: "claude", onDevice: false }, turns: [{ modelUsed: "ollama/small", onDevice: false }], queue: [] });
  expect((await say("Look", { web: "claude" })).data.routing.reason).toContain("without the web and without your tools");
  await choose("local", { taskOverrides: { local_private: "ollama/small" } });
  asked = [];
  await say("Hi");
  expect(asked).toEqual(["small"]);
  // All that Quota may ask is out of reach.
  await choose("local", { providerPriority: ["codex", "claude"] });
  expect((await say("Hi", { modelId: "quota" })).data).toMatchObject({ modelUsed: "ollama/small", routing: { skipped: [{ model: "quota" }] } });
  // Codex gives no proof that nobody got it.
  await choose("wait");
  expect((await say("Hi", { modelId: "quota" })).data.error).toMatch(/It may have arrived, so Solum does not send it again by itself\.$/);
  await call("PATCH", "/api/settings", { models: { providersOff: ["codex", "ollama"] } });
  expect((await say("Hi", { modelId: "quota" })).data.queued).toMatchObject({ chosen: "quota", state: "waiting" });
  expect(asked).not.toContain("far");
});

it("does not let a message with tools wait, because the user has to be there", async () => {
  await choose("wait");
  writeFileSync(join(dir, "server.mjs"), `
    import readline from "node:readline";
    for await (const line of readline.createInterface({ input: process.stdin })) {
      const { id, method } = JSON.parse(line), say = (result) => console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
      if (method === "initialize") say({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "t", version: "1" } });
      if (method === "tools/list") say({ tools: [{ name: "find", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }] });
    }`);
  const asks = { "X-Solum-Request": "1" };
  const { data: { server: { id, tools: [find] } } } = await call("POST", "/api/mcp/servers", { name: "Files", command: `"${process.execPath}" "${join(dir, "server.mjs")}"` }, asks);
  await call("PATCH", `/api/mcp/servers/${id}`, { tool: "find", digest: find.digest, mode: "ask" });
  const extra = async () => ({ tools: "claude", toolsGrant: (await call("GET", "/api/mcp/servers")).data.grants.chat });
  expect((await say("Find it", await extra())).data.error).toBe(REACH + " It does not wait for a connection, because you decide about the calls of your tools while they are made.");
  const waits = (await say("First")).data.conversation.id;
  expect((await say("Find it", { ...await extra(), conversationId: waits })).status).toBe(409);
  await choose("local");
  local = [{ name: "small", says: "Here" }];
  expect((await say("Find it", await extra())).data).toMatchObject({ reply: "Here", routing: { reason: expect.stringContaining("without your tools") } });
});

it("searches the web once at most for a message that waited", async () => {
  await choose("wait");
  // A search leaves no proof that nobody got it, so it does not wait for a connection. It can still go behind a message that does.
  expect((await say("Look it up", { web: "claude" })).data.error).toBe(REACH + UNSURE);
  const { conversation: { id }, queued } = (await say("First")).data;
  await say("Look it up", { web: "claude", conversationId: id });
  await call("DELETE", `/api/chat/queue/${queued.id}`);
  // The search works, and then the connection is gone.
  program("claude", `
    const fs = require("node:fs"), input = fs.readFileSync(0, "utf8"), search = input.startsWith("Look up"), log = ${JSON.stringify(join(dir, "got"))};
    fs.appendFileSync(log, JSON.stringify(search ? "search" : "answer") + "\\n");
    console.log(JSON.stringify({ type: "result", is_error: !search, result: search ? '{"answer":"","pages":[]}' : "Unable to connect to API (ENOTFOUND)" }));`);
  await run(); await run();
  expect(got()).toEqual(["search", "answer"]);
  expect(await queueOf(id)).toEqual([["Look it up", "held", "{reason}" + UNSURE]]);
});

/** Models whose service is a server of this test, which counts what arrives there. */
type Way = "refused" | "broken" | "answered";
async function withServices(work: (services: { set(ways: Partial<Record<"claude" | "codex", Way>>): void; arrived: string[] }) => Promise<void>) {
  const arrived: string[] = [];
  const service = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    arrived.push(req.url!.slice(1));
    res.end("ok");
  });
  await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
  const deliver = (name: string, lines: object[]) => program(name, `
    const input = require("node:fs").readFileSync(0, "utf8");
    fetch("http://127.0.0.1:${(service.address() as { port: number }).port}/${name}", { method: "POST", body: input }).then((r) => r.text()).then(() => console.log(${JSON.stringify(lines.map((line) => JSON.stringify(line)).join("\n"))}));`);
  const set = ({ claude, codex }: Partial<Record<"claude" | "codex", Way>>) => {
    if (claude === "refused") program("claude", `console.log(${JSON.stringify(JSON.stringify({ type: "result", is_error: true, result: "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)", usage: { input_tokens: 0 }, total_cost_usd: 0 }))}); process.exitCode = 1;`);
    // The words sound like no connection at all, but the service has it.
    else if (claude) deliver("claude", [{ type: "result", is_error: claude === "broken", result: claude === "broken" ? "API Error: Connection error." : "Answer" }]);
    // Codex proves it only by not starting.
    if (codex === "refused") unstartable(join(dir, "codex"));
    else if (codex) {
      deliver("codex", [{ type: "thread.started" }, { type: "turn.started" }, ...(codex === "broken" ? [{ type: "turn.failed", error: { message: "error sending request for url (https://chatgpt.com/x)" } }]
        : [{ type: "item.completed", item: { type: "agent_message", text: "Answer" } }, { type: "turn.completed" }])]);
    }
  };
  try { await work({ set, arrived }); } finally { service.closeAllConnections(); service.close(); }
}
const models = (patch: object) => call("PATCH", "/api/settings", { models: patch });
/** Quota takes those first that have the most left. */
function left(room: Record<string, number>) {
  const now = new Date(), resetsAt = new Date(now.getTime() + 86_400_000).toISOString();
  for (const [id, percent] of Object.entries(room)) new LimitLog(ctx.db).save(id, [{ window: "seven_day", usedPct: 100 - percent, resetsAt }], { now, answered: false });
}

it("sends nothing twice, whatever two programs of Quota do", async () => {
  await choose("wait");
  await withServices(async ({ set, arrived }) => {
    const ways: Way[] = ["refused", "broken", "answered"];
    for (const order of [["claude", "codex"], ["codex", "claude"]] as const) for (const first of ways) for (const second of ways) {
      const label = `${order[0]} ${first}, ${order[1]} ${second}`;
      left({ [order[0]]: 80, [order[1]]: 40 });
      set({ [order[0]]: first, [order[1]]: second });
      arrived.length = 0;
      const { data } = await say("Hi", { modelId: "quota" }), got = [first, second].findIndex((way) => way === "answered");
      const expected = order.filter((_, index) => (got < 0 || index <= got) && [first, second][index] !== "refused");
      expect(arrived, `${label}: ${data.error}`).toEqual(expected);
      expect([!!data.reply, !!data.queued], label).toEqual([got >= 0, first === "refused" && second === "refused"]);
      if (!data.reply && !data.queued) expect(data.error, label).toMatch(/may have arrived|No program could answer/);
      // The connection is back. Only what nobody got goes out, once.
      set({ claude: "answered", codex: "answered" });
      await run(); await run();
      expect(arrived, label).toEqual(data.queued ? [order[0]] : expected);
    }
  });
}, 60_000);

it("does not send again by itself what one has got while it waited, or what somebody has answered with words of a missing connection", async () => {
  await choose("wait");
  await withServices(async ({ set, arrived }) => {
    set({ claude: "refused" });
    const { conversation: { id }, queued } = (await say("Mine")).data;
    set({ claude: "broken" });
    await run(); await run();
    expect([arrived, await queueOf(id)]).toEqual([["claude"], [["Mine", "held", "{reason}" + UNSURE]]]);
    expect((await call("DELETE", `/api/chat/queue/${queued.id}`)).data).toMatchObject({ message: "Mine", late: true });
  });
  // Ollama on this computer has it, and nobody knows from here how far it came.
  local = [{ name: "far", remote_host: "https://ollama.com", fails: "Post \"https://ollama.com/api/chat\": dial tcp: lookup ollama.com: no such host" }];
  expect((await say("Hi", { modelId: "ollama/far" })).data.error).toContain("no such host" + UNSURE);
  await run();
  expect([asked, (await call("GET", "/api/conversations")).data.conversations]).toEqual([["far"], []]);
});

it("sends a message only to those that it was written for, and no further", async () => {
  await choose("wait");
  const both = { providerPriority: ["claude", "codex"], providersOff: [], monthlyBudgetUsd: 0, tokenLimits: { claude: 0, codex: 0 }, autoFallbackOnRateLimit: true, taskOverrides: { quick_lookup: "" } };
  const OTHERS = "Your models or their limits have changed since you wrote this, and it could go to others or cost more now. Solum does not send it by itself.";
  const cases: [string, object, object, string[]][] = [
    ["nothing changed", {}, {}, ["claude"]],
    ["another one alone", { providersOff: ["codex"] }, { providersOff: ["claude"] }, []],
    ["one more", { providersOff: ["codex"] }, { providersOff: [] }, []],
    ["another order", {}, { providerPriority: ["codex", "claude"] }, ["claude"]],
    ["another one for a kind of work", {}, { taskOverrides: { quick_lookup: "codex" } }, ["claude"]],
    ["one less", {}, { providersOff: ["claude"] }, ["codex"]],
    ["on after a limit", { autoFallbackOnRateLimit: false }, { autoFallbackOnRateLimit: true }, []],
    ["not on after a limit", {}, { autoFallbackOnRateLimit: false }, ["claude"]],
    ["a larger budget", { monthlyBudgetUsd: 5 }, { monthlyBudgetUsd: 6 }, []],
    ["no budget", { monthlyBudgetUsd: 5 }, { monthlyBudgetUsd: 0 }, []],
    ["a smaller budget", {}, { monthlyBudgetUsd: 5 }, ["claude"]],
    ["a larger limit", { tokenLimits: { claude: 0, codex: 9000 } }, { tokenLimits: { claude: 0, codex: 0 } }, []],
    ["a smaller limit", {}, { tokenLimits: { claude: 9000, codex: 9000 } }, ["claude"]],
  ];
  await withServices(async ({ set, arrived }) => {
    left({ claude: 80, codex: 40 });
    for (const [label, before, after, expected] of cases) {
      await models({ ...both, ...before });
      set({ claude: "refused", codex: "refused" });
      arrived.length = 0;
      const { data } = await say("Hi", { modelId: "quota" }); expect(data.error, label).toBeUndefined();
      const { id } = data.conversation;
      await models(after);
      set({ claude: "answered", codex: "answered" });
      await run();
      expect([arrived, await queueOf(id)], label).toEqual([expected, expected.length ? [] : [["Hi", "held", OTHERS]]]);
    }
  });
}, 60_000);

it("does not send again what was answered when Solum was killed before it kept the answer", async () => {
  await choose("wait");
  await withServices(async ({ set, arrived }) => {
    set({ claude: "refused" });
    const id = (await say("Once")).data.conversation.id;
    await stop();
    set({ claude: "answered" });
    const script = join(dir, "killed.mjs");
    writeFileSync(script, `
      import { answerChat, ChatQueue, OneDb } from ${JSON.stringify(new URL("../../core/dist/index.js", import.meta.url).href)};
      const db = new OneDb({ workspaceDir: ${JSON.stringify(join(dir, "workspace"))} });
      await new ChatQueue(db, async ({ message, chosen }, { signal, check }) => {
        const { reply } = await answerChat(db, { message, modelId: chosen, contextSnippets: [], recordStats: { total: 0, tasks: 0, projects: 0, events: 0 } }, { signal, check: (to) => check([message], to) });
        if (reply === "Answer") process.kill(process.pid, "SIGKILL");
      }, Date.now, () => "10.0.0.2").run(new AbortController().signal);`);
    // Not in this process, whose server has to answer.
    const end = await new Promise((resolve) => spawn(process.execPath, ["--no-warnings", script], { stdio: "inherit" }).on("close", (code, by) => resolve(by ?? code)));
    // A program of Windows that ends itself like this has a number for it and no signal.
    expect([end, arrived]).toEqual([process.platform === "win32" ? 1 : "SIGKILL", ["claude"]]);
    await start();
    await run(); await run();
    expect([arrived, await queueOf(id)]).toEqual([["claude"], [["Once", "held", "This was stopped while it was on its way, so it may have arrived. Solum does not send it again by itself."]]]);
  });
});

it("server Home settings block stale web/tool flags and cloud dispatch, and retain ordinary local chat", async () => {
  connection("on"); local = [{ name: "small", says: "Only here" }];
  expect((await call("PATCH", "/api/settings", { privacy: { homeLocalOnly: true } })).status).toBe(200);
  const denied = await say("Do not send fixture", { web: "claude", tools: "claude", toolsGrant: "old" });
  expect(denied.status).toBe(502); expect([tried(), got()]).toEqual([0, []]);
  const here = await say("Local fixture", { modelId: "ollama/small", web: "claude", tools: "claude", toolsGrant: "old" });
  expect(here).toMatchObject({ status: 200, data: { reply: "Only here" } });
  expect(tried()).toBe(0);
  expect((await call("PATCH", "/api/settings", { privacy: { homeLocalOnly: false, homeWebSearch: false } })).status).toBe(200);
  const ordinary = await say("No web fixture", { web: "claude" });
  expect(ordinary).toMatchObject({ status: 200, data: { reply: "Answer" } });
  expect(tried()).toBe(1);
});

it("refuses an HTTP chat whose Home privacy changed while the body was still arriving", async () => {
  connection("on");
  const payload = JSON.stringify({ message: "Delayed fixture", modelId: "claude" });
  const done = new Promise<number>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: ctx.port, path: "/api/chat", method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } }, res => {
      res.resume(); res.on("end", () => resolve(res.statusCode!));
    });
    req.on("error", reject); req.write(payload.slice(0, 8));
    setTimeout(async () => {
      try {
        await call("PATCH", "/api/settings", { privacy: { homeLocalOnly: true } });
        await call("PATCH", "/api/settings", { privacy: { homeLocalOnly: false } });
        req.end(payload.slice(8));
      } catch (e) { reject(e); req.destroy(); }
    }, 50);
  });
  expect(await done).toBe(502); expect(tried()).toBe(0);
});

it("shares one canonical Home conversation and guards local-only history across model switches",async()=>{
  connection("on");
  const headers={"X-Solum-Request":"1","X-Solum-Workspace":ctx.workspaceKey};
  const get=async()=>(await call("GET","/api/home/conversation",undefined,headers)).data;
  const send=async(message:string,onDevice:boolean,modelId:string)=>{
    const {draft}=await get();
    const saved=await call("PATCH","/api/home/draft",{value:message,onDevice,modelId,attachmentIds:[],expectedRevision:draft.revision},headers);
    expect(saved.status).toBe(200);
    return call("POST","/api/home/ask",{message,onDevice,modelId,attachmentIds:[],expectedRevision:saved.data.draft.revision},headers);
  };
  expect((await get()).conversation).toBeNull();
  expect((await call("PATCH","/api/home/draft",{value:"untouched",modelId:"not-a-model",onDevice:false,expectedRevision:0},headers)).status).toBe(400);
  expect((await get()).draft.revision).toBe(0);
  const localOnly=await send("secret private fixture",true,"solum-local");
  expect(localOnly.status).toBe(200);
  const first=await get();
  expect(first.turns).toHaveLength(1);
  expect(first.turns[0].onDevice).toBe(true);
  const dumped=join(dir,"canonical-prompt");
  program("claude",`const fs=require("node:fs");fs.writeFileSync(${JSON.stringify(dumped)},fs.readFileSync(0,"utf8"));console.log(JSON.stringify({type:"result",is_error:false,result:"Fixture external answer"}));`);
  const external=await send("ordinary next",false,"claude");
  expect(external.status).toBe(200);
  const next=await get();
  expect(next.conversation.id).toBe(first.conversation.id);
  expect(next.turns).toHaveLength(2);
  expect(readFileSync(dumped,"utf8")).not.toContain("secret private fixture");
  expect((await call("GET","/api/home/conversation",undefined,{"X-Solum-Request":"1","X-Solum-Workspace":"other"})).status).toBe(409);
  expect((await call("GET","/api/home/conversation")).status).toBe(403);
});

it("canonical send continues after submitting window disconnects, takes another send beside it, and preserves a newer draft",async()=>{
  connection("on");
  const headers={"X-Solum-Request":"1","X-Solum-Workspace":ctx.workspaceKey};
  const get=async()=>(await call("GET","/api/home/conversation",undefined,headers)).data;
  const marker=join(dir,"canonical-active"),release=join(dir,"canonical-release");
  program("claude",`const fs=require("node:fs");fs.readFileSync(0);fs.writeFileSync(${JSON.stringify(marker)},"");const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(timer);console.log(JSON.stringify({type:"result",is_error:false,result:"Fixture finished"}));}},10);`);
  const saved=await call("PATCH","/api/home/draft",{value:"First shared turn",onDevice:false,modelId:"claude",attachmentIds:[],expectedRevision:0},headers);
  const controller=new AbortController();
  const first=fetch(`http://127.0.0.1:${ctx.port}/api/home/ask`,{method:"POST",headers:{...headers,"Content-Type":"application/json"},body:JSON.stringify({message:"First shared turn",modelId:"claude",onDevice:false,attachmentIds:[],expectedRevision:saved.data.draft.revision}),signal:controller.signal}).catch(()=>undefined);
  await vi.waitFor(()=>expect(existsSync(marker)).toBe(true),5000);
  const active=await get();expect(active.active).toMatchObject({message:"First shared turn",phase:"running",modelId:"claude"});
  const next=await call("PATCH","/api/home/draft",{value:"Newer window draft",onDevice:false,attachmentIds:[],expectedRevision:active.draft.revision},headers);
  expect(next.status).toBe(200);
  const second=call("POST","/api/home/ask",{message:"Newer window draft",modelId:"claude",attachmentIds:[],expectedRevision:next.data.draft.revision},headers);
  await vi.waitFor(async()=>expect((await get()).active?.message).toBe("Newer window draft"),5000);
  const both=await get();expect(both.beside).toMatchObject([{message:"First shared turn",phase:"running"}]);expect(both.next).toBeUndefined();
  expect((await call("PATCH","/api/home/draft",{value:"Newest window draft",onDevice:false,attachmentIds:[],expectedRevision:both.draft.revision},headers)).status).toBe(200);
  controller.abort();await first;
  writeFileSync(release,"");
  expect((await second).status).toBe(200);
  await vi.waitFor(async()=>{const state=await get();expect(state.turns).toHaveLength(2);expect(state.active).toBeUndefined();},5000);
  expect((await get()).draft.value).toBe("Newest window draft");
});

it("explicitly cancels the canonical running turn without storing a reply or discarding its draft",async()=>{
  connection("on");
  const headers={"X-Solum-Request":"1","X-Solum-Workspace":ctx.workspaceKey};
  const get=async()=>(await call("GET","/api/home/conversation",undefined,headers)).data;
  const marker=join(dir,"canonical-cancel-active");
  program("claude",`const fs=require("node:fs");fs.readFileSync(0);fs.writeFileSync(${JSON.stringify(marker)},"");setInterval(()=>{},100);`);
  const saved=await call("PATCH","/api/home/draft",{value:"Cancel fixture",onDevice:false,modelId:"claude",attachmentIds:[],expectedRevision:0},headers);
  const first=call("POST","/api/home/ask",{message:"Cancel fixture",modelId:"claude",onDevice:false,attachmentIds:[],expectedRevision:saved.data.draft.revision},headers);
  await vi.waitFor(()=>expect(existsSync(marker)).toBe(true),5000);
  const active=await get();
  expect((await call("POST","/api/home/cancel",{id:active.active.id},headers)).status).toBe(200);
  await first;
  await vi.waitFor(async()=>expect((await get()).active?.phase).toBe("interrupted"),5000);
  const end=await get();
  expect(end.turns).toEqual([]);
  expect(end.draft.value).toBe("Cancel fixture");
});

it("canonical Home without the choice to wait never queues or replays even a provably unsent turn; only an explicit current-revision retry sends once",async()=>{
  await choose("tell");
  const headers=()=>({"X-Solum-Request":"1","X-Solum-Workspace":ctx.workspaceKey});
  const get=async()=>(await call("GET","/api/home/conversation",undefined,headers())).data;
  const first=await call("PATCH","/api/home/draft",{value:"Canonical offline fixture",onDevice:false,modelId:"claude",attachmentIds:[],expectedRevision:0},headers());
  expect(first.status).toBe(200);
  const sent={message:"Canonical offline fixture",modelId:"claude",onDevice:false,attachmentIds:[],expectedRevision:first.data.draft.revision};
  expect(await call("POST","/api/home/ask",sent,headers())).toMatchObject({status:502,data:{error:expect.stringContaining("Unable to connect")}});
  const interrupted=await get();
  expect(interrupted).toMatchObject({draft:{value:sent.message,modelId:"claude",onDevice:false},active:{phase:"interrupted"},turns:[],queue:[]});
  expect(tried()).toBe(1);expect(ctx.db.sqlite.prepare("SELECT count(*) AS n FROM chat_queue").get()!.n).toBe(0);
  const id=interrupted.conversation.id;
  await stop();await start();connection("on");
  // A real planner-shaped test answer. No second provider dispatch is needed.
  program("claude",`const fs=require("node:fs");const raw=fs.readFileSync(0,"utf8"), prompt=JSON.parse(raw);if(prompt.question!==${JSON.stringify(sent.message)}||!prompt.capabilities)throw Error("Expected canonical direct tool protocol");fs.appendFileSync(${JSON.stringify(join(dir,"tried"))},"x");console.log(JSON.stringify({type:"result",is_error:false,result:JSON.stringify({answer:"Fixture recovered once"})}));`);
  await run();await run();
  expect(tried()).toBe(1);
  const restored=await get();expect(restored.conversation.id).toBe(id);expect(restored.draft.value).toBe(sent.message);expect(restored.turns).toEqual([]);
  expect(await call("POST","/api/home/ask",sent,headers())).toMatchObject({status:409});expect(tried()).toBe(1);
  expect(await call("POST","/api/home/ask",{...sent,expectedRevision:restored.draft.revision},headers())).toMatchObject({status:200,data:{reply:"Fixture recovered once"}});
  await run();expect(tried()).toBe(2);
  const finished=await get();expect(finished.conversation.id).toBe(id);expect(finished.turns).toHaveLength(1);expect(finished.turns[0]).toMatchObject({message:sent.message,reply:"Fixture recovered once"});expect(finished.queue).toEqual([]);expect(finished.active).toBeUndefined();expect(finished.draft.value).toBe("");
});

it("an inherited legacy queue is held for managed Home and canonical admission cannot revive it",async()=>{
  await choose("wait");const {data:{conversation:{id},queued}}=await say("Legacy pending fixture");
  expect(queued.state).toBe("waiting");expect(tried()).toBe(1);
  // This is the exact durable transition used by the managed daemon on startup.
  // No real managed app, secret, or provider is run by this fixture.
  ctx.chatQueue.holdLegacyForCanonicalHome();
  expect((await queueOf(id))[0]!.slice(0,2)).toEqual(["Legacy pending fixture","held"]);
  await stop();await start();connection("on");await run();await run();
  expect(tried()).toBe(1);expect(got()).toEqual([]);
  const headers={"X-Solum-Request":"1","X-Solum-Workspace":ctx.workspaceKey};
  const home=(await call("GET","/api/home/conversation",undefined,headers)).data;
  expect(home).toMatchObject({legacyHistory:true,conversation:{id},queue:[{message:"Legacy pending fixture",state:"held"}]});
  const saved=await call("PATCH","/api/home/draft",{value:"Next canonical fixture",onDevice:false,modelId:"claude",attachmentIds:[],expectedRevision:home.draft.revision},headers);
  expect(saved.status).toBe(200);
  expect((await call("POST","/api/home/ask",{message:"Next canonical fixture",onDevice:false,modelId:"claude",attachmentIds:[],expectedRevision:saved.data.draft.revision},headers)).status).toBe(409);
  expect(tried()).toBe(1);expect((await queueOf(id))[0]!.slice(0,2)).toEqual(["Legacy pending fixture","held"]);
  expect((await call("GET","/api/home/conversation",undefined,headers)).data.draft.value).toBe("Next canonical fixture");
});

it("canonical rejects even a verified legacy lookup session without sending or consuming its draft",async()=>{
  connection("on");
  const headers={"X-Solum-Request":"1","X-Solum-Workspace":ctx.workspaceKey},message="Canonical lookup fixture";
  const session=await call("POST","/api/search/session",{workspaceKey:ctx.workspaceKey,query:message,includeMemory:false},headers);
  expect(session.status).toBe(200);expect(session.data.sessionId).toBeTruthy();
  const saved=await call("PATCH","/api/home/draft",{value:message,onDevice:false,modelId:"claude",attachmentIds:[],expectedRevision:0},headers);
  expect(saved.status).toBe(200);
  expect(await call("POST","/api/home/ask",{message,modelId:"claude",onDevice:false,attachmentIds:[],expectedRevision:saved.data.draft.revision,localSearchSessionId:session.data.sessionId},headers)).toMatchObject({status:409,data:{error:expect.stringContaining("old lookup attachment")}});
  const home=(await call("GET","/api/home/conversation",undefined,headers)).data;
  expect(home.conversation).toBeNull();expect(home.draft).toEqual(saved.data.draft);expect(home.queue).toEqual([]);expect(home.turns).toEqual([]);expect(tried()).toBe(0);
});

it("canonical privacy revocation during an accepted planner attempt prevents every later dispatch and replay",async()=>{
  await choose("wait");connection("on");
  const marker=join(dir,"canonical-policy-active"),release=join(dir,"canonical-policy-release");
  program("claude",`const fs=require("node:fs");fs.readFileSync(0);fs.appendFileSync(${JSON.stringify(join(dir,"tried"))},"x");fs.writeFileSync(${JSON.stringify(marker)},"");const timer=setInterval(()=>{if(!fs.existsSync(${JSON.stringify(release)}))return;clearInterval(timer);console.log(JSON.stringify({type:"result",is_error:false,result:JSON.stringify({tool:"search_records",query:"synthetic fixture"})}));},10);`);
  const headers={"X-Solum-Request":"1","X-Solum-Workspace":ctx.workspaceKey},message="Accepted synthetic fixture";
  const saved=await call("PATCH","/api/home/draft",{value:message,onDevice:false,modelId:"claude",attachmentIds:[],expectedRevision:0},headers);
  expect(saved.status).toBe(200);
  const pending=call("POST","/api/home/ask",{message,modelId:"claude",onDevice:false,attachmentIds:[],expectedRevision:saved.data.draft.revision},headers);
  await vi.waitFor(()=>expect(existsSync(marker)).toBe(true),5000);
  expect((await call("PATCH","/api/settings",{privacy:{homeLocalOnly:true}})).status).toBe(200);
  expect((await call("PATCH","/api/settings",{privacy:{homeLocalOnly:false}})).status).toBe(200);
  writeFileSync(release,"");
  expect(await pending).toMatchObject({status:502,data:{error:expect.stringContaining("privacy settings changed")}});
  await run();await run();
  expect(tried()).toBe(1);expect(ctx.db.sqlite.prepare("SELECT count(*) AS n FROM chat_queue").get()!.n).toBe(0);
  const home=(await call("GET","/api/home/conversation",undefined,headers)).data;
  expect(home).toMatchObject({active:{phase:"interrupted"},draft:{value:message},turns:[],queue:[]});
});

const canonicalHeaders=()=>({"X-Solum-Request":"1","X-Solum-Workspace":ctx.workspaceKey});
const canonicalState=async()=>(await call("GET","/api/home/conversation",undefined,canonicalHeaders())).data;
async function canonicalSend(message:string,modelId="quota",onDevice=false,effort?:string){
  const {draft}=await canonicalState();
  const saved=await call("PATCH","/api/home/draft",{value:message,modelId,onDevice,effort,attachmentIds:[],expectedRevision:draft.revision},canonicalHeaders());
  expect(saved.status).toBe(200);
  return call("POST","/api/home/ask",{message,modelId,onDevice,effort,attachmentIds:[],expectedRevision:saved.data.draft.revision},canonicalHeaders());
}
const quotaSettings=()=>models({providerPriority:["claude","codex"],providersOff:[],tierModels:{claude:{standard:"fixture-claude"},codex:{standard:"fixture-codex"}}});
const fakeDirect=(name:string,reply:string,log:string)=>program(name,`const fs=require("node:fs");fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({args:process.argv,input:fs.readFileSync(0,"utf8")})+"\\n");const text=${JSON.stringify(reply)};${name==="claude"?'console.log(JSON.stringify({type:"result",is_error:false,result:text}));':'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text}}));console.log(JSON.stringify({type:"turn.completed"}));'}`);
it("canonical Quota advances only a certified-zero-send first provider, keeps the same chat, and never sends local-only history",async()=>{
  await quotaSettings();
  const localTurn=await canonicalSend("LOCAL-PRIVATE-FIXTURE-QUOTA", "solum-local",true);
  expect(localTurn.status).toBe(200);
  const id=localTurn.data.conversation.id, triedFirst=join(dir,"first"), second=join(dir,"second");
  // A one-shot CLI certificate: exactly one refusal event, no usage, no dispatch evidence.
  program("claude",`require("node:fs").appendFileSync(${JSON.stringify(triedFirst)},process.env.CLAUDE_CODE_MAX_RETRIES??"missing");console.log(JSON.stringify({type:"result",is_error:true,result:"API Error: Unable to connect to API (ENOTFOUND)"}));process.exitCode=1;`);
  fakeDirect("codex",JSON.stringify({answer:"Second allowed candidate"}),second);
  const answer=await canonicalSend("Quota external fixture","quota",false,"low");
  expect(answer.status,answer.data.error).toBe(200);
  expect(answer.data).toMatchObject({conversation:{id},modelUsed:"codex",reply:"Second allowed candidate",routing:{mode:"quota",skipped:[expect.objectContaining({model:"claude"})]}});
  expect(readFileSync(triedFirst,"utf8")).toBe("0");
  const dispatched=JSON.parse(readFileSync(second,"utf8"));
  expect(dispatched.args).toContain("fixture-codex");
  expect(dispatched.input).toContain("Quota external fixture");expect(dispatched.input).not.toContain("LOCAL-PRIVATE-FIXTURE-QUOTA");
  const state=await canonicalState();expect(state.conversation.id).toBe(id);expect(state.turns).toHaveLength(2);expect(state.active).toBeUndefined();expect(state.queue).toEqual([]);
});

it("canonical Quota never changes provider after uncertain first dispatch, and only a model on this computer may stand in",async()=>{
  await quotaSettings();
  local=[{name:"fallback-local",says:"Local answer"}];
  const first=join(dir,"uncertain-first"),second=join(dir,"uncertain-second");
  program("claude",`const fs=require("node:fs");fs.writeFileSync(${JSON.stringify(first)},fs.readFileSync(0,"utf8"));console.log(JSON.stringify({type:"result",is_error:true,result:"API Error: Connection error."}));process.exitCode=1;`);
  fakeDirect("codex",JSON.stringify({answer:"unexpected"}),second);
  const answer=await canonicalSend("Potentially dispatched private fixture");
  expect(answer.status).toBe(502);expect(existsSync(first)).toBe(true);expect(existsSync(second)).toBe(false);expect(asked).toEqual([]);
  expect(await canonicalState()).toMatchObject({turns:[],queue:[],active:{phase:"interrupted"},draft:{value:"Potentially dispatched private fixture"}});
  // It sends nothing on, so nothing can arrive twice.
  await choose("local");
  const here=await canonicalSend("Potentially dispatched private fixture");
  expect(here.status,here.data.error).toBe(200);expect(here.data).toMatchObject({reply:"Local answer",modelUsed:"ollama/fallback-local"});
  expect(existsSync(second)).toBe(false);
});

it("canonical Quota pins successful planning and selected record source even if later dispatch is certified unsent",async()=>{
  await quotaSettings();
  local=[{name:"fallback-local",says:"unexpected"}];
  const first=join(dir,"read-first"),second=join(dir,"read-second");
  ctx.db.createRecord({type:"note",title:"Fixture pinreceipt",body:"PINNED-RECORD-SECRET pinreceipt",provenance:"user_direct"});
  program("claude",`const fs=require("node:fs"),log=${JSON.stringify(first)};const prior=fs.existsSync(log)?fs.readFileSync(log,"utf8"):"";fs.appendFileSync(log,JSON.stringify({args:process.argv,input:fs.readFileSync(0,"utf8")})+"\\n");console.log(JSON.stringify(prior?{type:"result",is_error:true,result:"API Error: Unable to connect to API (ENOTFOUND)"}:{type:"result",is_error:false,result:JSON.stringify({tool:"search_records",query:"pinreceipt"})}));if(prior)process.exitCode=1;`);
  fakeDirect("codex",JSON.stringify({answer:"unexpected"}),second);
  const answer=await canonicalSend("Read the pinreceipt source","quota",false,"low");
  expect(answer.status,answer.data.error).toBe(502);
  const calls=readFileSync(first,"utf8").trim().split("\n").map(line=>JSON.parse(line));
  expect(calls).toHaveLength(2);expect(calls[0].input).not.toContain("PINNED-RECORD-SECRET");expect(calls[1].input).toContain("PINNED-RECORD-SECRET");
  for(const entry of calls)expect(entry.args).toContain("fixture-claude");
  expect(existsSync(second)).toBe(false);expect(asked).toEqual([]);
  expect(await canonicalState()).toMatchObject({turns:[],queue:[],active:{phase:"interrupted"},draft:{value:"Read the pinreceipt source"}});
});

it("canonical named selection never uses Quota or another service after a certified refusal, and no model here without the choice",async()=>{
  await quotaSettings();local=[{name:"fallback-local",says:"unexpected"}];
  const first=join(dir,"named-first"),second=join(dir,"named-second");
  program("claude",`require("node:fs").writeFileSync(${JSON.stringify(first)},"attempt");console.log(JSON.stringify({type:"result",is_error:true,result:"API Error: Unable to connect to API (ENOTFOUND)"}));process.exitCode=1;`);
  fakeDirect("codex",JSON.stringify({answer:"unexpected"}),second);
  expect((await canonicalSend("Named offline fixture","claude")).status).toBe(502);
  expect(existsSync(first)).toBe(true);expect(existsSync(second)).toBe(false);expect(asked).toEqual([]);
});

it("canonical Quota falls through a first process that never starts, but respects revoked candidate scope",async()=>{
  left({codex:80,claude:40});
  unstartable(join(dir,"codex"));
  const second=join(dir,"claude-after-no-start");
  fakeDirect("claude",JSON.stringify({answer:"Allowed after no process"}),second);
  expect(await canonicalSend("First binary cannot launch")).toMatchObject({status:200,data:{reply:"Allowed after no process",modelUsed:"claude"}});
  const first=join(dir,"first-pending"),release=join(dir,"first-release"),blocked=join(dir,"second-blocked");
  await quotaSettings();left({claude:80,codex:40});
  program("claude",`const fs=require("node:fs");fs.writeFileSync(${JSON.stringify(first)},"pending");const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(timer);console.log(JSON.stringify({type:"result",is_error:true,result:"API Error: Unable to connect to API (ENOTFOUND)"}));process.exitCode=1;}},10);`);
  fakeDirect("codex",JSON.stringify({answer:"unexpected"}),blocked);
  const pending=canonicalSend("Revoke candidate while unsent");
  await vi.waitFor(()=>expect(existsSync(first)).toBe(true),5000);
  await models({providersOff:["codex"]});
  writeFileSync(release,"");
  const result=await pending;expect(result.status).not.toBe(200);
  expect(existsSync(blocked)).toBe(false);
  expect(await canonicalState()).toMatchObject({turns:[expect.objectContaining({message:"First binary cannot launch"})],draft:{value:"Revoke candidate while unsent"},active:{phase:"interrupted"}});
});

it("Home follows “Use a model on this computer”: it stands in, says so, and the picked model stays picked",async()=>{
  await choose("local");local=[{name:"small",says:"From here"}];
  for(const [model,problem] of [["claude","off"],["codex","stream disconnected before completion: error sending request for url (https://chatgpt.com/backend-api/codex/responses)"]] as const){
    connection(problem);
    const {status,data}=await canonicalSend("What is a heron?",model);
    expect(status,data.error).toBe(200);
    expect(data).toMatchObject({reply:"From here",modelUsed:"ollama/small",routing:{reason:expect.stringMatching(/^Solum could not reach the service, so a model on this computer answered, as you chose in Settings\./),skipped:[{model}]}});
    expect(data.routing.why.map(({key}:{key:string})=>key)).not.toContain("Chosen by you.");
    const state=await canonicalState();
    expect(state).toMatchObject({draft:{value:"",modelId:model},queue:[]});expect(state.active).toBeUndefined();
    expect(state.turns.at(-1)).toMatchObject({message:"What is a heron?",reply:"From here",modelUsed:"ollama/small",onDevice:false});
  }
  expect(tried()).toBe(2);
  // The next message goes to the picked model again.
  connection("on");
  expect((await canonicalSend("And now?","claude")).data.modelUsed).toBe("claude");
});

it("gives a model that stands in on Home nothing that was said only for this computer, because its answer goes on to the next model",async()=>{
  await choose("local");local=[{name:"small",says:"From here"}];
  expect((await canonicalSend("LOCAL-ONLY-FIXTURE","ollama/small",true)).status).toBe(200);
  heard=[];
  expect((await canonicalSend("What did we say?","claude")).data.modelUsed).toBe("ollama/small");
  expect(heard.length).toBeGreaterThan(0);expect(heard.join()).not.toContain("LOCAL-ONLY-FIXTURE");
  // One that is itself only for this computer still sees it.
  heard=[];await canonicalSend("And here?","ollama/small",true);expect(heard.join()).toContain("LOCAL-ONLY-FIXTURE");
});

it("keeps the words of Home in the field when no model here can stand in, when the choice changes meanwhile, for “only tell me”, and for “wait” when it may have arrived",async()=>{
  const back=async(message:string,problem:string|RegExp)=>{
    const {status,data}=await canonicalSend(message,"claude");
    expect([409,502]).toContain(status);expect(data.error).toMatch(problem);
    expect(await canonicalState()).toMatchObject({turns:[],queue:[],active:{phase:"interrupted"},draft:{value:message,modelId:"claude"}});
  };
  local=[{name:"small",says:"unexpected"}];
  await choose("tell");await back("One",/Unable to connect/);
  await choose("wait");connection("API Error: Connection error.");await back("Two",/It may have arrived, so Solum does not send it again by itself/);connection("off");
  expect(asked).toEqual([]);
  await choose("local");local=[{name:"small"}];await back("Three",/No model on this computer could answer instead/);
  local=[];await back("Four",/There is no model on this computer/);
  // Another failure is no missing connection.
  local=[{name:"small",says:"unexpected"}];asked=[];connection("Invalid API key");await back("Five",/Invalid API key/);
  expect(asked).toEqual([]);
});
