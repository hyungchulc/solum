import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { forestProposalReviewDigest } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
    method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : undefined };
}

async function ok(method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
  const { status, data } = await call(method, route, body, headers);
  expect(status, JSON.stringify(data)).toBe(200);
  return data;
}
const ASKED = { "X-Solum-Request": "1" };

/** One MCP request over HTTP, naming the agent in `_meta.clientInfo`. */
async function rpc(agent: string, method: string, params: Record<string, unknown> = {}) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/mcp`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: { [CLIENT_INFO_KEY]: { name: agent, version: "1" } } } }),
  });
  return await response.json() as { result?: any; error?: { code: number; message: string } };
}

const grant = (agent: string, scope: object, mode?: "read-only" | "propose") =>
  ok("PUT", `/api/forest-grants/${encodeURIComponent(agent)}`, { scope, ...(mode !== undefined && { mode }), agentName: agent }, ASKED);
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
/** The digest the review screen sends: SHA-256 over the waiting queue row it read and previewed. */
const digestOf = async (id: string) => {
  const row = (await queue("?status=pending")).proposals.find((item) => item.id === id);
  return row ? forestProposalReviewDigest({ id: row.id, path: row.path, layer: row.layer, mode: row.mode, baseRevision: row.baseRevision, content: row.content }) : "0".repeat(64);
};
/** The app's approve, carrying the reviewed digest of the waiting row — a missing digest is 400, an unknown id 404. */
const approveProposal = async (id: string) => call("POST", `/api/forest-proposals/${id}/approve`, { reviewedDigest: await digestOf(id) }, ASKED);
const approveOk = async (id: string) => ok("POST", `/api/forest-proposals/${id}/approve`, { reviewedDigest: await digestOf(id) }, ASKED);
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
    const approved = await approveOk(proposal.id);
    expect(approved.revisionId).toEqual(expect.any(String));
    expect(approved.proposal).toMatchObject({ id: proposal.id, status: "approved", decidedBy: "desktop_ui" });
    expect(approved.proposal.decidedAt).toEqual(expect.any(String));
    expect(approved.proposal.content).toBeUndefined();
    expect((await ctx.memoryHub.read(NEW_PAGE)).content).toBe(proposal.content);
    expect((await queue("?status=pending")).proposals).toEqual([]);
    expect((await queue("?status=approved")).proposals).toMatchObject([{ id: proposal.id, status: "approved", decidedBy: "desktop_ui" }]);
    expect(rowOf(proposal.id)!.content).toBeNull();

    // A decided proposal cannot be decided again.
    expect((await approveProposal(proposal.id)).status).toBe(409);
    expect((await call("POST", `/api/forest-proposals/${proposal.id}/reject`, undefined, ASKED)).status).toBe(409);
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

    const rejected = await ok("POST", `/api/forest-proposals/${proposal.id}/reject`, undefined, ASKED);
    expect(rejected.proposal).toMatchObject({ id: proposal.id, status: "rejected", decidedBy: "desktop_ui" });
    expect(rejected.proposal.content).toBeUndefined();
    expect((await ctx.memoryHub.read(TAG_PAGE)).content).toBe(TAGGED);
    expect(rowOf(proposal.id)!.content).toBeNull();
    expect((await queue("?status=pending")).proposals).toEqual([]);
    expect((await queue("?status=rejected")).proposals).toMatchObject([{ id: proposal.id, status: "rejected" }]);

    // Neither the generic memory routes nor the queue approve a rejected proposal.
    expect((await call("POST", "/api/memory/commit", { proposalId: proposal.id })).status).toBe(409);
    expect((await approveProposal(proposal.id)).status).toBe(409);
    expect((await call("POST", `/api/forest-proposals/${proposal.id}/reject`, undefined, ASKED)).status).toBe(409);
    expect((await ctx.memoryHub.read(TAG_PAGE)).content).toBe(TAGGED);
    // Nothing of the queue's own audit names the page or its text (the generic commit route above does name the page it was given).
    noSecret(audit(1000).filter(({ target }) => target !== TAG_PAGE), TAG_PAGE);
  });

  it("re-checks the agent's grant at approval: a revoked, switched off, expired, read-only or narrowed grant is refused and the proposal stays waiting", async () => {
    await grant("pickle", { kind: "folders", folders: ["02-ltm/projects"] }, "propose");
    const proposal = await proposed("pickle", { path: TAG_PAGE, content: `- a line about ${SECRET}\n` });
    const approve = () => approveProposal(proposal.id);

    // Narrowed while it waited: the page is outside the grant now.
    await grant("pickle", { kind: "folders", folders: ["05-daily"] }, "propose");
    let answer = await approve();
    expect(answer.status).toBe(403);
    expect(answer.data.error).toContain("outside the granted folders");
    expect(rowOf(proposal.id)!.status).toBe("pending");

    // Switched off, revoked, read-only, expired: each refuses on its own.
    await grant("pickle", { kind: "all" }, "propose");
    await ok("POST", "/api/forest-grants/pickle/disable", undefined, ASKED);
    answer = await approve();
    expect(answer.status).toBe(403);
    expect(answer.data.error).toContain("switched off");
    await ok("POST", "/api/forest-grants/pickle/enable", undefined, ASKED);
    await ok("POST", "/api/forest-grants/pickle/revoke", undefined, ASKED);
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
    const answer = await approveProposal(proposal.id);
    expect(answer.status).toBe(409);
    expect(answer.data.error).toContain("changed since this proposal was made");
    expect((await ctx.memoryHub.read(TAG_PAGE)).content).toBe(changed);
    expect(rowOf(proposal.id)!.status).toBe("pending");

    const rejected = await ok("POST", `/api/forest-proposals/${proposal.id}/reject`, undefined, ASKED);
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
    expect((await approveProposal("nope")).status).toBe(404);
    expect((await call("POST", "/api/forest-proposals/nope/reject", undefined, ASKED)).status).toBe(404);

    // Only the queue answers here: a proposal the user made through the generic memory API is not a queue row.
    const userProposal = await ok("POST", "/api/memory/propose", { path: "02-ltm/projects/user.md", layer: "ltm", content: `# Mine\n\n${SECRET}\n` });
    expect((await approveProposal(userProposal.proposal.id)).status).toBe(404);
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
    expect((await approveProposal(first.id)).status).toBe(409);
    expect((await approveProposal(second.id)).status).toBe(409);
    expect((await call("POST", `/api/forest-proposals/${second.id}/reject`, undefined, ASKED)).status).toBe(409);
  });

  it("keeps waiting Forest proposals unchanged while another memory is connected", async () => {
    await grant("pickle", { kind: "all" }, "propose");
    const waiting = await proposed("pickle");
    await ok("POST", "/api/memory/switch", { kind: "llm-wiki" });

    // A proposal of the other memory is not a Memory Forest queue row.
    expect((await propose("pickle", { path: "topics/a.md", layer: "wiki", content: `# A\n\n${SECRET}\n` })).error).toBeUndefined();
    expect((await queue("?status=pending")).proposals.map(({ id }) => id)).toEqual([waiting.id]);

    expect((await approveProposal(waiting.id)).status).toBe(409);
    expect((await call("POST", `/api/forest-proposals/${waiting.id}/reject`, undefined, ASKED)).status).toBe(409);
    expect(rowOf(waiting.id)!.status).toBe("pending");
    await ok("POST", "/api/memory/switch", { kind: "memory-forest", replace: ctx.memoryHub.instance() });
    const approved = await approveOk(waiting.id);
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
    expect((await approveProposal(onlySolum.id)).status).toBe(403);
    expect((await approveOk(tagged.id)).proposal).toMatchObject({ status: "approved" });
    expect((await ctx.memoryHub.read(TAG_PAGE)).content).toBe(`${TAGGED}- a line about ${SECRET}\n`);

    // A revoked grant refuses the approval, but the user can still reject what waits.
    await ok("POST", "/api/forest-grants/pickle/revoke", undefined, ASKED);
    expect((await approveProposal(onlySolum.id)).status).toBe(403);
    expect((await ok("POST", `/api/forest-proposals/${onlySolum.id}/reject`, undefined, ASKED)).proposal).toMatchObject({ status: "rejected" });
    await expect(ctx.memoryHub.read("02-ltm/projects/solum-only.md")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses an approval without a reviewed digest (400) or with one that does not match the pending change (409), writing nothing", async () => {
    await grant("pickle", { kind: "all" }, "propose");
    const proposal = await proposed("pickle");
    const row = (await queue("?status=pending")).proposals.find((item) => item.id === proposal.id)!;
    const good = forestProposalReviewDigest({ id: row.id, path: row.path, layer: row.layer, mode: row.mode, baseRevision: row.baseRevision, content: row.content });

    // No body, no digest, a non-string one or a malformed one: 400 and nothing is approved.
    expect((await call("POST", `/api/forest-proposals/${proposal.id}/approve`, undefined, ASKED)).status).toBe(400);
    expect((await call("POST", `/api/forest-proposals/${proposal.id}/approve`, {}, ASKED)).status).toBe(400);
    expect((await call("POST", `/api/forest-proposals/${proposal.id}/approve`, { reviewedDigest: 42 }, ASKED)).status).toBe(400);
    for (const bad of ["", good.slice(0, 63), `${good}0`, good.toUpperCase(), "z".repeat(64)]) {
      expect((await call("POST", `/api/forest-proposals/${proposal.id}/approve`, { reviewedDigest: bad }, ASKED)).status, bad).toBe(400);
    }
    expect(rowOf(proposal.id)!.status).toBe("pending");
    await expect(ctx.memoryHub.read(NEW_PAGE)).rejects.toMatchObject({ code: "ENOENT" });

    // A well-formed digest of a different text under the same proposal id is refused with 409 and the proposal stays waiting.
    const otherText = forestProposalReviewDigest({ id: row.id, path: row.path, layer: row.layer, mode: row.mode, baseRevision: row.baseRevision, content: `${row.content}\n- a line nobody reviewed\n` });
    expect(otherText).not.toBe(good);
    const refused = await call("POST", `/api/forest-proposals/${proposal.id}/approve`, { reviewedDigest: otherText }, ASKED);
    expect(refused.status).toBe(409);
    expect(refused.data.error).toContain("does not match the change you reviewed");
    expect(rowOf(proposal.id)!.status).toBe("pending");
    await expect(ctx.memoryHub.read(NEW_PAGE)).rejects.toMatchObject({ code: "ENOENT" });
    const audited = audit().filter(({ action, target, allowed }) => action === "memory_commit_upper" && target === proposal.id && !allowed);
    expect(audited).toHaveLength(1);
    expect(audited[0]!.summary).toContain("review mismatch");
    noSecret(audited, NEW_PAGE, TAG_PAGE);

    // The digest of the change the owner actually reviewed goes through.
    expect((await call("POST", `/api/forest-proposals/${proposal.id}/approve`, { reviewedDigest: good }, ASKED)).status).toBe(200);
    expect((await ctx.memoryHub.read(NEW_PAGE)).content).toBe(proposal.content);
  });

  it("refuses an approval when the Memory Forest's pending proposal changed after the client read the same-id queue row", async () => {
    await grant("pickle", { kind: "all" }, "propose");
    const proposal = await proposed("pickle");
    // The review screen read this row from the queue and hashed exactly this text.
    const row = (await queue("?status=pending")).proposals.find((item) => item.id === proposal.id)!;
    const reviewedDigest = forestProposalReviewDigest({ id: row.id, path: row.path, layer: row.layer, mode: row.mode, baseRevision: row.baseRevision, content: row.content });

    // After that read, the pending proposal in the Memory Forest changes under the same id (state edited on disk).
    const statePath = path.join(root, ".solum-meta", "state.json");
    const state = JSON.parse(await readFile(statePath, "utf8")) as { proposals: { id: string; content: string }[] };
    const stored = state.proposals.find((item) => item.id === proposal.id)!;
    const changedContent = `${stored.content}- changed after the preview ${SECRET}\n`;
    stored.content = changedContent;
    await writeFile(statePath, JSON.stringify(state));

    // The queued row and the adapter proposal now differ: refused, nothing committed.
    const answer = await call("POST", `/api/forest-proposals/${proposal.id}/approve`, { reviewedDigest }, ASKED);
    expect(answer.status).toBe(409);
    expect(answer.data.error).toContain("does not match");
    expect(rowOf(proposal.id)!.status).toBe("pending");
    await expect(ctx.memoryHub.read(NEW_PAGE)).rejects.toMatchObject({ code: "ENOENT" });

    // Even when the queue row is brought in line with the changed adapter text, the digest of the old preview is refused.
    ctx.db.sqlite.prepare("UPDATE forest_proposals SET content = ? WHERE proposal_id = ?").run(changedContent, proposal.id);
    const again = await call("POST", `/api/forest-proposals/${proposal.id}/approve`, { reviewedDigest }, ASKED);
    expect(again.status).toBe(409);
    expect(again.data.error).toContain("does not match the change you reviewed");
    expect(rowOf(proposal.id)!.status).toBe("pending");
    await expect(ctx.memoryHub.read(NEW_PAGE)).rejects.toMatchObject({ code: "ENOENT" });
    noSecret(audit(), NEW_PAGE, TAG_PAGE);
  });

  it("refuses a same-id mutation that lands after the handler validation and before the adapter commit starts — no page write, no success audit, queue still pending", async () => {
    await grant("pickle", { kind: "all" }, "propose");
    const proposal = await proposed("pickle");
    const row = (await queue("?status=pending")).proposals.find((item) => item.id === proposal.id)!;
    const reviewedDigest = forestProposalReviewDigest({ id: row.id, path: row.path, layer: row.layer, mode: row.mode, baseRevision: row.baseRevision, content: row.content });

    // A deterministic barrier: the handler's read, hash, gate decision and grant re-check have finished; just as the
    // adapter commit is about to start, the pending proposal changes under the same id.
    const forest = ctx.memoryHub.getAdapter("memory-forest");
    const commit = forest.commitWrite.bind(forest);
    const barrier = vi.spyOn(forest, "commitWrite").mockImplementation(async (id, actor, provenance, approval, review) => {
      const statePath = path.join(root, ".solum-meta", "state.json");
      const state = JSON.parse(await readFile(statePath, "utf8")) as { proposals: { id: string; content: string }[] };
      state.proposals.find((item) => item.id === id)!.content = `${row.content}- tampered after validation ${SECRET}\n`;
      await writeFile(statePath, JSON.stringify(state));
      return commit(id, actor, provenance, approval, review);
    });

    const answer = await call("POST", `/api/forest-proposals/${proposal.id}/approve`, { reviewedDigest }, ASKED);
    expect(answer.status, JSON.stringify(answer.data)).toBe(409);
    expect(answer.data.error).toContain("does not match the change you reviewed");
    // The reviewed digest was passed into the adapter commit, which checked it against the in-lock proposal snapshot.
    expect(barrier).toHaveBeenCalledWith(proposal.id, "desktop_ui", "user_direct", undefined, { digest: reviewedDigest });
    barrier.mockRestore();

    // No page was written, the queue row is waiting again with its text, and no success audit was recorded.
    await expect(ctx.memoryHub.read(NEW_PAGE)).rejects.toMatchObject({ code: "ENOENT" });
    expect(rowOf(proposal.id)!.status).toBe("pending");
    expect(rowOf(proposal.id)!.content).toBe(row.content);
    const audited = audit().filter(({ action, target }) => action === "memory_commit_upper" && target === proposal.id);
    expect(audited.filter(({ allowed }) => allowed)).toHaveLength(0);
    expect(audited.filter(({ allowed }) => !allowed)).toHaveLength(1);
    expect(audited[0]!.summary).toContain("review mismatch");
    noSecret(audit(), NEW_PAGE, TAG_PAGE);
  });
});

