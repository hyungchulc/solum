import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { createBackup, getSettings, NativeCaptureWriter, updateSettings, type NativeCaptureContext } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { forestGrantsOf } from "./forestGrants.js";
import { managedHttpVerifier, MANAGED_HTTP_HEADER, MANAGED_NONCE_HEADER } from "./managedLaunch.js";
import { handleMcpRequest } from "./mcp.js";
import { TaskLifecycle } from "./taskLifecycle.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

/** Made up, and looked for everywhere afterwards. */
const SECRET = "zanzibar-heron-4417";
let dir: string, workspaceDir: string, ctx: SolumContext, server: http.Server;

async function open(finishRestore = false) {
  ctx = await createSolumContext({ workspaceDir, port: 0, finishRestore });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
}
async function shut() {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-incognito-")); workspaceDir = join(dir, "workspace");
  mkdirSync(join(dir, "bin")); mkdirSync(join(dir, "tmp"));
  vi.stubEnv("PATH", join(dir, "bin")); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1"); vi.stubEnv("TMPDIR", join(dir, "tmp")); vi.stubEnv("TEMP", join(dir, "tmp"));
  await open();
});
afterEach(async () => { await shut(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, { method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
async function ok(method: string, route: string, body?: unknown) {
  const { status, data } = await call(method, route, body);
  expect(status, JSON.stringify(data)).toBe(200);
  return data;
}
/** Answers with what it got, and writes down its arguments and variables. With `wait`, only once the file "go" is there. */
function installClaude({ wait = false, fail = false } = {}) {
  writeFileSync(join(dir, "bin", "claude"), `#!${process.execPath}
    const fs = require("node:fs"), input = fs.readFileSync(0, "utf8"), dir = ${JSON.stringify(dir)};
    fs.writeFileSync(dir + "/asked", JSON.stringify({ args: process.argv.slice(2), env: process.env, input }));
    if (process.argv.includes("WebSearch")) console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "WebSearch", input: { query: "${SECRET}" } }] } }));
    const say = () => { console.log(JSON.stringify({ type: "result", is_error: ${fail}, result: process.argv.includes("WebSearch") ? JSON.stringify({ answer: "Found", pages: [] }) : "Heard: " + input, usage: { input_tokens: 12, output_tokens: 5 }, total_cost_usd: 0.02 })); process.exit(0); };
    ${wait} ? setInterval(() => { if (fs.existsSync(dir + "/go")) say(); }, 20) : say();`);
  runnable(join(dir, "bin", "claude"));
}
const asked = () => JSON.parse(readFileSync(join(dir, "asked"), "utf8")) as { args: string[]; env: Record<string, string>; input: string };
const until = (what: () => unknown) => vi.waitFor(() => { if (!what()) throw new Error("not yet"); }, { timeout: 5000, interval: 20 });
/** A server that only answers the authenticated managed owner, as the app's own daemon does. */
async function openManaged(finishRestore = false) {
  ctx = await createSolumContext({ workspaceDir, port: 0, finishRestore });
  const challenge = randomBytes(32), token = createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex");
  server = createSolumServer(ctx, undefined, managedHttpVerifier(challenge));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return token;
}
/** One managed request: proof of the private frame on the connection, then the call. */
async function managed(token: string, method: string, route: string, body?: unknown) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const send = (verb: string, pathname: string, headers: Record<string, string>, payload?: unknown) => new Promise<{ status: number; data: any }>((resolve, reject) => {
    const text = payload === undefined ? undefined : JSON.stringify(payload);
    const req = http.request({ host: "127.0.0.1", port: ctx.port, path: pathname, method: verb, agent, headers: { ...headers, ...(text === undefined ? {} : { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(text)) }) } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => { const out = Buffer.concat(chunks).toString(); resolve({ status: res.statusCode!, data: out ? JSON.parse(out) : null }); });
    });
    req.on("error", reject); req.end(text);
  });
  try {
    expect((await send("GET", "/api/managed-proof", { [MANAGED_NONCE_HEADER]: randomBytes(32).toString("hex") })).status).toBe(204);
    return await send(method, route, { [MANAGED_HTTP_HEADER]: token, "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey }, { ...(method !== "GET" && { recoveryJournal: ctx.recoveryJournal }), ...(body && typeof body === "object" ? body : {}) });
  } finally { agent.destroy(); }
}
const enter = (body = {}) => ok("PUT", "/api/incognito", body);
const leave = async () => ok("DELETE", "/api/incognito", { mark: (await ok("GET", "/api/incognito")).incognito.mark });
const chat = (message: string, more = {}) => call("POST", "/api/chat", { message, modelId: "claude", ...more });

type Rows = Record<string, string[]>;
/** Every row of every table, and every file of the workspace but the database itself. A table without rows is like none. */
function everything() {
  const tables: Rows = {}, files: Record<string, string> = {};
  for (const { name } of ctx.db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all()) {
    const rows = ctx.db.sqlite.prepare(`SELECT * FROM "${name}"`).all().map((row) => JSON.stringify(row, (_, value: unknown) => (value instanceof Uint8Array ? Buffer.from(value).toString("hex") : value)));
    if (rows.length) tables[name as string] = rows;
  }
  for (const entry of readdirSync(workspaceDir, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name), name = relative(workspaceDir, path);
    if (!name.startsWith("solum.db")) files[name] = entry.isFile() ? readFileSync(path).toString("hex") : "folder";
  }
  return { tables, files };
}
/** The rows that are new or gone, by table. */
function difference(before: Rows, after: Rows) {
  const out: Record<string, { added: string[]; removed: string[] }> = {};
  for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const was = before[name] ?? [], is = after[name] ?? [];
    const added = is.filter((row) => !was.includes(row)), removed = was.filter((row) => !is.includes(row));
    if (added.length || removed.length) out[name] = { added, removed };
  }
  return out;
}
const raw = () => ["solum.db", "solum.db-wal"].map((name) => join(workspaceDir, name)).filter(existsSync).map((path) => readFileSync(path).toString("latin1")).join("");
const text = (value: string) => Buffer.from(value).toString("base64");
const window: NativeCaptureContext = {
  activeApp: { name: "Editor", bundleId: "org.example.editor" }, windowTitle: "Draft", windowIdentity: "w1", displayId: 1, visibleApps: [{ name: "Editor", bundleId: "org.example.editor" }],
  visibleNotificationApps: [], visibleWindowTitles: ["Draft"], hasCompleteSourceInventory: true, secureFieldActive: false,
};

describe("an incognito session", () => {
  it("writes nothing into the database, the memory and the folders but the minimum about each request", async () => {
    installClaude();
    updateSettings(ctx.db, { privacy: { keepSentText: true }, connections: { repriseCaptureEnabled: true } });
    // Everything has been used before, so that what is new is new because of the session.
    const { id } = (await ok("POST", "/api/inbox/agents", { kind: "other", name: "Pickle" })), agent = id as string;
    forestGrantsOf(ctx.db).grant("reader", { scope: { kind: "all" }, agentName: "reader" });
    await ok("POST", "/api/search", { query: "plan", save: true });
    const saved = (await chat("Hello before")).data.conversation;
    await ok("GET", "/api/permissions");
    const agentReads = async (name: string, args = {}) => expect(await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args, _meta: { "io.modelcontextprotocol/clientInfo": { name: "reader", version: "1" } } } }, ctx, "stdio")).toHaveProperty("result");
    const writer = new NativeCaptureWriter(ctx.db, () => true);
    expect(writer.arm()).toBe(true);
    const before = everything();

    const { incognito } = await enter();
    expect(incognito.session).toMatchObject({ reads: true });
    expect(incognito.session.restarted).toBeUndefined();
    const file = (await ok("POST", "/api/upload", { name: `${SECRET}.txt`, mimeType: "text/plain", contentBase64: text(`${SECRET} file`) })).attachment;
    const first = await ok("POST", "/api/chat", { message: `What about ${SECRET}?`, modelId: "claude", attachmentIds: [file.id] });
    expect(first.reply).toContain(`${SECRET} file`);
    expect(first.conversation).toMatchObject({ incognito: true, turns: 1 });
    expect((await ok("POST", "/api/chat", { message: "And then?", modelId: "claude", conversationId: first.conversation.id, web: "claude" })).web.searched).toEqual([SECRET]);
    installClaude({ fail: true });
    expect((await chat(`Fails with ${SECRET}`)).status).toBe(502);
    installClaude();
    // Searches, also with an answer, and what reads.
    await ok("POST", "/api/search", { query: SECRET, save: true });
    await ok("POST", "/api/search/ask", { question: `Where is ${SECRET}?`, modelId: "claude", save: true });
    await ok("GET", `/api/memory/search?q=${SECRET}`);
    await ok("POST", "/api/captions/answer", { lines: [`Who has ${SECRET}?`], modelId: "claude", records: true });
    await ok("GET", "/api/bootstrap"); await ok("GET", "/api/notices"); await ok("GET", "/api/usage"); await ok("GET", "/api/sent"); await ok("GET", `/api/conversations?q=${SECRET}`);
    expect((await ok("GET", `/api/conversations?q=${SECRET}`)).conversations).toEqual([]);
    // What the app looks at all the time, or when a page is opened.
    for (const route of ["activity", "permissions", "permissions/log", "skills", "extensions", "export/plan", "export", "removal", "onboarding", "inbox", "backups", "recording", "tray-status"]) await ok("GET", `/api/${route}`);
    expect(JSON.stringify(await ok("GET", "/api/activity"))).not.toContain(SECRET);
    await agentReads("memory_search", { query: SECRET }); await agentReads("usage_status");
    // What Solum takes in by itself, or from somebody else.
    expect(writer.begin(window)).toBeNull();
    expect(writer.begin({ ...window, secureFieldActive: true })).toBeNull();
    expect(ctx.repriseCapture.shouldCapture({ appName: "Editor", secureFieldActive: false })).toEqual({ allowed: false, matchedRule: "capture:incognito" });
    expect((await ok("GET", "/api/bootstrap")).repriseStatus).toMatchObject({ enabled: true, incognito: true });
    const refused: [string, string, object][] = [
      ["POST", "/api/recording", { title: SECRET }], ["POST", "/api/reprise/migrate", { sampleJsonl: `{"text":"${SECRET}"}` }], ["POST", "/api/reprise/import", { sourcePath: dir }],
      ["POST", "/api/scheduler/nightly_maintenance/run", {}], ["POST", "/api/scheduler/brief/run", {}], ["POST", `/api/inbox/agents/${agent}/tasks`, { text: SECRET, key: "k" }], ["POST", "/api/forest/bring", {}],
      ["POST", "/api/chat", { message: SECRET, modelId: "claude", conversationId: saved.id }], ["POST", "/api/chat", { message: SECRET, modelId: "claude", tools: "claude", toolsGrant: "x" }],
      ["POST", "/api/captions/answer", { lines: [SECRET], modelId: "claude", tools: true, toolsGrant: "x" }],
    ];
    for (const [method, route, body] of refused) {
      const { status, data } = await call(method, route, body);
      expect([status, !!data.text], `${route} ${JSON.stringify(data)}`).toEqual([409, true]);
    }
    // The word alone refuses nothing and makes nothing, with a model and without one.
    for (const [modelId, message] of [["claude", `Did the meeting about the dashboard for ${SECRET} move?`], ["claude", "대시보드 회의 옮겨졌어?"], ["claude", "ダッシュボードの会議は動いた?"], ["solum-local", `A dashboard for ${SECRET}`]]) {
      const answered = await ok("POST", "/api/chat", { modelId, message });
      expect(answered).toMatchObject({ modelUsed: modelId });
      expect(answered).not.toHaveProperty("generatedDashboard");
    }
    const notes = { workspace: workspaceDir, files: [{ path: "a.md", contentBase64: text(`# ${SECRET}\n`) }], destination: "records", conflicts: "skip" };
    const { preview } = await ok("POST", "/api/notes/preview", notes);
    expect((await call("POST", "/api/notes/import", { ...notes, receipt: preview.receipt })).status).toBe(409);
    for (const [name, args] of [["memory_propose_write", { path: "05-daily/a.md", layer: "daily", content: SECRET }], ["db_create_record", { type: "note", title: SECRET }], ["settings_update", { patch: { appearance: { theme: "dark" } } }],
      ["memory_commit_write", { proposalId: SECRET }], ["scheduler_run", { jobId: "brief" }]] as const) {
      const { error } = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, ctx, "stdio") as { error: { message: string } };
      expect(error.message).toBe("Solum takes no changes from agents at the moment. Try again later.");
    }
    await expect(ctx.memoryHub.proposeWrite({ path: "05-daily/b.md", layer: "daily", content: SECRET, baseRevision: "", authorModel: "x", provenance: "tool_output", evidenceRefs: [] })).rejects.toThrow("incognito");
    expect(await ctx.scheduler.runDue(ctx.memoryHub, new Date(Date.now() + 3 * 86_400_000))).toEqual([]);
    expect(await ctx.scheduler.nextRuns()).toEqual({});
    await ctx.channels.run(new AbortController().signal);

    const during = everything(), changed = difference(before.tables, during.tables);
    expect(during.files).toEqual(before.files);
    expect(Object.keys(changed).sort()).toEqual(["model_usage", "native_capture_policy", "permission_audit", "security_audit", "sent_requests", "settings"]);
    // That an agent has read, by the name of its tool. What incognito refused is not there, because no switch did it.
    expect(changed.permission_audit!.removed).toEqual([]);
    const audited = changed.permission_audit!.added.map((row) => JSON.parse(row)) as Record<string, unknown>[];
    expect(audited.filter((row) => row.subject_kind === "agents")).toEqual(["memory_search", "usage_status"].map((target) => ({
      id: expect.any(String), at: expect.any(String), event: "used", subject_kind: "agents", subject_id: "", capability: null, target, scope: null, mode: null, grant_id: null, decision: "allow",
      reason: "The switch of the feature allowed it.", actor: "mcp_stdio",
    })));
    // The Memory Forest read of the named agent, with the scope of its grant and never what it asked.
    expect(audited.filter((row) => row.subject_kind === "agent")).toEqual([expect.objectContaining({
      event: "used", subject_kind: "agent", subject_id: "reader", capability: "read_files", target: "memory_search", scope: "all pages", decision: "allow", actor: "mcp_stdio",
    })]);
    const security = changed.security_audit!.added.map((row) => JSON.parse(row)) as Record<string, unknown>[];
    expect(security).toEqual([expect.objectContaining({ allowed: 1, action: "agent_service_call", target: "memory_search", actor: "mcp_stdio" })]);
    expect(JSON.stringify(security)).not.toContain(SECRET);
    expect(changed.settings).toMatchObject({ added: [expect.stringContaining("incognito.session")], removed: [] });
    expect(changed.native_capture_policy).toEqual({ added: ['{"singleton":1,"generation":1}'].map((row) => expect.stringMatching(row.replace("1}", "\\d+}"))), removed: [expect.any(String)] });
    // The minimum, in full. Nothing in it can hold a word of the user.
    const usage = changed.model_usage!.added.map((row) => JSON.parse(row));
    expect(usage.length).toBeGreaterThan(4);
    for (const row of usage) {
      expect(row).toEqual({
        id: expect.any(String), at: expect.any(String), model: "claude", task: "incognito", reason: expect.stringMatching(/^Incognito: only /), status: expect.stringMatching(/^(ok|error)$/), error: null,
        input_tokens: expect.any(Number), cached_input_tokens: 0, output_tokens: expect.any(Number), usage_source: expect.any(String), cost_usd: 0.02, duration_ms: expect.any(Number), rules: null, hit_limit: null, why: null, mode: null,
      });
    }
    for (const row of changed.sent_requests!.added.map((item) => JSON.parse(item))) {
      expect(row).toEqual({
        id: expect.any(String), at: expect.any(String), used_for: "incognito", name: "claude", place: '{"at":"provider","name":"Claude"}', task: null, reason: null, parts: "[]", characters: 0, web: 0,
        searched: null, status: expect.stringMatching(/^(ok|error)$/), usage_id: expect.any(String), text: null, effort: null, allowed: null,
      });
    }
    // An agent is not told of them either.
    const status = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "usage_status", arguments: { calls: 50 } } }, ctx, "stdio");
    expect(JSON.stringify(status)).not.toMatch(/incognito/i);

    const { discarded, incognito: after } = await leave();
    expect(discarded).toEqual({ chats: 5, turns: 6, files: 1, unanswered: 0 });
    expect(after).toMatchObject({ chats: [], holds: { chats: 0, turns: 0, files: 0, unanswered: 0 } });
    expect(after.session).toBeUndefined();
    const end = difference(before.tables, everything().tables);
    expect(Object.keys(end).sort()).toEqual(["model_usage", "native_capture_policy", "permission_audit", "security_audit", "sent_requests"]);
    expect(everything().files).toEqual(before.files);
    // Neither in a page that SQLite has let go of, nor in a folder of a program.
    expect(raw()).not.toContain(SECRET);
    expect(readdirSync(join(dir, "tmp"))).toEqual([]);
    // Everything works again.
    expect(writer.begin(window)).toEqual(expect.any(String));
    expect((await chat("Hello after", { conversationId: saved.id })).data.conversation.incognito).toBeUndefined();
  }, 20_000);

  it("passes the switches that keep the program from keeping a session, a history or a memory", async () => {
    installClaude();
    await enter();
    vi.stubEnv("CLAUDE_CODE_SKIP_PROMPT_HISTORY", "0");
    await chat("Hi");
    expect(asked().args).toContain("--no-session-persistence");
    expect(asked().env).toMatchObject({ CLAUDE_CODE_SKIP_PROMPT_HISTORY: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" });
  });

  it("is still on after a restart, without what it held, and says so", async () => {
    installClaude();
    await enter({ reads: false });
    const { conversation } = (await chat("Hi")).data;
    // The menu bar reads the same row, so it says so too, before and after.
    expect(await ok("GET", "/api/tray-status")).toMatchObject({ incognito: true });
    await shut(); await open();
    expect(await ok("GET", "/api/tray-status")).toMatchObject({ incognito: true });
    const { incognito } = await ok("GET", "/api/incognito");
    expect(incognito).toMatchObject({ session: { reads: false, restarted: true }, chats: [] });
    // The window from before does not make a saved chat of it.
    const gone = await chat("Go on", { conversationId: conversation.id, incognito: true });
    expect([gone.status, gone.data.text.key]).toEqual([409, "This incognito chat is over, so nothing was sent."]);
    expect((await call("POST", "/api/recording", { title: "x" })).status).toBe(409);
    expect((await leave()).discarded).toEqual({ chats: 0, turns: 0, files: 0, unanswered: 0 });
    expect(await ok("GET", "/api/tray-status")).toMatchObject({ incognito: false });
  });

  it("is still on when a damaged database was replaced, by a backup from before it or by an empty one", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const backup of [true, false]) {
      const folder = join(dir, "backups");
      mkdirSync(folder, { recursive: true });
      if (backup) { updateSettings(ctx.db, { advanced: { backupDir: folder } }); await createBackup(ctx.db, folder); }
      await enter({ reads: false });
      await shut();
      if (!backup) rmSync(folder, { recursive: true });
      const file = join(workspaceDir, "solum.db"), bytes = readFileSync(file);
      bytes.fill(0xff, 4096, 8192);
      writeFileSync(file, bytes);
      await open(true);
      if (!backup) {
        // Its folder is gone, so the user has to choose. Until then no database is open, and nothing says that Solum is not incognito.
        expect(await ok("GET", "/api/bootstrap")).toMatchObject({ recoveryOnly: true });
        expect((await call("GET", "/api/incognito")).status).toBe(503);
        await shut();
        // The choice is only taken from the authenticated owner, as the app's own window is.
        const token = await openManaged(true);
        const chosen = await managed(token, "POST", "/api/recovery/continue-empty", { confirm: true });
        expect([chosen.status, chosen.data]).toEqual([200, expect.objectContaining({ recovery: expect.objectContaining({ outcome: "empty" }) })]);
        await shut(); await open(true);
      }
      expect(ctx.databaseRecovery?.outcome).toBe(backup ? "restored" : "empty");
      expect((await ok("GET", "/api/incognito")).incognito).toMatchObject({ session: { reads: false, restarted: true }, chats: [] });
      await leave();
    }
  });

  it("does not write an answer that comes when it has ended, and stops the program", async () => {
    installClaude({ wait: true });
    await enter();
    const before = everything(), late = chat(`Slow ${SECRET}`);
    await until(() => existsSync(join(dir, "asked")));
    const { items } = await ok("GET", "/api/activity");
    expect(items).toEqual([expect.objectContaining({ kind: "chat", incognito: true, task: "", status: "running" })]);
    expect((await leave()).discarded).toEqual({ chats: 0, turns: 0, files: 0, unanswered: 1 });
    const { status, data } = await late;
    expect([status, data.text.key]).toEqual([409, "This incognito chat was ended while Solum was answering, so nothing of the answer was kept."]);
    writeFileSync(join(dir, "go"), "");
    const changed = difference(before.tables, everything().tables);
    expect(Object.keys(changed).sort()).toEqual(["model_usage", "sent_requests", "settings"]);
    expect(JSON.parse(changed.model_usage!.added[0]!)).toMatchObject({ task: "incognito", status: "stopped", error: null });
    expect((await ok("GET", "/api/conversations")).conversations).toEqual([]);
    expect(await ok("GET", "/api/activity")).toMatchObject({ items: [], recent: [] });
    expect(raw()).not.toContain(SECRET);
  });

  it("gives nothing to a program that keeps a history of its own, also not through Auto", async () => {
    installClaude();
    for (const name of ["grok", "agy"]) {
      writeFileSync(join(dir, "bin", name), `#!${process.execPath}\nrequire("node:fs").appendFileSync(${JSON.stringify(join(dir, "kept"))}, "started");`);
      runnable(join(dir, "bin", name));
    }
    const reason = "Its program can keep a history of its own, and Solum cannot switch that off, so it gets nothing in incognito.";
    await enter();
    for (const modelId of ["grok", "agy", "agy/fixture-model"]) {
      const { status, data } = await chat(SECRET, { modelId });
      expect([status, data.text.params.reason.key]).toEqual([502, reason]);
    }
    // An exact version that is the default is one of the same program.
    updateSettings(ctx.db, { models: { routingMode: "manual", defaultProvider: "agy/fixture-model" } });
    const byDefault = await chat(SECRET, { modelId: undefined });
    expect([byDefault.status, byDefault.data.text.params.reason.key]).toEqual([502, reason]);
    updateSettings(ctx.db, { models: { routingMode: "auto", providerPriority: ["grok", "agy", "claude"], taskOverrides: { quick_lookup: "grok" } } });
    const { data } = await chat("Hi", { modelId: "auto" });
    expect([data.modelUsed, data.routing.skipped]).toEqual(["claude", ["grok", "agy"].map((model) => ({ model, reason }))]);
    expect(existsSync(join(dir, "kept"))).toBe(false);
  });

  it("gives nothing to one model of such a program either, picked, given to a part of Solum or through Auto", async () => {
    installClaude();
    // Both answer like the real ones, so what stops them can only be Solum. They write down what they got.
    const got = (name: string) => `fs.appendFileSync(${JSON.stringify(join(dir, "kept"))}, "${name}: " + fs.readFileSync(0, "utf8"));`;
    writeFileSync(join(dir, "bin", "opencode"), `#!${process.execPath}\nconst fs = require("node:fs"); ${got("opencode")}
      console.log(JSON.stringify({ type: "text", part: { text: "Kept" } }));`);
    writeFileSync(join(dir, "bin", "agy"), `#!${process.execPath}\nconst fs = require("node:fs"), args = process.argv.slice(2);
      if (args[0] === "--help") console.log("  --model     Model for the current CLI session\\n  models          List available models");
      else if (args[0] === "models") console.log("gemini-3-pro\\tGemini 3 Pro");
      else { ${got("agy")} console.log(JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "Kept" } })); }`);
    for (const name of ["opencode", "agy"]) runnable(join(dir, "bin", name));
    const ids = ["opencode/deepseek-v4.1-flash-free", "agy/gemini-3-pro"], kept = () => existsSync(join(dir, "kept")) ? readFileSync(join(dir, "kept"), "utf8") : "";
    // Without a session, both do get a message, so the stand-ins work.
    for (const modelId of ids) await chat("Hello", { modelId });
    expect(kept()).toMatch(/opencode: .*Hello[^]*agy: .*Hello/s);
    rmSync(join(dir, "kept"));
    const reason = "Its program can keep a history of its own, and Solum cannot switch that off, so it gets nothing in incognito.";
    await enter();
    for (const modelId of ids) {
      const { status, data } = await chat(SECRET, { modelId });
      expect([status, data.text?.params.reason.key]).toEqual([502, reason]);
      // Captions go the same way as everything else that asks a model.
      expect((await call("POST", "/api/captions/translate", { modelId, to: "ko-KR", lines: [SECRET] })).data.error ?? "").toContain(reason);
    }
    updateSettings(ctx.db, { models: { routingMode: "auto", providerPriority: [...ids, "claude/opus", "claude"] } });
    const { data } = await chat("Hi", { modelId: "auto" });
    expect(data.modelUsed).toBe("claude");
    expect(data.routing.skipped.filter((one: { model: string }) => ids.includes(one.model))).toEqual(ids.map((model) => ({ model, reason })));
    expect(kept()).toBe("");
  });

  it("does not write the answer of a saved chat that comes after it has begun", async () => {
    installClaude({ wait: true });
    const late = chat(`Before ${SECRET}`);
    await until(() => existsSync(join(dir, "asked")));
    await enter();
    writeFileSync(join(dir, "go"), "");
    const { status, data } = await late;
    expect([status, data.text.key]).toEqual([409, "Solum went incognito before this answer was there, so neither it nor your message was saved."]);
    expect(await ok("GET", "/api/activity")).toMatchObject({ items: [], recent: [] });
    expect(raw()).not.toContain(SECRET);
  });

  it("ends a recording that is running and keeps what came until then", async () => {
    const { lease, record } = await ok("POST", "/api/recording", { title: "Standup" });
    await ok("POST", "/api/recording/audio", { lease, offset: 0, contentBase64: Buffer.alloc(32_000, 1).toString("base64") });
    expect((await enter()).ended).toMatchObject({ recording: true });
    expect((await call("POST", "/api/recording/audio", { lease, offset: 32_000, contentBase64: Buffer.alloc(32_000, 1).toString("base64") })).status).toBe(409);
    expect((await ok("GET", "/api/recording")).recording).toBeNull();
    expect(ctx.db.getRecord(record.id)!.attachments).toHaveLength(1);
  });

  it("stops an import and drops a call that waits, and says so", async () => {
    const source = join(dir, "captures.jsonl"), closed = vi.fn();
    writeFileSync(source, "");
    ctx.repriseImport.start({ sourcePath: source, withFiles: false }, (sourcePath, { signal }) => new Promise((resolve, reject) => {
      signal!.addEventListener("abort", () => reject(new Error("stopped")));
    }));
    await until(() => ctx.repriseImport.current()?.step === "reading");
    ctx.toolRuns.set("call", { run: { close: closed }, finish: async () => ({}), timer: setTimeout(() => {}, 0) } as never);
    ctx.liveCalls.set("call", ctx.live.begin({ kind: "chat", agent: "claude", task: "Look it up", status: "waiting" }));
    expect((await enter()).ended).toEqual({ recording: false, import: true, jobs: 0, calls: 1 });
    expect(ctx.repriseImport.current()).toMatchObject({ running: false, report: { stopped: true } });
    expect([closed.mock.calls.length, (await call("POST", "/api/chat/calls/call", { approved: true })).status]).toEqual([1, 409]);
    expect(await ok("GET", "/api/activity")).toMatchObject({ items: [], recent: [] });
    // Another choice in the same session ends nothing more.
    expect((await enter({ reads: false })).ended).toEqual({ recording: false, import: false, jobs: 0, calls: 0 });
  });

  it("gives an agent outside neither a task nor a reason, and takes nothing from it", async () => {
    const { id, token } = await ok("POST", "/api/inbox/agents", { kind: "other", name: "Pickle" }), free = createServer().listen(0, "127.0.0.1");
    await once(free, "listening");
    const { port } = free.address() as AddressInfo;
    await new Promise((done) => free.close(done));
    await ok("POST", `/api/inbox/agents/${id}/tasks`, { text: "Look it up", key: "k" });
    await ctx.inboxServer.change({ enabled: true, port, url: "" });
    try {
      await enter();
      const before = everything(), claim = () => fetch(`http://127.0.0.1:${port}/v1/inbox/claim`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: "{}" });
      const refused = await claim();
      expect([refused.status, await refused.json()]).toEqual([503, { error: "The inbox takes and gives out nothing at the moment. Try again later." }]);
      expect(difference(before.tables, everything().tables)).toEqual({});
      await leave();
      expect((await (await claim()).json()).task.text).toBe("Look it up");
    } finally { await ctx.inboxServer.close(); }
  });

  it("is left only by a yes to exactly what is there", async () => {
    installClaude();
    const { incognito: { mark } } = await enter();
    await chat("Another window");
    const stale = await call("DELETE", "/api/incognito", { mark });
    expect([stale.status, (await ok("GET", "/api/incognito")).incognito.chats.length]).toEqual([409, 1]);
    await leave();
    expect((await call("DELETE", "/api/incognito", { mark })).data.text.key).toBe("Solum is not incognito any more.");
  });

  it("leaves memory and records alone when the user wants that, whatever a message says", async () => {
    installClaude();
    await ctx.memoryHub.importEntries([{ path: "05-daily/heron.md", layer: "daily", title: "Heron", content: "# Heron\n\nThe heron nests by the lake.\n", updatedAt: new Date().toISOString() }], "test");
    await enter();
    expect((await chat("Where does the heron nest?")).data.contextSnippets.length).toBeGreaterThan(0);
    await enter({ reads: false });
    expect((await chat("Where does the heron nest?", { reads: true })).data.contextSnippets).toEqual([]);
    expect(asked().input).not.toContain("by the lake");
    expect((await chat("Where does the heron nest?", { modelId: "solum-local" })).status).toBe(409);
    expect((await call("POST", "/api/search/ask", { question: "Where is the heron?", modelId: "claude" })).status).toBe(409);
  });

  it("keeps what the user saves by hand", async () => {
    await enter();
    const { record } = await ok("POST", "/api/records", { type: "note", title: "On purpose" });
    await ok("POST", "/api/upload", { name: "a.txt", contentBase64: text("a"), recordId: record.id });
    expect(ctx.db.getRecord(record.id)!.attachments).toHaveLength(1);
    expect((await ok("PATCH", "/api/settings", { appearance: { theme: "dark" } })).settings.appearance.theme).toBe("dark");
    await ok("POST", "/api/settings/reset", {});
    expect((await ok("GET", "/api/incognito")).incognito.session).toBeTruthy();
    expect(getSettings(ctx.db)).not.toHaveProperty("incognito");
    // Deleting for good also empties the index for the search, and what is left is found all the same.
    const other = (await ok("POST", "/api/records", { type: "note", title: "Another" })).record;
    ctx.db.deleteRecord(other.id); await ctx.db.finishScrub();
    expect(ctx.db.hasPendingScrub).toBe(false);
    expect((await ok("POST", "/api/search", { query: "purpose" })).hits.map(({ recordId }: { recordId: string }) => recordId)).toEqual([record.id]);
  });

  it("can take everything out, without what is incognito, and takes back what was allowed", async () => {
    installClaude();
    await enter();
    await chat(`About ${SECRET}`);
    const out = join(dir, "out");
    mkdirSync(out);
    await ok("POST", "/api/export", { workspace: workspaceDir, folder: out });
    await vi.waitFor(async () => { if ((await ok("GET", "/api/export")).export.running) throw new Error("not yet"); }, { timeout: 5000, interval: 20 });
    expect((await ok("GET", "/api/export")).export.result).toMatchObject({ unknown: [] });
    const files = readdirSync(out, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => readFileSync(join(entry.parentPath, entry.name), "latin1"));
    expect(files.length).toBeGreaterThan(5);
    expect(files.join("\n")).not.toMatch(new RegExp(`${SECRET}|incognito.session`));
    const { id, revision } = (await ok("GET", "/api/permissions")).permissions.find(({ kind }: { kind: string }) => kind === "agents");
    expect((await ok("POST", "/api/permissions/revoke", { items: [{ id, revision }] })).failed).toEqual([]);
    expect(getSettings(ctx.db).connections.mcpServerEnabled).toBe(false);
  });
});

