import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBackup, prepareRestore, startChatQueue } from "@solum/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let dir: string, ctx: SolumContext, server: http.Server, ollama: http.Server, local: { name: string; remote_host?: string; says?: string; fails?: string }[], asked: string[];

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
  local = []; asked = [];
  ollama = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (req.url === "/api/tags") { res.end(JSON.stringify({ models: local })); return; }
    const { model } = JSON.parse(body), { says, fails = "does not support chat" } = local.find(({ name }) => name === model)!;
    asked.push(model);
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
  vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true });
});

function program(name: string, script: string) {
  // A question about the sign-in ("claude auth status", "codex login status") asks nobody anything.
  writeFileSync(join(dir, name), `#!${process.execPath}\nconst aboutSignIn = ["auth", "login"].includes(process.argv[2]); if (aboutSignIn) process.exit(0);\n${script}`);
  chmodSync(join(dir, name), 0o755);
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
const REACH = "Solum could not reach the service of Claude. API Error: Unable to connect to API (ENOTFOUND)";

it("only says so at first, and never takes another failure for a missing connection", async () => {
  local = [{ name: "small", says: "Here" }];
  const { status, data } = await say("Hi");
  expect([status, data.error, data.text.key]).toEqual([502, REACH, "Solum could not reach the service of {name}. {reason}"]);
  for (const choice of ["wait", "local"]) {
    await choose(choice);
    for (const problem of ["Invalid API key · Please run /login", "You've hit your usage limit", "API Error: 400 too long", "API Error: 529 overloaded"]) {
      connection(problem);
      expect(await say("Hi")).toMatchObject({ status: 502, data: { error: "Claude: " + problem } });
    }
  }
  expect([asked, (await call("GET", "/api/conversations")).data.conversations]).toEqual([[], []]);
  expect((await choose("maybe")).status).toBe(400);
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
  expect(await queueOf(here)).toEqual([["Out", "held", "This chat went on with another model, under another profile or only on this computer, so Solum does not send this by itself."]]);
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
  expect((await say("My OTP", {})).data.error).toBe("Claude: API Error: 401 Unauthorized");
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
  expect((await say("Hi")).data.error).toBe(REACH + " No model on this computer could answer instead. ollama/embed: Ollama: does not support chat");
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
  // Auto has its own list. All that it may ask is out of reach.
  await choose("local", { providerPriority: ["codex", "claude"] });
  expect((await say("Hi", { modelId: "auto" })).data).toMatchObject({ modelUsed: "ollama/small", routing: { skipped: [{ model: "auto" }] } });
  // Codex gives no proof that nobody got it.
  await choose("wait");
  expect((await say("Hi", { modelId: "auto" })).data.error).toMatch(/It may have arrived, so Solum does not send it again by itself\.$/);
  await call("PATCH", "/api/settings", { models: { providerPriority: ["claude"] } });
  expect((await say("Hi", { modelId: "auto" })).data.queued).toMatchObject({ chosen: "auto", state: "waiting" });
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
    if (codex === "refused") writeFileSync(join(dir, "codex"), "#!/nowhere/node\n");
    else if (codex) {
      deliver("codex", [{ type: "thread.started" }, { type: "turn.started" }, ...(codex === "broken" ? [{ type: "turn.failed", error: { message: "error sending request for url (https://chatgpt.com/x)" } }]
        : [{ type: "item.completed", item: { type: "agent_message", text: "Answer" } }, { type: "turn.completed" }])]);
    }
  };
  try { await work({ set, arrived }); } finally { service.closeAllConnections(); service.close(); }
}
const models = (patch: object) => call("PATCH", "/api/settings", { models: patch });

it("sends nothing twice, whatever two models of Auto do", async () => {
  await choose("wait");
  await withServices(async ({ set, arrived }) => {
    const ways: Way[] = ["refused", "broken", "answered"];
    for (const order of [["claude", "codex"], ["codex", "claude"]] as const) for (const first of ways) for (const second of ways) {
      const label = `${order[0]} ${first}, ${order[1]} ${second}`;
      await models({ providerPriority: order });
      set({ [order[0]]: first, [order[1]]: second });
      arrived.length = 0;
      const { data } = await say("Hi", { modelId: "auto" }), got = [first, second].findIndex((way) => way === "answered");
      const expected = order.filter((_, index) => (got < 0 || index <= got) && [first, second][index] !== "refused");
      expect(arrived, label).toEqual(expected);
      expect([!!data.reply, !!data.queued], label).toEqual([got >= 0, first === "refused" && second === "refused"]);
      if (!data.reply && !data.queued) expect(data.error, label).toMatch(/may have arrived|No model in your Auto list could answer/);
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
  const both = { providerPriority: ["claude", "codex"], monthlyBudgetUsd: 0, tokenLimits: { claude: 0, codex: 0 }, autoFallbackOnRateLimit: true, taskOverrides: { quick_lookup: "" } };
  const OTHERS = "Your models or their limits have changed since you wrote this, and it could go to others or cost more now. Solum does not send it by itself.";
  const cases: [string, object, object, string[]][] = [
    ["nothing changed", {}, {}, ["claude"]],
    ["another one alone", { providerPriority: ["claude"] }, { providerPriority: ["codex"] }, []],
    ["one more", { providerPriority: ["claude"] }, { providerPriority: ["claude", "codex"] }, []],
    ["another one first", {}, { providerPriority: ["codex", "claude"] }, []],
    ["another one for the task", {}, { taskOverrides: { quick_lookup: "codex" } }, []],
    ["one less", {}, { providerPriority: ["codex"] }, ["codex"]],
    ["on after a limit", { autoFallbackOnRateLimit: false }, { autoFallbackOnRateLimit: true }, []],
    ["not on after a limit", {}, { autoFallbackOnRateLimit: false }, ["claude"]],
    ["a larger budget", { monthlyBudgetUsd: 5 }, { monthlyBudgetUsd: 6 }, []],
    ["no budget", { monthlyBudgetUsd: 5 }, { monthlyBudgetUsd: 0 }, []],
    ["a smaller budget", {}, { monthlyBudgetUsd: 5 }, ["claude"]],
    ["a larger limit", { tokenLimits: { claude: 0, codex: 9000 } }, { tokenLimits: { claude: 0, codex: 0 } }, []],
    ["a smaller limit", {}, { tokenLimits: { claude: 9000, codex: 9000 } }, ["claude"]],
  ];
  await withServices(async ({ set, arrived }) => {
    for (const [label, before, after, expected] of cases) {
      await models({ ...both, ...before });
      set({ claude: "refused", codex: "refused" });
      arrived.length = 0;
      const id = (await say("Hi", { modelId: "auto" })).data.conversation.id;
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
    const signal = await new Promise((resolve) => spawn(process.execPath, ["--no-warnings", script], { stdio: "inherit" }).on("close", (_, by) => resolve(by)));
    expect([signal, arrived]).toEqual(["SIGKILL", ["claude"]]);
    await start();
    await run(); await run();
    expect([arrived, await queueOf(id)]).toEqual([["claude"], [["Once", "held", "This was stopped while it was on its way, so it may have arrived. Solum does not send it again by itself."]]]);
  });
});

it("lets a message wait under its profile, and sends it only under exactly that one", async () => {
  await choose("wait", { defaultProvider: "codex" });
  const id = (await call("POST", "/api/profiles", { name: "Work" })).data.id as string;
  const now = async () => (await call("GET", "/api/profiles")).data.profiles.find((profile: { id: string }) => profile.id === id);
  const change = async (overrides: object) => call("PATCH", `/api/profiles/${id}`, { version: (await now()).version, overrides });
  await change({ models: { defaultProvider: "claude" } });
  const under = async (message: string, extra: object = {}) => {
    const { digest } = (await call("GET", "/api/bootstrap")).data.profiles.find((profile: { id: string }) => profile.id === id);
    return (await call("POST", "/api/chat", { message, profile: { id, digest }, ...extra })).data;
  };
  const first = await under("One"), chat = first.conversation.id as string;
  expect(first).toMatchObject({ queued: { profile: { id, name: "Work" }, chosen: "claude" }, conversation: { profile: { id } } });
  await under("Two", { conversationId: chat });
  connection("on"); await run();
  expect([got(), (await read(chat)).turns.map((turn: { profile?: { name: string } }) => turn.profile?.name)]).toEqual([["One", "Two"], ["Work", "Work"]]);

  // Changed, although it would still ask the same model.
  connection("off"); const second = (await under("Three")).conversation.id as string;
  await change({ models: { defaultProvider: "claude" }, privacy: { webSearch: false } });
  connection("on"); await run();
  expect(await queueOf(second)).toEqual([["Three", "held", "The profile of this message was changed or deleted since you wrote it, so Solum does not send it by itself."]]);

  // One goes on under no profile, and the other one had a default that Settings lets Solum ask no more.
  connection("off"); const third = (await under("Four")).conversation.id as string, fourth = (await under("Five")).conversation.id as string;
  await call("POST", "/api/chat", { message: "Aside", conversationId: third, modelId: "solum-local", profile: { id: "default" } });
  await choose("wait", { providerPriority: ["codex"] });
  connection("on"); await run();
  expect(await queueOf(third)).toEqual([["Four", "held", "This chat went on with another model, under another profile or only on this computer, so Solum does not send this by itself."]]);
  expect(await queueOf(fourth)).toEqual([["Five", "held", "{model} is not among your models in Settings, Models, so a chat that goes by the default of this profile is not sent."]]);
  expect(got()).toEqual(["One", "Two"]);
});

it("lets only a model of the profile answer here in place of a service", async () => {
  local = [{ name: "small", says: "Small" }, { name: "other", says: "Other" }];
  await choose("local");
  const id = (await call("POST", "/api/profiles", { name: "Work" })).data.id as string;
  const change = async (overrides: object) => call("PATCH", `/api/profiles/${id}`, { version: (await call("GET", "/api/profiles")).data.profiles[1].version, overrides });
  const under = async () => call("POST", "/api/chat", { message: "Hi", modelId: "claude", profile: { id, digest: (await call("GET", "/api/bootstrap")).data.profiles[1].digest } });
  await change({ allowedProviders: ["claude", "ollama/other"] });
  expect((await under()).data).toMatchObject({ reply: "Other", modelUsed: "ollama/other", conversation: { profile: { id } } });
  await change({ allowedProviders: ["claude"] });
  expect((await under()).data.error).toContain("There is no model on this computer that could answer instead.");
  expect(asked).toEqual(["other"]);
});
