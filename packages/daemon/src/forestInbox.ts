import { getSettings, InboxRefusal } from "@solum/core";
import type { SolumContext } from "./app.js";
import {
  auditForestRead, closedReason, openForestGate, readForestPage, searchForest, timelineForest,
  type ForestAgent, type ForestGate, type ForestOutcome, type ForestPageRead,
} from "./forestAccess.js";
import { forestGrantsOf } from "./forestGrants.js";
import { forestOutcome } from "./mcp.js";
import { MEMORY_LAYERS, optCount, optDate, optEnum, optString, reqString, type Input } from "./validate.js";

/**
 * The Memory Forest read path of the agent inbox (#524, Slice 7). A cloud agent that comes in through the inbox has
 * exactly one identity: the inbox agent that the token of the request belongs to (`AgentInbox.whose`). Its Memory
 * Forest permission is the same `ForestReadGrants` grant as for an agent over MCP, keyed by that inbox agent's id —
 * never by a name the request declares. An `agent` or `agentId` argument, or a `clientInfo` of the MCP request, is
 * ignored here: nothing an inbox agent says about itself can pick another agent's grant or open a gate that the user
 * did not open for the agent of its token. The gate reads the token's agent and the grant from the database on every
 * call, so a revoked token, a removed agent, a switched-off, revoked or expired grant, or the agents switch being
 * turned off refuses the very next call; a read that was already waiting is checked again and discarded.
 *
 * Nothing here writes a page path or page content into a log: the audit entry (actor `inbox`) carries the inbox agent
 * id, the tool, the decision and the grant's scope only, the same words as the MCP path.
 */

/** A Memory Forest read refused for the agent of an inbox token: 403 over HTTP, -32001 over MCP. */
export class ForestReadRefused extends Error {}

/** The three Memory Forest reads an inbox agent has beside its inbox tools. `agent` is the id that `AgentInbox.whose` gave for the token. */
export interface InboxForestTools {
  search(agent: string, args: Input): Promise<unknown>;
  read(agent: string, args: Input): Promise<unknown>;
  timeline(agent: string, args: Input): Promise<unknown>;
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
    throw new ForestReadRefused("The inbox token of this agent is no longer active, so it cannot read Memory Forest.");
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
  if (!agentOf(ctx, gate.agent.id)) deny(ctx, gate, tool, "The inbox token of this agent was revoked while the page was being read.", "no inbox token");
  if (!getSettings(ctx.db).connections.mcpServerEnabled) throw new ForestReadRefused("The user has switched off access for agents in Solum's settings.");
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
      const since = optDate(args, "since"), until = optDate(args, "until"), subject = optString(args, "subject"), limit = optCount(args, "limit");
      const gate = gateFor(ctx, agent, "memory_timeline");
      const found = await timelineForest(ctx, gate, {
        ...(since !== undefined && { since }), ...(until !== undefined && { until }), ...(subject !== undefined && { subject }), ...(limit !== undefined && { limit }),
      });
      if (!found.ok) deny(ctx, gate, "memory_timeline", found.reason, forestOutcome(gate, found.reason));
      recheck(ctx, gate, "memory_timeline");
      auditForestRead(ctx, "inbox", gate.agent.id, "memory_timeline", true, "granted", gate.scope);
      return { entries: found.entries };
    },
  };
}
