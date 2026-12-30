import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { forestProposalReviewDigest, updateSettings } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { MEMORY_SEARCH_TEXT, MEMORY_TIMELINE_TEXT } from "./mcp.js";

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
    method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey }, body: body === undefined ? undefined : JSON.stringify(body),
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
  await ok("PATCH", "/inbox", { enabled: true, port: inboxPort, url: "" });
}
const connect = async (name = "Pickle", kind = "pickle") => await ok("POST", "/inbox/agents", { kind, name }) as { id: string; token: string };

const grant = (agent: string, scope: object, agentName?: string, mode?: "read-only" | "propose") => ok("PUT", `/forest-grants/${encodeURIComponent(agent)}`, { scope, ...(agentName !== undefined && { agentName }), ...(mode !== undefined && { mode }) });
const pendingProposals = async () => (await ctx.memoryHub.listProposals()).filter(({ status }) => status === "pending");
const queue = async (query = "") => await ok("GET", `/forest-proposals${query}`) as { proposals: { id: string; status: string; path?: string; agentId: string; agentName?: string; layer?: string; mode?: string; baseRevision?: string; content?: string }[] }; 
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
    expect((await status()).prompts).toEqual([{ agentId: id, agentName: "Pickle", state: "asked", askedAt: expect.any(String), viaInbox: true }]);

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
    expect(memory.map(({ name }: { name: string }) => name)).toEqual(["memory_search", "memory_read", "memory_timeline", "memory_propose_write"]);
    expect(memory.filter(({ name }: { name: string }) => name !== "memory_propose_write").every(({ annotations }: { annotations: { readOnlyHint: boolean } }) => annotations.readOnlyHint === true)).toBe(true);
    // A proposal is the only change an inbox agent can ask for; no tool here approves, commits or rolls back one.
    expect(memory.find(({ name }: { name: string }) => name === "memory_propose_write").annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    for (const name of ["memory_commit_write", "memory_rollback"]) expect((await tool(token, name, { proposalId: "x" })).error, name).toMatchObject({ code: -32602, message: "Unknown tool." });

    // The same words as over MCP, and the same way with a limit.
    for (const [name, text] of [["memory_search", MEMORY_SEARCH_TEXT], ["memory_timeline", MEMORY_TIMELINE_TEXT]]) expect(memory.find((each: { name: string }) => each.name === name).description, name).toContain(text);
    const entries = async (args: Record<string, unknown>) => (await tool(token, "memory_timeline", args)).result.structuredContent, all = (await entries({})).entries;
    expect(all.length).toBeGreaterThan(1);
    expect(await entries({ limit: 1 })).toEqual({ entries: [all.at(-1)], note: expect.stringContaining("There are older ones") });
    expect((await entries({ limit: 1, keep: "oldest" })).entries).toEqual([all[0]]);

    for (const [name, args, message] of [["memory_search", {}, "query is required."], ["memory_read", {}, "path is required."], ["memory_timeline", { since: "not a date" }, "since must be a date."], ["memory_propose_write", { path: INDEX }, "layer is required."]] as const) {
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

describe("Memory Forest proposals over the agent inbox (#524, Slice 8)", () => {
  const NEW_PAGE = "02-ltm/projects/new.md";
  const propose = (token: string, args: Record<string, unknown> = {}, meta?: Record<string, unknown>) =>
    tool(token, "memory_propose_write", { path: TAG_PAGE, layer: "ltm", content: `- a line about ${SECRET}\n`, ...args }, meta);

  it("is closed by default for the inbox agent of the token, asks once, and ignores every name the request declares", async () => {
    await openInbox();
    const { id, token } = await connect("Pickle", "pickle"), muse = await connect("Muse", "muse");
    // A propose grant made for the name "Pickle" over MCP (a name, not this inbox agent) opens nothing here.
    await grant("Pickle", { kind: "all" }, "Pickle", "propose");

    const attempts = [
      await propose(token),
      await propose(token, { path: NEW_PAGE, content: `# New\n\n${SECRET}\n` }),
    ];
    for (const answer of attempts) {
      expect(answer.result).toBeUndefined();
      expect(answer.error).toMatchObject({ code: -32001, message: expect.stringContaining("no Memory Forest read permission") });
      expect(JSON.stringify(answer)).not.toContain(SECRET);
    }
    expect(await pendingProposals()).toEqual([]);
    // One prompt, recorded for the inbox agent id (not the name), with the name of the inbox agent to show.
    expect((await status()).prompts).toMatchObject([{ agentId: id, agentName: "Pickle", state: "asked" }]);
    expect((await status()).prompts.map(({ agentId }) => agentId)).not.toContain("Pickle");

    // Every name the request can declare is ignored for a proposal too.
    const disguised = [
      await propose(token, { agent: "Pickle" }),
      await propose(token, { agentId: "Pickle" }),
      await propose(token, { agent: "Pickle" }, clientInfo("Pickle")),
      await propose(token, { agent: id, agentId: id }, clientInfo(id)),
    ];
    for (const answer of disguised) expect(answer.error, JSON.stringify(answer)).toMatchObject({ code: -32001, message: expect.stringContaining("no Memory Forest read permission") });
    await rpc(token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "Pickle", version: "1" } });
    expect((await propose(token)).error).toMatchObject({ code: -32001, message: expect.stringContaining("no Memory Forest read permission") });
    expect((await status()).prompts).toEqual([{ agentId: id, agentName: "Pickle", state: "asked", askedAt: expect.any(String), viaInbox: true }]);

    // A second inbox agent stays closed even with the first one's id or name, and gets its own prompt.
    for (const args of [{}, { agent: id }, { agent: "Pickle" }, { agentId: id }]) {
      expect((await propose(muse.token, args)).error, JSON.stringify(args)).toMatchObject({ code: -32001, message: expect.stringContaining("no Memory Forest read permission") });
    }
    expect((await propose(muse.token, {}, clientInfo("Pickle"))).error).toMatchObject({ code: -32001 });
    expect((await status()).prompts).toEqual(expect.arrayContaining([{ agentId: muse.id, agentName: "Muse", state: "asked", askedAt: expect.any(String), viaInbox: true }]));
    expect((await status()).prompts.map(({ agentId }) => agentId).sort()).toEqual([id, muse.id].sort());
    expect(await pendingProposals()).toEqual([]);

    // Both logs carry the inbox agent id, the tool, the decision and no grant; actor "inbox". Never the page or the token.
    const denied = audit().filter(({ allowed, action, target }) => !allowed && action === "agent_service_call" && target === "memory_propose_write");
    expect(denied.filter(({ summary }) => summary!.includes(`agent ${id}`)).length).toBeGreaterThanOrEqual(2);
    expect(denied.every(({ summary, actor }) => (summary!.includes(`agent ${id}`) || summary!.includes(`agent ${muse.id}`)) && summary!.includes("no grant") && actor === "inbox")).toBe(true);
    const rows = permissionRows().filter((row) => row.subject_id === id && row.target === "memory_propose_write");
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows.every(({ event, subject_kind, capability, decision, actor }) => event === "denied" && subject_kind === "agent" && capability === "read_files" && decision === "deny" && actor === "inbox")).toBe(true);
    noSecret([audit(), permissionRows()]);
    expect(JSON.stringify([audit(), permissionRows()])).not.toContain(token);
  });

  it("refuses a read-only grant at once over MCP and HTTP while the same inbox agent can still read", async () => {
    await openInbox();
    const { id, token } = await connect();
    await grant(id, { kind: "all" }, "Pickle"); // read-only by default

    const refused = await propose(token);
    expect(refused.result).toBeUndefined();
    expect(refused.error).toMatchObject({ code: -32001, message: expect.stringContaining("may only read Memory Forest pages, not propose changes") });
    const httpRefused = await outside("POST", "/v1/memory/propose", token, { path: TAG_PAGE, layer: "ltm", content: `- ${SECRET}\n` });
    expect(httpRefused.status).toBe(403);
    expect(httpRefused.data).toMatchObject({ code: "forbidden", error: expect.stringContaining("may only read Memory Forest pages, not propose changes") });
    expect(JSON.stringify(httpRefused)).not.toContain(SECRET);
    expect(await pendingProposals()).toEqual([]);
    expect((await queue()).proposals).toEqual([]);
    // Reading the very same page through the same grant still works.
    expect((await tool(token, "memory_read", { path: TAG_PAGE })).result.structuredContent).toMatchObject({ path: TAG_PAGE, content: TAGGED });

    const denied = audit().filter(({ allowed, action, target }) => !allowed && action === "agent_service_call" && target === "memory_propose_write");
    expect(denied).toHaveLength(2);
    expect(denied.every(({ summary, actor }) => actor === "inbox" && summary!.includes(`agent ${id}`) && summary!.includes("read-only grant") && summary!.includes("scope all pages"))).toBe(true);
    const rows = permissionRows().filter((row) => row.decision === "deny" && row.target === "memory_propose_write");
    expect(rows).toHaveLength(2);
    expect(rows.every(({ subject_id, event, scope, capability, actor }) => subject_id === id && event === "denied" && scope === "all pages" && capability === "read_files" && actor === "inbox")).toBe(true);
    noSecret([audit(), permissionRows()]);
  });

  it("creates a pending proposal in the queue under the inbox agent's id, waits for the user's approval, and offers no way to commit or approve", async () => {
    await openInbox();
    const { id, token } = await connect("Pickle", "pickle");
    await grant(id, { kind: "folders", folders: ["02-ltm/projects"] }, "Pickle", "propose");

    const content = `# New page\n\n${SECRET}\n`;
    const answer = await propose(token, {
      path: NEW_PAGE, layer: "ltm", content, mode: "replace", authorModel: "a model", session: "s-1",
      evidenceRefs: ["a source"], agent: "someone-else", agentId: "someone-else",
    }, clientInfo("someone-else"));
    const { proposal } = answer.result.structuredContent;
    expect(proposal).toMatchObject({
      path: NEW_PAGE, layer: "ltm", status: "pending", provenance: "agent_service", agent: "Pickle", authorModel: "a model", session: "s-1", mode: "replace",
    });
    expect(proposal.evidenceRefs).toEqual(["a source"]);
    expect(await pendingProposals()).toMatchObject([{ id: proposal.id, path: NEW_PAGE, status: "pending" }]);
    // Nothing is written to the page until the user says yes.
    await expect(ctx.memoryHub.read(NEW_PAGE)).rejects.toMatchObject({ code: "ENOENT" });

    // The waiting proposal is in the user's review queue, under the inbox agent the token belongs to — not "someone-else".
    const waiting = (await queue("?status=pending")).proposals.find((row) => row.id === proposal.id)!;
    expect(waiting).toMatchObject({ id: proposal.id, agentId: id, agentName: "Pickle", path: NEW_PAGE, layer: "ltm", mode: "replace", status: "pending" });
    expect(JSON.stringify(waiting)).not.toContain("someone-else");

    // An inbox agent cannot commit or approve its own proposal, over MCP or plain HTTP.
    expect((await tool(token, "memory_commit_write", { proposalId: proposal.id })).error).toMatchObject({ code: -32602, message: "Unknown tool." });
    expect((await tool(token, "memory_approve", { proposalId: proposal.id })).error).toMatchObject({ code: -32602, message: "Unknown tool." });
    expect((await outside("POST", "/v1/memory/commit", token, { proposalId: proposal.id })).status).toBe(404);
    expect((await outside("POST", `/v1/memory/proposals/${proposal.id}/approve`, token, {})).status).toBe(404);
    // The app's own routes do not exist on the inbox port either.
    expect((await outside("POST", `/api/forest-proposals/${proposal.id}/approve`, token, {})).status).toBe(404);
    expect((await outside("POST", "/api/memory/commit", token, { proposalId: proposal.id })).status).toBe(404);
    await expect(ctx.memoryHub.read(NEW_PAGE)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await pendingProposals()).toHaveLength(1);

    // The user's own yes in Solum commits it (carrying the reviewed digest of the row they read).
    const approved = await ok("POST", `/forest-proposals/${proposal.id}/approve`, {
      reviewedDigest: forestProposalReviewDigest({ id: waiting.id, path: waiting.path!, layer: waiting.layer!, mode: waiting.mode!, baseRevision: waiting.baseRevision!, content: waiting.content! }),
    });
    expect(approved.proposal).toMatchObject({ id: proposal.id, status: "approved" });
    expect((await ctx.memoryHub.read(NEW_PAGE)).content).toBe(content);
    expect(await pendingProposals()).toEqual([]);
    expect((await queue()).proposals.find((row) => row.id === proposal.id)).toMatchObject({ status: "approved" });

    // The audit carries the inbox agent id, the proposal id, the outcome and the scope only.
    const allowed = audit().filter(({ allowed: yes, action, target }) => yes && action === "agent_service_call" && target === "memory_propose_write");
    expect(allowed).toHaveLength(1);
    expect(allowed[0]).toMatchObject({ target: "memory_propose_write", actor: "inbox", provenance: "agent_service" });
    expect(allowed[0]!.summary).toContain(`agent ${id}`);
    expect(allowed[0]!.summary).toContain("granted");
    expect(allowed[0]!.summary).toContain(`proposal ${proposal.id}`);
    expect(allowed[0]!.summary).toContain("scope folders 02-ltm/projects");
    expect(permissionRows().filter((row) => row.subject_id === id && row.decision === "allow" && row.target === "memory_propose_write")).toMatchObject([
      { event: "used", scope: "folders 02-ltm/projects", capability: "read_files", actor: "inbox" },
    ]);
    noSecret([audit(1000).filter(({ action }) => action === "agent_service_call"), permissionRows()]);
    expect(JSON.stringify([audit(1000), permissionRows()])).not.toContain(token);
  });

  it("refuses a page outside the grant's scope over MCP and HTTP, checks a tags scope after the change, and accepts a proposal over plain HTTP", async () => {
    await openInbox();
    const { id, token } = await connect();
    await grant(id, { kind: "folders", folders: ["02-ltm/projects"] }, "Pickle", "propose");

    expect((await propose(token, { path: TAG_PAGE })).result.structuredContent.proposal).toMatchObject({ path: TAG_PAGE, status: "pending" });
    const httpProposed = await outside("POST", "/v1/memory/propose", token, { path: NEW_PAGE, layer: "ltm", content: `# New\n\n${SECRET}\n` });
    expect(httpProposed).toMatchObject({ status: 200, data: { proposal: { path: NEW_PAGE, status: "pending", agent: "Pickle" } } });

    for (const [page, layer] of [[INDEX, "xltm"], [SIBLING, "ltm"], [DAILY, "daily"], ["02-ltm/projects-archive/other.md", "ltm"]] as const) {
      const answer = await propose(token, { path: page, layer });
      expect(answer.result, page).toBeUndefined();
      expect(answer.error, page).toMatchObject({ code: -32001, message: expect.stringContaining("outside the granted folders") });
    }
    const httpRefused = await outside("POST", "/v1/memory/propose", token, { path: SIBLING, layer: "ltm", content: `# X\n` });
    expect(httpRefused.status).toBe(403);
    expect(httpRefused.data).toMatchObject({ code: "forbidden", error: expect.stringContaining("outside the granted folders") });
    for (const bad of ["../outside.md", "02-ltm/projects/note.txt", "/02-ltm/abs.md"]) {
      expect((await propose(token, { path: bad, layer: "ltm" })).error, bad).toMatchObject({ code: -32001, message: expect.stringContaining("Invalid memory page path") });
    }
    expect(await pendingProposals()).toHaveLength(2);
    const refused = audit().filter(({ allowed, action, actor }) => !allowed && action === "agent_service_call" && actor === "inbox");
    expect(refused.filter(({ summary }) => summary!.includes("outside scope")).length).toBe(5);
    expect(refused.filter(({ summary }) => summary!.includes("invalid path")).length).toBe(3);
    expect(refused.every(({ summary }) => summary!.includes("scope folders 02-ltm/projects"))).toBe(true);
    noSecret([audit(), permissionRows()]);

    // A tags scope is decided by the front matter of the page as the change would leave it.
    await grant(id, { kind: "tags", tags: ["#SOLUM"] }, "Pickle", "propose");
    expect((await propose(token, { path: TAG_PAGE, content: `- an appended line about ${SECRET}\n` })).result.structuredContent.proposal).toMatchObject({ path: TAG_PAGE, mode: "append", status: "pending" });
    expect((await propose(token, { path: TAG_PAGE, mode: "replace", content: `${TAGGED}- replaced\n` })).result.structuredContent.proposal.status).toBe("pending");
    expect((await propose(token, { path: TAG_PAGE, mode: "replace", content: "# no front matter any more\n" })).error).toMatchObject({ code: -32001, message: expect.stringContaining("outside the granted tags") });
    expect((await propose(token, { path: NEW_PAGE, content: `---\ntags: [solum]\n---\n# New\n\n${SECRET}\n` })).result.structuredContent.proposal.status).toBe("pending");
    expect((await propose(token, { path: "02-ltm/projects/untagged.md", content: `# Untagged\n\n${SECRET}\n` })).error).toMatchObject({ code: -32001, message: expect.stringContaining("outside the granted tags") });
    expect((await propose(token, { path: "02-ltm/projects/other.md", content: `---\ntags: [other]\n---\n# Other\n\n${SECRET}\n` })).error).toMatchObject({ code: -32001, message: expect.stringContaining("outside the granted tags") });
    expect(await pendingProposals()).toHaveLength(5);
    noSecret([audit(1000).filter(({ action }) => action === "agent_service_call"), permissionRows()]);
  });

  it("closes at once on grant switch-off, grant revoke, token revoke and agent removal, and proposes again only on a new explicit yes", async () => {
    await openInbox();
    const { id, token } = await connect("Pickle", "pickle");
    await grant(id, { kind: "all" }, "Pickle", "propose");
    expect((await propose(token)).result.structuredContent.proposal.status).toBe("pending");

    await ok("POST", `/forest-grants/${id}/disable`);
    expect((await propose(token)).error).toMatchObject({ code: -32001, message: expect.stringContaining("switched off") });
    expect((await status()).prompts).toEqual([]);
    await ok("POST", `/forest-grants/${id}/enable`);
    expect((await propose(token)).result.structuredContent.proposal.status).toBe("pending");

    await ok("POST", `/forest-grants/${id}/revoke`);
    expect((await propose(token)).error).toMatchObject({ code: -32001, message: expect.stringContaining("revoked") });
    expect((await outside("POST", "/v1/memory/propose", token, { path: TAG_PAGE, layer: "ltm", content: `- ${SECRET}\n` })).status).toBe(403);
    expect((await status()).prompts).toEqual([]);

    // A new explicit yes opens it again; revoking the inbox token closes it and takes the grant with it.
    await grant(id, { kind: "all" }, "Pickle", "propose");
    expect((await propose(token)).result.structuredContent.proposal.status).toBe("pending");
    expect((await ok("POST", `/inbox/agents/${id}/revoke`, {})).agents[0]).toMatchObject({ id, token: "revoked" });
    expect((await outside("POST", "/v1/memory/propose", token, { path: TAG_PAGE, layer: "ltm", content: `- ${SECRET}\n` })).status).toBe(401);
    expect((await outside("POST", "/mcp", token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "memory_propose_write", arguments: { path: TAG_PAGE, layer: "ltm", content: "# A" } } })).status).toBe(401);
    expect((await status()).grants.find((one) => one.agentId === id)!.revokedAt).toEqual(expect.any(String));

    // A new token for the same inbox agent does not bring the revoked grant back: the user has to say yes again.
    const renewed = await ok("POST", `/inbox/agents/${id}/token`, {}) as { token: string };
    expect((await propose(renewed.token)).error).toMatchObject({ code: -32001, message: expect.stringContaining("revoked") });
    expect((await status()).prompts).toEqual([]);

    // Removing the agent revokes the grant too, and the token is worthless.
    await grant(id, { kind: "all" }, "Pickle", "propose");
    expect((await propose(renewed.token)).result.structuredContent.proposal.status).toBe("pending");
    expect((await ok("DELETE", `/inbox/agents/${id}`)).agents).toEqual([]);
    expect((await status()).grants.find((one) => one.agentId === id)!.revokedAt).toEqual(expect.any(String));
    expect((await outside("POST", "/v1/memory/propose", renewed.token, { path: TAG_PAGE, layer: "ltm", content: "# A" })).status).toBe(401);
    noSecret([audit(), permissionRows()]);
    expect(JSON.stringify([audit(), permissionRows()])).not.toContain(token);
    expect(JSON.stringify([audit(), permissionRows()])).not.toContain(renewed.token);
  });
});
