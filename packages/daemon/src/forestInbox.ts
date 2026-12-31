import { getSettings, InboxRefusal } from "@solum/core";
import type { SolumContext } from "./app.js";
import {
  auditForestRead, checkForestPropose, closedReason, openForestGate, readForestPage, searchForest, timelineForest, TIMELINE_KEEP,
  type ForestAgent, type ForestGate, type ForestOutcome, type ForestPageRead,
} from "./forestAccess.js";
import { forestGrantsOf } from "./forestGrants.js";
import { recordForestProposal } from "./forestProposals.js";
import { forestOutcome } from "./mcp.js";
import {
  InputError, MEMORY_LAYERS, optCount, optDate, optEnum, optString, optStrings, reqEnum, reqString, WRITE_MODES, type Input,
} from "./validate.js";

/**
 * The Memory Forest path of the agent inbox (#524, Slice 7 reads, Slice 8 proposals). A cloud agent that comes in
 * through the inbox has exactly one identity: the inbox agent that the token of the request belongs to
 * (`AgentInbox.whose`). Its Memory Forest permission is the same `ForestReadGrants` grant as for an agent over MCP,
 * keyed by that inbox agent's id — never by a name the request declares. An `agent` or `agentId` argument, or a
 * `clientInfo` of the MCP request, is ignored here: nothing an inbox agent says about itself can pick another agent's
 * grant or open a gate that the user did not open for the agent of its token. The gate reads the token's agent and the
 * grant from the database on every call, so a revoked token, a removed agent, a switched-off, revoked or expired
 * grant, or the agents switch being turned off refuses the very next call; a read that was already waiting is checked
 * again and discarded.
 *
 * A proposal (`memory_propose_write`) follows the same gate and then `checkForestPropose`: the grant must be active
 * in `propose` mode (a `read-only` grant is refused at once) and cover the page as the change would leave it (path
 * for `all` / `folders`, the front matter tags for `tags`). The proposal is created in Memory Forest as a pending
 * proposal only and recorded in the `forest_proposals` queue for the user's approval. There is no tool on the inbox
 * that approves, commits or rolls back anything: the user decides in Solum, and the approval reads the grant again.
 *
 * Nothing here writes a page path or page content into a log, and never the token: the audit entry (actor `inbox`)
 * carries the inbox agent id, the tool, the decision, the grant's scope and, for a proposal, its id only.
 */

/** A Memory Forest call refused for the agent of an inbox token: 403 over HTTP, -32001 over MCP. */
export class ForestReadRefused extends Error {}

/** The Memory Forest tools an inbox agent has beside its inbox tools: three reads and a proposal. `agent` is the id that `AgentInbox.whose` gave for the token. */
export interface InboxForestTools {
  search(agent: string, args: Input): Promise<unknown>;
  read(agent: string, args: Input): Promise<unknown>;
  timeline(agent: string, args: Input): Promise<unknown>;
  propose(agent: string, args: Input): Promise<unknown>;
}

type ForestInboxContext = Pick<SolumContext, "db" | "inbox" | "memoryHub">;

/** The agent of an inbox token that is good now, or undefined: a removed agent or a revoked token has no identity. */
function agentOf(ctx: ForestInboxContext, agentId: string): ForestAgent | undefined {
  const found = ctx.inbox.agent(agentId);
  if (!found || found.token !== "active") return undefined;
  return { id: found.id, name: found.name };
}

function deny(ctx: ForestInboxContext, gate: ForestGate, tool: string, reason: string, outcome: ForestOutcome): never {
  auditForestRead(ctx, "inbox", gate.agent.id, tool, false, outcome, gate.scope);
  throw new ForestReadRefused(reason);
}

/** The gate for one request of the agent the token belongs to; default closed, and the user is asked once for a new agent. */
function gateFor(ctx: ForestInboxContext, agentId: string, tool: string): ForestGate {
  const agent = agentOf(ctx, agentId);
  if (!agent) {
    auditForestRead(ctx, "inbox", agentId, tool, false, "no inbox token");
    throw new ForestReadRefused("The inbox token of this agent is no longer active, so it cannot use Memory Forest.");
  }
  const open = openForestGate(ctx, agent);
  if (!open.ok) {
    auditForestRead(ctx, "inbox", agent.id, tool, false, open.state === "missing" ? "no grant" : open.state, open.scope);
    throw new ForestReadRefused(open.reason);
  }
  return open.gate;
}

/**
 * After a read that waited: the grant, the token's agent and the switch for agents are read again from the database.
 * A revoke, a switch-off, an expiry, a removed agent or the agents switch turned off during the read discards it.
 */
function recheck(ctx: ForestInboxContext, gate: ForestGate, tool: string): void {
  const state = forestGrantsOf(ctx.db).accessState(gate.agent.id);
  if (!state.active) deny(ctx, gate, tool, closedReason(gate.agent, state.state), state.state === "missing" ? "no grant" : state.state);
  if (!agentOf(ctx, gate.agent.id)) deny(ctx, gate, tool, "The inbox token of this agent was revoked while the request was being handled.", "no inbox token");
  if (!getSettings(ctx.db).connections.mcpServerEnabled) throw new ForestReadRefused("The user has switched off access for agents in Solum's settings.");
}

