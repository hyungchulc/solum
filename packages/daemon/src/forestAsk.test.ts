import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { createBackup, prepareRestore, type Notice, type NoticeList } from "@solum/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { surroundings } from "../../../scripts/testing/stoppable.mjs";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import type { ForestGrantStatus } from "./forestGrants.js";
import { inboxForestToolsOf } from "./forestInbox.js";
import { managedHttpVerifier, MANAGED_HTTP_HEADER, MANAGED_NONCE_HEADER } from "./managedLaunch.js";

/**
 * From an agent that is refused to the yes of the user and back (#524): what the agent hears, what Solum tells the
 * user, who may answer, and what counts afterwards.
 */
let dir: string, ctx: SolumContext, server: http.Server, programs: ChildProcess[];
const workspace = () => join(dir, "workspace"), ASKED = { "X-Solum-Request": "1" };
const FERNS = "02-ltm/projects/ferns.md", DIARY = "05-daily/2026-12-30.md";

async function start(verifier?: ReturnType<typeof managedHttpVerifier>) {
  ctx = await createSolumContext({ workspaceDir: workspace(), port: 0, finishRestore: true });
  server = createSolumServer(ctx, undefined, verifier);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
}
async function stop() {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-forest-ask-")); programs = []; vi.stubEnv("PATH", dir);
  await start();
  for (const [page, text] of [[FERNS, "# Ferns\n\nWater them twice.\n"], [DIARY, "# Day\n\nNobody else reads this.\n"]] as const) {
    mkdirSync(join(ctx.memoryHub.active.rootDir, page, ".."), { recursive: true });
    writeFileSync(join(ctx.memoryHub.active.rootDir, page), text);
  }
});
afterEach(async () => {
  for (const program of programs) { const gone = new Promise((resolve) => program.once("close", resolve)); if (program.exitCode === null) { program.kill(); await gone; } }
  await stop(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = ASKED) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() as any };
}
/** One request of an agent at the MCP address. It answers with the text of a page, or with why not. */
async function read(agent: string, page: string): Promise<string> {
  const { data } = await call("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "memory_read", arguments: { path: page }, _meta: { "io.modelcontextprotocol/clientInfo": { name: agent, version: "1" } } } }, {});
  return data.error?.message ?? data.result.structuredContent.content;
}
const asks = async () => ((await call("GET", "/api/notices")).data as NoticeList).notices.filter((notice): notice is Notice & { kind: "forest_ask" } => notice.kind === "forest_ask");
const status = async () => (await call("GET", "/api/forest-grants")).data as ForestGrantStatus;
const tables = () => ctx.db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'forest_read%'").all();
const folder = { scope: { kind: "folders", folders: ["02-ltm"] }, mode: "read-only" };

/** The real program, as an agent on this computer starts it. */
async function stdio(name: string) {
  const program = spawn(process.execPath, ["--no-warnings", "--import", "tsx", "src/mcpStdio.ts"], { cwd: join(import.meta.dirname, ".."), stdio: ["pipe", "pipe", "ignore"], env: { ...surroundings, PATH: dir, HOME: dir, TMPDIR: dir, TEMP: dir, SOLUM_WORKSPACE_DIR: workspace() } });
  programs.push(program);
  const lines = createInterface({ input: program.stdout! })[Symbol.asyncIterator]();
  const say = async (message: object) => { program.stdin!.write(JSON.stringify(message) + "\n"); return JSON.parse((await lines.next()).value as string); };
  await say({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name, version: "1" } } });
  return async (page: string): Promise<string> => { const { error, result } = await say({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "memory_read", arguments: { path: page } } }); return error?.message ?? result.structuredContent.content; };
}