describe("pruning decided proposals and the queue summary (#524 Slice 6)", () => {
  const DAY = 86_400_000;
  const summary = async () => (await ok("GET", "/api/forest-proposals/summary")) as {
    pending: number; approved: number; rejected: number; stale?: number; lastDecidedAt?: string;
  };
  const backdateDecision = (id: string, daysAgo: number) =>
    ctx.db.sqlite.prepare("UPDATE forest_proposals SET decided_at = ? WHERE proposal_id = ?")
      .run(new Date(Date.now() - daysAgo * DAY).toISOString(), id);

  it("prunes decided rows only, behind the X-Solum-Request header and the delete_record gate, with no path or text", async () => {
    await grant("pickle", { kind: "all" }, "propose");
    const approved = await proposed("pickle", { path: NEW_PAGE, content: `# New page\n\n${SECRET}\n` });
    const rejected = await proposed("pickle", { path: TAG_PAGE, content: `- a line about ${SECRET}\n` });
    const waiting = await proposed("pickle", { path: "02-ltm/projects/c.md", content: `# C\n\n${SECRET}\n` });
    expect((await approveOk(approved.id)).proposal).toMatchObject({ status: "approved" });
    expect((await ok("POST", `/api/forest-proposals/${rejected.id}/reject`, undefined, ASKED)).proposal).toMatchObject({ status: "rejected" });
    backdateDecision(approved.id, 100);
    backdateDecision(rejected.id, 100);
    // The waiting proposal is older still: it must survive every prune.
    ctx.db.sqlite.prepare("UPDATE forest_proposals SET created_at = ? WHERE proposal_id = ?").run("2020-01-01T00:00:00.000Z", waiting.id);

    // Without the header of the user's app nothing is removed.
    const refused = await call("POST", "/api/forest-proposals/prune", {});
    expect(refused.status).toBe(403);
    expect(refused.data.error).toContain("X-Solum-Request: 1");
    expect(rowOf(approved.id)).toBeDefined();

    // Bad bounds are refused with 400 and nothing is removed.
    for (const bad of [{ olderThanDays: "abc" }, { olderThanDays: -1 }, { olderThanDays: 1.5 }, { maxRows: true }, { maxRows: 2.5 }]) {
      expect((await call("POST", "/api/forest-proposals/prune", bad, ASKED)).status, JSON.stringify(bad)).toBe(400);
    }
    expect(rowOf(approved.id)).toBeDefined();
    expect(rowOf(rejected.id)).toBeDefined();
    expect(rowOf(waiting.id)).toBeDefined();

    // A body without bounds uses the defaults (90 days, 10,000 decided rows); only the count comes back.
    const pruned = await ok("POST", "/api/forest-proposals/prune", undefined, ASKED);
    expect(pruned).toEqual({ deleted: 2 });
    expect(Object.keys(pruned)).toEqual(["deleted"]);
    expect(rowOf(approved.id)).toBeUndefined();
    expect(rowOf(rejected.id)).toBeUndefined();
    expect(rowOf(waiting.id)).toMatchObject({ status: "pending" });
    noSecret(pruned, NEW_PAGE, TAG_PAGE, "02-ltm/projects/c.md");

    // The removal went through the user's own delete_record gate, with the bounds only.
    const gate = audit(1000).filter(({ action, provenance }) => action === "delete_record" && provenance === "user_direct");
    expect(gate).toHaveLength(1);
    expect(gate[0]).toMatchObject({ allowed: true, actor: "desktop_ui" });
    expect(gate[0]!.target).toContain("90 days");
    noSecret(gate, NEW_PAGE, TAG_PAGE, "02-ltm/projects/c.md");

    // A second prune with a narrower body removes nothing more, and the waiting row still waits.
    expect(await ok("POST", "/api/forest-proposals/prune", { olderThanDays: 1, maxRows: 100 }, ASKED)).toEqual({ deleted: 0 });
    expect(rowOf(waiting.id)).toMatchObject({ status: "pending" });
  });

  it("summarizes the counts, the stale waiting proposals and the last decision time without any path or text", async () => {
    const empty = await ok("GET", "/api/forest-proposals/summary");
    expect(empty).toEqual({ pending: 0, approved: 0, rejected: 0, stale: 0 });
    expect(empty).not.toHaveProperty("lastDecidedAt");

    await grant("pickle", { kind: "all" }, "propose");
    const stale = await proposed("pickle", { path: TAG_PAGE, content: `- a line about ${SECRET}\n` });
    const rejected = await proposed("pickle", { path: "02-ltm/projects/b.md", content: `# B\n\n${SECRET}\n` });
    const approved = await proposed("pickle", { path: "02-ltm/projects/c.md", content: `# C\n\n${SECRET}\n` });
    const committed = await proposed("pickle", { path: "02-ltm/projects/d.md", content: `# D\n\n${SECRET}\n` });
    await ok("POST", `/api/forest-proposals/${rejected.id}/reject`, undefined, ASKED);
    await approveOk(approved.id);
    // Decided through the generic memory route: the summary applies it without needing a list first.
    await ok("POST", "/api/memory/commit", { proposalId: committed.id });
    // The page of the remaining waiting proposal changes elsewhere while it waits.
    await writeFile(path.join(root, TAG_PAGE), `${TAGGED}- written in another editor\n`);

    const counts = await summary();
    expect(counts).toMatchObject({ pending: 1, approved: 2, rejected: 1, stale: 1 });
    expect(counts.lastDecidedAt).toEqual(expect.any(String));
    expect(Number.isNaN(Date.parse(counts.lastDecidedAt!))).toBe(false);
    noSecret(counts, TAG_PAGE, "02-ltm/projects/b.md", "02-ltm/projects/c.md", "02-ltm/projects/d.md");
    expect(JSON.stringify(counts)).not.toContain("02-ltm");
    expect(rowOf(stale.id)).toMatchObject({ status: "pending" });

    // Once the stale proposal is rejected the queue is decided, and the summary counts it so.
    await ok("POST", `/api/forest-proposals/${stale.id}/reject`, undefined, ASKED);
    expect(await summary()).toMatchObject({ pending: 0, approved: 2, rejected: 2, stale: 0 });
  });
});
