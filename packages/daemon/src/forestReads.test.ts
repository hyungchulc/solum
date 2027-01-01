import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { connectTestForest } from "./connectedForest.testFixture.js";
import { handleMcpRequest } from "./mcp.js";

/**
 * The MCP read path of #524: every memory read through MCP is decided by the per-agent Memory Forest grant on every
 * request. Default closed, scope filtering across read, search, timeline, resources/list and resources/read, the
 * one-time prompt, instant revoke, and an audit that carries the agent, tool, decision and scope only.
 */

const CLIENT_INFO_KEY = "io.modelcontextprotocol/clientInfo";
const TAG_PAGE = "02-ltm/projects/solum.md", SIBLING = "02-ltm/projects-archive/old.md";
const DAILY = "05-daily/2026-12-30.md", INDEX = "01-xltm/index.md";
const SECRET = "the heron eats at noon";
const TAGGED = `---\ntags: [solum, work]\n---\n# Solum project\n\n2026-12-29 decided: ${SECRET} in the project page\n`;
const UNTAGGED = `# Archive\n\n2026-12-28 archive note: ${SECRET} in the sibling folder\n`;
const DAY = `# Day\n\n${SECRET} in the daily page\n`;

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-forest-reads-"));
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

const uriOf = (page: string) => `solum://memory/${ctx.memoryHub.instance() as string}/${page}`;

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
const grant = (agent: string, scope: object) => ok("PUT", `/api/forest-grants/${encodeURIComponent(agent)}`, { scope, agentName: agent });
const prompts = async () => (await ok("GET", "/api/forest-grants")).prompts as { agentId: string; agentName?: string; state: string }[];
const audit = (limit = 500) => ctx.db.listAudit({ limit });
const permissionRows = () => ctx.db.sqlite.prepare("SELECT event, subject_kind, subject_id, capability, target, scope, decision, reason, actor FROM permission_audit WHERE capability = 'read_files'").all() as Record<string, unknown>[];

describe("MCP Memory Forest reads are closed without a grant (#524)", () => {
  it("refuses memory_read, memory_search, memory_timeline, resources/list and resources/read, and asks the user once", async () => {
    const reads = [
      await tool("pickle", "memory_read", { path: INDEX }),
      await tool("pickle", "memory_search", { query: "heron" }),
      await tool("pickle", "memory_timeline", {}),
      await rpc("pickle", "resources/list"),
      await rpc("pickle", "resources/read", { uri: uriOf(INDEX) }),
    ];
    for (const answer of reads) {
      expect(answer.result).toBeUndefined();
      expect(answer.error).toMatchObject({ code: -32001, message: expect.stringContaining("no Memory Forest read permission") });
      expect(JSON.stringify(answer)).not.toContain("Memory Forest\\n\\nKeep");
    }
    // One prompt for that agent, recorded when it first asked and not again by the next four calls.
    expect(await prompts()).toMatchObject([{ agentId: "pickle", agentName: "pickle", state: "asked" }]);

    // Another agent is not covered, and gets its own prompt.
    expect((await tool("muse", "memory_read", { path: INDEX })).error).toMatchObject({ code: -32001, message: expect.stringContaining("no Memory Forest read permission") });
    expect((await prompts()).map(({ agentId }) => agentId).sort()).toEqual(["muse", "pickle"]);

    // An agent that gives no name is refused and nobody is asked for "unnamed".
    expect((await tool(undefined, "memory_read", { path: INDEX })).error).toMatchObject({ code: -32001, message: expect.stringContaining("must give its name") });
    expect((await prompts()).map(({ agentId }) => agentId)).not.toContain("unnamed");

    // The refusals are in both logs: the agent, the tool, the decision and the scope. Never the page or its content.
    const denied = audit().filter(({ allowed, action }) => !allowed && action === "agent_service_call");
    expect(denied.map(({ action, target, allowed, actor }) => ({ action, target, allowed, actor }))).toEqual(expect.arrayContaining([
      { action: "agent_service_call", target: "memory_read", allowed: false, actor: "mcp_http" },
      { action: "agent_service_call", target: "memory_search", allowed: false, actor: "mcp_http" },
      { action: "agent_service_call", target: "memory_timeline", allowed: false, actor: "mcp_http" },
      { action: "agent_service_call", target: "resources/list", allowed: false, actor: "mcp_http" },
      { action: "agent_service_call", target: "resources/read", allowed: false, actor: "mcp_http" },
    ]));
    expect(denied.every(({ summary }) => summary!.includes("agent pickle") || summary!.includes("agent muse") || summary!.includes("agent unnamed"))).toBe(true);
    expect(denied.every(({ summary }) => summary!.includes("no grant") || summary!.includes("unnamed agent"))).toBe(true);
    const rows = permissionRows();
    expect(rows.filter((row) => row.subject_id === "pickle").map(({ event, decision, target, capability, actor }) => ({ event, decision, target, capability, actor })))
      .toEqual(expect.arrayContaining([
        { event: "denied", decision: "deny", target: "memory_read", capability: "read_files", actor: "mcp_http" },
        { event: "denied", decision: "deny", target: "resources/read", capability: "read_files", actor: "mcp_http" },
      ]));
    expect(JSON.stringify([audit(), rows])).not.toContain(SECRET);
    expect(JSON.stringify([audit(), rows])).not.toContain("01-xltm");
  });
});