it("asks the user once, reads only what the yes covers, and nothing from the moment it is taken back", async () => {
  // A look at a fresh workspace makes nothing.
  expect([await status(), await asks(), tables()]).toEqual([{ grants: [], prompts: [] }, [], []]);

  expect(await read("claude-code", FERNS)).toContain("The user has been asked in Solum to allow it.");
  expect(await read("claude-code", DIARY)).toContain("waits for the user's yes in Solum");
  const [ask, ...more] = await asks();
  expect([ask, more]).toMatchObject([{ kind: "forest_ask", agentId: "claude-code", agent: "claude-code", seen: false }, []]);
  expect(ask).not.toHaveProperty("viaInbox");
  await call("POST", "/api/notices/seen", { ids: [ask!.id] });
  expect(await asks()).toMatchObject([{ id: ask!.id, seen: true }]);

  expect((await call("PUT", "/api/forest-grants/claude-code", folder)).status).toBe(200);
  expect(await asks()).toEqual([]);
  expect(await read("claude-code", FERNS)).toContain("Water them twice.");
  expect(await read("claude-code", DIARY)).toContain("outside the granted folders");
  expect(await read("codex", FERNS)).toContain("no Memory Forest read permission");

  expect((await call("POST", "/api/forest-grants/claude-code/revoke")).data.revoked).toBe(true);
  expect(await read("claude-code", FERNS)).toContain("was revoked");
  expect((await asks()).map(({ agentId }) => agentId)).toEqual(["codex"]);
});

it("takes a no, does not ask again, and tells the agent", async () => {
  await read("codex", FERNS);
  expect((await call("POST", "/api/forest-grants/codex/decline")).status).toBe(200);
  expect(await read("codex", FERNS)).toContain("The user declined");
  expect([await asks(), (await status()).prompts]).toMatchObject([[], [{ agentId: "codex", state: "declined" }]]);
});

it("shows an agent that was connected before there was this permission, once it reads, also through solum-mcp", async () => {
  const say = await stdio("claude-code");
  // It is connected, and nobody is asked for that alone.
  expect(await asks()).toEqual([]);
  expect(await say(FERNS)).toContain("The user has been asked in Solum");
  expect(await asks()).toMatchObject([{ agentId: "claude-code", seen: false }]);
  // What was asked while no screen showed it is still there after a start.
  await stop(); await start();
  expect(await asks()).toMatchObject([{ agentId: "claude-code", seen: false }]);
  await call("PUT", "/api/forest-grants/claude-code", folder);
  expect([await say(FERNS), await say(DIARY)]).toEqual([expect.stringContaining("Water them twice."), expect.stringContaining("outside the granted folders")]);
  await call("POST", "/api/forest-grants/claude-code/revoke");
  expect(await say(FERNS)).toContain("was revoked");
}, 30_000);

it("knows an agent of the inbox by its token, not by a name, and forgets its ask with it", async () => {
  const { agent } = ctx.inbox.add("pickle", "Pickle");
  // A program over MCP cannot pass for it.
  expect(await read(agent.id, FERNS)).toContain("belongs to an agent of the inbox");
  expect(await read(agent.id.toUpperCase(), FERNS)).toContain("belongs to an agent of the inbox");
  expect(await read("Pickle", FERNS)).toContain("The user has been asked");
  await expect(inboxForestToolsOf(ctx).read(agent.id, { path: FERNS })).rejects.toThrow("The user has been asked");
  expect((await asks()).map(({ agentId, agent: name, viaInbox }) => [agentId, name, viaInbox]).sort()).toEqual([[agent.id, "Pickle", true], ["Pickle", "Pickle", undefined]].sort());
  expect((await status()).prompts.find(({ agentId }) => agentId === agent.id)).toMatchObject({ viaInbox: true });
  ctx.inbox.revoke(agent.id);
  expect((await asks()).map(({ agentId }) => agentId)).toEqual(["Pickle"]);
});

