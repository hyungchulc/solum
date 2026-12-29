import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let dir: string, home: string, ctx: SolumContext, server: http.Server, registry: http.Server, asked: string[];
const config = () => readFileSync(join(home, ".codex", "config.toml"), "utf8");
const listening = (one: http.Server) => new Promise<void>((resolve) => one.listen(0, "127.0.0.1", resolve));
const ended = (one: http.Server) => { one.closeAllConnections(); return new Promise((resolve) => one.close(resolve)); };
async function open(finishRestore = false) {
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0, finishRestore, cliPlace: { home, env: { PATH: join(dir, "bin") } } });
  server = createSolumServer(ctx);
  await listening(server);
}
async function close() { await ended(server); ctx.db.close(); }
beforeEach(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "solum-extension-routes-"))); home = join(dir, "home"); asked = [];
  mkdirSync(join(home, ".codex"), { recursive: true }); writeFileSync(join(home, ".codex", "config.toml"), "model = 1\n");
  registry = http.createServer((req, res) => { asked.push(req.url!); res.end(JSON.stringify({ servers: [{ server: { name: "a.b/docs", remotes: [{ type: "streamable-http", url: "https://docs.example/mcp" }] } }, { server: { name: "a.b/none" } }] })); });
  await listening(registry);
  vi.stubEnv("SOLUM_MCP_REGISTRY", `http://127.0.0.1:${(registry.address() as AddressInfo).port}`);
  await open();
});
afterEach(async () => { await close(); await ended(registry); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = { "X-Solum-Request": "1" }) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
const server1 = { name: "docs", url: "https://docs.example/mcp", secrets: [{ name: "Authorization", variable: "DOCS_AUTH", prefix: "Bearer " }] };
const request = { action: "install", server: server1, targets: ["codex"] };

it("installs only what was shown, writes it into the log without a secret, and takes it out again", async () => {
  const { preview } = (await call("POST", "/api/extensions/preview", { request })).data;
  expect(preview.changes).toMatchObject([{ target: "codex", change: "add", added: ["[mcp_servers.docs]", 'url = "https://docs.example/mcp"', 'bearer_token_env_var = "DOCS_AUTH"'] }]);
  expect(await call("POST", "/api/extensions/apply", { request, digest: "0" })).toMatchObject({ status: 409, data: { text: { key: expect.stringContaining("Stale preview") } } });
  expect(config()).toBe("model = 1\n");
  const { status, data } = await call("POST", "/api/extensions/apply", { request, digest: preview.digest, values: { Authorization: "tell-nobody-1" } });
  expect([status, data.results, data.state.items[0].places.find(({ target }: { target: string }) => target === "codex").state]).toEqual([200, [expect.objectContaining({ target: "codex", ok: true })], "ok"]);
  const audit = JSON.stringify((await call("GET", "/api/security")).data.audit);
  expect(audit).toContain("write the MCP server docs (https://docs.example/mcp) into Codex");
  expect(audit + JSON.stringify(data) + config()).not.toContain("tell-nobody-1");
  const { id } = data.state.items[0], leaving = { action: "remove", id };
  await call("POST", "/api/extensions/apply", { request: leaving, digest: (await call("POST", "/api/extensions/preview", { request: leaving })).data.preview.digest });
  expect([config(), (await call("GET", "/api/extensions")).data.state.items]).toEqual(["model = 1\n", []]);
});

it("lets only the app do it, and takes nothing it does not know", async () => {
  for (const [method, route] of [["GET", "/search?q=docs"], ["POST", "/resolve"], ["POST", "/preview"], ["POST", "/apply"], ["POST", "/take"]] as const) expect((await call(method, `/api/extensions${route}`, method === "GET" ? undefined : { request }, {})).status, route).toBe(403);
  expect((await call("GET", "/api/extensions", undefined, { Origin: "https://evil.example" })).status).toBe(403);
  const bad = [{}, { action: "burn" }, { ...request, targets: ["vim"] }, { ...request, targets: "codex" }, { ...request, server: { ...server1, settings: { A: 1 } } }, { ...request, server: { ...server1, secrets: [{ ...server1.secrets[0], value: "tell-nobody-1" }] } }, { ...request, server: { ...server1, name: "../x" } }, { action: "write", id: "gone", targets: ["codex"] }, { ...request, server: { ...server1, source: { type: "x" } } }];
  for (const one of bad) expect((await call("POST", "/api/extensions/preview", { request: one })).status, JSON.stringify(one)).toBe(400);
  // Another workspace, or one from before a restore.
  expect((await call("POST", "/api/extensions/preview", { request }, { "X-Solum-Request": "1", "X-Solum-Workspace": "other" })).status).toBe(409);
  // Agents have no tool for any of it.
  const { data } = await call("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }, { Accept: "application/json, text/event-stream" });
  expect(JSON.stringify(data)).not.toMatch(/extension|registry/i);
});

it("searches the registry when asked, and says why something cannot be installed by itself", async () => {
  expect((await call("GET", "/api/extensions")).status).toBe(200);
  expect(asked).toEqual([]);
  const { drafts } = (await call("GET", "/api/extensions/search?q=docs")).data;
  expect(drafts).toMatchObject([{ name: "docs", url: "https://docs.example/mcp" }, { name: "none", problem: { text: { key: expect.stringContaining("cannot make a command") } } }]);
  expect(asked).toEqual(["/v0.1/servers?search=docs&version=latest&limit=20"]);
  expect((await call("POST", "/api/extensions/resolve", { text: "https://mcp.example.org/x" })).data.draft).toMatchObject({ name: "example", url: "https://mcp.example.org/x" });
  await ended(registry); await listening(registry = http.createServer((req, res) => { res.writeHead(500).end(); }));
  expect((await call("GET", "/api/extensions/search?q=docs")).status).toBe(502);
});

it("takes a server of a CLI into the catalog, lets one go, and keeps the choices", async () => {
  writeFileSync(join(home, ".codex", "config.toml"), '[mcp_servers.mine]\nurl = "https://m.example/"\n');
  const { state } = (await call("POST", "/api/extensions/take", { cli: "codex", name: "mine" })).data;
  expect([state.items[0].name, state.items[0].places[1], state.found]).toEqual(["mine", expect.objectContaining({ target: "codex", state: "theirs" }), []]);
  expect((await call("DELETE", `/api/extensions/${state.items[0].id}/places/codex`)).status).toBe(404);
  expect((await call("PATCH", "/api/extensions", { sync: false, out: ["codex"] })).data.state.choices).toEqual({ sync: false, out: ["codex"] });
  expect((await call("PATCH", "/api/extensions", { out: ["vim"] })).status).toBe(400);
});

it("writes nothing into a CLI by itself after a restore", async () => {
  const digest = (await call("POST", "/api/extensions/preview", { request })).data.preview.digest;
  await call("POST", "/api/extensions/apply", { request, digest });
  await call("PATCH", "/api/settings", { advanced: { backupDir: dir } });
  const { backup } = (await call("POST", "/api/backups")).data, { workspace, folder } = (await call("GET", "/api/backups")).data;
  expect(JSON.stringify(backup)).not.toContain("config-copies");
  const digestOf = (await call("GET", "/api/backups")).data.backups[0];
  expect((await call("POST", "/api/backups/restore", { name: digestOf.name, digest: digestOf.digest, workspace, folder, confirm: true })).status).toBe(200);
  writeFileSync(join(home, ".codex", "config.toml"), "model = 2\n");
  await close(); await open(true);
  const { state } = (await call("GET", "/api/extensions")).data;
  expect(state.items[0].places.find(({ target }: { target: string }) => target === "codex").state).toBe("gone");
  expect([config(), existsSync(join(home, ".cursor"))]).toEqual(["model = 2\n", false]);
});
