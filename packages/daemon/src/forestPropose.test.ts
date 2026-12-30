import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { handleMcpRequest } from "./mcp.js";

/**
 * The MCP propose path of #524: every `memory_propose_write` through MCP is decided by the per-agent Memory Forest
 * grant on every request. Default closed, an active grant in `propose` mode whose scope covers the page the change
 * would make, one-time prompt for a new agent, instant revoke, and an audit that carries the agent, tool, decision
 * and scope only — never the proposal, its path or its content. A proposal still waits for the user's approval.
 */

const CLIENT_INFO_KEY = "io.modelcontextprotocol/clientInfo";
const TAG_PAGE = "02-ltm/projects/solum.md", SIBLING = "02-ltm/projects-archive/old.md", NEW_PAGE = "02-ltm/projects/new.md";
const DAILY = "05-daily/2026-12-30.md", INDEX = "01-xltm/index.md";
const SECRET = "the heron eats at noon";
const TAGGED = `---\ntags: [solum, work]\n---\n# Solum project\n\n2026-12-29 decided: ${SECRET} in the project page\n`;
const UNTAGGED = `# Archive\n\n2026-12-28 archive note: ${SECRET} in the sibling folder\n`;
const DAY = `# Day\n\n${SECRET} in the daily page\n`;

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-forest-propose-"));
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const root = ctx.memoryHub.active.rootDir;
  await mkdir(path.join(root, "02-ltm", "projects"), { recursive: true });
  await mkdir(path.join(root, "02-ltm", "projects-archive"), { recursive: true });
  await mkdir(path.join(root, "05-daily"), { recursive: true });
  await writeFile(path.join(root, TAG_PAGE), TAGGED);
  await writeFile(path.join(root, SIBLING), UNTAGGED);
  await writeFile(path.join(root, DAILY), DAY);
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
    method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : undefined };
}

async function ok(method: string, route: string, body?: unknown) {
  const { status, data } = await call(method, route, body);
  expect(status, JSON.stringify(data)).toBe(200);
  return data;
}

/** One legacy MCP request over HTTP, naming the agent in `_meta.clientInfo` when it is given. */
async function rpc(agent: string | undefined, method: string, params: Record<string, unknown> = {}) {
  const named = agent === undefined ? {} : { _meta: { [CLIENT_INFO_KEY]: { name: agent, version: "1" } } };
  const response = await fetch(`http://127.0.0.1:${ctx.port}/mcp`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, ...named } }),
  });
  return await response.json() as { result?: any; error?: { code: number; message: string } };
}

const tool = (agent: string | undefined, name: string, args: Record<string, unknown> = {}) => rpc(agent, "tools/call", { name, arguments: args });
const propose = (agent: string | undefined, args: Record<string, unknown> = {}) =>
  tool(agent, "memory_propose_write", { path: TAG_PAGE, layer: "ltm", content: `- a line about ${SECRET}\n`, ...args });
const grant = (agent: string, scope: object, mode?: "read-only" | "propose") =>
  ok("PUT", `/api/forest-grants/${encodeURIComponent(agent)}`, { scope, ...(mode !== undefined && { mode }), agentName: agent });
const prompts = async () => (await ok("GET", "/api/forest-grants")).prompts as { agentId: string; agentName?: string; state: string }[];
const proposals = async () => (await ctx.memoryHub.listProposals()).filter(({ status }) => status === "pending");
const audit = (limit = 500) => ctx.db.listAudit({ limit });
const permissionRows = () => ctx.db.sqlite.prepare("SELECT event, subject_kind, subject_id, capability, target, scope, decision, reason, actor FROM permission_audit WHERE capability = 'read_files'").all() as Record<string, unknown>[];
const noSecret = (value: unknown, ...paths: string[]) => {
  const text = JSON.stringify(value);
  expect(text).not.toContain(SECRET);
  for (const page of paths) expect(text).not.toContain(page);
};

