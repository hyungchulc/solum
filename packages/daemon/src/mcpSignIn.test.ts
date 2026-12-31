import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

let dir: string, ctx: SolumContext, server: http.Server, remote: http.Server, origin: string, calls: string[], valid: Set<string>, lasts: number;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-sign-in-"));
  vi.stubEnv("PATH", dir);
  calls = []; valid = new Set(); lasts = 3600;
  remote = http.createServer((req, res) => void answer(req, res));
  await new Promise<void>((resolve) => remote.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(remote.address() as AddressInfo).port}`;
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => {
  for (const { run, timer } of ctx.toolRuns.values()) { clearTimeout(timer); run.close(); }
  await ctx.mcpServers.close();
  for (const each of [server, remote]) { each.closeAllConnections(); await new Promise((resolve) => each.close(resolve)); }
  ctx.db.close(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

/** An MCP server and the service where one signs in for it, in one place. */
let challenge = "", count = 0;
async function answer(req: http.IncomingMessage, res: http.ServerResponse) {
  let raw = "";
  for await (const chunk of req) raw += String(chunk);
  const url = new URL(req.url!, origin), form = new URLSearchParams(raw);
  const say = (status: number, body: unknown, headers = {}) => res.writeHead(status, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(body));
  if (url.pathname === "/.well-known/oauth-protected-resource/mcp") return say(200, { resource: `${origin}/mcp`, authorization_servers: [origin] });
  if (url.pathname === "/.well-known/oauth-authorization-server") return say(200, { issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, registration_endpoint: `${origin}/register`, code_challenge_methods_supported: ["S256"] });
  if (url.pathname === "/register") return say(201, { client_id: "solum-here", client_secret: "registered-secret", client_secret_expires_at: 0 });
  if (url.pathname === "/authorize") {
    challenge = url.searchParams.get("code_challenge")!;
    return res.writeHead(302, { Location: `${url.searchParams.get("redirect_uri")}?${new URLSearchParams({ code: "one-code", state: url.searchParams.get("state")!, iss: origin })}` }).end();
  }
  if (url.pathname === "/token") {
    calls.push(form.get("grant_type")!);
    if (form.get("grant_type") === "authorization_code" && createHash("sha256").update(form.get("code_verifier")!).digest("base64url") !== challenge) return say(400, { error: "invalid_grant" });
    const access = `made-up-access-${++count}`;
    valid.add(access);
    return say(200, { access_token: access, refresh_token: `made-up-refresh-${count}`, token_type: "Bearer", expires_in: lasts });
  }
  const token = req.headers.authorization?.slice(7) ?? "";
  if (req.method === "DELETE") return res.writeHead(200).end();
  if (!valid.has(token)) return res.writeHead(401, { "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"` }).end();
  const { id, method, params } = JSON.parse(raw);
  if (id === undefined) return res.writeHead(202).end();
  if (method === "server/discover") return say(200, { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
  if (method === "tools/call") calls.push(`${params.name} ${JSON.stringify(params.arguments)}`);
  say(200, { jsonrpc: "2.0", id, result: method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: token, version: "1" } }
    : method === "tools/list" ? { tools: [{ name: "send", inputSchema: { type: "object" } }] } : { content: [{ type: "text", text: `Sent. ${token}` }] } });
}

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = { "X-Solum-Request": "1" }) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
const now = async () => (await call("GET", "/api/mcp/servers")).data.servers[0];
async function signedIn() {
  const { id } = (await call("POST", "/api/mcp/servers", { name: "Mail", url: `${origin}/mcp` })).data.server, { data } = await call("POST", `/api/mcp/servers/${id}/sign-in`, {});
  await fetch(data.signIn.address);
  await vi.waitFor(async () => expect((await now()).signingIn).toBeUndefined());
  return id as string;
}

