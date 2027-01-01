import {
  assertExecutionAllowed, evaluateExecutionGate, ForestProposals, FOREST_PROPOSAL_LIMITS, FOREST_PROPOSAL_PRUNE_LIMITS, FOREST_PROPOSAL_STATUSES,
  forestProposalReviewDigest, type ForestPage, type ForestProposal, type MemoryAdapter, type MemoryProposal, type OneDb,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { closedReason, pageAt, type ForestAgent, type ForestOutcome } from "./forestAccess.js";
import { forestGrantsOf } from "./forestGrants.js";
import { HttpError } from "./refuse.js";
import { optCount, optEnum, optString, type Input } from "./validate.js";

/**
 * The daemon's part of the Memory Forest proposal queue (#524, Slice 5). An agent with a `propose` grant asks for a
 * page change with MCP `memory_propose_write`; the proposal is created in the Memory Forest and recorded here as a
 * waiting row of `forest_proposals` in One DB. The user then lists the queue (cursor pages, optionally by status),
 * approves one (the change is committed to the Memory Forest with the user's own yes) or rejects one.
 *
 * Only these user routes decide a proposal: an agent cannot approve its own (`memory_commit_write` stays denied), and
 * the proposal stays pending in the Memory Forest until the user says yes here or through the generic memory routes —
 * a decision made there is applied to the row by `ForestProposals.syncFromMemory`, so the queue never shows a decided
 * proposal as waiting. `GET /api/forest-proposals/summary` gives the counts and the last decision time for a badge,
 * and `POST /api/forest-proposals/prune` removes old decided rows only — a waiting proposal is never deleted.
 * Approval is fail-closed: the agent's grant is read again (active, `propose` mode, the page
 * still inside its scope), and the page must not have changed since the proposal was made. The state change itself is
 * atomic (`pending -> approved | rejected`), so the same proposal cannot be approved twice.
 *
 * Nothing here writes a page path, page text or secret into a log: the audit entries name the proposal id, the agent
 * and the outcome word only.
 */

const UI_ACTOR = "desktop_ui";
const FOREST_KIND = "memory-forest" as const;

interface ProposalCall {
  ctx: SolumContext;
  params: string[];
  query: Input;
  body: Input;
  /** The request has the `X-Solum-Request: 1` header of `startsPrograms`. */
  asked: boolean;
}

const DAY_MS = 86_400_000;
const DEFAULT_OLDER_THAN_DAYS = FOREST_PROPOSAL_PRUNE_LIMITS.olderThanMs.default / DAY_MS;
const MIN_OLDER_THAN_DAYS = FOREST_PROPOSAL_PRUNE_LIMITS.olderThanMs.min / DAY_MS;
const MAX_OLDER_THAN_DAYS = FOREST_PROPOSAL_PRUNE_LIMITS.olderThanMs.max / DAY_MS;

/** One store per workspace database: it creates `forest_proposals` the first time the database needs it. */
const stores = new WeakMap<OneDb, ForestProposals>();
export function forestProposalsOf(db: OneDb): ForestProposals {
  let store = stores.get(db);
  if (!store) { store = new ForestProposals(db); stores.set(db, store); }
  return store;
}

/** The Memory Forest that the proposals belong to. Pending decisions wait until that memory is connected again. */
function forestAdapter(ctx: SolumContext): MemoryAdapter {
  reachableForest(ctx);
  return ctx.memoryHub.active;
}

/** A connected Memory Forest folder that cannot be reached now refuses the request, as every other memory write does. */
function reachableForest(ctx: SolumContext) {
  if (ctx.memoryHub.activeKind !== FOREST_KIND) throw new HttpError(409, "Connect Memory Forest to review these proposals.");
  const dir = ctx.memoryHub.unavailableDir(FOREST_KIND);
  if (dir) throw new HttpError(409, `The connected Memory Forest folder cannot be reached: ${dir}. Make it available again or connect another one.`);
}

/** One proposal for the API: the row without its internal seq. */
function proposalView({ seq: _seq, ...proposal }: ForestProposal) {
  return proposal;
}

/**
 * Records a proposal that MCP `memory_propose_write` just made in Memory Forest, so that it waits in the queue too.
 * Any other memory, or a proposal the memory already settled, is not a queue row. A queue that cannot be written is
 * no error for the agent: the proposal itself is in the Memory Forest either way (the same as the audit log).
 */
export function recordForestProposal(ctx: Pick<SolumContext, "db">, proposal: MemoryProposal, agent: ForestAgent): void {
  if (proposal.system !== FOREST_KIND || proposal.status !== "pending") return;
  try {
    forestProposalsOf(ctx.db).enqueue({
      id: proposal.id, agentId: agent.id, agentName: agent.name, path: proposal.path, layer: proposal.layer, mode: proposal.mode,
      content: proposal.content, authorModel: proposal.authorModel, ...(proposal.session !== undefined && { session: proposal.session }),
      evidenceRefs: proposal.evidenceRefs, baseRevision: proposal.baseRevision, createdAt: proposal.createdAt,
    });
  } catch (error) {
    console.error(`The Memory Forest proposal queue could not be recorded: ${(error as Error).message}`);
  }
}

/**
 * `GET /api/forest-proposals`: the queue newest first. `status` narrows it to pending, approved or rejected; `limit`
 * is 1..200 (50 by default); `before` is the `nextBefore` of the previous page. Before a page that can hold waiting
 * rows, a decision that the Memory Forest already made through the generic memory routes is applied to the rows, and
 * a waiting proposal whose page changed since it was made carries `stale: true` (it can only be rejected).
 */
export async function listForestProposals({ ctx, query }: ProposalCall) {
  const store = forestProposalsOf(ctx.db);
  const status = optEnum(query, "status", FOREST_PROPOSAL_STATUSES);
  const limit = optCount(query, "limit");
  const before = optCount(query, "before");
  let waiting: Map<string, MemoryProposal> | undefined;
  if ((status === undefined || status === "pending") && !ctx.memoryHub.unavailableDir(FOREST_KIND)) {
    try {
      const all = await forestAdapter(ctx).listProposals();
      store.syncFromMemory(all);
      waiting = new Map(all.filter((proposal) => proposal.status === "pending").map((proposal) => [proposal.id, proposal]));
    } catch {
      // A Memory Forest that cannot be read now does not hide what the queue already knows.
    }
  }
  const page = store.list({ ...(status !== undefined && { status }), ...(limit !== undefined && { limit }), ...(before !== undefined && { before }) });
  return {
    proposals: page.proposals.map((proposal) => ({
      ...proposalView(proposal),
      ...(proposal.status === "pending" && waiting !== undefined && { stale: waiting.get(proposal.id)?.stale === true }),
    })),
    ...(page.nextBefore !== undefined && { nextBefore: page.nextBefore }),
  };
}

type ProposeOutcome = ForestOutcome | "stale" | "gone" | "review mismatch" | "queue mismatch";

/**
 * `GET /api/forest-proposals/summary`: a light summary for a badge or a dashboard — how many proposals wait, are
 * approved or rejected, when the last one was decided, and how many waiting ones are stale (their page changed since
 * the proposal was made; absent when the Memory Forest cannot be read now). A decision that the Memory Forest already
 * made through the generic memory routes is applied first, so the summary never counts a decided proposal as waiting.
 * Never a path, a text or a secret: only counts and a time.
 */
export async function summaryForestProposals({ ctx }: Pick<ProposalCall, "ctx">) {
  const store = forestProposalsOf(ctx.db);
  let stale: number | undefined;
  if (!ctx.memoryHub.unavailableDir(FOREST_KIND)) {
    try {
      const all = await forestAdapter(ctx).listProposals();
      store.syncFromMemory(all);
      const waiting = new Map(all.filter((proposal) => proposal.status === "pending").map((proposal) => [proposal.id, proposal]));
      stale = 0;
      let before: number | undefined;
      for (;;) {
        const page = store.list({ status: "pending", limit: FOREST_PROPOSAL_LIMITS.list.max, ...(before !== undefined && { before }) });
        for (const proposal of page.proposals) if (waiting.get(proposal.id)?.stale === true) stale++;
        if (page.nextBefore === undefined) break;
        before = page.nextBefore;
      }
    } catch {
      // A Memory Forest that cannot be read now does not hide what the queue already knows.
    }
  }
  return { ...store.counts(), ...(stale !== undefined && { stale }) };
}

/**
 * `POST /api/forest-proposals/prune`: removes decided (`approved` or `rejected`) rows that are old or beyond the kept
 * history. `olderThanDays` defaults to 90 (clamped 1..36,500) and `maxRows` to 10,000 decided rows kept (clamped
 * 100..1,000,000); an omitted body uses both defaults. A waiting proposal is never deleted. The request must carry
 * the `X-Solum-Request: 1` header of the user's app, and the removal goes through the `delete_record` gate as the
 * user's own (`user_direct`), audited with the bounds only — never a path or a text. Returns only the count deleted.
 */
export function pruneForestProposals({ ctx, body, asked }: ProposalCall) {
  if (!asked) throw new HttpError(403, "Pruning the Memory Forest proposal queue needs the header X-Solum-Request: 1.");
  const olderThanDays = optCount(body, "olderThanDays");
  const maxRows = optCount(body, "maxRows");
  const days = olderThanDays === undefined ? DEFAULT_OLDER_THAN_DAYS
    : Math.min(MAX_OLDER_THAN_DAYS, Math.max(MIN_OLDER_THAN_DAYS, Math.floor(olderThanDays)));
  const keep = maxRows === undefined ? FOREST_PROPOSAL_PRUNE_LIMITS.maxRows.default
    : Math.min(FOREST_PROPOSAL_PRUNE_LIMITS.maxRows.max, Math.max(FOREST_PROPOSAL_PRUNE_LIMITS.maxRows.min, Math.floor(maxRows)));
  assertExecutionAllowed(
    { action: "delete_record", target: `Memory Forest proposals decided more than ${days} days ago, or beyond the newest ${keep} decided proposals`, provenance: "user_direct", actor: UI_ACTOR },
    (decision) => ctx.db.recordAudit({ ...decision, actor: UI_ACTOR }),
  );
  return forestProposalsOf(ctx.db).pruneResolved({
    ...(olderThanDays !== undefined && { olderThanMs: olderThanDays * DAY_MS }),
    ...(maxRows !== undefined && { maxRows }),
  });
}

/**
 * Whether the agent's grant still allows this proposal now. Fail-closed: the grant is read again (active, `propose`
 * mode), and a `tags` scope is decided by the front matter of the page as the change would leave it. Every other scope
 * is decided by path alone.
 */
async function recheckProposeGrant(ctx: SolumContext, row: ForestProposal): Promise<{ ok: true } | { ok: false; reason: string; outcome: ProposeOutcome }> {
  const store = forestGrantsOf(ctx.db), state = store.accessState(row.agentId);
  const agent: ForestAgent = { id: row.agentId, name: row.agentName ?? row.agentId };
  if (!state.active) {
    return { ok: false, reason: closedReason(agent, state.state), outcome: state.state === "missing" ? "no grant" : state.state };
  }
  if (state.grant.mode !== "propose") {
    return { ok: false, reason: `Agent ${row.agentId} may only read Memory Forest pages, not propose changes.`, outcome: "read-only grant" };
  }
  let page: ForestPage = pageAt(ctx, row.path);
  if (state.grant.scope.kind === "tags") {
    let before: string | undefined;
    if (row.mode === "append") {
      try { before = (await forestAdapter(ctx).read(row.path)).content; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
    const content = row.content ?? "";
    page = { path: row.path, content: before === undefined ? content : before + (before.endsWith("\n") ? "" : "\n") + content };
  }
  const decision = store.authorize(row.agentId, page, "propose");
  if (!decision.allowed) {
    // authorize reads the database again: a revoke, switch-off or expiry since the line above is what refused it.
    const after = store.accessState(row.agentId);
    if (!after.active) return { ok: false, reason: decision.reason, outcome: after.state === "missing" ? "no grant" : after.state };
    return { ok: false, reason: decision.reason, outcome: after.grant.mode !== "propose" ? "read-only grant" : "outside scope" };
  }
  return { ok: true };
}

/**
 * The user's own yes to commit one proposal: the execution gate is decided before the commit, and recorded in the audit
 * log by the proposal id and the agent only — as allowed when the commit went through, or as refused when it did
 * not, so a refused commit never leaves a success entry behind.
 */
function approveDecision(ctx: SolumContext, row: ForestProposal) {
  const summary = `Approve Memory Forest proposal ${row.id} of agent ${row.agentId}`;
  const decision = evaluateExecutionGate({ action: "memory_commit_upper", target: row.id, provenance: "user_direct", actor: UI_ACTOR });
  return {
    recordAllowed: () => ctx.db.recordAudit({ ...decision, actor: UI_ACTOR, summary }),
    decision,
    summary,
  };
}

/** A refusal of the approval, recorded with the proposal id, the agent and the outcome word only. */
function auditApprovalRefused(ctx: SolumContext, row: ForestProposal, outcome: ProposeOutcome) {
  const summary = `Memory Forest proposal ${row.id} of agent ${row.agentId} was not approved: ${outcome}`;
  ctx.db.recordAudit({
    allowed: false, reason: summary, provenance: "user_direct", action: "memory_commit_upper", target: row.id, actor: UI_ACTOR,
    summary, checkedAt: new Date().toISOString(),
  });
}

/**
 * `POST /api/forest-proposals/:id/approve`: the user's yes for one waiting proposal. Unknown id is 404; a proposal
 * already approved or rejected is 409. The body must carry `reviewedDigest`: the SHA-256 (64 lowercase hex, see
 * `forestProposalReviewDigest`) of the exact change the owner reviewed — the same fields `GET /api/forest-proposals`
 * gave the review screen. A missing or malformed digest is 400 and nothing is approved. The Memory Forest is read at
 * the commit boundary: a queued row that differs from its pending adapter proposal (path, layer, mode, base
 * revision, text) is 409 `queue mismatch`, a digest that does not match the adapter's pending proposal is 409
 * `review mismatch`, a proposal already decided through the generic memory routes is settled here first and
 * answered 409, and a page that changed since the proposal was made (stale) is 409. So a change made after the
 * preview — even to the same proposal id — can never be committed through the queue. An agent whose grant is no
 * longer active in `propose` mode for this page is 403 and the proposal stays waiting. Otherwise the row moves
 * `pending -> approved` atomically, the agent's grant is read once more (the last authorization boundary before the
 * commit), and the Memory Forest commits the change as the user's own (`user_direct`), verifying the digest again
 * inside its own commit lock against the pending proposal it is about to write; the proposed text is dropped from
 * the queue. The `memory_commit_upper` audit entry is written only when the commit went through. If the commit fails
 * the claim is put back to waiting, so nothing is lost. A refusal is audited by the proposal id, the agent and the
 * outcome word only — never the text.
 */
export async function approveForestProposal({ ctx, params, body }: ProposalCall) {
  const id = params[0] ?? "";
  const store = forestProposalsOf(ctx.db), row = store.get(id);
  if (!row) throw new HttpError(404, "Memory Forest proposal not found.");
  if (row.status !== "pending") throw new HttpError(409, `This proposal was already ${row.status}.`);
  const reviewedDigest = optString(body, "reviewedDigest");
  if (reviewedDigest === undefined || !/^[0-9a-f]{64}$/.test(reviewedDigest)) {
    throw new HttpError(400, "Approving a Memory Forest proposal needs reviewedDigest: the SHA-256 hex of the exact change reviewed.");
  }
  reachableForest(ctx);
  const forest = forestAdapter(ctx);
  // What the Memory Forest says now: a decision made through the generic memory routes settles the row first.
  const all = await forest.listProposals();
  store.syncFromMemory(all);
  const current = all.find((proposal) => proposal.id === id), waiting = store.get(id)!;
  if (waiting.status !== "pending") throw new HttpError(409, `This proposal was already ${waiting.status}.`);
  if (!current || current.status !== "pending") throw new HttpError(409, "The Memory Forest has no pending proposal with this id any more.");
  if (current.stale) {
    auditApprovalRefused(ctx, waiting, "stale");
    throw new HttpError(409, "The page changed since this proposal was made, so it can only be rejected.");
  }
  // The queue row must be the same change the Memory Forest still holds pending: no metadata of either side is trusted alone.
  const queued = waiting.path !== current.path || waiting.layer !== current.layer || waiting.mode !== current.mode
    || waiting.baseRevision !== current.baseRevision || waiting.content !== current.content;
  if (queued) {
    auditApprovalRefused(ctx, waiting, "queue mismatch");
    throw new HttpError(409, "The queued proposal does not match the Memory Forest's pending proposal, so nothing was approved.");
  }
  // The owner's yes is bound to the exact reviewed change: the digest is recomputed over the adapter's pending proposal.
  const actualDigest = forestProposalReviewDigest({
    id: current.id, path: current.path, layer: current.layer, mode: current.mode, baseRevision: current.baseRevision, content: current.content,
  });
  if (actualDigest !== reviewedDigest) {
    auditApprovalRefused(ctx, waiting, "review mismatch");
    throw new HttpError(409, "The Memory Forest proposal does not match the change you reviewed, so nothing was approved.");
  }
  // The execution gate is decided before the commit; its audit entry is written only once the commit went through.
  const decision = approveDecision(ctx, waiting);
  if (!decision.decision.allowed) {
    ctx.db.recordAudit({ ...decision.decision, actor: UI_ACTOR, summary: decision.summary });
    throw new HttpError(403, decision.decision.reason);
  }
  const claimed = store.claim(id, "approved", UI_ACTOR);
  if (!claimed) throw new HttpError(409, "This proposal was already decided.");
  try {
    // The last authorization boundary before the commit: the grant is read again as it is now.
    const allowed = await recheckProposeGrant(ctx, waiting);
    if (!allowed.ok) {
      auditApprovalRefused(ctx, waiting, allowed.outcome);
      throw new HttpError(403, allowed.reason);
    }
    // The adapter verifies the digest again inside its own commit lock, against the pending proposal it is about to
    // commit — after this handler's read and before the gate, audit and page write — so a same-id change made in
    // between is refused there as well.
    const committed = await forest.commitWrite(id, UI_ACTOR, "user_direct", undefined, { digest: reviewedDigest });
    decision.recordAllowed();
    store.discardContent(id);
    return { proposal: proposalView(store.get(id)!), revisionId: committed.revisionId };
  } catch (error) {
    store.release(id, "approved", UI_ACTOR);
    if (error instanceof HttpError) throw error;
    const message = (error as Error).message;
    const pending = store.get(id);
    if (/^The pending proposal does not match the reviewed change/.test(message)) {
      if (pending) auditApprovalRefused(ctx, pending, "review mismatch");
      throw new HttpError(409, "The Memory Forest proposal does not match the change you reviewed, so nothing was approved.");
    }
    if (/^Page changed since proposal/.test(message)) {
      if (pending) auditApprovalRefused(ctx, pending, "stale");
      throw new HttpError(409, "The page changed since this proposal was made, so it can only be rejected.");
    }
    if (/^No pending proposal/.test(message)) {
      if (pending) auditApprovalRefused(ctx, pending, "gone");
      throw new HttpError(409, "The Memory Forest has no pending proposal with this id any more.");
    }
    throw error;
  }
}

/**
 * `POST /api/forest-proposals/:id/reject`: the user's no for one waiting proposal. Unknown id is 404; an already
 * decided proposal is 409. The row moves `pending -> rejected` atomically and the Memory Forest forgets the proposal
 * as the user's own rejection (`user_direct`); nothing is written to a page. A proposal that the Memory Forest already
 * committed through another route is settled here first and answered 409. A proposal that the forest no longer lists
 * is settled in the queue alone. The proposed text is dropped from the queue.
 */
export async function rejectForestProposal({ ctx, params }: ProposalCall) {
  const id = params[0] ?? "";
  const store = forestProposalsOf(ctx.db), row = store.get(id);
  if (!row) throw new HttpError(404, "Memory Forest proposal not found.");
  if (row.status !== "pending") throw new HttpError(409, `This proposal was already ${row.status}.`);
  reachableForest(ctx);
  const forest = forestAdapter(ctx);
  const claimed = store.claim(id, "rejected", UI_ACTOR);
  if (!claimed) throw new HttpError(409, "This proposal was already decided.");
  try {
    await forest.rejectWrite(id, "user_direct");
  } catch (error) {
    let found: MemoryProposal | undefined, listed = true;
    try { found = (await forest.listProposals()).find((proposal) => proposal.id === id); } catch { listed = false; }
    if (!listed || found?.status === "pending") {
      store.release(id, "rejected", UI_ACTOR);
      throw error;
    }
    if (found?.status === "committed") {
      store.release(id, "rejected", UI_ACTOR);
      store.syncFromMemory([found]);
      throw new HttpError(409, "This proposal was approved in the Memory Forest, so it cannot be rejected.");
    }
    // Rejected there already, or gone from the forest: the queue row is what is left to settle.
  }
  store.discardContent(id);
  return { proposal: proposalView(store.get(id)!) };
}
