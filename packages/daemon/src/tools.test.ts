import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

let dir: string, ctx: SolumContext, server: http.Server;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-tool-routes-"));
  vi.stubEnv("PATH", dir);
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => {
  for (const { run, timer } of ctx.toolRuns.values()) { clearTimeout(timer); run.close(); }
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = { "X-Solum-Request": "1" }) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
const log = () => (existsSync(join(dir, "log")) ? readFileSync(join(dir, "log"), "utf8").trim().split("\n") : []);

/** A server with one tool that writes down what it gets. */
async function add(readOnly = false) {
  writeFileSync(join(dir, "server.mjs"), `
    import fs from "node:fs"; import readline from "node:readline";
    for await (const line of readline.createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line), say = (result) => console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
      if (method === "initialize") say({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "t", version: "1" } });
      if (method === "server/discover") console.log(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } }));
      if (method === "tools/list") say({ tools: [{ name: "send", inputSchema: { type: "object" }, annotations: { readOnlyHint: ${readOnly} } }] });
      if (method === "tools/call") { fs.appendFileSync(${JSON.stringify(join(dir, "log"))}, JSON.stringify(params) + "\\n"); say({ content: [{ type: "text", text: "Sent." }] }); }
    }`);
  const { data } = await call("POST", "/api/mcp/servers", { name: "Mail", command: `"${process.execPath}" "${join(dir, "server.mjs")}"`, secrets: { KEY: "made up" } });
  return data.server as { id: string; tools: { name: string; digest: string; mode: string }[] };
}
const grants = async () => (await call("GET", "/api/mcp/servers")).data.grants as { chat: string; meeting: string };
/** Plans a call first, then says that it is done, and writes the answer when it is asked for one. */
function installClaude() {
  writeFileSync(join(dir, "claude"), `#!${process.execPath}
    const fs=require("node:fs"), input = fs.readFileSync(0, "utf8"), plans = input.includes("The tools, as JSON"), used = input.includes("The calls until now");
    const system=fs.readFileSync(process.argv[process.argv.indexOf("--system-prompt-file")+1],"utf8"), homeReads=system.includes("Choose read-only workspace tools");
    console.log(JSON.stringify({ type: "result", is_error: false, result: homeReads ? '{"done":true}' : plans ? used ? '{"done":true}' : '{"call":{"tool":"s1.send","input":{"to":"Kim"}}}' : "All done: " + input.includes("Sent.") }));`);
  runnable(join(dir, "claude"));
}

it("adds a server only for the app, never shows its secret, and keeps an account of it", async () => {
  expect((await call("POST", "/api/mcp/servers", { name: "x", command: "x" }, {})).status).toBe(403);
  const missing = await call("POST", "/api/mcp/servers", { name: "x", command: "missing" });
  expect([missing.status, missing.data.text]).toEqual([502, { key: "The program {command} was not found.", params: { command: "missing" } }]);
  const kept = (await call("POST", "/api/mcp/servers", { name: "x", command: "missing", keep: true })).data.server;
  expect(kept).toMatchObject({ tools: [], check: { ok: false, errorText: missing.data.text } });
  expect((await call("POST", `/api/mcp/servers/${kept.id}/refresh`, {}))).toMatchObject({ status: 200, data: { server: { check: { ok: false } } } });
  expect((await call("DELETE", `/api/mcp/servers/${kept.id}`)).status).toBe(200);
  expect((await call("POST", "/api/mcp/servers", { name: "x", url: "http://a.test/mcp", secrets: { Authorization: "made-up" } })).status).toBe(400);
  const { id, tools: [send] } = await add();
  expect(send).toMatchObject({ name: "send", mode: "off" });
  const change = (body: object) => call("PATCH", `/api/mcp/servers/${id}`, body);
  expect((await change({ tool: "send", digest: "old", mode: "ask" })).status).toBe(409);
  expect((await change({ tool: "send", digest: send!.digest, mode: "free" })).status).toBe(400);
  expect((await change({ tool: "send", digest: send!.digest, mode: "ask" })).data.server.tools[0].mode).toBe("ask");
  expect((await change({ enabled: false })).data.server.enabled).toBe(false);
  expect((await call("POST", `/api/mcp/servers/${id}/refresh`, {}, {})).status).toBe(403);
  expect((await call("POST", `/api/mcp/servers/${id}/refresh`, {})).data.server.tools[0].mode).toBe("ask");
  expect(JSON.stringify([(await call("GET", "/api/mcp/servers")).data, ctx.db.listAudit({})])).not.toContain("made up");
  expect((await change({ name: " Post " })).data.server.name).toBe("Post");
  expect((await change({ name: "Mail" })).data.server).toMatchObject({ name: "Mail", tools: [{ mode: "ask" }] });
  expect((await call("DELETE", `/api/mcp/servers/${id}`)).data).toEqual({ removed: true });
  expect((await call("DELETE", `/api/mcp/servers/${id}`)).status).toBe(404);
  // Also the two that were refused after the user had asked for them.
  expect(ctx.db.listAudit({}).filter(({ target }) => target.includes("MCP server Mail")).length).toBe(7);
});