it("lets nobody but the app answer: no other website, no request without the header, no tool", async () => {
  await read("codex", FERNS);
  const changes = [["PUT", "codex", { scope: { kind: "all" } }], ["POST", "codex/enable"], ["POST", "codex/disable"], ["POST", "codex/revoke"], ["POST", "codex/decline"], ["POST", "codex/reopen"], ["POST", "revoke-all"]] as const;
  const before = await status(), audited = () => ctx.db.listAudit({ limit: 500 }).filter(({ action }) => action === "settings_change").length;
  for (const [method, route, body] of changes) {
    expect((await call(method, `/api/forest-grants/${route}`, body, {})).status, route).toBe(403);
    expect((await call(method, `/api/forest-grants/${route}`, body, { ...ASKED, Origin: "https://example.org" })).status, route).toBe(403);
    expect((await call(method, `/api/forest-grants/${route}`, body, { ...ASKED, "X-Solum-Workspace": "another" })).status, route).toBe(409);
  }
  // A browser asks first for a request with that header, and gets no yes for another website.
  const preflight = await fetch(`http://127.0.0.1:${ctx.port}/api/forest-grants/codex`, { method: "OPTIONS", headers: { Origin: "https://example.org", "Access-Control-Request-Method": "PUT", "Access-Control-Request-Headers": "x-solum-request" } });
  expect([preflight.status, preflight.headers.get("access-control-allow-origin")]).toEqual([403, null]);
  const { data } = await call("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }, {});
  expect(data.result.tools.map(({ name }: { name: string }) => name).filter((name: string) => /grant|allow|permission|agent/.test(name))).toEqual([]);
  expect([await status(), audited()]).toEqual([before, 0]);
});

it("needs the credential of this start and this workspace in the packaged app", async () => {
  await read("codex", FERNS); await stop();
  const challenge = randomBytes(32), token = createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex");
  await start(managedHttpVerifier(challenge));
  const send = async (route: string, headers: Record<string, string>, body?: object) => {
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    const one = (method: string, path: string, given: Record<string, string>, text?: string) => new Promise<number>((resolve, reject) => {
      const request = http.request({ host: "127.0.0.1", port: ctx.port, path, method, agent, headers: { ...given, ...(text && { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(text)) }) } }, (response) => { response.resume(); response.on("end", () => resolve(response.statusCode!)); });
      request.on("error", reject); request.end(text);
    });
    try {
      if (headers[MANAGED_HTTP_HEADER]) await one("GET", "/api/managed-proof", { [MANAGED_NONCE_HEADER]: randomBytes(32).toString("hex") });
      return await one(body ? "PUT" : "POST", `/api/forest-grants/${route}`, headers, body && JSON.stringify(body));
    } finally { agent.destroy(); }
  };
  const mine = { [MANAGED_HTTP_HEADER]: token, ...ASKED, "X-Solum-Workspace": ctx.workspaceKey }, granted = () => ctx.db.sqlite.prepare("SELECT agent_id, enabled FROM forest_read_grants").all();
  const { "X-Solum-Workspace": _, ...noWorkspace } = mine, { "X-Solum-Request": __, ...noHeader } = mine, { [MANAGED_HTTP_HEADER]: ___, ...noCredential } = mine;
  for (const headers of [noWorkspace, noHeader, noCredential, { ...mine, [MANAGED_HTTP_HEADER]: "0".repeat(64) }, { ...mine, "X-Solum-Workspace": "another" }]) expect(await send("codex", headers, folder)).toBeGreaterThanOrEqual(400);
  expect(granted()).toEqual([]);
  expect(await send("codex", mine, folder)).toBe(200);
  expect(granted()).toMatchObject([{ agent_id: "codex", enabled: 1 }]);
  expect(await send("codex/revoke", mine)).toBe(200);
  expect(granted()).toMatchObject([{ enabled: 0 }]);
});

it("keeps no ask of an incognito session, and asks when that is over", async () => {
  await call("PUT", "/api/incognito", {});
  expect(await read("codex", FERNS)).toContain("the ask waits until you leave that");
  expect([await asks(), await status(), tables()]).toEqual([[], { grants: [], prompts: [] }, []]);
  await call("DELETE", "/api/incognito", { mark: (await call("GET", "/api/incognito")).data.incognito.mark });
  expect(await read("codex", FERNS)).toContain("The user has been asked");
  expect(await asks()).toHaveLength(1);
});

it("keeps nothing allowed over a restore, and asks again", async () => {
  await read("codex", FERNS); await read("claude-code", FERNS); await call("PUT", "/api/forest-grants/codex", folder);
  const { name } = await createBackup(ctx.db, join(dir, "backups"));
  expect(await read("codex", FERNS)).toContain("Water them twice.");
  await prepareRestore(ctx.db, join(dir, "backups"), name);
  await stop(); await start();
  expect([await status(), await asks()]).toEqual([{ grants: [], prompts: [] }, []]);
  expect(await read("codex", FERNS)).toContain("The user has been asked");
  expect(await asks()).toMatchObject([{ agentId: "codex", seen: false }]);
});
