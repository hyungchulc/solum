import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { updateSettings } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

/**
 * The Memory Forest read path of the agent inbox (#524, Slice 7): a cloud agent that comes in with an inbox token
 * reads Memory Forest only under the Memory Forest grant of the inbox agent the token belongs to. Its identity is
 * that inbox agent's id — never a name the request declares (an `agent` / `agentId` argument, a `clientInfo`), never
 * a grant made for a name over MCP. Default closed, one-time prompt for the inbox agent, the same folder/tag scopes,
 * the same audit without path or content, and instant revoke (grant, token, agent removal, agents switch).
 */

const CLIENT_INFO_KEY = "io.modelcontextprotocol/clientInfo";
const TAG_PAGE = "02-ltm/projects/solum.md", SIBLING = "02-ltm/projects-archive/old.md";
const DAILY = "05-daily/2026-12-30.md", INDEX = "01-xltm/index.md";
const SECRET = "the heron eats at noon";
const TAGGED = `---\ntags: [solum, work]\n---\n# Solum project\n\n2026-12-29 decided: ${SECRET} in the project page\n`;
const UNTAGGED = `# Archive\n\n2026-12-28 archive note: ${SECRET} in the sibling folder\n`;
const DAY = `# Day\n\n${SECRET} in the daily page\n`;

let workspaceDir: string, ctx: SolumContext, server: http.Server, inboxPort: number;

const freePort = () => new Promise<number>((resolve) => { const probe = net.createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as net.AddressInfo; probe.close(() => resolve(port)); }); });

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-forest-inbox-"));
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  inboxPort = await freePort();
  const root = ctx.memoryHub.active.rootDir;
  await mkdir(path.join(root, "02-ltm", "projects"), { recursive: true });
  await mkdir(path.join(root, "02-ltm", "projects-archive"), { recursive: true });
  await mkdir(path.join(root, "05-daily"), { recursive: true });
  await writeFile(path.join(root, TAG_PAGE), TAGGED);
  await writeFile(path.join(root, SIBLING), UNTAGGED);
  await writeFile(path.join(root, DAILY), DAY);
});

afterEach(async () => {
  await ctx.inboxServer.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true });
});