/** One line of at most 100 characters, as the MCP propose tool takes `agent` and `session`. */
function optLabel(args: Input, key: string): string | undefined {
  const value = optString(args, key)?.trim();
  if (value && (value.length > 100 || /\p{C}/u.test(value))) throw new InputError(`${key} must be a line of 100 characters at most.`);
  return value || undefined;
}

/**
 * The Memory Forest tools of the agent inbox, for the workspace of `ctx`. Every call is decided for the inbox agent
 * of the token, with the same scope rules, the same one-time prompt and the same audit as the MCP memory tools.
 */
export function inboxForestToolsOf(ctx: ForestInboxContext): InboxForestTools {
  return {
    async search(agent, args) {
      const query = reqString(args, "query"), limit = optCount(args, "limit"), layer = optEnum(args, "layer", MEMORY_LAYERS);
      const gate = gateFor(ctx, agent, "memory_search");
      const found = await searchForest(ctx, gate, query, { ...(limit !== undefined && { limit }), ...(layer !== undefined && { layer }) });
      if (!found.ok) deny(ctx, gate, "memory_search", found.reason, forestOutcome(gate, found.reason));
      recheck(ctx, gate, "memory_search");
      auditForestRead(ctx, "inbox", gate.agent.id, "memory_search", true, "granted", gate.scope);
      return { hits: found.hits };
    },
    async read(agent, args) {
      const path = reqString(args, "path"), lineStart = optCount(args, "lineStart"), lineEnd = optCount(args, "lineEnd");
      const gate = gateFor(ctx, agent, "memory_read");
      let found: ForestPageRead;
      try {
        found = await readForestPage(ctx, gate, path, { ...(lineStart !== undefined && { lineStart }), ...(lineEnd !== undefined && { lineEnd }) });
      } catch (error) {
        // The same answer as the inbox gives for a task that is not there; nothing of the page is said.
        if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new InboxRefusal("not_found", "Memory page not found.");
        throw error;
      }
      if (!found.ok) deny(ctx, gate, "memory_read", found.reason, forestOutcome(gate, found.reason));
      recheck(ctx, gate, "memory_read");
      auditForestRead(ctx, "inbox", gate.agent.id, "memory_read", true, "granted", gate.scope);
      return found.page;
    },
    async timeline(agent, args) {
      const since = optDate(args, "since"), until = optDate(args, "until"), subject = optString(args, "subject"), limit = optCount(args, "limit"), keep = optEnum(args, "keep", TIMELINE_KEEP);
      const gate = gateFor(ctx, agent, "memory_timeline");
      const found = await timelineForest(ctx, gate, {
        ...(since !== undefined && { since }), ...(until !== undefined && { until }), ...(subject !== undefined && { subject }), ...(limit !== undefined && { limit }), ...(keep !== undefined && { keep }),
      });
      if (!found.ok) deny(ctx, gate, "memory_timeline", found.reason, forestOutcome(gate, found.reason));
      recheck(ctx, gate, "memory_timeline");
      auditForestRead(ctx, "inbox", gate.agent.id, "memory_timeline", true, "granted", gate.scope);
      return { entries: found.entries, ...(found.note && { note: found.note }), ...(found.keptBack && { keptBack: true }) };
    },
    async propose(agent, args) {
      const path = reqString(args, "path"), layer = reqEnum(args, "layer", MEMORY_LAYERS), content = reqString(args, "content");
      const mode = optEnum(args, "mode", WRITE_MODES) ?? "append";
      const gate = gateFor(ctx, agent, "memory_propose_write");
      // The grant must be in `propose` mode and cover the page as the change would leave it; a read-only grant is refused here.
      const decided = await checkForestPropose(ctx, gate, path, content, mode);
      if (!decided.ok) deny(ctx, gate, "memory_propose_write", decided.reason, decided.outcome);
      const proposal = await ctx.memoryHub.proposeWrite({
        path: decided.path,
        layer,
        content,
        mode,
        baseRevision: (await ctx.memoryHub.status()).currentRevision,
        agent: gate.agent.name,
        authorModel: optLabel(args, "authorModel") || "unknown",
        session: optLabel(args, "session"),
        provenance: "agent_service",
        evidenceRefs: optStrings(args, "evidenceRefs") ?? [],
      });
      // The waiting proposal waits in the user's review queue in One DB as well, by the agent the grant was checked for.
      recordForestProposal(ctx, proposal, gate.agent);
      // Nothing is committed here: only the user's own yes in Solum commits a proposal, after reading the grant again.
      auditForestRead(ctx, "inbox", gate.agent.id, "memory_propose_write", true, "granted", gate.scope, proposal.id);
      return { proposal };
    },
  };
}
