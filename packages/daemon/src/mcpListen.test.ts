import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { openMcp, updateSettings } from "@solum/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { forestGrantsOf } from "./forestGrants.js";
import { handleMcpRequest } from "./mcp.js";
import { httpOut, LISTEN_LIMITS, type McpOut } from "./mcpListen.js";
import { signal as send, stoppable, surroundings } from "../../../scripts/testing/stoppable.mjs";

const META = "io.modelcontextprotocol/", ID = META + "subscriptionId", VERSION = "2026-07-28";
const _meta = { [META + "protocolVersion"]: VERSION, [META + "clientCapabilities"]: {}, [META + "clientInfo"]: { name: "t", version: "1" } };
const PAGE = "02-ltm/heron.md", SECRET = "The heron eats at noon";
const limits = { ...LISTEN_LIMITS };
type Message = { id?: unknown; method?: string; params?: Record<string, any>; result?: any; error?: { code: number; message: string } };

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;
const children: ChildProcess[] = [], closers: (() => void)[] = [];

beforeEach(async () => {
  LISTEN_LIMITS.lookMs = 40;
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-listen-"));
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  forestGrantsOf(ctx.db).grant("t", { scope: { kind: "all" }, agentName: "t" });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  await put(PAGE, "# Heron\n");
});
afterEach(async () => {
  Object.assign(LISTEN_LIMITS, limits);
  closers.splice(0).forEach((close) => close());
  for (const child of children.splice(0)) if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await new Promise((resolve) => child.on("close", resolve)); }
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true, maxRetries: 10 });
});

const file = (page: string) => path.join(workspaceDir, "memory-forest", page);
/** The way another program changes a page. */
async function put(page: string, text: string) {
  await writeFile(file(page) + ".new", text);
  // Windows refuses it while solumd reads the page, and other programs try again too.
  for (let left = 50; ; left--) try { return await rename(file(page) + ".new", file(page)); } catch (error) {
    if (process.platform !== "win32" || (error as NodeJS.ErrnoException).code !== "EPERM" || !left) throw error;
    await later(10);
  }
}
const uri = (page = PAGE) => `solum://memory/${ctx.memoryHub.instance()}/${page}`;
const later = (ms = 300) => new Promise((resolve) => setTimeout(resolve, ms));

function post(method: string, params: object = {}, { id = 1 as unknown, headers = {}, port = ctx.port, signal }: { id?: unknown; headers?: Record<string, string>; port?: number; signal?: AbortSignal } = {}) {
  const name = (params as { uri?: string; name?: string }).uri ?? (params as { name?: string }).name;
  return fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { _meta, ...params } }), signal,
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": VERSION, "Mcp-Method": method, ...(name && { "Mcp-Name": name }), ...headers },
  });
}

/** Opens a stream over HTTP. `next` waits for a message, and gives undefined at the end of the stream. */
async function listen(notifications: object, options: { id?: unknown; port?: number; agent?: string } = {}) {
  const meta = options.agent === undefined ? _meta : { ..._meta, [META + "clientInfo"]: { name: options.agent, version: "1" } };
  const stop = new AbortController(), res = await post("subscriptions/listen", { _meta: meta, notifications }, { ...options, signal: stop.signal });
  closers.push(() => stop.abort());
  if (!res.headers.get("content-type")?.includes("event-stream")) return { res, answer: await res.json() as Message, next: async () => undefined, close: () => {}, raw: () => "" };
  const reader = res.body!.getReader(), decoder = new TextDecoder();
  let raw = "", at = 0;
  const next = async (): Promise<Message | undefined> => {
    for (;;) {
      const end = raw.indexOf("\n\n", at);
      if (end >= 0) {
        const event = raw.slice(at, end);
        at = end + 2;
        if (event.startsWith("data: ")) return JSON.parse(event.slice(6)) as Message;
        continue;
      }
      const { done, value } = await reader.read();
      if (done) return undefined;
      raw += decoder.decode(value, { stream: true });
    }
  };
  return { res, answer: undefined, next, close: () => stop.abort(), raw: () => raw };
}

