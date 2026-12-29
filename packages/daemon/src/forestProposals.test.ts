import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

/**
 * The Memory Forest proposal queue of #524 (Slice 5): a proposal from an agent with a `propose` grant waits in One DB
 * and is listed, approved or rejected over the daemon API by the user only. Approval is fail-closed (the agent's
 * grant is read again and a page that changed since the proposal is refused), atomic (`pending -> approved |
 * rejected`, a second decision is 409), and follows what the Memory Forest already decided through the generic
 * memory routes. No audit or permission log carries the page path or the proposed text.
 */

const CLIENT_INFO_KEY = "io.modelcontextprotocol/clientInfo";
const TAG_PAGE = "02-ltm/projects/solum.md", NEW_PAGE = "02-ltm/projects/new.md";
const SECRET = "the heron eats at noon";
const TAGGED = `---\ntags: [solum, work]\n---\n# Solum project\n\n2026-12-29 decided: ${SECRET} in the project page\n`;

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;
let root: string;

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-forest-proposals-"));
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  root = ctx.memoryHub.active.rootDir;
  await mkdir(path.join(root, "02-ltm", "projects"), { recursive: true });
  await writeFile(path.join(root, TAG_PAGE), TAGGED);
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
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

/** One MCP request over HTTP, naming the agent in `_meta.clientInfo`. */
async function rpc(agent: string, method: string, params: Record<string, unknown> = {}) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/mcp`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: { [CLIENT_INFO_KEY]: { name: agent, version: "1" } } } }),
  });
  return await response.json() as { result?: any; error?: { code: number; message: string } };
}

const grant = (agent: string, scope: object, mode?: "read-only" | "propose") =>
  ok("PUT", `/api/forest-grants/${encodeURIComponent(agent)}`, { scope, ...(mode !== undefined && { mode }), agentName: agent });
const propose = (agent: string, args: Record<string, unknown> = {}) =>
  rpc(agent, "tools/call", { name: "memory_propose_write", arguments: { path: NEW_PAGE, layer: "ltm", content: `# New page\n\n${SECRET}\n`, agent, authorModel: "a model", session: "s-1", ...args } });
const proposed = async (agent: string, args: Record<string, unknown> = {}) => {
  const answer = await propose(agent, args);
  expect(answer.error, JSON.stringify(answer)).toBeUndefined();
  return answer.result.structuredContent.proposal as { id: string; path: string; content: string };
};
const queue = async (query = "") => (await ok("GET", `/api/forest-proposals${query}`)) as {
  proposals: Record<string, any>[]; nextBefore?: number;
};
const audit = (limit = 500) => ctx.db.listAudit({ limit });
const rowOf = (id: string) => ctx.db.sqlite.prepare("SELECT * FROM forest_proposals WHERE proposal_id = ?").get(id) as Record<string, unknown> | undefined;
const noSecret = (value: unknown, ...paths: string[]) => {
  const text = JSON.stringify(value);
  expect(text).not.toContain(SECRET);
  for (const page of paths) expect(text).not.toContain(page);
};