describe("MCP Memory Forest reads with a grant (#524)", () => {
  it("reads every read path for an agent granted all pages, keeps other agents closed, and logs only agent, tool, decision, scope", async () => {
    await grant("pickle", { kind: "all" });

    const read = await tool("pickle", "memory_read", { path: INDEX });
    expect(read.error).toBeUndefined();
    expect(read.result.structuredContent).toMatchObject({ path: INDEX, content: expect.stringContaining("Memory Forest") });

    const search = await tool("pickle", "memory_search", { query: "heron" });
    expect(search.result.structuredContent.hits.map(({ path: hit }: { path: string }) => hit)).toEqual(expect.arrayContaining([TAG_PAGE, SIBLING, DAILY]));

    const timeline = await tool("pickle", "memory_timeline", { since: "2026-12-28", until: "2026-12-30" });
    expect(timeline.result.structuredContent.entries.map(({ path: entry }: { path: string }) => entry)).toEqual(expect.arrayContaining([TAG_PAGE, SIBLING, DAILY]));

    const listed = await rpc("pickle", "resources/list");
    expect(listed.result.resources.some(({ uri }: { uri: string }) => uri === uriOf(TAG_PAGE))).toBe(true);
    expect(listed.result.resources.some(({ uri }: { uri: string }) => uri === uriOf(INDEX))).toBe(true);

    const resource = await rpc("pickle", "resources/read", { uri: uriOf(TAG_PAGE) });
    expect(resource.result.contents).toEqual([{ uri: uriOf(TAG_PAGE), mimeType: "text/markdown", text: TAGGED }]);

    // A page outside a folder scope is refused, and a missing page inside it is still "not found".
    const missing = await rpc("pickle", "resources/read", { uri: uriOf("02-ltm/projects/missing.md") });
    expect(missing.error).toMatchObject({ code: -32002, message: expect.stringContaining("Memory page not found") });
    expect((await tool("pickle", "memory_read", { path: "02-ltm/projects/missing.md" })).result).toMatchObject({ isError: true, content: [{ text: "Memory page not found." }] });

    // Another agent is still closed and asked once.
    expect((await tool("muse", "memory_read", { path: INDEX })).error?.code).toBe(-32001);
    expect(await prompts()).toMatchObject([{ agentId: "muse", state: "asked" }]);

    const allowed = audit().filter(({ allowed: yes, action }) => yes && action === "agent_service_call");
    expect(allowed.map(({ action, target, actor }) => ({ action, target, actor }))).toEqual(expect.arrayContaining([
      { action: "agent_service_call", target: "memory_read", actor: "mcp_http" },
      { action: "agent_service_call", target: "memory_search", actor: "mcp_http" },
      { action: "agent_service_call", target: "memory_timeline", actor: "mcp_http" },
      { action: "agent_service_call", target: "resources/list", actor: "mcp_http" },
      { action: "agent_service_call", target: "resources/read", actor: "mcp_http" },
    ]));
    expect(allowed.every(({ summary }) => summary!.includes("agent pickle") && summary!.includes("scope all pages"))).toBe(true);
    const used = permissionRows().filter(({ subject_id, event }) => subject_id === "pickle" && event === "used");
    expect(used.map(({ target, scope, decision }) => ({ target, scope, decision }))).toEqual(expect.arrayContaining([
      { target: "memory_read", scope: "all pages", decision: "allow" },
      { target: "resources/read", scope: "all pages", decision: "allow" },
    ]));
    // No page path and no page content went into any log.
    expect(JSON.stringify([audit(1000), permissionRows()])).not.toContain(SECRET);
    expect(JSON.stringify([audit(1000), permissionRows()])).not.toContain("02-ltm/projects");
  });

  it("limits a folders scope across read, search, timeline, resources/list and resources/read, and never reads a sibling or another folder", async () => {
    await grant("pickle", { kind: "folders", folders: ["02-ltm/projects"] });

    const inside = await tool("pickle", "memory_read", { path: TAG_PAGE });
    expect(inside.result.structuredContent).toMatchObject({ path: TAG_PAGE, content: TAGGED });
    for (const outside of [INDEX, SIBLING, DAILY]) {
      const answer = await tool("pickle", "memory_read", { path: outside });
      expect(answer.result, outside).toBeUndefined();
      expect(answer.error, outside).toMatchObject({ code: -32001, message: expect.stringContaining("outside the granted folders") });
    }
    expect((await tool("pickle", "memory_read", { path: "02-ltm/projects-archive/other.md" })).error).toMatchObject({ code: -32001, message: expect.stringContaining("outside the granted folders") });
    expect((await rpc("pickle", "resources/read", { uri: uriOf(SIBLING) })).error).toMatchObject({ code: -32001, message: expect.stringContaining("outside the granted folders") });

    const search = await tool("pickle", "memory_search", { query: "heron" });
    expect(search.result.structuredContent.hits.map(({ path: hit }: { path: string }) => hit)).toEqual([TAG_PAGE]);

    const timeline = await tool("pickle", "memory_timeline", { since: "2026-12-28", until: "2026-12-30" });
    expect(timeline.result.structuredContent.entries.map(({ path: entry }: { path: string }) => entry)).toEqual([TAG_PAGE]);

    const listed = await rpc("pickle", "resources/list");
    const listedPaths = listed.result.resources.map(({ uri }: { uri: string }) => uri.slice(`solum://memory/${ctx.memoryHub.instance() as string}/`.length));
    expect(listedPaths).toContain(TAG_PAGE);
    expect(listedPaths.every((listedPath: string) => listedPath === TAG_PAGE || listedPath.startsWith("02-ltm/projects/"))).toBe(true);
    expect(listedPaths).not.toContain(INDEX);
    expect(listedPaths).not.toContain(SIBLING);

    // The refusal is logged with the scope, never with the requested page's path or content.
    const refused = audit().filter(({ allowed, action }) => !allowed && action === "agent_service_call");
    expect(refused.length).toBeGreaterThanOrEqual(4);
    expect(refused.every(({ summary }) => summary!.includes("outside scope") && summary!.includes("scope folders 02-ltm/projects"))).toBe(true);
    expect(JSON.stringify([audit(), permissionRows()])).not.toContain(SECRET);
    expect(JSON.stringify([audit(), permissionRows()])).not.toContain("projects-archive");
    expect(JSON.stringify([audit(), permissionRows()])).not.toContain("01-xltm");
  });

  it("limits a tags scope by the front matter tags of each page across every read path", async () => {
    await grant("pickle", { kind: "tags", tags: ["#SOLUM"] });

    expect((await tool("pickle", "memory_read", { path: TAG_PAGE })).result.structuredContent).toMatchObject({ path: TAG_PAGE, content: TAGGED });
    // A line range still works for a tags scope (the whole page is read to see its front matter tags).
    expect((await tool("pickle", "memory_read", { path: TAG_PAGE, lineStart: 4, lineEnd: 4 })).result.structuredContent.content).toBe("# Solum project");
    for (const outside of [INDEX, SIBLING, DAILY]) {
      expect((await tool("pickle", "memory_read", { path: outside })).error, outside).toMatchObject({ code: -32001, message: expect.stringContaining("outside the granted tags") });
    }
    expect((await rpc("pickle", "resources/read", { uri: uriOf(INDEX) })).error).toMatchObject({ code: -32001, message: expect.stringContaining("outside the granted tags") });
    expect((await rpc("pickle", "resources/read", { uri: uriOf(TAG_PAGE) })).result.contents[0].text).toBe(TAGGED);

    const search = await tool("pickle", "memory_search", { query: "heron" });
    expect(search.result.structuredContent.hits.map(({ path: hit }: { path: string }) => hit)).toEqual([TAG_PAGE]);

    const timeline = await tool("pickle", "memory_timeline", { since: "2026-12-28", until: "2026-12-30" });
    expect(timeline.result.structuredContent.entries.map(({ path: entry }: { path: string }) => entry)).toEqual([TAG_PAGE]);

    const listed = await rpc("pickle", "resources/list");
    expect(listed.result.resources.map(({ uri }: { uri: string }) => uri)).toEqual([uriOf(TAG_PAGE)]);
  });

  /** Pages that say more about the question than the tagged one, or later than it, and that the agent may not know of. */
  const crowd = async (count: number, text: (index: number) => string, folder = "02-ltm/HIDDEN") => {
    await mkdir(path.join(ctx.memoryHub.active.rootDir, folder), { recursive: true });
    await Promise.all(Array.from({ length: count }, (_, index) => writeFile(path.join(ctx.memoryHub.active.rootDir, folder, `other-${String(index).padStart(3, "0")}.md`), text(index))));
  };
  const day = (index: number) => new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10);

  it("finds all that a tags scope covers behind 50 better hits, and says nothing of those", async () => {
    await crowd(50, () => "# Zebra\n\nzebra zebra zebra\n");
    await crowd(6, (index) => `---\ntags: [solum]\n---\n# Zoo ${index}\n\nOnce there was a zebra ${"and a lot of other things ".repeat(20)}\n`, "02-ltm/zoo");
    await grant("pickle", { kind: "tags", tags: ["solum"] });
    const search = async (limit: number) => (await tool("pickle", "memory_search", { query: "zebra", limit })).result.structuredContent;
    expect((await search(5)).hits.map(({ path: hit }: { path: string }) => hit.slice(0, 11))).toEqual(Array(5).fill("02-ltm/zoo/"));
    const all = await search(100);
    expect(all.hits).toHaveLength(6);
    expect(Object.keys(all)).toEqual(["hits"]);
    expect(JSON.stringify(all)).not.toMatch(/HIDDEN|\b50\b|\b56\b/);
    expect(await search(0)).toEqual({ hits: [] });
  });

  it("gives the newest entries with a limit, of what the agent may see, in the order of time, and says that there are older ones", async () => {
    await crowd(200, (index) => `# Log\n\n${day(index)} open entry ${index}\n`, "02-ltm/open");
    await crowd(200, (index) => `# Log\n\n${day(index + 300)} later entry\n`);
    await grant("pickle", { kind: "folders", folders: ["02-ltm/open"] });
    const list = async (args: object) => (await tool("pickle", "memory_timeline", { limit: 20, ...args })).result.structuredContent, dates = ({ entries }: { entries: { date: string }[] }) => entries.map(({ date }) => date);
    const newest = await list({});
    expect(dates(newest)).toEqual(Array.from({ length: 20 }, (_, index) => day(180 + index)));
    expect(newest.note).toMatch(/^These are the newest entries, 20 at most\. There are older ones/);
    const oldest = await list({ keep: "oldest" });
    expect(dates(oldest)).toEqual(Array.from({ length: 20 }, (_, index) => day(index)));
    expect(oldest.note).toContain("There are newer ones");
    expect(await list({ since: day(185) })).toEqual({ entries: expect.any(Array) });
    expect(JSON.stringify([newest, oldest])).not.toMatch(/HIDDEN|later entry|\b200\b|\b400\b/);

    await grant("pickle", { kind: "all" });
    expect(dates(await list({}))).toEqual(Array.from({ length: 20 }, (_, index) => day(480 + index)));
    expect((await tool("pickle", "memory_timeline", { keep: "all" })).error?.code).toBe(-32602);
    await crowd(30, (index) => `---\ntags: [solum]\n---\n# Log\n\n${day(index)} tagged entry\n`, "02-ltm/tagged");
    await grant("pickle", { kind: "tags", tags: ["solum"] });
    const tagged = await list({ until: "2026-06-01" });
    expect(dates(tagged)).toEqual(Array.from({ length: 20 }, (_, index) => day(10 + index)));
    expect(tagged.note).toContain("older ones");
  });

  it("says that a connected forest cannot be searched with some folders only, and never gives an empty list", async () => {
    const asked: string[][] = [];
    const forestDir = await mkdtemp(path.join(workspaceDir, "agent-forest-"));
    await writeFile(path.join(forestDir, "forest.toml"), "");
    await connectTestForest(ctx, forestDir, async (args) => {
      if (args[0] === "agents") return { agents: [] };
      asked.push(args);
      return { results: [{ path: "02 ltm/HIDDEN.md", sections: [{ text: "heron" }] }] };
    });
    await grant("pickle", { kind: "folders", folders: ["02 ltm/open"] });
    const { result, error } = await tool("pickle", "memory_search", { query: "heron" });
    expect(result).toBeUndefined();
    expect(error).toMatchObject({ code: -32001, message: expect.stringMatching(/cannot be searched with access to some of its pages only.*Read a page by its path.*ask the user/) });
    expect(error!.message).not.toContain("HIDDEN");
    expect(asked).toEqual([]);
    await grant("pickle", { kind: "all" });
    expect((await tool("pickle", "memory_search", { query: "heron" })).result.structuredContent.hits).toHaveLength(1);
  });

  it("names a legacy client by its agent argument when it sends no clientInfo", async () => {
    await grant("muse", { kind: "all" });
    expect((await tool(undefined, "memory_read", { path: INDEX, agent: "muse" })).result.structuredContent).toMatchObject({ path: INDEX });
    expect((await tool(undefined, "memory_search", { query: "heron", agent: "muse" })).result.structuredContent.hits.length).toBeGreaterThanOrEqual(3);
    // A client name still wins over the argument, and an unnamed call with no agent argument stays closed.
    expect((await tool("pickle", "memory_read", { path: INDEX, agent: "muse" })).error?.code).toBe(-32001);
    expect((await tool(undefined, "memory_read", { path: INDEX })).error).toMatchObject({ code: -32001, message: expect.stringContaining("must give its name") });
    expect((await rpc(undefined, "resources/list")).error).toMatchObject({ code: -32001, message: expect.stringContaining("must give its name") });

    // A stdio connection remembers the client name of its initialize for its later requests.
    const caller = {};
    await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "muse", version: "1" } } }, ctx, "stdio", undefined, undefined, caller);
    const remembered = await handleMcpRequest({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "memory_read", arguments: { path: INDEX } } }, ctx, "stdio", undefined, undefined, caller) as any;
    expect(remembered.result.structuredContent).toMatchObject({ path: INDEX });
    expect(remembered.result.structuredContent.content).toContain("Memory Forest");
    // Without an initialize it is an unnamed caller, even on stdio.
    expect(await handleMcpRequest({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "memory_read", arguments: { path: INDEX } } }, ctx, "stdio")).toMatchObject({ error: { code: -32001, message: expect.stringContaining("must give its name") } });
  });

  it("closes at once when the grant is switched off or revoked, asks again only after expiry, and discards a read revoked while it runs", async () => {
    await grant("pickle", { kind: "all" });
    expect((await tool("pickle", "memory_read", { path: INDEX })).result.structuredContent).toMatchObject({ path: INDEX });

    await ok("POST", "/api/forest-grants/pickle/disable");
    expect((await tool("pickle", "memory_read", { path: INDEX })).error).toMatchObject({ code: -32001, message: expect.stringContaining("switched off") });
    expect(await prompts()).toEqual([]);
    await ok("POST", "/api/forest-grants/pickle/enable");
    expect((await tool("pickle", "memory_read", { path: INDEX })).result.structuredContent).toMatchObject({ path: INDEX });

    // A revoke refuses the very next read and never asks the user again.
    await ok("POST", "/api/forest-grants/pickle/revoke");
    expect((await tool("pickle", "memory_read", { path: INDEX })).error).toMatchObject({ code: -32001, message: expect.stringContaining("revoked") });
    expect((await rpc("pickle", "resources/list")).error).toMatchObject({ code: -32001, message: expect.stringContaining("revoked") });
    expect(await prompts()).toEqual([]);

    // An expired grant closes and may ask once more; the agent is not asked twice.
    await grant("pickle", { kind: "all" });
    ctx.db.sqlite.prepare("UPDATE forest_read_grants SET expires_at = ? WHERE agent_id = 'pickle'").run(new Date(Date.now() - 1_000).toISOString());
    expect((await tool("pickle", "memory_read", { path: INDEX })).error).toMatchObject({ code: -32001, message: expect.stringContaining("has expired") });
    expect((await tool("pickle", "memory_search", { query: "heron" })).error).toMatchObject({ code: -32001, message: expect.stringContaining("has expired") });
    expect(await prompts()).toMatchObject([{ agentId: "pickle", state: "asked" }]);

    // Switched off while the page is being read: its content is discarded and never returned.
    await grant("pickle", { kind: "all" });
    const adapter = ctx.memoryHub.active, original = adapter.read.bind(adapter);
    adapter.read = async (...args) => {
      const page = await original(...args);
      ctx.db.sqlite.prepare("UPDATE forest_read_grants SET enabled = 0, updated_at = ? WHERE agent_id = 'pickle'").run(new Date().toISOString());
      return page;
    };
    try {
      const answer = await tool("pickle", "memory_read", { path: TAG_PAGE });
      expect(answer.result).toBeUndefined();
      expect(answer.error).toMatchObject({ code: -32001, message: expect.stringContaining("switched off") });
      expect(JSON.stringify(answer)).not.toContain(SECRET);
    } finally { adapter.read = original; }
  });
});