const acknowledged = (notifications: object, id: unknown = 1) => ({ jsonrpc: "2.0", method: "notifications/subscriptions/acknowledged", params: { _meta: { [ID]: id }, notifications } });
const updated = (address = uri(), id: unknown = 1) => ({ jsonrpc: "2.0", method: "notifications/resources/updated", params: { _meta: { [ID]: id }, uri: address } });
const listChanged = { jsonrpc: "2.0", method: "notifications/resources/list_changed", params: { _meta: { [ID]: 1 } } };
async function expectEnd({ next }: { next: () => Promise<Message | undefined> }, reason: string | RegExp, id: unknown = 1) {
  expect(await next()).toEqual({ jsonrpc: "2.0", method: "notifications/cancelled", params: { _meta: { [ID]: id }, requestId: id, reason: expect.stringMatching(reason) } });
  expect(await next()).toEqual({ jsonrpc: "2.0", id, result: { resultType: "complete", _meta: { [ID]: id, [META + "serverInfo"]: { name: "solum", version: "0.1.0" } } } });
}

it("tells which page has changed, and never what is in it", async () => {
  const stream = await listen({ toolsListChanged: true, promptsListChanged: true, resourcesListChanged: true, resourceSubscriptions: [uri(), uri("02-ltm/later.md"), "file:///etc/passwd", `solum://memory/other/${PAGE}`, uri("nowhere/x.md")] }, { id: "s" });
  expect(stream.res.status).toBe(200);
  expect(Object.fromEntries(["content-type", "cache-control", "x-accel-buffering", "mcp-session-id"].map((name) => [name, stream.res.headers.get(name)]))).toEqual({ "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no", "mcp-session-id": null });
  // Tools and prompts of Solum never change, and the other addresses are none that a read would answer.
  expect(await stream.next()).toEqual(acknowledged({ resourcesListChanged: true, resourceSubscriptions: [uri(), uri("02-ltm/later.md")] }, "s"));
  await put(PAGE, `# Heron\n\n${SECRET}\n`);
  expect(await stream.next()).toEqual(updated(uri(), "s"));
  // A new title is in the list too. A page that did not exist has one now.
  await put("02-ltm/later.md", `# ${SECRET}\n`);
  expect([await stream.next(), await stream.next()]).toEqual([{ ...listChanged, params: { _meta: { [ID]: "s" } } }, updated(uri("02-ltm/later.md"), "s")]);
  await rm(file(PAGE));
  expect([await stream.next(), await stream.next()]).toEqual([{ ...listChanged, params: { _meta: { [ID]: "s" } } }, updated(uri(), "s")]);
  expect(stream.raw()).not.toContain("heron eats");
  expect(ctx.db.sqlite.prepare("SELECT event, capability, target FROM permission_audit WHERE event = 'used' AND capability IS NULL").all().map((row) => JSON.stringify(row)).filter((row) => row.includes("subscriptions/listen"))).toHaveLength(1);
});

it("says nothing about a proposal, a page that was only touched, or one that nobody asked about", async () => {
  const stream = await listen({ resourceSubscriptions: [uri()] });
  await stream.next();
  const other = await createSolumContext({ workspaceDir, port: 0 });
  try {
    const text = await readFile(file(PAGE), "utf8");
    forestGrantsOf(other.db).grant("pickle", { scope: { kind: "all" }, mode: "propose", agentName: "pickle" });
    const asked = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "memory_propose_write", arguments: { path: PAGE, layer: "ltm", content: SECRET, agent: "pickle" } } }, other, "stdio");
    expect(asked).toMatchObject({ result: { isError: false } });
    await put(PAGE, text);
    await put("02-ltm/quiet.md", "# Quiet\n");
    await later();
    // Only the user's yes changes the page.
    const [proposal] = await other.memoryHub.listProposals();
    await fetch(`http://127.0.0.1:${ctx.port}/api/memory/commit`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ proposalId: proposal!.id }) });
    expect(await stream.next()).toEqual(updated());
    expect(await readFile(file(PAGE), "utf8")).toContain(SECRET);
    expect(stream.raw().match(/data:/g)).toHaveLength(2);
  } finally { other.db.close(); }
});