describe("MCP Memory Forest proposals are closed without a propose grant (#524)", () => {
  it("refuses memory_propose_write with no grant, asks once, refuses an unnamed agent, and logs no proposal or path", async () => {
    const refused = await propose("pickle");
    expect(refused.result).toBeUndefined();
    expect(refused.error).toMatchObject({ code: -32001, message: expect.stringContaining("no Memory Forest read permission") });
    expect(JSON.stringify(refused)).not.toContain(SECRET);
    expect(await proposals()).toEqual([]);
    // One prompt for that agent, recorded when it first asked and not again by the next call.
    expect(await prompts()).toMatchObject([{ agentId: "pickle", agentName: "pickle", state: "asked" }]);
    expect((await propose("pickle")).error).toMatchObject({ code: -32001 });
    expect(await prompts()).toHaveLength(1);

    // Another agent is not covered, and gets its own prompt.
    expect((await propose("muse")).error).toMatchObject({ code: -32001, message: expect.stringContaining("no Memory Forest read permission") });
    expect((await prompts()).map(({ agentId }) => agentId).sort()).toEqual(["muse", "pickle"]);

    // An agent that gives no name is refused and nobody is asked for "unnamed".
    expect((await propose(undefined)).error).toMatchObject({ code: -32001, message: expect.stringContaining("must give its name") });
    expect((await prompts()).map(({ agentId }) => agentId)).not.toContain("unnamed");
    expect(await proposals()).toEqual([]);

    // Both logs carry the agent, the tool, the decision and the scope only.
    const denied = audit().filter(({ allowed, action }) => !allowed && action === "agent_service_call");
    expect(denied.map(({ target, allowed: yes, actor }) => ({ target, allowed: yes, actor }))).toEqual(expect.arrayContaining([
      { target: "memory_propose_write", allowed: false, actor: "mcp_http" },
    ]));
    expect(denied.every(({ summary }) => summary!.includes("agent pickle") || summary!.includes("agent muse") || summary!.includes("agent unnamed"))).toBe(true);
    expect(denied.every(({ summary }) => summary!.includes("no grant") || summary!.includes("unnamed agent"))).toBe(true);
    const rows = permissionRows().filter((row) => row.subject_id === "pickle");
    expect(rows.map(({ event, decision, target, capability, actor }) => ({ event, decision, target, capability, actor })))
      .toEqual(expect.arrayContaining([{ event: "denied", decision: "deny", target: "memory_propose_write", capability: "read_files", actor: "mcp_http" }]));
    noSecret([audit(), rows], "01-xltm", "02-ltm/projects");
  });

  it("refuses a read-only grant (the default) while the same agent can still read", async () => {
    await grant("pickle", { kind: "all" });
    const refused = await propose("pickle");
    expect(refused.result).toBeUndefined();
    expect(refused.error).toMatchObject({ code: -32001, message: expect.stringContaining("may only read Memory Forest pages, not propose changes") });
    expect(await proposals()).toEqual([]);
    // Reading the very same page through the same grant still works.
    expect((await tool("pickle", "memory_read", { path: TAG_PAGE })).result.structuredContent).toMatchObject({ path: TAG_PAGE, content: TAGGED });

    const denied = audit().filter(({ allowed, action }) => !allowed && action === "agent_service_call");
    expect(denied).toHaveLength(1);
    expect(denied[0]).toMatchObject({ target: "memory_propose_write", actor: "mcp_http" });
    expect(denied[0]!.summary).toContain("agent pickle");
    expect(denied[0]!.summary).toContain("read-only grant");
    expect(denied[0]!.summary).toContain("scope all pages");
    expect(permissionRows().filter((row) => row.decision === "deny")).toMatchObject([{ target: "memory_propose_write", decision: "deny", subject_id: "pickle", scope: "all pages" }]);
    noSecret([audit(), permissionRows()], TAG_PAGE, "02-ltm/projects");
  });
});