describe("layers as a scope (#524)", () => {
  it("keeps every kind of read to the pages of the chosen layers", async () => {
    await grant("pickle", { kind: "layers", layers: ["daily"] });
    const { result } = await tool("pickle", "memory_search", { query: "heron" });
    expect(result.structuredContent.hits.map(({ path }: { path: string }) => path)).toEqual([DAILY]);
    expect((await tool("pickle", "memory_read", { path: DAILY })).result.structuredContent.content).toContain(SECRET);
    for (const answer of [await tool("pickle", "memory_read", { path: TAG_PAGE }), await rpc("pickle", "resources/read", { uri: uriOf(SIBLING) })]) expect(answer.error).toMatchObject({ code: -32001, message: expect.stringContaining("outside the granted layers") });
    const listed = (await rpc("pickle", "resources/list")).result.resources.map(({ uri }: { uri: string }) => uri);
    expect(listed).toContain(uriOf(DAILY)); expect(listed.every((uri: string) => uri.includes("/05-daily/"))).toBe(true);
    const timeline = (await tool("pickle", "memory_timeline")).result.structuredContent.entries as { path: string }[];
    expect(timeline.every(({ path }) => path.startsWith("05-daily/"))).toBe(true);
  });

  it("lets an agent propose a change only in its layers", async () => {
    await ok("PUT", "/api/forest-grants/pickle", { scope: { kind: "layers", layers: ["ltm"] }, mode: "propose" });
    const write = (path: string) => tool("pickle", "memory_propose_write", { path, layer: "ltm", content: "2026-12-31 A line." });
    expect((await write("05-daily/2026-12-31.md")).error).toMatchObject({ code: -32001 });
    expect((await write(TAG_PAGE)).result.structuredContent.proposal).toMatchObject({ path: TAG_PAGE });
  });
});