it("asks before the call, makes it once, and keeps what it did with the chat", async () => {
  installClaude();
  const { id, tools: [send] } = await add();
  const ask = async (extra: object = {}) => call("POST", "/api/chat", { message: "Tell Kim", modelId: "claude", tools: "claude", toolsGrant: (await grants()).chat, ...extra });
  expect((await ask()).data.error).toContain("No tool is switched on");
  await call("PATCH", `/api/mcp/servers/${id}`, { tool: "send", digest: send!.digest, mode: "ask" });
  expect((await ask({ modelId: undefined })).status).toBe(409);

  const { data: { waiting, tools } } = await ask();
  expect([waiting, tools, log()]).toEqual([{ id: expect.any(String), server: { id, name: "Mail" }, tool: "send", readOnly: false, input: { to: "Kim" }, to: ["Kim"] }, [], []]);
  expect((await call("GET", "/api/conversations")).data.conversations).toEqual([]);
  // Two answers at the same time, as from two windows.
  const decide = () => call("POST", `/api/chat/calls/${waiting.id}`, { approved: true });
  const answers = await Promise.all([decide(), decide()]);
  expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
  expect(log()).toEqual(['{"name":"send","arguments":{"to":"Kim"}}']);
  const { data } = answers.find(({ status }) => status === 200)!, step = { server: "Mail", tool: "send", input: { to: "Kim" }, outcome: "answered", text: "Sent." };
  expect(data).toMatchObject({ reply: "All done: true", modelUsed: "claude", tools: [step] });
  expect((await call("GET", `/api/conversations/${data.conversation.id}`)).data.turns).toMatchObject([{ message: "Tell Kim", tools: [step] }]);
  expect(ctx.db.listAudit({}).filter(({ action }) => action === "agent_service_call")).toMatchObject([{ target: "Mail: send", actor: "desktop_ui" }]);

  const second = (await ask()).data.waiting;
  expect((await call("POST", `/api/chat/calls/${second.id}`, { approved: false })).data).toMatchObject({ reply: "All done: false", tools: [{ outcome: "declined" }] });
  const third = (await ask()).data.waiting;
  expect((await call("DELETE", `/api/chat/calls/${third.id}`)).data).toEqual({ dropped: true });
  expect((await call("POST", `/api/chat/calls/${third.id}`, { approved: true })).status).toBe(409);
  expect([log().length, ctx.toolRuns.size]).toEqual([1, 0]);
});

it("lets the helper of a meeting use a tool that changes nothing, asks first, and stores nothing", async () => {
  installClaude();
  const { id, tools: [found] } = await add(true);
  const ask = async (extra: object = {}) => call("POST", "/api/captions/answer", { lines: ["Who tells Kim?"], modelId: "claude", tools: true, toolsGrant: (await grants()).meeting, ...extra });
  expect((await ask()).data.error).toContain("No tool that changes nothing is switched on");
  expect((await ask({ tools: false })).data.help).toMatchObject({ answer: "All done: false" });
  await call("PATCH", `/api/mcp/servers/${id}`, { tool: "send", digest: found!.digest, mode: "ask" });
  expect((await ask({ onDevice: true })).data.error).toContain("A tool can send what it gets anywhere");

  const { data: { waiting } } = await ask();
  expect([waiting, log()]).toEqual([expect.objectContaining({ tool: "send", readOnly: true, input: { to: "Kim" } }), []]);
  const { data } = await call("POST", `/api/chat/calls/${waiting.id}`, { approved: true });
  expect(data.help).toMatchObject({ answer: "All done: true", tools: [{ server: "Mail", outcome: "answered", text: "Sent." }] });
  expect(log()).toHaveLength(1);
  expect((await call("GET", "/api/conversations")).data.conversations).toEqual([]);

  // Other words are excluded while the call waits.
  const late = (await ask()).data.waiting;
  await call("PATCH", "/api/settings", { privacy: { excludeNotificationKeywords: ["Kim"] } });
  expect((await call("POST", `/api/chat/calls/${late.id}`, { approved: true })).data.error).toContain("have changed meanwhile");
  expect([log().length, ctx.toolRuns.size]).toEqual([1, 0]);
});

