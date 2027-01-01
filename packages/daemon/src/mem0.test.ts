import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLUGIN_DIRS_KEY, type PermissionList } from "@solum/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let dir: string, ctx: SolumContext, app: Server, server: Server, address: string;
const key = "synthetic-key";
const calls: string[] = [];
const api = {
  paths: {
    "/memories": {
      get: { parameters: ["user_id", "run_id", "top_k", "show_expired"].map(name => ({ name })) },
      post: { requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/Create" } } } } },
    },
    "/memories/{memory_id}": { put: { requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/Update" } } } } } },
  },
  components: { schemas: { Create: { properties: { infer: {}, metadata: {} } }, Update: { properties: { text: {}, metadata: {} } } } },
};
const listen = (target: Server) => new Promise<void>(done => target.listen(0, "127.0.0.1", done));
const close = (target: Server) => new Promise<void>(done => { target.closeAllConnections(); target.close(() => done()); });
async function start() {
  ctx = await createSolumContext({ workspaceDir: dir, port: 0 });
  app = createSolumServer(ctx);
  await listen(app);
}
async function stop() {
  await close(app);
  ctx.db.close();
}
beforeEach(async () => {
  vi.stubEnv("SOLUM_CREDENTIALS", "file");
  dir = await mkdtemp(join(tmpdir(), "solum-memory-server-"));
  calls.length = 0;
  server = createServer((req, res) => {
    const url = new URL(req.url!, "http://localhost");
    calls.push(req.method + " " + url.pathname);
    res.setHeader("Content-Type", "application/json");
    if (req.headers["x-api-key"] !== key) {
      res.statusCode = 401;
      res.end(JSON.stringify({ detail: "secret server response" }));
    } else if (url.pathname === "/openapi.json") res.end(JSON.stringify(api));
    else if (url.pathname === "/memories" && url.searchParams.get("user_id") === "fixture") res.end(JSON.stringify({ results: [] }));
    else { res.statusCode = 404; res.end(); }
  });
  await listen(server);
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await start();
});
afterEach(async () => {
  await stop();
  await close(server);
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  vi.unstubAllEnvs();
});

async function call(path: string, body?: unknown, method = "POST", asked = true) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/${path}`, {
    method, headers: { "Content-Type": "application/json", ...(asked && { "X-Solum-Request": "1" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  expect(text).not.toContain(key);
  expect(text).not.toContain(address);
  expect(text).not.toContain("secret server response");
  return { status: response.status, data: text ? JSON.parse(text) : undefined };
}
const connect = () => call("memory/mem0", { address, key, user: "fixture", consent: true });
const saved = () => readdir(join(dir, "credentials-memory"));

it("requires direct consent, refuses unsafe destinations and forgets a failed connection", async () => {
  const body = { address, key, user: "fixture", consent: true };
  expect((await call("memory/mem0", body, "POST", false)).status).toBe(403);
  expect((await call("memory/mem0", { ...body, consent: false })).status).toBe(403);
  for (const invalid of ["http://mem0.invalid", "https://api.mem0.ai", address + "?key=secret"]) {
    expect((await call("memory/mem0", { ...body, address: invalid })).status).toBe(400);
  }
  expect(calls).toEqual([]);
  expect((await call("memory/mem0", { ...body, key: "invalid" })).status).toBe(400);
  expect(await saved()).toEqual([]);
  expect(ctx.memoryHub.kinds).not.toContain("custom:mem0");
  await call("recovery/safe-mode", { on: true }, "PUT");
  calls.length = 0;
  expect((await connect()).status).toBe(409);
  expect(calls).toEqual([]);
});

it("activates only Mem0, restores the same connection and revokes its local secret", async () => {
  const kind = "custom:mem0";
  expect(await connect()).toMatchObject({ status: 200, data: { kind, status: { fileCount: 0 } } });
  expect(calls).toContain("GET /memories");
  expect(calls.every(call => call.startsWith("GET "))).toBe(true);
  expect(ctx.memoryHub.kinds).toEqual([kind]);
  const source = ctx.db.getSetting<{mem0:string}>(PLUGIN_DIRS_KEY)!.mem0;
  expect(source).toMatch(/^solum:memory-plugin-mem0#[a-f0-9]{32}$/);
  expect((await call("memory/plugins", { dirPath: source })).status).toBe(409);
  expect((await connect()).status).toBe(409);
  const instance = ctx.memoryHub.instance(kind);
  expect((await call("memory/switch", { kind, instance })).status).toBe(200);
  await stop();
  await start();
  expect((await call("memory/switch", { kind, instance })).status).toBe(409);
  expect(ctx.memoryHub.activeKind).toBe(kind);
  expect(await saved()).toHaveLength(1);
  const all: PermissionList = (await call("permissions", undefined, "GET")).data;
  const {id, revision} = all.permissions.find(item => item.kind === "plugin")!;
  expect((await call("permissions/revoke", {items:[{id,revision}]})).status).toBe(200);
  expect(ctx.memoryHub.kinds).not.toContain(kind);
  expect(await saved()).toEqual([]);
  expect((await call("memory/mem0", { address, key, user: "fixture", consent: true, replace: ctx.memoryHub.instance() })).status).toBe(200);
  expect((await call("memory/switch", { kind: "memory-forest", replace: ctx.memoryHub.instance() })).status).toBe(200);
  expect((await call("memory/plugins/mem0", undefined, "DELETE")).status).toBe(200);
  expect(await saved()).toEqual([]);
});

it("never contacts a dormant server from bootstrap, stale commands, or a restart", async () => {
  const kind = "custom:mem0";
  expect((await connect()).status).toBe(200);
  const held = ctx.memoryHub.active, old = ctx.memoryHub.instance();
  expect((await call("memory/switch", { kind: "llm-wiki" })).status).toBe(409);
  expect((await call("memory/switch", { kind: "llm-wiki", replace: old })).status).toBe(200);
  calls.length = 0;
  expect(() => held.status()).toThrow("connection changed");
  const refused = await call("memory/switch", { kind, replace: old });
  expect(refused.status).toBe(409);
  expect((await call("memory/switch", { kind, replace: ctx.memoryHub.instance() }, "POST", false)).status).toBe(403);
  expect((await call("settings", { memory: { activeSystem: kind } }, "PATCH")).status).toBe(409);
  await stop();
  await start();
  const { memoryStatuses } = (await call("bootstrap", undefined, "GET")).data;
  expect(memoryStatuses.filter((entry: {connected:boolean}) => entry.connected)).toEqual([expect.objectContaining({ kind: "llm-wiki" })]);
  expect(ctx.memoryHub.kinds).toEqual(["llm-wiki"]);
  expect(calls).toEqual([]);
  expect(await saved()).toHaveLength(1);
  expect((await call("memory/switch", { kind, replace: ctx.memoryHub.instance() })).status).toBe(200);
  expect(ctx.memoryHub.kinds).toEqual([kind]);
  expect(calls).toContain("GET /memories");
});

it("remembers even an explicit default choice and repairs old profiles without treating setup alone as consent", async () => {
  ctx.db.setSetting("general.onboardingCompleted", true);
  ctx.db.setSetting("general.memoryChoiceOffered", false);
  await stop();
  await start();
  const choices = async () => (await call("bootstrap", undefined, "GET")).data.memoryStatuses.filter((row: {connected:boolean}) => row.connected);
  expect(await choices()).toEqual([]);
  expect((await call("settings", { general: { memoryChoiceOffered: true } }, "PATCH")).status).toBe(200);
  expect(await choices()).toEqual([]);
  await stop();
  await start();
  expect(await choices()).toEqual([]);
  expect((await call("memory/switch", { kind: "memory-forest", instance: ctx.memoryHub.instance() })).status).toBe(200);
  expect(ctx.db.getSetting("memory.activeSystem")).toBe("memory-forest");
  expect(ctx.db.getSetting("general.memoryChoiceOffered")).toBe(true);
  expect(await choices()).toEqual([expect.objectContaining({ kind: "memory-forest" })]);
  ctx.db.setSetting("general.memoryChoiceOffered", false);
  await stop();
  await start();
  expect(ctx.db.getSetting("general.memoryChoiceOffered")).toBe(true);
  expect(await choices()).toEqual([expect.objectContaining({ kind: "memory-forest" })]);
});