it("ends a stream as soon as the agent may not read any more, also when another process says so", async () => {
  const other = await createSolumContext({ workspaceDir, port: 0 });
  try {
    for (const [patch, reason] of [[{ mcpHttpEnabled: false }, "switched off MCP over HTTP"], [{ mcpServerEnabled: false }, "switched off access for agents"]] as const) {
      const stream = await listen({ resourcesListChanged: true, resourceSubscriptions: [uri()] });
      await stream.next();
      updateSettings(other.db, { connections: patch });
      await put(PAGE, `# ${JSON.stringify(patch)}\n`);
      await expectEnd(stream, reason);
      expect(await stream.next()).toBeUndefined();
      const again = await listen({ resourceSubscriptions: [uri()] });
      expect(again.answer?.error).toMatchObject({ code: -32001, message: expect.stringContaining(reason) });
      updateSettings(other.db, { connections: { mcpHttpEnabled: true, mcpServerEnabled: true } });
    }
    // Reading is allowed with the strict gate, so listening is.
    updateSettings(other.db, { privacy: { gateStrictness: "strict" } });
    const stream = await listen({ resourceSubscriptions: [uri()] });
    await stream.next();
    await put(PAGE, "# Strict\n");
    expect(await stream.next()).toEqual(updated());
  } finally { other.db.close(); }
});

it("does not tell what changed while access was being switched off in the middle of a look", async () => {
  const stream = await listen({ resourceSubscriptions: [uri()] });
  await stream.next();
  const adapter = ctx.memoryHub.active, markOf = adapter.markOf!.bind(adapter);
  adapter.markOf = async (...args) => { const mark = await markOf(...args); updateSettings(ctx.db, { connections: { mcpServerEnabled: false } }); return mark; };
  await put(PAGE, "# Changed\n");
  await expectEnd(stream, "switched off access");
});

it("ends a stream when another memory is connected, and leaves out addresses of the one before", async () => {
  const old = uri(), stream = await listen({ resourceSubscriptions: [old] });
  await stream.next();
  updateSettings(ctx.db, { memory: { activeSystem: "llm-wiki" } });
  await expectEnd(stream, "The memory connection changed");
  const next = await listen({ resourceSubscriptions: [old] });
  expect(await next.next()).toEqual(acknowledged({}));
});

it("ends a stream in time also when the memory does not answer", async () => {
  const stream = await listen({ resourceSubscriptions: [uri()] });
  await stream.next();
  const asked = vi.fn(() => new Promise<never>(() => {}));
  ctx.memoryHub.active.markOf = asked;
  await vi.waitFor(() => expect(asked).toHaveBeenCalled());
  updateSettings(ctx.db, { connections: { mcpServerEnabled: false } });
  await expectEnd(stream, "switched off access");
  expect(asked).toHaveBeenCalledOnce();
});

it("honours nothing for a memory that only another program can read", async () => {
  const { active } = ctx.memoryHub;
  ctx.memoryHub.registerAdapter(new Proxy(active, { get: (target, key) => {
    const value: unknown = key === "markOf" || key === "outlines" ? undefined : Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } }));
  const stream = await listen({ resourcesListChanged: true, resourceSubscriptions: [uri()] });
  expect(await stream.next()).toEqual(acknowledged({}));
});

it("frees the place of a client that closes its stream, and has a limit for all", async () => {
  LISTEN_LIMITS.http = 2;
  const first = await listen({ resourcesListChanged: true }), second = await listen({ resourcesListChanged: true });
  await Promise.all([first.next(), second.next()]);
  const refused = await listen({ resourcesListChanged: true }, { id: 7 });
  expect([refused.res.status, refused.answer]).toMatchObject([429, { id: 7, error: { code: 429 } }]);
  first.close();
  await vi.waitFor(() => expect(ctx.mcpListeners.size).toBe(1));
  const third = await listen({ resourcesListChanged: true });
  await third.next();
  await put("02-ltm/new.md", "# New\n");
  expect([await second.next(), await third.next()]).toEqual([listChanged, listChanged]);
  // Nobody listens, so nobody looks.
  second.close(); third.close();
  await vi.waitFor(() => expect(ctx.mcpListeners.size).toBe(0));
  await later(100);
  const look = vi.spyOn(ctx.memoryHub, "instance");
  await later(150);
  expect(look).not.toHaveBeenCalled();
});