it("signs in for a tool of the chat, and no token gets to the app, the log, a backup or a model", async () => {
  writeFileSync(join(dir, "claude"), `#!${process.execPath}
    const fs = require("node:fs"), input = fs.readFileSync(0, "utf8"), plans = input.includes("The tools, as JSON"), used = input.includes("The calls until now");
    fs.appendFileSync(${JSON.stringify(join(dir, "seen"))}, input);
    console.log(JSON.stringify({ type: "result", is_error: false, result: plans ? used ? '{"done":true}' : '{"call":{"tool":"s1.send","input":{"to":"Kim"}}}' : "All done: " + input.includes("Sent.") }));`);
  runnable(join(dir, "claude"));
  const id = await signedIn(), seen: unknown[] = [];
  const keep = async (...what: Parameters<typeof call>) => { const answer = await call(...what); seen.push(answer.data); return answer; };
  const shown = (await keep("GET", "/api/mcp/servers")).data.servers[0];
  expect(shown).toMatchObject({ account: { state: "in", issuer: origin }, check: { ok: true, server: { name: "[secret]" } }, tools: [{ name: "send", mode: "off" }] });
  await keep("PATCH", `/api/mcp/servers/${id}`, { tool: "send", digest: shown.tools[0].digest, mode: "ask" });
  const { grants } = (await call("GET", "/api/mcp/servers")).data;
  const headers={"X-Solum-Request":"1","X-Solum-Workspace":ctx.workspaceKey};
  const ask = async (chat: string) => {
    const current=await keep("GET","/api/home/conversation",undefined,headers);
    expect(current.status).toBe(200);
    const draft=await keep("PATCH","/api/home/draft",{value:"Tell Kim",onDevice:false,attachmentIds:[],modelId:"claude",expectedRevision:current.data.draft.revision},headers);
    expect(draft.status).toBe(200);
    return keep("POST","/api/home/ask",{message:"Tell Kim",onDevice:false,attachmentIds:[],modelId:"claude",tools:"claude",toolsGrant:chat,expectedRevision:draft.data.draft.revision},headers);
  };
  const { waiting } = (await ask(grants.chat)).data;
  expect((await keep("POST", `/api/home/calls/${waiting.id}`, { approved: true },headers)).data).toMatchObject({ reply: "All done: true", tools: [{ outcome: "answered", text: "Sent. [secret]" }] });
  expect(calls).toEqual(["authorization_code", 'send {"to":"Kim"}']);

  // A yes that waits, and the one to the tools, end with the sign-in.
  const late = (await ask(grants.chat)).data.waiting, out = await keep("DELETE", `/api/mcp/servers/${id}/account`);
  expect(out).toMatchObject({ status: 200, data: { revoked: false, server: { account: { state: "out" }, tools: [{ mode: "ask" }] } } });
  expect((await keep("POST", `/api/home/calls/${late.id}`, { approved: true },headers)).data.tools).toMatchObject([{ outcome: "unused" }]);
  expect((await ask(grants.chat)).status).toBe(409);
  const again = (await call("GET", "/api/mcp/servers")).data.grants.chat;
  const priorModelInput=readFileSync(join(dir,"seen"),"utf8");
  const unavailable=await ask(again);
  // The new Home policy excludes a signed-out service before even showing its tool
  // to the model, rather than waiting for an unnecessary approval to fail.
  expect(unavailable).toMatchObject({status:502,data:{error:expect.stringContaining("You are signed out of this server")}});
  expect(unavailable.data.waiting).toBeUndefined();
  expect(ctx.toolRuns.size).toBe(0);
  expect(readFileSync(join(dir,"seen"),"utf8")).toBe(priorModelInput);
  expect(calls).toHaveLength(2);

  for (const route of ["/api/bootstrap", "/api/security", "/api/settings", "/api/conversations", "/api/doctor", "/api/mcp/servers"]) await keep("GET", route);
  const folder = join(ctx.workspaceDir, "credentials-mcp");
  expect(readdirSync(folder)).toEqual([]);
  ctx.db.sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const all = JSON.stringify([seen, ctx.db.listAudit({})]) + readFileSync(join(dir, "seen"), "utf8") + readFileSync(ctx.db.dbPath, "latin1");
  expect(all).not.toMatch(/made-up-(access|refresh)|registered-secret|one-code/);
  expect(ctx.db.listAudit({}).map(({ target }) => target)).toEqual(expect.arrayContaining(["sign in at the MCP server Mail", "sign out of the MCP server Mail"]));
});