it("takes the yes to tools only for exactly those that were on then, also when they look the same again", async () => {
  installClaude();
  const { id, tools: [found] } = await add(true), change = (patch: object) => call("PATCH", `/api/mcp/servers/${id}`, patch), mode = (value: string) => change({ tool: "send", digest: found!.digest, mode: value });
  await mode("ask");
  const then = await grants();
  const both = async () => [
    await call("POST", "/api/chat", { message: "Tell Kim", modelId: "claude", tools: "claude", toolsGrant: then.chat }),
    await call("POST", "/api/captions/answer", { lines: ["Who tells Kim?"], modelId: "claude", tools: true, toolsGrant: then.meeting }),
  ];
  const waiting = (await both()).map(({ data }) => data.waiting.id);
  await mode("off"); await mode("ask");
  for (const { status, data } of await both()) expect([status, data.error]).toEqual([409, expect.stringContaining("Your tools have changed")]);
  // Neither does a yes to a call from before.
  for (const call_ of waiting) expect(JSON.stringify((await call("POST", `/api/chat/calls/${call_}`, { approved: true })).data)).toContain("unused");
  expect(log()).toEqual([]);
  for (const patch of [{ enabled: false }, { enabled: true }]) await change(patch);
  const back = await grants(); expect([back.chat, back.meeting]).not.toEqual([then.chat, then.meeting]);
  await change({ name: "Post" }); expect(await grants()).toEqual(back);
  expect((await call("POST", "/api/chat", { message: "Tell Kim", modelId: "claude", tools: "claude" })).status).toBe(400);
});

it("shows the app what has left, keeps the words only on demand, and lets nobody else ask", async () => {
  installClaude();
  const { id, tools: [send] } = await add(true);
  await call("PATCH", `/api/mcp/servers/${id}`, { tool: "send", digest: send!.digest, mode: "free" });
  const headers={"X-Solum-Request":"1","X-Solum-Workspace":ctx.workspaceKey};
  const ask = async () => {
    const current=await call("GET","/api/home/conversation",undefined,headers);
    expect(current.status).toBe(200);
    const draft=await call("PATCH","/api/home/draft",{value:"Tell Kim",onDevice:false,attachmentIds:[],modelId:"claude",expectedRevision:current.data.draft.revision},headers);
    expect(draft.status).toBe(200);
    return call("POST","/api/home/ask",{message:"Tell Kim",onDevice:false,attachmentIds:[],modelId:"claude",tools:"claude",toolsGrant:(await grants()).chat,expectedRevision:draft.data.draft.revision},headers);
  };
  const sent = async (query = "") => (await call("GET", `/api/sent${query}`)).data as { entries: { id: string; usedFor: string; name: string; status: string; parts: object[]; hasText: boolean }[]; names: string[]; next?: number };
  expect((await ask()).data.reply).toBe("All done: true");
  const { entries, names } = await sent();
  expect(entries.map(({ usedFor, name, status }) => [usedFor, name, status]).reverse()).toEqual([["tool_choice", "claude", "ok"], ["tool", "Mail: send", "ok"], ["tool_choice", "claude", "ok"], ["tool_choice", "claude", "ok"], ["chat", "claude", "ok"]]);
  // The Home read-tool decision is a real additional model call, even when it selects no local sources.
  expect(entries[1]!.parts).toContainEqual({kind:"tool_list",names:expect.arrayContaining(["search_records","search_memory"])});
  expect(entries[0]!.parts).toEqual([{ kind: "message" }, { kind: "tool_answers", names: ["Mail: send"] }]);
  expect([names, entries.some(({ hasText }) => hasText), JSON.stringify(entries)]).toEqual([["Mail: send", "claude"], false, expect.not.stringContaining("Kim")]);

  const two = await sent("?limit=2"); expect(two.entries).toHaveLength(2);
  const more=await sent(`?limit=2&before=${two.next}`); expect(more.entries).toHaveLength(2);
  const lastPage=await sent(`?limit=2&before=${more.next}`); expect(lastPage.entries).toHaveLength(1);
  expect([...two.entries,...more.entries,...lastPage.entries].map(({id})=>id)).toEqual(entries.map(({id})=>id));
  expect(lastPage.next).toBeUndefined();
  expect([(await sent("?usedFor=tool")).entries.length, (await sent("?name=claude&left=true")).entries.length, (await sent("?since=2999-01-01")).entries.length]).toEqual([1, 4, 0]);
  for (const wrong of ["?usedFor=x", "?since=x", "?before=x", "?left=x"]) expect((await call("GET", `/api/sent${wrong}`)).status, wrong).toBe(400);

  await call("PATCH", "/api/settings", { privacy: { keepSentText: true } }); await ask();
  const [last] = (await sent("?usedFor=tool")).entries, text = async () => (await call("GET", `/api/sent/${last!.id}/text`)).data.text;
  expect(await text()).toEqual({ input: { to: "Kim" } });
  expect((await call("GET", "/api/sent/export?format=csv")).data.content).toContain("Kim");
  expect(JSON.parse((await call("GET", "/api/sent/export?format=json&usedFor=tool")).data.content)).toHaveLength(2);
  await call("PATCH", "/api/settings", { privacy: { keepSentText: false } });
  // Not when somebody looks next, but now.
  expect(ctx.db.sqlite.prepare("SELECT count(*) AS n FROM sent_requests WHERE text IS NOT NULL").get()).toEqual({ n: 0 });
  expect(await text()).toBeNull();

  const offered = await call("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" });
  expect(offered.data.result.tools.length).toBeGreaterThan(5); expect(JSON.stringify(offered.data)).not.toMatch(/sent_requests|keepSentText/);
  expect((await call("DELETE", "/api/sent")).data).toEqual({ removed: 10 }); expect((await sent()).entries).toEqual([]);
});