describe("the Memory Forest proposal queue over the daemon API (#524)", () => {
  it("lists a propose-grant proposal as waiting and approves it as the user, once", async () => {
    await grant("pickle", { kind: "all" }, "propose");
    const proposal = await proposed("pickle");
    expect(proposal).toMatchObject({ path: NEW_PAGE, mode: "append", status: "pending", provenance: "agent_service" });

    // The queue shows it waiting, with who asked and what; nothing is written to the page yet.
    const pending = await queue("?status=pending");
    expect(pending.proposals).toMatchObject([{
      id: proposal.id, agentId: "pickle", agentName: "pickle", path: NEW_PAGE, layer: "ltm", mode: "append", content: proposal.content,
      authorModel: "a model", session: "s-1", evidenceRefs: [], status: "pending", stale: false,
    }]);
    expect(pending.proposals[0]).not.toHaveProperty("seq");
    expect(pending.nextBefore).toBeUndefined();
    expect((await queue()).proposals.map(({ id }) => id)).toEqual([proposal.id]);
    await expect(ctx.memoryHub.read(NEW_PAGE)).rejects.toMatchObject({ code: "ENOENT" });

    // The user's approve commits the change as the user's own and drops the text from the queue.
    const approved = await ok("POST", `/api/forest-proposals/${proposal.id}/approve`);
    expect(approved.revisionId).toEqual(expect.any(String));
    expect(approved.proposal).toMatchObject({ id: proposal.id, status: "approved", decidedBy: "desktop_ui" });
    expect(approved.proposal.decidedAt).toEqual(expect.any(String));
    expect(approved.proposal.content).toBeUndefined();
    expect((await ctx.memoryHub.read(NEW_PAGE)).content).toBe(proposal.content);
    expect((await queue("?status=pending")).proposals).toEqual([]);
    expect((await queue("?status=approved")).proposals).toMatchObject([{ id: proposal.id, status: "approved", decidedBy: "desktop_ui" }]);
    expect(rowOf(proposal.id)!.content).toBeNull();

    // A decided proposal cannot be decided again.
    expect((await call("POST", `/api/forest-proposals/${proposal.id}/approve`)).status).toBe(409);
    expect((await call("POST", `/api/forest-proposals/${proposal.id}/reject`)).status).toBe(409);
    expect((await ctx.memoryHub.read(NEW_PAGE)).content).toBe(proposal.content);

    // The approval is the user's own gate decision, by the proposal id only: no page path, no text.
    const approval = audit().filter(({ action, target }) => action === "memory_commit_upper" && target === proposal.id);
    expect(approval).toMatchObject([{ allowed: true, provenance: "user_direct", actor: "desktop_ui" }]);
    expect(approval[0]!.summary).toContain("agent pickle");
    noSecret(audit(1000), NEW_PAGE, TAG_PAGE);
    noSecret(ctx.db.sqlite.prepare("SELECT * FROM permission_audit").all(), NEW_PAGE, TAG_PAGE);
  });

  it("rejects a waiting proposal without writing the page, and the memory refuses it afterwards", async () => {
    await grant("pickle", { kind: "all" }, "propose");
    const proposal = await proposed("pickle", { path: TAG_PAGE, content: `- a line about ${SECRET}\n` });

    const rejected = await ok("POST", `/api/forest-proposals/${proposal.id}/reject`);
    expect(rejected.proposal).toMatchObject({ id: proposal.id, status: "rejected", decidedBy: "desktop_ui" });
    expect(rejected.proposal.content).toBeUndefined();
    expect((await ctx.memoryHub.read(TAG_PAGE)).content).toBe(TAGGED);
    expect(rowOf(proposal.id)!.content).toBeNull();
    expect((await queue("?status=pending")).proposals).toEqual([]);
    expect((await queue("?status=rejected")).proposals).toMatchObject([{ id: proposal.id, status: "rejected" }]);

    // Neither the generic memory routes nor the queue approve a rejected proposal.
    expect((await call("POST", "/api/memory/commit", { proposalId: proposal.id })).status).toBe(409);
    expect((await call("POST", `/api/forest-proposals/${proposal.id}/approve`)).status).toBe(409);
    expect((await call("POST", `/api/forest-proposals/${proposal.id}/reject`)).status).toBe(409);
    expect((await ctx.memoryHub.read(TAG_PAGE)).content).toBe(TAGGED);
    // Nothing of the queue's own audit names the page or its text (the generic commit route above does name the page it was given).
    noSecret(audit(1000).filter(({ target }) => target !== TAG_PAGE), TAG_PAGE);
  });

  it("re-checks the agent's grant at approval: a revoked, switched off, expired, read-only or narrowed grant is refused and the proposal stays waiting", async () => {
    await grant("pickle", { kind: "folders", folders: ["02-ltm/projects"] }, "propose");
    const proposal = await proposed("pickle", { path: TAG_PAGE, content: `- a line about ${SECRET}\n` });
    const approve = () => call("POST", `/api/forest-proposals/${proposal.id}/approve`);

    // Narrowed while it waited: the page is outside the grant now.
    await grant("pickle", { kind: "folders", folders: ["05-daily"] }, "propose");
    let answer = await approve();
    expect(answer.status).toBe(403);
    expect(answer.data.error).toContain("outside the granted folders");
    expect(rowOf(proposal.id)!.status).toBe("pending");

    // Switched off, revoked, read-only, expired: each refuses on its own.
    await grant("pickle", { kind: "all" }, "propose");
    await ok("POST", "/api/forest-grants/pickle/disable");
    answer = await approve();
    expect(answer.status).toBe(403);
    expect(answer.data.error).toContain("switched off");
    await ok("POST", "/api/forest-grants/pickle/enable");
    await ok("POST", "/api/forest-grants/pickle/revoke");
    answer = await approve();
    expect(answer.status).toBe(403);
    expect(answer.data.error).toContain("revoked");
    await grant("pickle", { kind: "all" }, "read-only");
    answer = await approve();
    expect(answer.status).toBe(403);
    expect(answer.data.error).toContain("may only read");
    await grant("pickle", { kind: "all" }, "propose");
    ctx.db.sqlite.prepare("UPDATE forest_read_grants SET expires_at = ? WHERE agent_id = 'pickle'").run(new Date(Date.now() - 1_000).toISOString());
    answer = await approve();
    expect(answer.status).toBe(403);
    expect(answer.data.error).toContain("expired");

    // None of the refusals wrote the page or moved the row, and the refusals are audited by id and outcome word only.
    expect((await ctx.memoryHub.read(TAG_PAGE)).content).toBe(TAGGED);
    expect(rowOf(proposal.id)!.status).toBe("pending");
    const refused = audit().filter(({ action, target, allowed }) => action === "memory_commit_upper" && target === proposal.id && !allowed);
    expect(refused).toHaveLength(5);
    expect(refused.every(({ summary }) => summary!.includes("was not approved") && summary!.includes("agent pickle"))).toBe(true);
    expect(refused.map(({ summary }) => summary).join(" ")).toContain("outside scope");
    noSecret(refused, TAG_PAGE, "02-ltm/projects");

    // A new explicit yes opens it again, and the user's approval goes through.
    await grant("pickle", { kind: "folders", folders: ["02-ltm/projects"] }, "propose");
    answer = await approve();
    expect(answer.status, JSON.stringify(answer.data)).toBe(200);
    expect((await ctx.memoryHub.read(TAG_PAGE)).content).toBe(`${TAGGED}- a line about ${SECRET}\n`);
  });

  it("refuses a stale proposal with 409 and lists it as stale; reject still works", async () => {
    await grant("pickle", { kind: "all" }, "propose");
    const proposal = await proposed("pickle", { path: TAG_PAGE, content: `- a line about ${SECRET}\n` });
    // The page changes elsewhere while the proposal waits.
    const changed = `${TAGGED}- written in another editor\n`;
    await writeFile(path.join(root, TAG_PAGE), changed);

    expect((await queue("?status=pending")).proposals).toMatchObject([{ id: proposal.id, stale: true }]);
    const answer = await call("POST", `/api/forest-proposals/${proposal.id}/approve`);
    expect(answer.status).toBe(409);
    expect(answer.data.error).toContain("changed since this proposal was made");
    expect((await ctx.memoryHub.read(TAG_PAGE)).content).toBe(changed);
    expect(rowOf(proposal.id)!.status).toBe("pending");

    const rejected = await ok("POST", `/api/forest-proposals/${proposal.id}/reject`);
    expect(rejected.proposal).toMatchObject({ id: proposal.id, status: "rejected" });
    expect((await ctx.memoryHub.read(TAG_PAGE)).content).toBe(changed);
  });

  it("pages the queue by cursor, validates the query and answers unknown ids with 404", async () => {
    await grant("pickle", { kind: "all" }, "propose");
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await proposed("pickle", { path: `02-ltm/projects/p${i}.md`, content: `# Page ${i}\n\n${SECRET}\n` })).id);

    const first = await queue("?status=pending&limit=2");
    expect(first.proposals.map(({ id }) => id)).toEqual([ids[4], ids[3]]);
    expect(first.nextBefore).toEqual(expect.any(Number));
    const second = await queue(`?status=pending&limit=2&before=${first.nextBefore}`);
    expect(second.proposals.map(({ id }) => id)).toEqual([ids[2], ids[1]]);
    const third = await queue(`?status=pending&limit=2&before=${second.nextBefore}`);
    expect(third.proposals.map(({ id }) => id)).toEqual([ids[0]]);
    expect(third.nextBefore).toBeUndefined();

    for (const bad of ["?status=done", "?limit=-1", "?before=abc", "?before=1.5"]) {
      expect((await call("GET", `/api/forest-proposals${bad}`)).status, bad).toBe(400);
    }
    expect((await call("POST", "/api/forest-proposals/nope/approve")).status).toBe(404);
    expect((await call("POST", "/api/forest-proposals/nope/reject")).status).toBe(404);

    // Only the queue answers here: a proposal the user made through the generic memory API is not a queue row.
    const userProposal = await ok("POST", "/api/memory/propose", { path: "02-ltm/projects/user.md", layer: "ltm", content: `# Mine\n\n${SECRET}\n` });
    expect((await call("POST", `/api/forest-proposals/${userProposal.proposal.id}/approve`)).status).toBe(404);
    expect((await queue("?status=pending")).proposals).toHaveLength(5);
  });

  it("follows a decision made through the generic memory routes and never shows it as waiting", async () => {
    await grant("pickle", { kind: "all" }, "propose");
    const first = await proposed("pickle", { path: "02-ltm/projects/a.md", content: `# A\n\n${SECRET}\n` });
    const second = await proposed("pickle", { path: "02-ltm/projects/b.md", content: `# B\n\n${SECRET}\n` });

    await ok("POST", "/api/memory/commit", { proposalId: first.id });
    await ok("POST", "/api/memory/reject", { proposalId: second.id });

    expect((await queue("?status=pending")).proposals).toEqual([]);
    expect((await queue("?status=approved")).proposals).toMatchObject([{ id: first.id, status: "approved", decidedBy: "memory_forest" }]);
    expect((await queue("?status=approved")).proposals[0]!.content).toBeUndefined();
    expect((await queue("?status=rejected")).proposals).toMatchObject([{ id: second.id, status: "rejected", decidedBy: "memory_forest" }]);
    expect((await call("POST", `/api/forest-proposals/${first.id}/approve`)).status).toBe(409);
    expect((await call("POST", `/api/forest-proposals/${second.id}/approve`)).status).toBe(409);
    expect((await call("POST", `/api/forest-proposals/${second.id}/reject`)).status).toBe(409);
  });

  it("approves and rejects a waiting Memory Forest proposal while another memory is in use, and queues nothing of that other memory", async () => {
    await grant("pickle", { kind: "all" }, "propose");
    const waiting = await proposed("pickle");
    await ok("POST", "/api/memory/switch", { kind: "llm-wiki" });

    // A proposal of the other memory is not a Memory Forest queue row.
    expect((await propose("pickle", { path: "topics/a.md", layer: "wiki", content: `# A\n\n${SECRET}\n` })).error).toBeUndefined();
    expect((await queue("?status=pending")).proposals.map(({ id }) => id)).toEqual([waiting.id]);

    // The forest's own proposal is approved through the forest, not the memory in use.
    const approved = await ok("POST", `/api/forest-proposals/${waiting.id}/approve`);
    expect(approved.proposal).toMatchObject({ id: waiting.id, status: "approved" });
    expect((await ctx.memoryHub.getAdapter("memory-forest").read(NEW_PAGE)).content).toBe(waiting.content);
    expect((await queue("?status=pending")).proposals).toEqual([]);
  });

  it("re-checks a tags scope by the front matter the change would leave, and lets a revoked agent's proposal be rejected", async () => {
    await grant("pickle", { kind: "tags", tags: ["solum"] }, "propose");
    const tagged = await proposed("pickle", { path: TAG_PAGE, content: `- a line about ${SECRET}\n` });
    const onlySolum = await proposed("pickle", { path: "02-ltm/projects/solum-only.md", content: `---\ntags: [solum]\n---\n# Only solum\n\n${SECRET}\n` });

    // The grant now covers only "work": the append to the page that also carries [work] stays in scope, the other
    // page (which the change would leave with [solum] alone) does not.
    await grant("pickle", { kind: "tags", tags: ["work"] }, "propose");
    expect((await call("POST", `/api/forest-proposals/${onlySolum.id}/approve`)).status).toBe(403);
    expect((await ok("POST", `/api/forest-proposals/${tagged.id}/approve`)).proposal).toMatchObject({ status: "approved" });
    expect((await ctx.memoryHub.read(TAG_PAGE)).content).toBe(`${TAGGED}- a line about ${SECRET}\n`);

    // A revoked grant refuses the approval, but the user can still reject what waits.
    await ok("POST", "/api/forest-grants/pickle/revoke");
    expect((await call("POST", `/api/forest-proposals/${onlySolum.id}/approve`)).status).toBe(403);
    expect((await ok("POST", `/api/forest-proposals/${onlySolum.id}/reject`)).proposal).toMatchObject({ status: "rejected" });
    await expect(ctx.memoryHub.read("02-ltm/projects/solum-only.md")).rejects.toMatchObject({ code: "ENOENT" });
  });

});