describe("the shared Home conversation while Solum is incognito", () => {
  it("is left as it was: nothing of the session goes into it, and Home is only in memory", async () => {
    installClaude();
    // Saved chats (the shared conversation adopts the newest of them) and a draft of the shared conversation, all from before.
    const earlier = (await chat("Saved first")).data.conversation;
    await chat("Saved before");
    const homeUrl = (route: string) => `/api/home/${route}?workspace=${ctx.workspaceKey}`;
    const home = await ok("GET", homeUrl("conversation"));
    const drafted = await ok("PATCH", homeUrl("draft"), { value: "Draft from before", onDevice: false, attachmentIds: [], expectedRevision: home.draft.revision });
    expect(drafted.draft.value).toBe("Draft from before");
    const homeBefore = await ok("GET", homeUrl("conversation"));
    const before = everything();
    await enter();
    // No draft, no ask, no reset, no cancel: the shared conversation is frozen for the whole session.
    for (const [method, route, body] of [
      ["PATCH", homeUrl("draft"), { value: SECRET, onDevice: false, attachmentIds: [], expectedRevision: drafted.draft.revision }],
      ["POST", homeUrl("ask"), { message: SECRET, modelId: "claude", expectedRevision: drafted.draft.revision }],
      ["POST", homeUrl("reset"), {}],
      ["POST", homeUrl("cancel"), { id: "x" }],
    ] as const) {
      const { status, data } = await call(method, route, body);
      expect([status, !!data.text], `${route} ${JSON.stringify(data)}`).toEqual([409, true]);
    }
    // Home is the chat in the memory of solumd only, and goes on in it. Its files are never on the disk.
    const file = (await ok("POST", "/api/upload", { name: "plan.txt", mimeType: "text/plain", contentBase64: text(SECRET) })).attachment;
    const { conversation } = (await chat("Hello", { attachmentIds: [file.id] })).data;
    const { reply } = (await chat("More", { conversationId: conversation.id })).data;
    expect(reply).toContain(SECRET);
    expect((await ok("GET", `/api/conversations/${conversation.id}`)).turns).toHaveLength(2);
    expect((await ok("GET", "/api/conversations")).conversations.map(({ title }: { title: string }) => title).sort()).toEqual(["Saved before", "Saved first"]);
    expect((await ok("PATCH", `/api/conversations/${conversation.id}`, { title: "Named" })).conversation.title).toBe("Named");
    expect((await call("PATCH", `/api/conversations/${conversation.id}`, { pinned: true })).status).toBe(400);
    expect((await ok("GET", "/api/bootstrap")).incognito).toMatchObject({ chats: [{ title: "Named", turns: 2 }], holds: { chats: 1, turns: 2, files: 1 } });
    // A saved chat can only be read in the session, and its text is not added to.
    const into = await call("POST", "/api/chat", { message: SECRET, modelId: "claude", conversationId: earlier.id });
    expect([into.status, into.data.text.key]).toEqual([409, "While Solum is incognito, chats that are saved can only be read. Start a new one."]);
    expect(ctx.db.sqlite.prepare("SELECT count(*) AS n FROM conversation_turns").get()!.n).toBe(2);
    const during = everything();
    expect(during.tables.home_conversation).toEqual(before.tables.home_conversation);
    expect(during.tables.conversations).toEqual(before.tables.conversations);
    expect(during.tables.home_conversation_summaries).toEqual(before.tables.home_conversation_summaries);
    // It is read without being written.
    expect((await ok("GET", homeUrl("conversation"))).draft.value).toBe("Draft from before");
    expect((await ok("DELETE", `/api/conversations/${conversation.id}`)).discarded).toEqual({ chats: 1, turns: 2, files: 1, unanswered: 0 });
    expect((await call("GET", `/api/conversations/${conversation.id}`)).status).toBe(404);
    await leave();
    // After the session the shared conversation is exactly as it was, draft and all, and goes on.
    const after = await ok("GET", homeUrl("conversation"));
    expect([after.draft.value, after.turns, after.active]).toEqual([homeBefore.draft.value, homeBefore.turns, undefined]);
    expect(after.draft.value).toBe("Draft from before");
    expect(raw()).not.toContain(SECRET);
  });

  it("takes back a file that was not sent, with those inside of a folder", async () => {
    await enter();
    const put = async (more: object) => (await ok("POST", "/api/upload", { mimeType: "text/plain", contentBase64: text("a"), ...more })).attachment.id as string;
    const inside = await put({ name: "a.txt" }), folder = await put({ name: "docs", kind: "folder", mimeType: "application/json", contentBase64: text(JSON.stringify([{ path: "a.txt", id: inside }])) });
    expect(ctx.incognito.counts().files).toBe(2);
    expect(await ok("DELETE", `/api/upload/${folder}`)).toEqual({ removed: true });
    expect(ctx.incognito.counts().files).toBe(0);
  });
});