describe("what the user can choose from (#524)", () => {
  it("lists the folders, tags and layers that the memory has now", async () => {
    const choices = await ok("GET", "/api/forest-grants/choices");
    expect(choices.folders).toEqual(expect.arrayContaining(["01-xltm", "02-ltm", "02-ltm/projects", "02-ltm/projects-archive", "05-daily"]));
    expect(choices).toMatchObject({ tags: ["solum", "work"], layers: ["xltm", "ltm", "daily"] });
    expect(choices.more).toBeUndefined();
    // Names of folders only. Nothing of a page is in it.
    expect(JSON.stringify(choices)).not.toMatch(/heron|\.md/);
  });

  it("offers only the layers of a connected forest, which gives out no list", async () => {
    const forestDir = await mkdtemp(path.join(workspaceDir, "agent-forest-"));
    await writeFile(path.join(forestDir, "forest.toml"), "");
    await connectTestForest(ctx, forestDir, async () => ({ agents: [] }));
    expect(await ok("GET", "/api/forest-grants/choices")).toEqual({ folders: [], tags: [], layers: ["xltm", "ltm", "mtm", "stm", "daily"], unlisted: true });
    // The path of such a page tells its layer too.
    await grant("pickle", { kind: "layers", layers: ["daily"] });
    expect((await tool("pickle", "memory_read", { path: "02 ltm/a.md" })).error!.message).toContain("outside the granted layers");
  });
});
