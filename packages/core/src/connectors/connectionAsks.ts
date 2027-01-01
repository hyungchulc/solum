import type { OneDb } from "../db/oneDb.js";
import { isIncognito } from "../incognito/session.js";
import type { ConnectorCapability } from "./registry.js";
import { ConnectionGrants, connectionGrantStatus } from "./connectionGrants.js";

// An agent of the inbox asks for the right to use a connection (#540). The question waits with those of the agents over MCP
// (`AgentAsks`), and this says for how long it is one.

/** Its tool there. */
export const CONNECTION_ASK = "connections_request";

/** Exactly what a yes allows. The agent is who its token belongs to, never who it says it is. */
export interface ConnectionWish {
  agentId: string; connectorId: string; serviceId: string; accountId: string; capabilities: ConnectorCapability[];
  /** From the moment of the yes. */
  ttlMs: number;
  /** In the words of the agent. */
  reason?: string;
}

/** Not in an incognito session, not for an agent that is gone or whose token is over, and not for what it may by now. */
export function connectionAskWaits(db: OneDb, wish: ConnectionWish, now = new Date()): boolean {
  if (isIncognito(db) || !db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'inbox_agents'").get()) return false;
  if (!db.sqlite.prepare("SELECT 1 FROM inbox_agents WHERE id = ? AND token_hash IS NOT NULL AND (token_ends_at IS NULL OR token_ends_at > ?)").get(wish.agentId, now.getTime())) return false;
  const grant = new ConnectionGrants(db, () => now, undefined, wish.accountId).get(wish.agentId, wish.connectorId, wish.serviceId);
  return !grant || connectionGrantStatus(grant, now) !== "active" || !wish.capabilities.every((capability) => grant.capabilities.includes(capability));
}

/** Its token was taken back, or it was removed. */
export function withdrawConnectionAsks({ sqlite }: OneDb, agentId: string): void {
  if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'agent_asks'").get()) sqlite.prepare("DELETE FROM agent_asks WHERE way = 'inbox' AND state = 'waiting' AND json_extract(input, '$.agentId') = ?").run(agentId);
}