/** The app on the app port. */
async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api${route}`, {
    method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : undefined };
}
async function ok(method: string, route: string, body?: unknown) {
  const { status, data } = await call(method, route, body);
  expect(status, JSON.stringify(data)).toBe(200);
  return data;
}

/** A request from outside, as through the user's tunnel: a public Host and the inbox token. */
function outside(method: string, route: string, token: string, body?: unknown) {
  const raw = body === undefined ? undefined : JSON.stringify(body);
  return new Promise<{ status: number; data: any }>((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1", port: inboxPort, method, path: route, agent: false,
      headers: { Host: "my-mac.tail1234.ts.net", Authorization: `Bearer ${token}`, ...(raw !== undefined && { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(raw) }) },
    }, (res) => {
      let text = ""; res.setEncoding("utf8").on("data", (chunk) => { text += chunk; }).on("end", () => resolve({ status: res.statusCode!, data: text ? JSON.parse(text) : undefined }));
    });
    req.on("error", reject);
    req.end(raw);
  });
}

/** One MCP request over the inbox port. `meta` goes into `_meta` (clientInfo of 2026-07-28, which must change nothing here). */
async function rpc(token: string, method: string, params: Record<string, unknown> = {}) {
  const { data } = await outside("POST", "/mcp", token, { jsonrpc: "2.0", id: 1, method, params });
  return data as { result?: any; error?: { code: number; message: string } };
}
const tool = (token: string, name: string, args: Record<string, unknown> = {}, meta?: Record<string, unknown>) => rpc(token, "tools/call", { name, arguments: args, ...(meta && { _meta: meta }) });
const clientInfo = (name: string) => ({ [CLIENT_INFO_KEY]: { name, version: "1" } });

async function openInbox() {
  await ok("PATCH", "/inbox", { enabled: true, port: inboxPort });
}
const connect = async (name = "Pickle", kind = "pickle") => await ok("POST", "/inbox/agents", { kind, name }) as { id: string; token: string };

const grant = (agent: string, scope: object, agentName?: string) => ok("PUT", `/forest-grants/${encodeURIComponent(agent)}`, { scope, ...(agentName !== undefined && { agentName }) });
const status = async () => await ok("GET", "/forest-grants") as { grants: { agentId: string; agentName?: string; enabled: boolean; revokedAt?: string }[]; prompts: { agentId: string; agentName?: string; state: string }[] };
const audit = (limit = 1000) => ctx.db.listAudit({ limit });
const permissionRows = () => ctx.db.sqlite.prepare("SELECT event, subject_kind, subject_id, capability, target, scope, decision, reason, actor FROM permission_audit WHERE capability = 'read_files'").all() as Record<string, unknown>[];
const noSecret = (what: unknown) => {
  const json = JSON.stringify(what);
  expect(json).not.toContain(SECRET);
  expect(json).not.toContain("02-ltm/projects-archive");
  expect(json).not.toContain("01-xltm");
};

describe("Memory Forest over the agent inbox is closed by default (#524)", () => {
  it("refuses every read for the inbox agent of the token, asks the user once for that inbox agent, and ignores names the request declares", async () => {
    await openInbox();
    const { id, token } = await connect("Pickle", "pickle");
    // A grant made for the name "Pickle" over MCP (a name, not this inbox agent) opens nothing here.
    await grant("Pickle", { kind: "all" }, "Pickle");

    const reads = [
      await tool(token, "memory_read", { path: INDEX }),
      await tool(token, "memory_search", { query: "heron" }),
      await tool(token, "memory_timeline", {}),
    ];
    for (const answer of reads) {
      expect(answer.result).toBeUndefined();
      expect(answer.error).toMatchObject({ code: -32001, message: expect.stringContaining("no Memory Forest read permission") });
      expect(JSON.stringify(answer)).not.toContain(SECRET);
    }
    // One prompt, recorded for the inbox agent id (not the name), with the name of the inbox agent to show.
    expect((await status()).prompts).toMatchObject([{ agentId: id, agentName: "Pickle", state: "asked" }]);
    expect((await status()).prompts.map(({ agentId }) => agentId)).not.toContain("Pickle");

    // Every name the request can declare is ignored: an agent / agentId argument, a clientInfo in _meta, an initialize.
    const disguised = [
      await tool(token, "memory_read", { path: INDEX, agent: "Pickle" }),
      await tool(token, "memory_read", { path: INDEX, agentId: "Pickle" }),
      await tool(token, "memory_read", { path: INDEX, agent: "Pickle" }, clientInfo("Pickle")),
      await tool(token, "memory_search", { query: "heron", agent: id, agentId: id }, clientInfo(id)),
    ];
    for (const answer of disguised) expect(answer.error, JSON.stringify(answer)).toMatchObject({ code: -32001, message: expect.stringContaining("no Memory Forest read permission") });
    await rpc(token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "Pickle", version: "1" } });
    expect((await tool(token, "memory_read", { path: INDEX })).error).toMatchObject({ code: -32001, message: expect.stringContaining("no Memory Forest read permission") });
    // Still the one prompt for the inbox agent.
    expect((await status()).prompts).toEqual([{ agentId: id, agentName: "Pickle", state: "asked", askedAt: expect.any(String) }]);

    // Both logs carry the inbox agent id, the tool, the decision and no grant; actor "inbox". Never the page.
    const denied = audit().filter(({ allowed, action, target }) => !allowed && action === "agent_service_call" && target === "memory_read");
    expect(denied.length).toBeGreaterThanOrEqual(2);
    expect(denied.every(({ summary, actor }) => summary!.includes(`agent ${id}`) && summary!.includes("no grant") && actor === "inbox")).toBe(true);
    const rows = permissionRows().filter((row) => row.subject_id === id);
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows.every(({ event, subject_kind, capability, decision, actor }) => event === "denied" && subject_kind === "agent" && capability === "read_files" && decision === "deny" && actor === "inbox")).toBe(true);
    expect(rows.map(({ target }) => target)).toEqual(expect.arrayContaining(["memory_read", "memory_search", "memory_timeline"]));
    noSecret([audit(), permissionRows()]);
  });

  it("does not open for a second inbox agent, even with the first one's id or name, and asks once for it too", async () => {
    await openInbox();
    const pickle = await connect("Pickle"), muse = await connect("Muse", "muse");
    await grant(pickle.id, { kind: "all" }, "Pickle");

    expect((await tool(pickle.token, "memory_read", { path: INDEX })).result.structuredContent).toMatchObject({ path: INDEX });
    for (const args of [{ path: INDEX }, { path: INDEX, agent: pickle.id }, { path: INDEX, agent: "Pickle" }, { path: INDEX, agentId: pickle.id }]) {
      expect((await tool(muse.token, "memory_read", args)).error, JSON.stringify(args)).toMatchObject({ code: -32001, message: expect.stringContaining("no Memory Forest read permission") });
    }
    expect((await tool(muse.token, "memory_read", { path: INDEX }, clientInfo("Pickle"))).error).toMatchObject({ code: -32001 });
    expect((await status()).prompts).toMatchObject([{ agentId: muse.id, agentName: "Muse", state: "asked" }]);
  });
});

describe("Memory Forest over the agent inbox with a grant (#524)", () => {
  it("reads a folders scope, refuses everything outside it, and keeps the page and its content out of every log", async () => {
    await openInbox();
    const { id, token } = await connect();
    await grant(id, { kind: "folders", folders: ["02-ltm/projects"] }, "Pickle");

    const inside = await tool(token, "memory_read", { path: TAG_PAGE });
    expect(inside.result.structuredContent).toMatchObject({ path: TAG_PAGE, content: TAGGED });
    expect((await tool(token, "memory_read", { path: TAG_PAGE, lineStart: 4, lineEnd: 4 })).result.structuredContent.content).toBe("# Solum project");

    for (const outside of [INDEX, SIBLING, DAILY]) {
      const answer = await tool(token, "memory_read", { path: outside });
      expect(answer.result, outside).toBeUndefined();
      expect(answer.error, outside).toMatchObject({ code: -32001, message: expect.stringContaining("outside the granted folders") });
    }
    const search = await tool(token, "memory_search", { query: "heron" });
    expect(search.result.structuredContent.hits.map(({ path: hit }: { path: string }) => hit)).toEqual([TAG_PAGE]);
    const timeline = await tool(token, "memory_timeline", { since: "2026-12-28", until: "2026-12-30" });
    expect(timeline.result.structuredContent.entries.map(({ path: entry }: { path: string }) => entry)).toEqual([TAG_PAGE]);

    const allowed = audit().filter(({ allowed: yes, action, actor }) => yes && action === "agent_service_call" && actor === "inbox");
    expect(allowed.map(({ target }) => target)).toEqual(expect.arrayContaining(["memory_read", "memory_search", "memory_timeline"]));
    expect(allowed.every(({ summary }) => summary!.includes(`agent ${id}`) && summary!.includes("scope folders 02-ltm/projects"))).toBe(true);
    const used = permissionRows().filter(({ subject_id, event }) => subject_id === id && event === "used");
    expect(used.map(({ target, scope, decision, actor }) => ({ target, scope, decision, actor }))).toEqual(expect.arrayContaining([
      { target: "memory_read", scope: "folders 02-ltm/projects", decision: "allow", actor: "inbox" },
      { target: "memory_search", scope: "folders 02-ltm/projects", decision: "allow", actor: "inbox" },
      { target: "memory_timeline", scope: "folders 02-ltm/projects", decision: "allow", actor: "inbox" },
    ]));
    const refused = audit().filter(({ allowed: yes, action, actor, summary }) => !yes && action === "agent_service_call" && actor === "inbox" && summary!.includes("outside scope"));
    expect(refused.length).toBe(3);
    noSecret([audit(), permissionRows()]);
  });

  it("limits a tags scope by the front matter tags, and answers the same over plain HTTP", async () => {
    await openInbox();
    const { id, token } = await connect();
    await grant(id, { kind: "tags", tags: ["#SOLUM"] }, "Pickle");

    expect((await tool(token, "memory_read", { path: TAG_PAGE })).result.structuredContent).toMatchObject({ path: TAG_PAGE, content: TAGGED });
    for (const outside of [INDEX, SIBLING, DAILY]) {
      expect((await tool(token, "memory_read", { path: outside })).error, outside).toMatchObject({ code: -32001, message: expect.stringContaining("outside the granted tags") });
    }
    expect((await tool(token, "memory_search", { query: "heron" })).result.structuredContent.hits.map(({ path: hit }: { path: string }) => hit)).toEqual([TAG_PAGE]);
    expect((await tool(token, "memory_timeline", { since: "2026-12-28", until: "2026-12-30" })).result.structuredContent.entries.map(({ path: entry }: { path: string }) => entry)).toEqual([TAG_PAGE]);

    // The same three tools over plain HTTP on the inbox port.
    const read = await outside("POST", "/v1/memory/read", token, { path: TAG_PAGE });
    expect(read).toMatchObject({ status: 200, data: { path: TAG_PAGE, content: TAGGED } });
    const refused = await outside("POST", "/v1/memory/read", token, { path: INDEX });
    expect(refused.status).toBe(403);
    expect(refused.data).toMatchObject({ code: "forbidden", error: expect.stringContaining("outside the granted tags") });
    expect(JSON.stringify(refused)).not.toContain(SECRET);
    expect((await outside("POST", "/v1/memory/search", token, { query: "heron" })).data.hits.map(({ path: hit }: { path: string }) => hit)).toEqual([TAG_PAGE]);
    expect((await outside("POST", "/v1/memory/timeline", token, { since: "2026-12-28", until: "2026-12-30" })).data.entries.map(({ path: entry }: { path: string }) => entry)).toEqual([TAG_PAGE]);
    noSecret([audit(), permissionRows()]);
  });

  it("lists the memory tools as read-only, refuses malformed arguments, and answers a missing page as not found", async () => {
    await openInbox();
    const { id, token } = await connect();
    await grant(id, { kind: "all" }, "Pickle");

    const listed = await rpc(token, "tools/list");
    const memory = listed.result.tools.filter(({ name }: { name: string }) => name.startsWith("memory_"));
    expect(memory.map(({ name }: { name: string }) => name)).toEqual(["memory_search", "memory_read", "memory_timeline"]);
    expect(memory.every(({ annotations }: { annotations: { readOnlyHint: boolean } }) => annotations.readOnlyHint === true)).toBe(true);
    // No tool here writes or proposes a change.
    expect((await tool(token, "memory_propose_write", { path: INDEX, layer: "xltm", content: "# A" })).error).toMatchObject({ code: -32602, message: "Unknown tool." });

    for (const [name, args, message] of [["memory_search", {}, "query is required."], ["memory_read", {}, "path is required."], ["memory_timeline", { since: "not a date" }, "since must be a date."]] as const) {
      expect((await tool(token, name, { ...args })).error, name).toMatchObject({ code: -32602, message: expect.stringContaining(message) });
    }
    // A path outside the memory (traversal, another extension) is an invalid path, never widened.
    for (const bad of ["../outside.md", "02-ltm/projects/solum.txt", "/02-ltm/projects/solum.md"]) {
      expect((await tool(token, "memory_read", { path: bad })).error, bad).toMatchObject({ code: -32001, message: expect.stringContaining("Invalid memory page path") });
    }
    const missing = await tool(token, "memory_read", { path: "02-ltm/projects/missing.md" });
    expect(missing.result).toMatchObject({ isError: true, content: [{ text: "not_found: Memory page not found." }] });
    expect((await outside("POST", "/v1/memory/read", token, { path: "02-ltm/projects/missing.md" })).status).toBe(404);
    noSecret([audit(), permissionRows()]);
  });

  it("closes at once on switch-off, grant revoke, token revoke and agent removal, and discards a read that was closed while it ran", async () => {
    await openInbox();
    const { id, token } = await connect();
    await grant(id, { kind: "all" }, "Pickle");
    expect((await tool(token, "memory_read", { path: INDEX })).result.structuredContent).toMatchObject({ path: INDEX });

    await ok("POST", `/forest-grants/${id}/disable`);
    expect((await tool(token, "memory_read", { path: INDEX })).error).toMatchObject({ code: -32001, message: expect.stringContaining("switched off") });
    expect((await status()).prompts).toEqual([]);
    await ok("POST", `/forest-grants/${id}/enable`);
    expect((await tool(token, "memory_read", { path: INDEX })).result.structuredContent).toMatchObject({ path: INDEX });

    await ok("POST", `/forest-grants/${id}/revoke`);
    expect((await tool(token, "memory_read", { path: INDEX })).error).toMatchObject({ code: -32001, message: expect.stringContaining("revoked") });
    expect((await status()).prompts).toEqual([]);

    // A switched-off grant while the page is being read discards its content.
    await grant(id, { kind: "all" }, "Pickle");
    const adapter = ctx.memoryHub.active, original = adapter.read.bind(adapter);
    adapter.read = async (...args) => {
      const page = await original(...args);
      ctx.db.sqlite.prepare("UPDATE forest_read_grants SET enabled = 0, updated_at = ? WHERE agent_id = ?").run(new Date().toISOString(), id);
      return page;
    };
    try {
      const answer = await tool(token, "memory_read", { path: TAG_PAGE });
      expect(answer.result).toBeUndefined();
      expect(answer.error).toMatchObject({ code: -32001, message: expect.stringContaining("switched off") });
      expect(JSON.stringify(answer)).not.toContain(SECRET);
    } finally { adapter.read = original; }

    // The token revoked while the page is being read discards it too, and the grant goes with the token.
    await ok("POST", `/forest-grants/${id}/enable`);
    adapter.read = async (...args) => {
      const page = await original(...args);
      ctx.inbox.revoke(id);
      return page;
    };
    try {
      const answer = await tool(token, "memory_read", { path: TAG_PAGE });
      expect(answer.result).toBeUndefined();
      expect(answer.error).toMatchObject({ code: -32001, message: expect.stringContaining("was revoked") });
      expect(JSON.stringify(answer)).not.toContain(SECRET);
    } finally { adapter.read = original; }
    const afterRevoke = (await status()).grants.find((one) => one.agentId === id)!;
    expect(afterRevoke.revokedAt).toEqual(expect.any(String));
    expect((await outside("POST", "/v1/memory/read", token, { path: INDEX })).status).toBe(401);
    // A new token for the same inbox agent does not bring the revoked grant back: the user has to say yes again.
    const renewed = await ok("POST", `/inbox/agents/${id}/token`, {}) as { token: string };
    expect((await tool(renewed.token, "memory_read", { path: INDEX })).error).toMatchObject({ code: -32001, message: expect.stringContaining("revoked") });
    expect((await status()).prompts).toEqual([]);
    await grant(id, { kind: "all" }, "Pickle");
    expect((await tool(renewed.token, "memory_read", { path: INDEX })).result.structuredContent).toMatchObject({ path: INDEX });

    // The agents switch turned off while the page is being read discards it, and the next call is refused by the inbox.
    adapter.read = async (...args) => {
      const page = await original(...args);
      updateSettings(ctx.db, { connections: { mcpServerEnabled: false } });
      return page;
    };
    try {
      const answer = await tool(renewed.token, "memory_read", { path: TAG_PAGE });
      expect(answer.result).toBeUndefined();
      expect(answer.error).toMatchObject({ code: -32001, message: expect.stringContaining("switched off access for agents") });
      expect(JSON.stringify(answer)).not.toContain(SECRET);
    } finally { adapter.read = original; updateSettings(ctx.db, { connections: { mcpServerEnabled: true } }); }

    // Removing the agent revokes its grant as well.
    expect((await ok("DELETE", `/inbox/agents/${id}`)).agents).toEqual([]);
    expect((await status()).grants.find((one) => one.agentId === id)!.revokedAt).toEqual(expect.any(String));
    noSecret([audit(), permissionRows()]);
  });
});