it("reaches out only for the app, and says what is wrong", async () => {
  const { server: added } = (await call("POST", "/api/mcp/servers", { name: "Mail", url: `${origin}/mcp` })).data, route = `/api/mcp/servers/${added.id}`;
  expect(added).toMatchObject({ account: { state: "needed" }, check: { errorText: { key: "This server wants you to sign in." } } });
  for (const [method, path] of [["POST", "/sign-in"], ["DELETE", "/account"], ["DELETE", ""]]) expect((await call(method!, route + path, method === "POST" ? {} : undefined, {})).status).toBe(403);
  for (const [method, path] of [["POST", "/sign-in"], ["DELETE", "/sign-in"], ["DELETE", "/account"]]) expect((await call(method!, `/api/mcp/servers/missing${path}`, method === "POST" ? {} : undefined)).status).toBe(404);
  expect((await call("POST", `${route}/sign-in`, { clientSecret: "made-up" })).status).toBe(400);
  expect((await call("POST", `${route}/sign-in`, { clientId: 5 })).status).toBe(400);
  const { signIn, server: waits } = (await call("POST", `${route}/sign-in`, {})).data, back = new URL(signIn.address).searchParams.get("redirect_uri")!;
  expect([waits.signingIn, signIn.host]).toEqual([{ host: signIn.host, until: signIn.until }, new URL(origin).host]);
  expect((await call("DELETE", `${route}/sign-in`)).data.server.signingIn).toBeUndefined();
  await expect(fetch(back)).rejects.toThrow();
  await call("PATCH", route, { enabled: false });
  expect((await call("POST", `${route}/sign-in`, {}))).toMatchObject({ status: 400, data: { text: { key: "Switch this server on before you sign in." } } });
  await call("PATCH", route, { enabled: true });
  remote.closeAllConnections(); await new Promise((resolve) => remote.close(resolve));
  expect((await call("POST", `${route}/sign-in`, {})).status).toBe(502);
});

it("goes on after a restart, with a new token for one that has ended", async () => {
  lasts = 0.01;
  const id = await signedIn(), workspaceDir = ctx.workspaceDir;
  await ctx.mcpServers.close(); ctx.db.close();
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  calls.length = 0; lasts = 3600;
  const session = await ctx.mcpServers.open(id);
  expect([(await session.call("send", {})).text, calls]).toEqual(["Sent. [secret]", ["refresh_token", "send {}"]]);
  session.close();
  expect(readdirSync(join(workspaceDir, "credentials-mcp"))).toHaveLength(1);
  expect(existsSync(join(workspaceDir, "credentials"))).toBe(false);
});

it("ends a sign-in under way when Extensions takes its server out", async () => {
  const apply = async (request: unknown, values = {}) => (await call("POST", "/api/extensions/apply", { request, values, digest: (await call("POST", "/api/extensions/preview", { request })).data.preview.digest })).data;
  const { state } = await apply({ action: "install", targets: ["solum"], server: { name: "mail", url: `${origin}/mcp` } }), { id } = await now();
  const { signIn } = (await call("POST", `/api/mcp/servers/${id}/sign-in`, {})).data;
  await apply({ action: "remove", id: state.items[0].id });
  expect(await now()).toBeUndefined();
  // The browser comes back after all, and nobody waits for it.
  await fetch(signIn.address).catch(() => {});
  expect(calls).toEqual([]);
});