it("ends a waiting chat when its tool question expires, without leaving it on the activity list", async () => {
  installClaude();
  const { id, tools: [send] } = await add();
  await call("PATCH", `/api/mcp/servers/${id}`, { tool: "send", digest: send!.digest, mode: "ask" });
  const expire: (() => void)[] = [];
  const realTimeout = globalThis.setTimeout;
  const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
    if (delay === 15 * 60_000 && typeof handler === "function") {
      expire.push(() => handler(...args));
      return { unref() { return this; } } as unknown as NodeJS.Timeout;
    }
    return realTimeout(handler, delay, ...args);
  }) as typeof setTimeout);
  try {
    const { data: { waiting } } = await call("POST", "/api/chat", { message: "Tell Kim", modelId: "claude", tools: "claude", toolsGrant: (await grants()).chat });
    expect((await call("GET", "/api/activity")).data).toMatchObject({ waiting: 0, items: [] });
    expect(expire).toHaveLength(1);
    expire[0]!();
    expect((await call("GET", "/api/activity")).data).toMatchObject({ running: 0, waiting: 0, items: [] });
    expect((await call("GET", "/api/activity")).data.recent).toEqual([]);
    expect((await call("POST", `/api/chat/calls/${waiting.id}`, { approved: true })).status).toBe(409);
  } finally {
    spy.mockRestore();
  }
});

it("gives a tool the real values in private mode, and the model elsewhere none of them", async () => {
  writeFileSync(join(dir, "claude"), `#!${process.execPath}
    const fs = require("node:fs"), input = fs.readFileSync(0, "utf8"), plans = input.includes("The tools, as JSON"), used = input.includes("The calls until now"); fs.appendFileSync(${JSON.stringify(join(dir, "got"))}, input + process.argv.join(" "));
    console.log(JSON.stringify({ type: "result", is_error: false, result: plans ? used ? '{"done":true}' : '{"call":{"tool":"s1.send","input":{"to":"[EMAIL_1]"}}}' : "Sent to [EMAIL_1] for [PERSON_1]." }));`);
  runnable(join(dir, "claude"));
  const { id, tools: [send] } = await add(true);
  await call("PATCH", `/api/mcp/servers/${id}`, { tool: "send", digest: send!.digest, mode: "free" });
  await call("PATCH", "/api/settings", { privacy: { privateMode: true, privateNames: ["Kim Fern"] } });
  // The tool may run without asking, but this call has a real address in it. So nothing goes to the tool before a yes to exactly that.
  const { data: { waiting, reply } } = await call("POST", "/api/chat", { message: "Tell Kim Fern at kim@example.com", modelId: "claude", tools: "claude", toolsGrant: (await grants()).chat });
  expect(waiting).toMatchObject({ tool: "send", input: { to: "kim@example.com" }, personal: ["email"] }); expect(reply).toBeUndefined(); expect(log().join()).not.toContain("kim@example.com");
  expect((await call("POST", `/api/chat/calls/${waiting.id}`, { approved: true })).data.reply).toBe("Sent to kim@example.com for Kim Fern.");
  expect(log().join()).toContain('"to":"kim@example.com"'); expect(readFileSync(join(dir, "got"), "utf8")).not.toMatch(/kim@example|Kim Fern/);
  const { entries } = (await call("GET", "/api/sent")).data as { entries: { usedFor: string; parts: { kind: string; kinds?: object }[] }[] };
  expect(entries.filter(({ usedFor }) => usedFor !== "tool").every(({ parts }) => parts.at(-1)!.kind === "hidden")).toBe(true);

  expect((await call("POST", "/api/private-mode/try", { text: "Kim Fern, 010-1234-5678" })).data).toEqual({ text: "[PERSON_1], [PHONE_1]", counts: { person: 1, phone: 1 } });
  expect((await call("POST", "/api/private-mode/try", {})).status).toBe(400); expect((await call("GET", "/api/sent")).data.entries).toHaveLength(entries.length);
});