it("joins what changes while the client does not read, and keeps an idle stream alive", async () => {
  let full = true;
  const sent: Message[] = [], stop = new AbortController(), out: McpOut = { signal: stop.signal, full: () => full, send: (message) => { sent.push(message as Message); } };
  const answer = handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "subscriptions/listen", params: { _meta, notifications: { resourcesListChanged: true, resourceSubscriptions: [uri()] } } }, ctx, "stdio", undefined, out);
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  for (let i = 0; i < 5; i++) { await put(PAGE, `# Title ${i}\n`); await later(60); }
  expect(sent).toHaveLength(1);
  full = false;
  await vi.waitFor(() => expect(sent).toHaveLength(3));
  expect(sent.slice(1)).toEqual([listChanged, updated()]);
  await later(150);
  expect(sent).toHaveLength(3);
  stop.abort();
  await answer;
  expect(sent).toHaveLength(3);

  LISTEN_LIMITS.beatMs = 20;
  const idle = await listen({});
  await idle.next();
  void idle.next().catch(() => {});
  await vi.waitFor(() => expect(idle.raw()).toMatch(/\n\n:\n\n:\n\n/));
});

it("lets go of a client that does not read at all", async () => {
  LISTEN_LIMITS.beatMs = 20;
  let out!: McpOut;
  const slow = http.createServer((_, res) => { out = httpOut(res); out.send({ text: "x".repeat(30_000_000) }); });
  await new Promise<void>((resolve) => slow.listen(0, "127.0.0.1", resolve));
  const req = http.get({ port: (slow.address() as { port: number }).port, host: "127.0.0.1" }, (res) => { res.pause(); res.on("error", () => {}); });
  req.on("error", () => {});
  try {
    await vi.waitFor(() => expect(out?.signal.aborted).toBe(true), 3000);
  } finally { req.destroy(); slow.closeAllConnections(); await new Promise((resolve) => slow.close(resolve)); }
});