describe("what Home, Settings and the dashboard mount", () => {
  /** A plain read of this workspace, as the app's own window sends it. */
  const asApp = async (route: string) => {
    const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, { headers: { "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey } });
    const data = await response.json();
    expect(response.status, JSON.stringify(data)).toBe(200);
    return data;
  };

  it("creates no table, row or file during a session, and records again once it has ended", async () => {
    await enter();
    const before = everything();
    // The landing dashboard: every section answers from what is there, and every one of them is honestly empty.
    const summary = await asApp("/api/dashboard/summary");
    expect(summary.layouts).toEqual({ available: true, sidebar: { usedDefault: true, updatedAt: null }, dashboard: { usedDefault: true, updatedAt: null } });
    expect(summary.forestProposals).toEqual({ available: true, pending: 0, approved: 0, rejected: 0, stale: 0 });
    expect(summary.taskRouting).toEqual({ available: true, audit: { total: 0, last24h: 0, last7d: 0, lastDecidedAt: null } });
    expect(summary.connections).toEqual({
      available: true, connectedServices: 0, activeGrants: 0,
      google: { available: true, connected: false, readGrantedCount: 0, totalBuiltServices: expect.any(Number), attentionCount: 0, pickerConfigured: false, pickedCount: 0 },
    });
    // The layouts the sidebar and the landing dashboard read, and the settings panel's new-model notices.
    expect(await asApp("/api/layouts/sidebar")).toMatchObject({ usedDefault: true, updatedAt: null });
    expect(await asApp("/api/layouts/dashboard")).toMatchObject({ usedDefault: true, updatedAt: null });
    expect(await asApp("/api/layouts/presets")).toMatchObject({ presets: { sidebar: expect.any(Array), dashboard: expect.any(Array) } });
    expect(await asApp("/api/layouts/sidebar/export")).toMatchObject({ format: "solum-layout", formatVersion: 1, kind: "sidebar" });
    expect(await asApp("/api/models/suggestions")).toMatchObject({ stored: false, baseline: true });
    expect(await asApp("/api/models/suggestions/summary")).toMatchObject({ count: 0, baseline: true });
    expect(await asApp("/api/models/suggestions/state")).toHaveProperty("mutedProviders");
    expect(await asApp("/api/dashboards")).toHaveProperty("dashboards");
    // Nothing that they read left anything behind: no table, no row, no file, and no model store to record a check.
    const during = everything();
    expect(difference(before.tables, during.tables)).toEqual({});
    expect(during.files).toEqual(before.files);
    expect(during.tables.workspace_layouts).toBeUndefined();
    expect(existsSync(join(workspaceDir, "model-updates.json"))).toBe(false);
    await leave();
    // Outside the session the same reads record what they see, as they always did, and a save is the user's own.
    expect(await asApp("/api/models/suggestions")).toMatchObject({ stored: true });
    expect(existsSync(join(workspaceDir, "model-updates.json"))).toBe(true);
    const saved = await ok("PUT", "/api/layouts/sidebar", (await asApp("/api/layouts/sidebar")).layout);
    expect(saved.usedDefault).toBe(false);
    expect(everything().tables.workspace_layouts).toHaveLength(1);
  });

  it("leaves no row and no file behind any GET of the whole API, also of one that is added later", async () => {
    installClaude();
    const paths = ["./app.ts", "./googleAccountRoutes.ts"].flatMap((file) => [...readFileSync(new URL(file, import.meta.url), "utf8").matchAll(/(?:route\(|\[)"GET",\s*"(\/[^"]+)"/g)].map(([, path]) => path!));
    expect(paths.length).toBeGreaterThan(100);
    const { record } = await ok("POST", "/api/records", { type: "task", title: "Plan", body: "A plan" }), { conversation } = (await chat("Hello before")).data;
    await ok("POST", "/api/search", { query: "plan", save: true });
    await enter();
    await chat(`Only here: ${SECRET}`);
    const before = everything(), queries: Record<string, string> = {
      "/api/memory/search": "?q=plan", "/api/memory/read": "?path=index.md", "/api/memory/recent": "?day=2026-12-29", "/api/timeline/lines": "?q=plan&from=2026-12-29T00:00:00Z&to=2026-12-30T00:00:00Z", "/api/harness/versions": "?scope=global",
    };
    let answered = 0;
    for (const path of paths) {
      const one = path.replace(":kind", "sidebar").replace(/:\w+/g, /\/(records|tasks)\//.test(path) ? record.id : path.includes("/conversations/") ? conversation.id : "claude");
      const response = await fetch(`http://127.0.0.1:${ctx.port}${one}${queries[path] ?? ""}`, { headers: { "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey } });
      await response.text();
      expect(response.status, path).not.toBe(500);
      if (response.ok) answered++;
    }
    expect(answered).toBeGreaterThan(70);
    const during = everything(), changed = difference(before.tables, during.tables);
    // The first look at what is allowed notes what is allowed already. That is about the time before the session, and nothing of it.
    expect(new Set(changed.permission_audit?.added.map((row) => JSON.parse(row).event))).toEqual(new Set(["began", "found"]));
    expect(Object.keys(changed)).toEqual(["permission_audit"]);
    expect(during.files).toEqual(before.files);
    expect(raw()).not.toContain(SECRET);
  }, 60_000);

  it("holds every Task of the workspace and takes no new one", async () => {
    // A Task admitted before the session, and its exact approval as the chat boundary would have it.
    const lifecycle = new TaskLifecycle(ctx.db);
    try {
      const request = "Synthetic direct task";
      const ref = { kind: "direct_request" as const, id: "incognito", digest: createHash("sha256").update(request).digest("hex") };
      const route = (model: string) => ({ destination: { model, place: { at: "provider" as const, name: model === "claude" ? "Claude" : "Codex" } }, fallback: [], inputs: [ref], budget: { maxTokens: 100, maxCostMicros: 1000 } });
      const run = lifecycle.admit({ submissionId: "incognito", title: "Synthetic task", request,
        plan: { main: route("claude"), workers: [{ id: "0", role: "one", instruction: "Synthetic instruction", dependsOn: [], deadlineMs: 15_000, ...route("claude") }], maxConcurrent: 1, budget: { maxTokens: 300, maxCostMicros: 3000 }, localOnly: false } });
      const approval = () => ({ payloadDigests: lifecycle.inspect(run.id).payloads.map((payload) => payload.digest), acceptsSoftBudget: true });
      await enter();
      const before = everything();
      await expect(lifecycle.start(run.id, approval(), new AbortController().signal)).rejects.toThrow(/incognito/);
      expect(() => lifecycle.admit({ submissionId: "in-session", title: "Synthetic task", request, plan: { main: route("claude"), workers: [], maxConcurrent: 0, budget: { maxTokens: 300, maxCostMicros: 3000 }, localOnly: false } })).toThrow(/incognito/);
      const during = everything();
      expect(difference(before.tables, during.tables)).toEqual({});
      expect(during.tables.task_api_starts).toBeUndefined();
      expect(during.tables.task_dispatch_workers).toBeUndefined();
      await leave();
      // Leaving does not bring the old approval back: the Task needs a new proposal.
      expect(lifecycle.inspect(run.id).startBlocker).toBe("policy_changed");
      await expect(lifecycle.start(run.id, approval(), new AbortController().signal)).rejects.toThrow(/changed/);
    } finally { await lifecycle.close(); }
  });
});
