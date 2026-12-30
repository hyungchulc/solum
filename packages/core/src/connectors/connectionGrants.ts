import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { OneDb } from "../db/oneDb.js";
import { workspaceKey } from "../db/workspaceKey.js";
import { assertConnectorAccountId, LEGACY_CONNECTOR_ACCOUNT_ID } from "./connectorStore.js";
import type { ConnectionAudit } from "./brokerAudit.js";
import {
  CONNECTOR_CAPABILITIES, connectorDefinition, connectorService, ConnectorError, isCapabilityAvailable,
  scopeStringsFor, serviceScopeStrings, type ConnectorCapability,
} from "./registry.js";

/**
 * Per-agent connection grants for cloud agents (#521, slice 2 of docs/research/connector-catalog.md).
 *
 * One row per agent, connector and service in One DB: what an agent was allowed to use, which capabilities and provider
 * scopes were approved, until when, and whether it was switched off or revoked. The table holds no token, no provider
 * content and no agent text: tokens stay in `Credentials`, and nothing here is exported, synced or restored (a yes
 * counts only on the device and in the workspace where it was given).
 *
 * The store only records grants. `ConnectionBroker` decides every `connections_list`, `connections_request` and
 * `connections_call` from the row as it is now, fail-closed: no grant, a revoked, switched-off or expired grant, a
 * grant of another workspace or a capability outside the grant allows nothing.
 */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS connection_grants (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  agent_name TEXT,
  connector_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  capabilities TEXT NOT NULL,
  scopes TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  workspace_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT,
  UNIQUE (agent_id, connector_id, account_id, service_id)
);`;

export const CONNECTION_GRANT_LIMITS = {
  agent: 180, name: 180, id: 100, scope: 300, scopes: 100,
} as const;

const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const normalize = (text: string) => text.normalize("NFC");

export interface ConnectionGrant {
  id: string;
  agentId: string;
  /** What the agent calls itself, when given. A name proves nothing by itself. */
  agentName?: string;
  connectorId: string;
  /** A device-local instance, omitted only for the legacy default view. */
  accountId?: string;
  serviceId: string;
  capabilities: ConnectorCapability[];
  /** The provider scopes approved for this grant. */
  scopes: string[];
  enabled: boolean;
  /** The workspace generation the yes belonged to. Another workspace fails closed. */
  workspaceKey: string;
  createdAt: string;
  updatedAt: string;
  /** After this moment the grant is expired and allows nothing. */
  expiresAt?: string;
  revokedAt?: string;
}

export interface ConnectionGrantInput {
  agentId: string;
  connectorId: string;
  serviceId: string;
  capabilities: readonly ConnectorCapability[];
  /** The provider scopes the user approved. Missing means the least-privilege scopes the capabilities need. */
  scopes?: readonly string[];
  agentName?: string;
  expiresAt?: string | Date | null;
}

export type ConnectionGrantStatus = "active" | "revoked" | "disabled" | "expired" | "workspace_changed";

/** Decides a stored grant as it is right now. Fail-closed: anything not provably active is blocked. */
export function connectionGrantStatus(grant: ConnectionGrant, now: Date, workspace: string = grant.workspaceKey): ConnectionGrantStatus {
  if (grant.revokedAt) return "revoked";
  if (!grant.enabled) return "disabled";
  if (grant.expiresAt) {
    const until = Date.parse(grant.expiresAt);
    if (!Number.isFinite(until) || until <= now.getTime()) return "expired";
  }
  if (grant.workspaceKey !== workspace) return "workspace_changed";
  return "active";
}

function cleanKey(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") throw new TypeError(`${field} must be text.`);
  if (CONTROL_CHARS.test(value)) throw new TypeError(`${field} must not contain control characters.`);
  const clean = normalize(value).trim();
  if (!clean) throw new TypeError(`${field} must not be empty.`);
  if (clean.length > max) throw new TypeError(`${field} must be at most ${max} characters.`);
  return clean;
}

export function cleanConnectionAgentId(value: unknown): string {
  return cleanKey(value, "The agent id", CONNECTION_GRANT_LIMITS.agent);
}

function cleanAgentName(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new TypeError("The agent name must be text.");
  if (CONTROL_CHARS.test(value)) throw new TypeError("The agent name must not contain control characters.");
  const clean = normalize(value).trim();
  if (!clean) return undefined;
  if (clean.length > CONNECTION_GRANT_LIMITS.name) throw new TypeError(`The agent name must be at most ${CONNECTION_GRANT_LIMITS.name} characters.`);
  return clean;
}

function cleanConnectorId(value: unknown): string {
  const id = cleanKey(value, "The connector id", CONNECTION_GRANT_LIMITS.id);
  if (!connectorDefinition(id)) throw new ConnectorError(`There is no connector called ${id}.`);
  return id;
}

function cleanServiceId(connectorId: string, value: unknown): string {
  const id = cleanKey(value, "The service id", CONNECTION_GRANT_LIMITS.id);
  if (!connectorService(connectorId, id)) throw new ConnectorError(`${connectorId} has no service called ${id}.`);
  return id;
}

function cleanCapabilities(connectorId: string, serviceId: string, raw: unknown): ConnectorCapability[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new TypeError("A connection grant needs at least one capability.");
  const asked = new Set<ConnectorCapability>();
  for (const item of raw) {
    if (typeof item !== "string" || !(CONNECTOR_CAPABILITIES as readonly string[]).includes(item)) {
      throw new TypeError(`The capability must be one of: ${CONNECTOR_CAPABILITIES.join(", ")}.`);
    }
    asked.add(item as ConnectorCapability);
  }
  const capabilities = CONNECTOR_CAPABILITIES.filter((capability) => asked.has(capability));
  const service = connectorService(connectorId, serviceId)!;
  for (const capability of capabilities) {
    if (!isCapabilityAvailable(connectorId, serviceId, capability)) {
      throw new ConnectorError(`${service.name} ${capability} is not available in this build.`);
    }
  }
  return capabilities;
}

function cleanScopes(connectorId: string, serviceId: string, raw: unknown, capabilities: readonly ConnectorCapability[]): string[] {
  if (raw === undefined) return [...new Set(capabilities.flatMap((capability) => scopeStringsFor(connectorId, serviceId, capability)))];
  if (!Array.isArray(raw)) throw new TypeError("The scopes must be a list of scope strings.");
  if (raw.length === 0) throw new TypeError("A connection grant needs at least one scope.");
  if (raw.length > CONNECTION_GRANT_LIMITS.scopes) throw new TypeError(`A grant may name at most ${CONNECTION_GRANT_LIMITS.scopes} scopes.`);
  const allowed = new Set(serviceScopeStrings(connectorId, serviceId));
  const scopes = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string" || !item || item.length > CONNECTION_GRANT_LIMITS.scope || CONTROL_CHARS.test(item)) {
      throw new TypeError("A scope must be a non-empty scope string.");
    }
    const scope = normalize(item);
    if (!allowed.has(scope)) throw new ConnectorError(`The scope is not listed for ${connectorId} ${serviceId}.`);
    scopes.add(scope);
  }
  return [...scopes];
}

function cleanExpiresAt(value: unknown, at: Date): string | undefined {
  if (value === undefined || value === null) return undefined;
  let ms: number;
  if (value instanceof Date) ms = value.getTime();
  else if (typeof value === "string" && value.trim()) ms = Date.parse(value.trim());
  else throw new TypeError("The expiry must be a date.");
  if (!Number.isFinite(ms)) throw new TypeError("The expiry must be a date.");
  if (ms <= at.getTime()) throw new TypeError("The expiry must be later than now.");
  return new Date(ms).toISOString();
}

type Row = Record<string, unknown>;

function grantFromRow(row: Row): ConnectionGrant {
  let capabilities: ConnectorCapability[] = [];
  try {
    const parsed: unknown = JSON.parse(row.capabilities as string);
    if (Array.isArray(parsed)) {
      capabilities = parsed.filter((item): item is ConnectorCapability => typeof item === "string" && (CONNECTOR_CAPABILITIES as readonly string[]).includes(item));
    }
  } catch { /* A row that cannot be read has no capability. */ }
  let scopes: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.scopes as string);
    if (Array.isArray(parsed)) scopes = parsed.filter((item): item is string => typeof item === "string");
  } catch { /* A row that cannot be read has no scope. */ }
  return {
    id: row.id as string,
    agentId: row.agent_id as string,
    ...(typeof row.agent_name === "string" && row.agent_name && { agentName: row.agent_name }),
    connectorId: row.connector_id as string,
    ...(typeof row.account_id === "string" && row.account_id !== LEGACY_CONNECTOR_ACCOUNT_ID && {accountId:row.account_id}),
    serviceId: row.service_id as string,
    capabilities,
    scopes,
    enabled: Number(row.enabled) === 1,
    workspaceKey: row.workspace_key as string,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    ...(typeof row.expires_at === "string" && row.expires_at && { expiresAt: row.expires_at }),
    ...(typeof row.revoked_at === "string" && row.revoked_at && { revokedAt: row.revoked_at }),
  };
}

export class ConnectionGrants {
  constructor(private readonly db: OneDb, private readonly now: () => Date = () => new Date(), private readonly audit?: ConnectionAudit, readonly accountId: string = LEGACY_CONNECTOR_ACCOUNT_ID) {
    assertConnectorAccountId(accountId);
    db.transaction(() => {
      db.sqlite.exec(SCHEMA);
      if (db.sqlite.prepare("PRAGMA table_info(connection_grants)").all().some(column=>column.name==="account_id")) return;
      db.sqlite.exec("ALTER TABLE connection_grants RENAME TO connection_grants_single_account");
      db.sqlite.exec(SCHEMA);
      db.sqlite.prepare("INSERT INTO connection_grants (id, agent_id, agent_name, connector_id, account_id, service_id, capabilities, scopes, enabled, workspace_key, created_at, updated_at, expires_at, revoked_at) SELECT id, agent_id, agent_name, connector_id, ?, service_id, capabilities, scopes, enabled, workspace_key, created_at, updated_at, expires_at, revoked_at FROM connection_grants_single_account").run(LEGACY_CONNECTOR_ACCOUNT_ID);
      db.sqlite.exec("DROP TABLE connection_grants_single_account");
    });
  }

  belongsTo(db: OneDb): boolean { return this.db === db; }

  /** The grant of one agent on one service, in whatever state it is. Read fresh from the database. */
  get(agentId: string, connectorId: string, serviceId: string): ConnectionGrant | undefined {
    return this.find(cleanConnectionAgentId(agentId), cleanKey(connectorId, "The connector id", CONNECTION_GRANT_LIMITS.id), cleanKey(serviceId, "The service id", CONNECTION_GRANT_LIMITS.id));
  }

  /** Every grant of one agent, newest first. */
  listForAgent(agentId: string): ConnectionGrant[] {
    const id = cleanConnectionAgentId(agentId);
    return (this.db.sqlite.prepare("SELECT * FROM connection_grants WHERE agent_id = ? AND account_id = ? ORDER BY created_at DESC, rowid DESC").all(id,this.accountId) as Row[]).map(grantFromRow);
  }

  /** Every grant, newest first. */
  list(): ConnectionGrant[] {
    return (this.db.sqlite.prepare("SELECT * FROM connection_grants WHERE account_id = ? ORDER BY created_at DESC, rowid DESC").all(this.accountId) as Row[]).map(grantFromRow);
  }

  /**
   * The user's explicit yes for one agent on one service, replacing an earlier grant of that agent on that service.
   * Only capabilities this build can use are accepted: Gmail read now, never Gmail write or send.
   */
  grant(input: ConnectionGrantInput): ConnectionGrant {
    if (!input || typeof input !== "object") throw new TypeError("A connection grant needs an agent, a connector, a service and capabilities.");
    const agentId = cleanConnectionAgentId(input.agentId);
    const connectorId = cleanConnectorId(input.connectorId);
    const serviceId = cleanServiceId(connectorId, input.serviceId);
    const capabilities = cleanCapabilities(connectorId, serviceId, input.capabilities);
    const scopes = cleanScopes(connectorId, serviceId, input.scopes, capabilities);
    const agentName = cleanAgentName(input.agentName);
    const at = this.now();
    const expiresAt = cleanExpiresAt(input.expiresAt, at) ?? null;
    const atIso = at.toISOString();
    const workspace = workspaceKey(this.db);
    return this.db.transaction(() => {
      const existing = this.find(agentId, connectorId, serviceId);
      const id = existing?.id ?? randomUUID();
      if (existing) {
        this.db.sqlite.prepare("UPDATE connection_grants SET agent_name = ?, capabilities = ?, scopes = ?, enabled = 1, workspace_key = ?, "
          + "created_at = ?, updated_at = ?, expires_at = ?, revoked_at = NULL WHERE id = ?")
          .run(agentName ?? existing.agentName ?? null, JSON.stringify(capabilities), JSON.stringify(scopes), workspace, atIso, atIso, expiresAt, id);
      } else {
        this.db.sqlite.prepare("INSERT INTO connection_grants (id, agent_id, agent_name, connector_id, account_id, service_id, capabilities, scopes, enabled, "
          + "workspace_key, created_at, updated_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, NULL)")
          .run(id, agentId, agentName ?? null, connectorId, this.accountId, serviceId, JSON.stringify(capabilities), JSON.stringify(scopes), workspace, atIso, atIso, expiresAt);
      }
      this.audit?.record({ accountId:this.accountId, event: "granted", agentId, connectorId, serviceId, action: "grant", decision: "allow", grantId: id });
      return this.get(agentId, connectorId, serviceId)!;
    });
  }

  /** Switches an existing grant back on. False when there is none, it was revoked, expired or belongs to another workspace. */
  enable(agentId: string, connectorId: string, serviceId: string): boolean {
    const id = cleanConnectionAgentId(agentId);
    const cid = cleanKey(connectorId, "The connector id", CONNECTION_GRANT_LIMITS.id);
    const sid = cleanKey(serviceId, "The service id", CONNECTION_GRANT_LIMITS.id);
    return this.db.transaction(() => {
      const grant = this.find(id, cid, sid);
      if (!grant) return false;
      const at = this.now();
      const status = connectionGrantStatus(grant, at, workspaceKey(this.db));
      if (status === "revoked" || status === "expired" || status === "workspace_changed") return false;
      if (status === "active") return true;
      this.db.sqlite.prepare("UPDATE connection_grants SET enabled = 1, updated_at = ? WHERE id = ?").run(at.toISOString(), grant.id);
      this.audit?.record({ accountId:this.accountId, event: "granted", agentId: id, connectorId: cid, serviceId: sid, action: "enable", decision: "allow", grantId: grant.id });
      return true;
    });
  }

  /** Switches an existing grant off at once, keeping its capabilities and expiry. False when there is no grant. */
  disable(agentId: string, connectorId: string, serviceId: string): boolean {
    const id = cleanConnectionAgentId(agentId);
    const cid = cleanKey(connectorId, "The connector id", CONNECTION_GRANT_LIMITS.id);
    const sid = cleanKey(serviceId, "The service id", CONNECTION_GRANT_LIMITS.id);
    return this.db.transaction(() => {
      const grant = this.find(id, cid, sid);
      if (!grant) return false;
      if (!grant.enabled) return true;
      this.db.sqlite.prepare("UPDATE connection_grants SET enabled = 0, updated_at = ? WHERE id = ?").run(this.now().toISOString(), grant.id);
      this.audit?.record({ accountId:this.accountId, event: "revoked", agentId: id, connectorId: cid, serviceId: sid, action: "disable", decision: "deny", grantId: grant.id });
      return true;
    });
  }

  /** Revokes the agent's grant on one service for good. False when there is none or it was revoked already. */
  revoke(agentId: string, connectorId: string, serviceId: string): boolean {
    const id = cleanConnectionAgentId(agentId);
    const cid = cleanKey(connectorId, "The connector id", CONNECTION_GRANT_LIMITS.id);
    const sid = cleanKey(serviceId, "The service id", CONNECTION_GRANT_LIMITS.id);
    return this.db.transaction(() => {
      const grant = this.find(id, cid, sid);
      if (!grant || grant.revokedAt) return false;
      const at = this.now().toISOString();
      this.db.sqlite.prepare("UPDATE connection_grants SET enabled = 0, revoked_at = ?, updated_at = ? WHERE id = ?").run(at, at, grant.id);
      this.audit?.record({ accountId:this.accountId, event: "revoked", agentId: id, connectorId: cid, serviceId: sid, action: "revoke", decision: "deny", grantId: grant.id });
      return true;
    });
  }

  /** Revokes every grant of one agent (for example when its token is revoked). Returns how many were still revocable. */
  revokeAgent(agentId: string): number {
    const id = cleanConnectionAgentId(agentId);
    return this.revokeMany("WHERE agent_id = ? AND revoked_at IS NULL", [id]);
  }

  /** Revokes every grant of a connector, without touching other connected services. */
  revokeConnector(connectorId: string): number {
    const id = cleanConnectorId(connectorId);
    return this.revokeMany("WHERE connector_id = ? AND account_id = ? AND revoked_at IS NULL", [id,this.accountId]);
  }

  /** Revokes every grant not revoked yet. Returns how many were still revocable. */
  revokeAll(): number {
    return this.revokeMany("WHERE revoked_at IS NULL", []);
  }

  private revokeMany(where: string, values: string[]): number {
    return this.db.transaction(() => {
      const at = this.now().toISOString();
      const rows = (this.db.sqlite.prepare(`SELECT * FROM connection_grants ${where}`).all(...values) as Row[]).map(grantFromRow);
      let count = 0;
      for (const grant of rows) {
        const changes = Number(this.db.sqlite.prepare("UPDATE connection_grants SET enabled = 0, revoked_at = ?, updated_at = ? WHERE id = ? AND revoked_at IS NULL").run(at, at, grant.id).changes);
        if (changes !== 1) continue;
        count++;
        this.audit?.record({ accountId:grant.accountId??LEGACY_CONNECTOR_ACCOUNT_ID, event: "revoked", agentId: grant.agentId, connectorId: grant.connectorId, serviceId: grant.serviceId, action: "revoke", decision: "deny", grantId: grant.id });
      }
      return count;
    });
  }

  private find(agentId: string, connectorId: string, serviceId: string): ConnectionGrant | undefined {
    const row = this.db.sqlite.prepare("SELECT * FROM connection_grants WHERE agent_id = ? AND connector_id = ? AND account_id = ? AND service_id = ?")
      .get(agentId, connectorId, this.accountId, serviceId) as Row | undefined;
    return row ? grantFromRow(row) : undefined;
  }
}

const hasTable = (sqlite: DatabaseSync, name: string) => !!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(name);

/**
 * In a database that a restore has put in place: a yes counts only where it was given, so every connection grant
 * goes. The agent asks again and the user says yes again.
 */
export function clearRestoredConnectionGrants(sqlite: DatabaseSync): void {
  if (hasTable(sqlite, "connection_grants")) sqlite.exec("DELETE FROM connection_grants");
}