it("refuses a filter that is none, and keeps older clients and the lists as they were", async () => {
  for (const notifications of [undefined, null, [], "x", { resourcesListChanged: "yes" }, { resourceSubscriptions: uri() }, { resourceSubscriptions: [1] }, { resourceSubscriptions: Array(101).fill(uri()) }]) {
    const { res, answer } = await listen(notifications as object);
    expect([res.status, answer?.error?.code], JSON.stringify(notifications)?.slice(0, 80)).toEqual([400, -32602]);
  }
  const legacy = async (method: string, params: object = {}) => (await (await fetch(`http://127.0.0.1:${ctx.port}/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()) as Message;
  expect((await legacy("subscriptions/listen", { notifications: {} })).error?.code).toBe(-32601);
  // They would ask with `resources/subscribe`, which Solum does not have.
  expect((await legacy("initialize", { protocolVersion: "2025-06-18" })).result.capabilities.resources).toEqual({ subscribe: false, listChanged: false });
  expect((await legacy("resources/subscribe", { uri: uri() })).error?.code).toBe(-32601);
  expect((await post("resources/subscribe", { uri: uri() })).status).toBe(404);
  for (const method of ["GET", "DELETE"]) expect((await fetch(`http://127.0.0.1:${ctx.port}/mcp`, { method })).status).toBe(405);
  const preflight = await fetch(`http://127.0.0.1:${ctx.port}/mcp`, { method: "OPTIONS", headers: { Origin: `http://127.0.0.1:${ctx.port}` } });
  expect(preflight.headers.get("access-control-allow-headers")).toMatch(/Mcp-Method, Mcp-Name/);
});

it("needs nothing of a client, so it never says that a capability is missing", async () => {
  const { result } = await (await post("tools/list")).json() as Message;
  const asks: [string, object][] = [["server/discover", {}], ["resources/list", {}], ["resources/templates/list", {}], ["resources/read", { uri: uri() }], ["prompts/list", {}], ["prompts/get", { name: "summarize_day" }],
    ...result.tools.map(({ name }: { name: string }): [string, object] => ["tools/call", { name, arguments: {} }])];
  for (const [method, params] of asks) {
    const { result: answer, error } = await (await post(method, params)).json() as Message;
    expect(error?.code, method).not.toBe(-32021);
    if (answer) expect(answer.resultType, method).toBe("complete");
  }
});

it("does not begin a request whose client has gone, unless it is an older one", async () => {
  // The record waits for the user's yes (#188), so what shows that the call began is the question that waits.
  const follow = ctx.followSettings, asking = () => (ctx.db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'agent_asks'").get()
    ? (ctx.db.sqlite.prepare("SELECT COUNT(*) AS n FROM agent_asks WHERE state = 'waiting'").get() as { n: number }).n : 0);
  for (const [modern, count] of [[true, 0], [false, 1]] as const) {
    let go!: () => void;
    const held = new Promise<void>((resolve) => { go = resolve; });
    ctx.followSettings = vi.fn(async () => { await held; await follow(); });
    const stop = new AbortController(), params = { name: "db_create_record", arguments: { type: "note", title: "Left behind" } };
    const asked = modern ? post("tools/call", params, { signal: stop.signal })
      : fetch(`http://127.0.0.1:${ctx.port}/mcp`, { method: "POST", signal: stop.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params }) });
    asked.catch(() => {});
    await vi.waitFor(() => expect(ctx.followSettings).toHaveBeenCalled());
    stop.abort();
    await later(100);
    go();
    await later(100);
    expect(asking(), String(modern)).toBe(count);
  }
});

it("is heard by Solum's own client over HTTP", async () => {
  forestGrantsOf(ctx.db).grant("solum", { scope: { kind: "all" }, agentName: "solum" });
  const session = await openMcp({ url: new URL(`http://127.0.0.1:${ctx.port}/mcp`) }, AbortSignal.timeout(15_000));
  try {
    expect(session.capabilities).toMatchObject({ resources: { subscribe: true, listChanged: true }, tools: { listChanged: false } });
    const stream = await listen({ resourceSubscriptions: (await session.listResources()).map((one) => one.uri) });
    await stream.next();
    await put(PAGE, `# Heron\n\n${SECRET}\n`);
    const told = await stream.next();
    expect((await session.readResource(told!.params!.uri))[0]!.text).toContain(SECRET);
  } finally { session.close(); }
});

const grantPickle = async (scope: object) => expect((await fetch(`http://127.0.0.1:${ctx.port}/api/forest-grants/pickle`, {
  method: "PUT", headers: { "Content-Type": "application/json", "X-Solum-Request": "1" }, body: JSON.stringify({ scope, agentName: "pickle" }),
})).status).toBe(200);
const forestPrompts = async () => ((await (await fetch(`http://127.0.0.1:${ctx.port}/api/forest-grants`)).json()) as { prompts: { agentId: string; agentName?: string; state: string }[] }).prompts;

it("asks the user once for an agent without a Memory Forest grant, and listens only within the grant", async () => {
  await put("01-xltm/other.md", "# Other\n");
  const refused = await listen({ resourcesListChanged: true, resourceSubscriptions: [uri()] }, { id: "p", agent: "pickle" });
  expect(refused.answer?.error).toMatchObject({ code: -32001, message: expect.stringContaining("no Memory Forest read permission") });
  expect(await forestPrompts()).toMatchObject([{ agentId: "pickle", agentName: "pickle", state: "asked" }]);
  // Asked once, not again by a second try.
  expect((await listen({ resourceSubscriptions: [uri()] }, { id: "p", agent: "pickle" })).answer?.error).toMatchObject({ code: -32001, message: expect.stringContaining("waits for the user's yes") });
  expect(await forestPrompts()).toHaveLength(1);

  await grantPickle({ kind: "folders", folders: ["02-ltm"] });
  const stream = await listen({ resourcesListChanged: true, resourceSubscriptions: [uri(), uri("01-xltm/other.md"), uri("05-daily/2026-12-30.md")] }, { id: "p", agent: "pickle" });
  expect(stream.res.status).toBe(200);
  expect(await stream.next()).toEqual(acknowledged({ resourcesListChanged: true, resourceSubscriptions: [uri()] }, "p"));
  // A change outside the granted folder tells nothing: neither an update nor a list change.
  await put("01-xltm/other.md", "# Other\n\nchanged outside\n");
  await later(300);
  expect(stream.raw().match(/data:/g)).toHaveLength(1);
  // A page inside the folder is told.
  await put(PAGE, "# Heron\n\nchanged inside\n");
  expect(await stream.next()).toEqual(updated(uri(), "p"));
  // Revoking the grant ends the stream at once.
  await fetch(`http://127.0.0.1:${ctx.port}/api/forest-grants/pickle/revoke`, { method: "POST", headers: { "X-Solum-Request": "1" } });
  await expectEnd(stream, "revoked", "p");
  expect((await listen({ resourceSubscriptions: [uri()] }, { id: "q", agent: "pickle" })).answer?.error).toMatchObject({ code: -32001, message: expect.stringContaining("revoked") });
}, 20_000);

it("keeps a tags-scope listener to the tagged pages, without list changes, and ends it when the scope changes", async () => {
  await put("02-ltm/tagged.md", "---\ntags: [solum]\n---\n# Tagged\n");
  await put("02-ltm/plain.md", "# Plain\n");
  await grantPickle({ kind: "tags", tags: ["solum"] });
  const taggedUri = uri("02-ltm/tagged.md");
  const stream = await listen({ resourcesListChanged: true, resourceSubscriptions: [taggedUri, uri("02-ltm/plain.md")] }, { id: "s", agent: "pickle" });
  // A tags scope hears no list changes (that would need every page read on each look); only the tagged page is acknowledged.
  expect(await stream.next()).toEqual(acknowledged({ resourceSubscriptions: [taggedUri] }, "s"));
  await put("02-ltm/plain.md", "# Plain\n\nchanged\n");
  await later(300);
  expect(stream.raw().match(/data:/g)).toHaveLength(1);
  await put("02-ltm/tagged.md", "---\ntags: [solum]\n---\n# Tagged\n\nchanged\n");
  expect(await stream.next()).toEqual(updated(taggedUri, "s"));
  // Another scope closes what was opened for the old one.
  await grantPickle({ kind: "tags", tags: ["work"] });
  await expectEnd(stream, "changed", "s");
}, 20_000);

const start = (script: string, env: Record<string, string>) => {
  const child = spawn(process.execPath, ["--no-warnings", ...stoppable.args, "--import", "tsx", `src/${script}`], { cwd: path.join(import.meta.dirname, ".."), env: { ...surroundings, PATH: workspaceDir, HOME: workspaceDir, USERPROFILE: workspaceDir, TMPDIR: workspaceDir, TEMP: workspaceDir, OLLAMA_HOST: "127.0.0.1:1", ...env }, stdio: ["pipe", "pipe", "pipe", ...stoppable.stdio] });
  children.push(child);
  const lines: string[] = [], waiting: ((line: string) => void)[] = [];
  createInterface({ input: child.stdout! }).on("line", (line) => { const first = waiting.shift(); if (first) first(line); else lines.push(line); });
  const ended = new Promise<number | null>((resolve) => child.on("close", resolve));
  return { child, ended, lines, line: () => (lines.length ? Promise.resolve(lines.shift()!) : new Promise<string>((resolve) => waiting.push(resolve))) };
};

it("listens over stdio beside other requests, until the client or the user ends it", async () => {
  const program = start("mcpStdio.ts", { SOLUM_WORKSPACE_DIR: workspaceDir });
  const say = (message: object) => program.child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  const ask = (id: unknown, method: string, params: object = {}) => say({ id, method, params: { _meta, ...params } });
  const next = async () => JSON.parse(await program.line()) as Message;
  ask(1, "resources/list");
  const address = ((await next()).result.resources as { uri: string }[]).map((one) => one.uri).find((one) => one.endsWith(PAGE))!;
  ask("a", "subscriptions/listen", { notifications: { resourceSubscriptions: [address] } });
  expect(await next()).toEqual(acknowledged({ resourceSubscriptions: [address] }, "a"));
  ask("b", "subscriptions/listen", { notifications: { resourcesListChanged: true } });
  expect(await next()).toEqual(acknowledged({ resourcesListChanged: true }, "b"));
  ask("a", "subscriptions/listen", { notifications: {} });
  expect(await next()).toMatchObject({ id: "a", error: { code: -32600 } });
  ask(2, "prompts/list");
  expect(await next()).toMatchObject({ id: 2, result: { resultType: "complete" } });
  await put(PAGE, "# Heron\n\nMore\n");
  expect(await next()).toEqual(updated(address, "a"));

  // One that waits is never carried out, and nothing more is said about the stream.
  program.child.stdin!.write([
    { id: 3, method: "tools/call", params: { _meta, name: "memory_search", arguments: { query: "heron" } } },
    { id: 4, method: "tools/call", params: { _meta, name: "db_create_record", arguments: { type: "note", title: "Cancelled" } } },
    { method: "notifications/cancelled", params: { requestId: 4 } }, { method: "notifications/cancelled", params: { requestId: "a" } }, { method: "notifications/cancelled", params: { requestId: "unknown" } }, { method: "notifications/cancelled" },
    { id: 5, method: "tools/list", params: { _meta } },
  ].map((message) => JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n").join(""));
  expect([(await next()).id, (await next()).id]).toEqual([3, 5]);
  expect(ctx.db.listRecords({ search: "Cancelled", limit: 10 })).toHaveLength(0);
  await put(PAGE, "# Another title\n");
  expect(await next()).toEqual({ ...listChanged, params: { _meta: { [ID]: "b" } } });

  // HTTP alone does not matter here.
  updateSettings(ctx.db, { connections: { mcpHttpEnabled: false } });
  await later(1500);
  expect(program.lines).toEqual([]);
  updateSettings(ctx.db, { connections: { mcpServerEnabled: false } });
  await expectEnd({ next }, "switched off access", "b");
  updateSettings(ctx.db, { connections: { mcpServerEnabled: true } });
  ask("c", "subscriptions/listen", { notifications: {} });
  expect(await next()).toEqual(acknowledged({}, "c"));
  program.child.stdin!.end();
  await expectEnd({ next }, "Solum is stopping", "c");
  expect(await program.ended).toBe(0);
}, 30_000);

it("ends its streams when solumd stops, and does not wait for them", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "solum-listen-stop-")), port = await new Promise<number>((resolve) => {
    const probe = http.createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as { port: number }; probe.close(() => resolve(port)); });
  });
  try {
    const solumd = start("server.ts", { SOLUM_WORKSPACE_DIR: dir, SOLUM_PORT: String(port) });
    while (!(await solumd.line()).includes("listening")) { /* It says more before. */ }
    // The workspace is new, so the listening test agent is granted its Memory Forest read over the API (#524).
    const granted = await fetch(`http://127.0.0.1:${port}/api/forest-grants/t`, { method: "PUT", headers: { "Content-Type": "application/json", "X-Solum-Request": "1" }, body: JSON.stringify({ scope: { kind: "all" } }) });
    expect(granted.status).toBe(200);
    const stream = await listen({ resourcesListChanged: true }, { port });
    expect(await stream.next()).toEqual(acknowledged({ resourcesListChanged: true }));
    const began = Date.now();
    send(solumd.child, "SIGTERM");
    await expectEnd(stream, "Solum is stopping");
    expect(await stream.next()).toBeUndefined();
    expect(await solumd.ended).toBe(0);
    expect(Date.now() - began).toBeLessThan(2500);
  } finally {
    for (const child of children) child.kill("SIGKILL");
    await rm(dir, { recursive: true, force: true, maxRetries: 10 });
  }
}, 30_000);