describe("MCP Memory Forest proposals with a propose grant (#524)", () => {
  it("creates a pending proposal, keeps it waiting for the user's approval, and audits agent, tool, decision and scope only", async () => {
    await grant("pickle", { kind: "all" }, "propose");
    const page = { path: NEW_PAGE, layer: "ltm", content: `# New page\n\n${SECRET}\n`, agent: "pickle", authorModel: "a model", session: "s-1" };
    const answer = await tool("pickle", "memory_propose_write", page);
    const { proposal } = answer.result.structuredContent;
    expect(proposal).toMatchObject({ path: NEW_PAGE, layer: "ltm", status: "pending", provenance: "agent_service", agent: "pickle", authorModel: "a model", session: "s-1", mode: "append" });
    expect(await proposals()).toMatchObject([{ id: proposal.id, path: NEW_PAGE, status: "pending" }]);
    // Nothing is written yet: the page is not there until the user says yes in Solum.
    await expect(ctx.memoryHub.read(NEW_PAGE)).rejects.toMatchObject({ code: "ENOENT" });

    // An agent cannot commit its own proposal, even with a propose grant.
    const commit = await tool("pickle", "memory_commit_write", { proposalId: proposal.id });
    expect(commit.result).toBeUndefined();
    expect(commit.error).toMatchObject({ code: -32001, message: expect.stringContaining("Denied") });
    await expect(ctx.memoryHub.read(NEW_PAGE)).rejects.toMatchObject({ code: "ENOENT" });

    // The user's own yes commits it.
    await ok("POST", "/api/memory/commit", { proposalId: proposal.id });
    expect((await ctx.memoryHub.read(NEW_PAGE)).content).toBe(page.content);
    expect(await proposals()).toEqual([]);

    const allowed = audit().filter(({ allowed: yes, action, target }) => yes && action === "agent_service_call" && target === "memory_propose_write");
    expect(allowed).toHaveLength(1);
    expect(allowed[0]).toMatchObject({ target: "memory_propose_write", actor: "mcp_http", provenance: "agent_service" });
    expect(allowed[0]!.summary).toContain("agent pickle");
    expect(allowed[0]!.summary).toContain("granted");
    expect(allowed[0]!.summary).toContain("scope all pages");
    expect(permissionRows().filter((row) => row.subject_id === "pickle" && row.decision === "allow")).toMatchObject([
      { event: "used", target: "memory_propose_write", scope: "all pages", capability: "read_files", actor: "mcp_http" },
    ]);
    noSecret([audit(1000).filter(({ action }) => action === "agent_service_call"), permissionRows()], NEW_PAGE, "02-ltm/projects");
  });

  it("limits a folders scope by path and refuses an outside path, a sibling with the same prefix, and an invalid path", async () => {
    await grant("pickle", { kind: "folders", folders: ["02-ltm/projects"] }, "propose");
    expect((await propose("pickle", { path: TAG_PAGE })).result.structuredContent.proposal).toMatchObject({ path: TAG_PAGE, status: "pending" });
    expect((await propose("pickle", { path: NEW_PAGE, layer: "ltm", content: "# New\n" })).result.structuredContent.proposal.status).toBe("pending");

    for (const [page, layer] of [[INDEX, "xltm"], [SIBLING, "ltm"], [DAILY, "daily"], ["02-ltm/projects-archive/other.md", "ltm"]] as const) {
      const answer = await propose("pickle", { path: page, layer });
      expect(answer.result, page).toBeUndefined();
      expect(answer.error, page).toMatchObject({ code: -32001, message: expect.stringContaining("outside the granted folders") });
    }
    expect(await proposals()).toHaveLength(2);
    // Every refusal is logged with the scope, never with the requested page's path or content.
    const refused = audit().filter(({ allowed, action }) => !allowed && action === "agent_service_call");
    expect(refused.length).toBeGreaterThanOrEqual(4);
    expect(refused.every(({ summary }) => summary!.includes("outside scope") && summary!.includes("scope folders 02-ltm/projects"))).toBe(true);
    noSecret([audit(), permissionRows()], TAG_PAGE, "projects-archive", "01-xltm", "05-daily");
  });

  it("decides an invalid path by the store's path rule, before anything is proposed", async () => {
    await grant("pickle", { kind: "all" }, "propose");
    for (const bad of ["../outside.md", "02-ltm/../01-xltm/index.md", "02-ltm/page.txt", "/02-ltm/abs.md", "02-ltm/.solum-meta/x.md"]) {
      const answer = await propose("pickle", { path: bad, layer: "ltm" });
      expect(answer.result, bad).toBeUndefined();
      expect(answer.error, bad).toMatchObject({ code: -32001, message: expect.stringContaining("Invalid memory page path") });
    }
    expect(await proposals()).toEqual([]);
    const denied = audit().filter(({ allowed, action }) => !allowed && action === "agent_service_call");
    expect(denied).toHaveLength(5);
    expect(denied.every(({ summary }) => summary!.includes("invalid path"))).toBe(true);
    noSecret([audit(), permissionRows()], "../outside", "01-xltm", ".solum-meta");
  });

  it("limits a tags scope by the front matter tags of the page as it would be after the change", async () => {
    await grant("pickle", { kind: "tags", tags: ["#SOLUM"] }, "propose");
    // Appending to a page that carries the granted tag keeps it; its front matter is still there after the change.
    expect((await propose("pickle", { path: TAG_PAGE, content: `- an appended line about ${SECRET}\n` })).result.structuredContent.proposal)
      .toMatchObject({ path: TAG_PAGE, mode: "append", status: "pending" });
    // Replacing it needs the tag to stay in the content that would be written.
    expect((await propose("pickle", { path: TAG_PAGE, mode: "replace", content: `${TAGGED}- replaced\n` })).result.structuredContent.proposal.status).toBe("pending");
    expect((await propose("pickle", { path: TAG_PAGE, mode: "replace", content: "# no front matter any more\n" })).error)
      .toMatchObject({ code: -32001, message: expect.stringContaining("outside the granted tags") });
    // A new page belongs to the scope only when the proposed content carries the tag; a page with another tag does not.
    expect((await propose("pickle", { path: NEW_PAGE, content: `---\ntags: [solum]\n---\n# New\n\n${SECRET}\n` })).result.structuredContent.proposal.status).toBe("pending");
    expect((await propose("pickle", { path: "02-ltm/projects/untagged.md", content: `# Untagged\n\n${SECRET}\n` })).error)
      .toMatchObject({ code: -32001, message: expect.stringContaining("outside the granted tags") });
    expect((await propose("pickle", { path: "02-ltm/projects/other.md", content: `---\ntags: [other]\n---\n# Other\n\n${SECRET}\n` })).error)
      .toMatchObject({ code: -32001, message: expect.stringContaining("outside the granted tags") });
    expect(await proposals()).toHaveLength(3);
    noSecret([audit(), permissionRows()], TAG_PAGE, NEW_PAGE, "02-ltm/projects");
  });

  it("closes at once when the grant is switched off, revoked or expired, asks again only after expiry, and reopens on a new yes", async () => {
    await grant("pickle", { kind: "all" }, "propose");
    expect((await propose("pickle")).result.structuredContent.proposal.status).toBe("pending");

    await ok("POST", "/api/forest-grants/pickle/disable");
    expect((await propose("pickle")).error).toMatchObject({ code: -32001, message: expect.stringContaining("switched off") });
    expect(await prompts()).toEqual([]);
    await ok("POST", "/api/forest-grants/pickle/enable");
    expect((await propose("pickle")).result.structuredContent.proposal.status).toBe("pending");

    // A revoke refuses the very next proposal and never asks the user again.
    await ok("POST", "/api/forest-grants/pickle/revoke");
    expect((await propose("pickle")).error).toMatchObject({ code: -32001, message: expect.stringContaining("revoked") });
    expect(await prompts()).toEqual([]);

    // An expired grant closes and may ask once more; the agent is not asked twice.
    await grant("pickle", { kind: "all" }, "propose");
    ctx.db.sqlite.prepare("UPDATE forest_read_grants SET expires_at = ? WHERE agent_id = 'pickle'").run(new Date(Date.now() - 1_000).toISOString());
    expect((await propose("pickle")).error).toMatchObject({ code: -32001, message: expect.stringContaining("has expired") });
    expect((await propose("pickle")).error).toMatchObject({ code: -32001, message: expect.stringContaining("has expired") });
    expect(await prompts()).toMatchObject([{ agentId: "pickle", state: "asked" }]);

    // The user's new explicit yes opens it again.
    await grant("pickle", { kind: "all" }, "propose");
    expect((await propose("pickle")).result.structuredContent.proposal.status).toBe("pending");
    expect(await prompts()).toEqual([]);
  });

  it("still follows the switches for agents, and proposes again once they are on", async () => {
    await grant("pickle", { kind: "all" }, "propose");
    await ok("PATCH", "/api/settings", { connections: { mcpHttpEnabled: false } });
    expect((await propose("pickle")).error).toMatchObject({ code: -32001, message: expect.stringContaining("switched off MCP over HTTP") });
    await ok("PATCH", "/api/settings", { connections: { mcpHttpEnabled: true, mcpServerEnabled: false } });
    expect((await propose("pickle")).error).toMatchObject({ code: -32001, message: expect.stringContaining("switched off access for agents") });
    expect(await proposals()).toEqual([]);
    await ok("PATCH", "/api/settings", { connections: { mcpServerEnabled: true } });
    expect((await propose("pickle")).result.structuredContent.proposal.status).toBe("pending");
  });

  it("names a legacy client by its agent argument and a stdio connection by its initialize name", async () => {
    await grant("muse", { kind: "all" }, "propose");
    expect((await tool(undefined, "memory_propose_write", { path: INDEX, layer: "xltm", content: "# A", agent: "muse" })).result.structuredContent.proposal).toMatchObject({ path: INDEX, status: "pending" });
    // A client name still wins over the argument, and an unnamed call with no agent argument stays closed.
    expect((await propose("pickle", { agent: "muse" })).error).toMatchObject({ code: -32001, message: expect.stringContaining("no Memory Forest read permission") });
    expect((await tool(undefined, "memory_propose_write", { path: INDEX, layer: "xltm", content: "# A" })).error).toMatchObject({ code: -32001, message: expect.stringContaining("must give its name") });

    // A stdio connection remembers the client name of its initialize for its later requests.
    const caller = {};
    await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "muse", version: "1" } } }, ctx, "stdio", undefined, undefined, caller);
    const remembered = await handleMcpRequest({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "memory_propose_write", arguments: { path: INDEX, layer: "xltm", content: "# B" } } }, ctx, "stdio", undefined, undefined, caller) as any;
    expect(remembered.result.structuredContent.proposal).toMatchObject({ path: INDEX, status: "pending" });
    // Without an initialize it is an unnamed caller, even on stdio.
    expect(await handleMcpRequest({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "memory_propose_write", arguments: { path: INDEX, layer: "xltm", content: "# C" } } }, ctx, "stdio")).toMatchObject({ error: { code: -32001, message: expect.stringContaining("must give its name") } });
  });
});
