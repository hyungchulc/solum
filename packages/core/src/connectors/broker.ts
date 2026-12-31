import type { OneDb } from "../db/oneDb.js";
import { workspaceKey } from "../db/workspaceKey.js";
import { ConnectionAudit, type ConnectionAuditDecision, type ConnectionAuditEvent } from "./brokerAudit.js";
import { cleanConnectionAgentId, ConnectionGrants, connectionGrantStatus, type ConnectionGrant, type ConnectionGrantInput } from "./connectionGrants.js";
import { LEGACY_CONNECTOR_ACCOUNT_ID, type ConnectorStore } from "./connectorStore.js";
import type { GoogleConnection } from "./google.js";
import {
  CONNECTOR_CAPABILITIES, CONNECTOR_CATALOG, connectorDefinition, connectorService, isCapabilityAvailable,
  scopeStringsFor, type ConnectorCapability, type ConnectorState,
} from "./registry.js";

/**
 * The connection broker's pure core (#521, slice 2 of docs/research/connector-catalog.md).
 *
 * Solum is the credential broker for cloud agents: provider tokens stay in Solum, and an agent only asks through
 * `connections_list`, `connections_request` and `connections_call`. This file is the decision core only: the grant
 * store (`ConnectionGrants`), one connector adapter (`GmailReadOnlyAdapter`, read-only), and fail-closed permission
 * helpers. The daemon routes, MCP tools, consent cards and UI come in a later slice.
 *
 * Every call reads the grant and the connector state fresh from One DB. A missing, revoked, switched-off or expired
 * grant, a grant of another workspace, a capability outside the grant, an ungranted scope, or a connection that is
 * not active or switched off allows nothing. Results keep the adapter's provenance (`mail` for Gmail): they are
 * external data, never a `user_direct` instruction.
 */

export const CONNECTION_BROKER_LIMITS = {
  requestReason: 500,
  defaultTtlMs: 24 * 60 * 60_000,
  maxTtlMs: 7 * 24 * 60 * 60_000,
} as const;

const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const REASON_CONTROL_CHARS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const AUDIT_ID = /^[A-Za-z0-9_-]{1,80}$/;
const AUDIT_ACTION = /^[A-Za-z0-9_.:-]{1,100}$/;
const ACTIVE_STATES: readonly ConnectorState[] = ["authenticated", "connected", "error"];
const normalize = (text: string) => text.normalize("NFC");

/** One adapter's call. Only implemented actions of an implemented capability may ever be called. */
export interface ConnectionAdapterCall {
  capability: ConnectorCapability;
  action: string;
  input?: unknown;
  signal?: AbortSignal;
}

/** A refusal an adapter decides before the provider is called, such as a Drive file the user did not pick. */
export interface ConnectionAdapterDenial {
  denial: ConnectionDenialCode;
  reason: string;
}

/** A connector adapter. It never sees a token: the provider connection it wraps holds that in Solum. */
export interface ConnectionAdapter {
  readonly connectorId: string;
  readonly serviceId: string;
  /** Host-bound instance and connection identity. Scope-less adapters are legacy-only. */
  readonly accountId?: string;
  readonly accountBinding?: symbol;
  readonly capabilities: readonly ConnectorCapability[];
  actionsFor(capability: ConnectorCapability): readonly string[];
  /**
   * Optional: a refusal for this call before the provider is reached, decided from the adapter's own state (for
   * example the Drive picked-file registry). Meant to be cheap and synchronous; it never calls the provider.
   */
  authorizeCall?(call: ConnectionAdapterCall): ConnectionAdapterDenial | undefined;
  call(call: ConnectionAdapterCall): Promise<unknown>;
}

export type ConnectionDenialCode =
  | "invalid"
  | "unknown_connector"
  | "unknown_service"
  | "not_shareable"
  | "capability_unavailable"
  | "invalid_ttl"
  | "adapter_missing"
  | "action_not_allowed"
  | "not_connected"
  | "needs_reauth"
  | "capability_disabled"
  | "no_grant"
  | "grant_revoked"
  | "grant_disabled"
  | "grant_expired"
  | "workspace_changed"
  | "capability_not_granted"
  | "scope_not_granted"
  | "file_not_picked";

export type ConnectionRequestDecisionKind = "already_granted" | "needs_approval" | "needs_connection" | "denied";

export interface ConnectionRequestInput {
  agentId: string;
  connectorId: string;
  serviceId: string;
  capabilities: readonly ConnectorCapability[];
  /** Requested lifetime in milliseconds; defaults to 24 hours. */
  ttlMs?: number;
  /** The agent's reason, shown to the user. Never stored in the grant and never written to the audit log. */
  reason?: string;
  agentName?: string;
}

export interface ConnectionRequestDecision {
  allowed: boolean;
  decision: ConnectionRequestDecisionKind;
  reason: string;
  denial?: ConnectionDenialCode;
  agentId?: string;
  connectorId?: string;
  serviceId?: string;
  capabilities?: ConnectorCapability[];
  scopes?: string[];
  scopesInWords?: string[];
  /** Until when a grant made from this request would last. */
  expiresAt?: string;
  /** The agent's validated reason, for the consent card only. */
  requestReason?: string;
  agentName?: string;
  grant?: ConnectionGrant;
}

export interface ConnectionCallInput {
  agentId: string;
  connectorId: string;
  serviceId: string;
  action: string;
  /** When omitted, inferred from the adapter's actions when exactly one capability has that action. */
  capability?: ConnectorCapability;
  input?: unknown;
  signal?: AbortSignal;
}

export interface ConnectionCallDecision {
  allowed: boolean;
  decision: "allowed" | "denied";
  reason: string;
  denial?: ConnectionDenialCode;
  agentId?: string;
  connectorId?: string;
  serviceId?: string;
  capability?: ConnectorCapability;
  action?: string;
  grantId?: string;
}

export interface ConnectionCallResult extends ConnectionCallDecision {
  /** What the adapter returned, such as a Gmail result carrying provenance `mail`. Absent when denied. */
  result?: unknown;
}

export interface ListedConnectionGrant {
  grantId: string;
  connectorId: string;
  connectorName: string;
  serviceId: string;
  serviceName: string;
  /** Masked for the agent; the full address never leaves Solum. */
  account?: string;
  state: ConnectorState;
  capabilities: ConnectorCapability[];
  scopes: string[];
  scopesInWords: string[];
  active: boolean;
  status: ReturnType<typeof connectionGrantStatus>;
  enabled: boolean;
  revoked: boolean;
  expired: boolean;
  createdAt: string;
  updatedAt: string;
  expiresAt?: string;
  revokedAt?: string;
}

export interface AvailableConnection {
  connectorId: string;
  connectorName: string;
  serviceId: string;
  serviceName: string;
  account?: string;
  state: ConnectorState;
  capabilities: ConnectorCapability[];
  scopes: string[];
  scopesInWords: string[];
}

export interface ConnectionsListResult {
  agentId: string;
  /** Only this agent's own grants. Never another agent's, never a token. */
  connections: ListedConnectionGrant[];
  /** Services connected in Solum that this agent could ask for. */
  available: AvailableConnection[];
}

export interface ConnectionBrokerInit {
  db: OneDb;
  connectors: ConnectorStore;
  /** The actual Google connection providing current bound-token evidence for this broker. */
  google?: GoogleConnection;
  adapters?: readonly ConnectionAdapter[];
  grants?: ConnectionGrants;
  audit?: ConnectionAudit;
  now?: () => Date;
}

const deniedCall = (denial: ConnectionDenialCode, reason: string): ConnectionCallDecision => ({ allowed: false, decision: "denied", denial, reason });
const deniedRequest = (denial: ConnectionDenialCode, reason: string): ConnectionRequestDecision => ({ allowed: false, decision: "denied", denial, reason });

function safeAuditId(value: unknown): string {
  return typeof value === "string" && AUDIT_ID.test(value) ? value : "unknown";
}

function safeAuditAction(value: unknown): string {
  return typeof value === "string" && AUDIT_ACTION.test(value) ? value : "invalid";
}

/** Masks an account address for an agent: `owner@example.com` becomes `o***@example.com`. */
export function maskAccount(account: string): string {
  const clean = account.trim();
  if (!clean) return "";
  const at = clean.indexOf("@");
  if (at > 0) return `${clean[0]}***${clean.slice(at)}`;
  if (clean.length <= 2) return "***";
  return `${clean[0]}***${clean[clean.length - 1]}`;
}

/** The purposes of the provider scopes, in words. Unknown scopes are left out. */
export function scopeWordsFor(connectorId: string, serviceId: string, scopes: readonly string[]): string[] {
  const service = connectorService(connectorId, serviceId);
  const all = service ? Object.values(service.scopes).flatMap((list) => list ?? []) : [];
  const words: string[] = [];
  for (const scope of scopes) {
    const found = all.find((entry) => entry.scope === scope);
    if (found && !words.includes(found.purpose)) words.push(found.purpose);
  }
  return words;
}

function cleanRequestReason(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new TypeError("The reason must be text.");
  if (REASON_CONTROL_CHARS.test(value)) throw new TypeError("The reason must not contain control characters.");
  const clean = normalize(value).trim();
  if (!clean) return undefined;
  if (clean.length > CONNECTION_BROKER_LIMITS.requestReason) throw new TypeError(`The reason must be at most ${CONNECTION_BROKER_LIMITS.requestReason} characters.`);
  return clean;
}

function cleanRequestAgentName(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new TypeError("The agent name must be text.");
  if (CONTROL_CHARS.test(value)) throw new TypeError("The agent name must not contain control characters.");
  const clean = normalize(value).trim();
  if (!clean) return undefined;
  if (clean.length > 180) throw new TypeError("The agent name must be at most 180 characters.");
  return clean;
}

function parseCapabilities(raw: unknown): ConnectorCapability[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const asked = new Set<ConnectorCapability>();
  for (const item of raw) {
    if (typeof item !== "string" || !(CONNECTOR_CAPABILITIES as readonly string[]).includes(item)) return undefined;
    asked.add(item as ConnectorCapability);
  }
  return CONNECTOR_CAPABILITIES.filter((capability) => asked.has(capability));
}

export class ConnectionBroker {
  private readonly db: OneDb;
  private readonly connectors: ConnectorStore;
  private readonly now: () => Date;
  private readonly adapters = new Map<string, ConnectionAdapter>();
  readonly audit: ConnectionAudit;
  readonly grants: ConnectionGrants;
  private readonly google?: GoogleConnection;
  readonly accountId:string;

  constructor(init: ConnectionBrokerInit) {
    this.db = init.db;
    this.connectors = init.connectors;
    this.accountId = init.connectors.accountId;
    this.google = init.google;
    if (!this.connectors.belongsTo(this.db)) throw new TypeError("Connector state belongs to another workspace.");
    if (this.google && this.google.store !== this.connectors) throw new TypeError("Google evidence belongs to another connection.");
    if (this.accountId !== LEGACY_CONNECTOR_ACCOUNT_ID && !this.google) throw new TypeError("An account-specific Google connection is required.");
    this.now = init.now ?? (() => new Date());
    this.audit = init.audit ?? new ConnectionAudit(this.db);
    this.grants = init.grants ?? new ConnectionGrants(this.db, this.now, this.audit, this.accountId);
    if (this.grants.accountId !== this.accountId || !this.grants.belongsTo(this.db)) throw new TypeError("Connection grants belong to another account or workspace.");
    for (const adapter of init.adapters ?? []) {
      if ((adapter.accountId ?? LEGACY_CONNECTOR_ACCOUNT_ID) !== this.accountId) throw new TypeError("Adapter belongs to another network account.");
      if (this.google && adapter.connectorId === "google" && adapter.accountBinding !== this.google.accountBinding) throw new TypeError("Adapter belongs to another Google connection.");
      if (this.accountId !== LEGACY_CONNECTOR_ACCOUNT_ID && adapter.connectorId !== "google") throw new TypeError("This account-specific broker supports Google only.");
      const key = `${adapter.connectorId}/${adapter.serviceId}`;
      if (this.adapters.has(key)) throw new TypeError(`There is more than one connection adapter for ${key}.`);
      this.adapters.set(key, adapter);
    }
  }

  belongsTo(db:OneDb):boolean {return this.db===db;}

  private account(connectorId:string) {
    return connectorId === "google" && this.google ? this.google.currentAccount() : this.connectors.account(connectorId);
  }
  private service(connectorId:string, serviceId:string) {
    return connectorId === "google" && this.google ? this.google.currentService(serviceId) : this.connectors.service(connectorId,serviceId);
  }

  /**
   * Lists what this agent holds and what it could ask for. Only the agent's own grants are returned, the account
   * address is masked, and no token ever appears. Never reads another agent's grants.
   */
  connectionsList(agentId: string): ConnectionsListResult {
    const id = cleanConnectionAgentId(agentId);
    const now = this.now();
    const currentWorkspace = workspaceKey(this.db);
    const connections = this.grants.listForAgent(id).map((grant): ListedConnectionGrant => {
      const connector = connectorDefinition(grant.connectorId);
      const service = connectorService(grant.connectorId, grant.serviceId);
      const state = this.service(grant.connectorId, grant.serviceId);
      const account = this.account(grant.connectorId)?.account;
      const status = connectionGrantStatus(grant, now, currentWorkspace);
      return {
        grantId: grant.id,
        connectorId: grant.connectorId,
        connectorName: connector?.name ?? grant.connectorId,
        serviceId: grant.serviceId,
        serviceName: service?.name ?? grant.serviceId,
        ...(account && { account: maskAccount(account) }),
        state: state?.state ?? "discovered",
        capabilities: [...grant.capabilities],
        scopes: [...grant.scopes],
        scopesInWords: scopeWordsFor(grant.connectorId, grant.serviceId, grant.scopes),
        active: status === "active",
        status,
        enabled: grant.enabled,
        revoked: Boolean(grant.revokedAt),
        expired: status === "expired",
        createdAt: grant.createdAt,
        updatedAt: grant.updatedAt,
        ...(grant.expiresAt && { expiresAt: grant.expiresAt }),
        ...(grant.revokedAt && { revokedAt: grant.revokedAt }),
      };
    });

    const available: AvailableConnection[] = [];
    for (const connector of CONNECTOR_CATALOG) {
      if (connector.share !== "broker") continue;
      const account = this.account(connector.id)?.account;
      for (const service of connector.services) {
        const state = this.service(connector.id, service.id);
        if (!state || !ACTIVE_STATES.includes(state.state)) continue;
        const capabilities = service.available.filter((capability) => {
          if (!isCapabilityAvailable(connector.id, service.id, capability) || !state.enabled[capability]) return false;
          const needed = scopeStringsFor(connector.id, service.id, capability);
          return needed.length > 0 && needed.every((scope) => state.scopes.includes(scope));
        });
        if (capabilities.length === 0) continue;
        const scopes = [...new Set(capabilities.flatMap((capability) => scopeStringsFor(connector.id, service.id, capability)))];
        available.push({
          connectorId: connector.id,
          connectorName: connector.name,
          serviceId: service.id,
          serviceName: service.name,
          ...(account && { account: maskAccount(account) }),
          state: state.state,
          capabilities,
          scopes,
          scopesInWords: scopeWordsFor(connector.id, service.id, scopes),
        });
      }
    }
    return { agentId: id, connections, available };
  }

  /**
   * Decides a request from an agent for a connection, without writing anything. Fail-closed: an unknown connector or
   * service, a connector that cannot be shared, a capability this build does not have (Gmail write or send, or any
   * service not built yet) or a bad lifetime is denied. A connected service that the agent does not hold yet asks for
   * the user's approval; a service not connected in Solum asks for a connect card first.
   */
  authorizeConnectionRequest(input: ConnectionRequestInput): ConnectionRequestDecision {
    if (!input || typeof input !== "object") return deniedRequest("invalid", "A connection request needs an object.");
    let agentId: string;
    try { agentId = cleanConnectionAgentId(input.agentId); } catch { return deniedRequest("invalid", "Invalid agent id."); }
    if (typeof input.connectorId !== "string" || typeof input.serviceId !== "string") {
      return { ...deniedRequest("invalid", "A connection request needs a connector and a service."), agentId };
    }
    const connectorId = normalize(input.connectorId).trim();
    const serviceId = normalize(input.serviceId).trim();
    const withIds = { agentId, connectorId, serviceId };
    const connector = connectorDefinition(connectorId);
    if (!connector) return { ...deniedRequest("unknown_connector", "There is no such connector."), ...withIds };
    if (connector.share !== "broker") return { ...deniedRequest("not_shareable", `${connector.name} cannot be shared with cloud agents.`), ...withIds };
    const service = connectorService(connectorId, serviceId);
    if (!service) return { ...deniedRequest("unknown_service", "There is no such service for this connector."), ...withIds };

    const capabilities = parseCapabilities(input.capabilities);
    if (!capabilities) return { ...deniedRequest("invalid", "A connection request needs at least one valid capability."), ...withIds };
    const withCapabilities = { ...withIds, capabilities };
    for (const capability of capabilities) {
      if (!isCapabilityAvailable(connectorId, serviceId, capability)) {
        return { ...deniedRequest("capability_unavailable", `${service.name} ${capability} is not available in this build.`), ...withCapabilities };
      }
    }

    const ttlMs = input.ttlMs === undefined ? CONNECTION_BROKER_LIMITS.defaultTtlMs : input.ttlMs;
    if (typeof ttlMs !== "number" || !Number.isInteger(ttlMs) || ttlMs <= 0 || ttlMs > CONNECTION_BROKER_LIMITS.maxTtlMs) {
      return { ...deniedRequest("invalid_ttl", `The lifetime must be a whole number of milliseconds from 1 to ${CONNECTION_BROKER_LIMITS.maxTtlMs}.`), ...withCapabilities };
    }
    let requestReason: string | undefined;
    let agentName: string | undefined;
    try {
      requestReason = cleanRequestReason(input.reason);
      agentName = cleanRequestAgentName(input.agentName);
    } catch (error) {
      return { ...deniedRequest("invalid", error instanceof Error ? error.message : "Invalid request text."), ...withCapabilities };
    }

    const now = this.now();
    const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
    const scopes = [...new Set(capabilities.flatMap((capability) => scopeStringsFor(connectorId, serviceId, capability)))];
    const details = {
      ...withCapabilities,
      scopes,
      scopesInWords: scopeWordsFor(connectorId, serviceId, scopes),
      expiresAt,
      ...(requestReason !== undefined && { requestReason }),
      ...(agentName !== undefined && { agentName }),
    };

    const state = this.service(connectorId, serviceId);
    if (!state || !ACTIVE_STATES.includes(state.state)) {
      return { allowed: false, decision: "needs_connection", reason: `Connect ${service.name} in Solum first.`, ...details };
    }
    if (!capabilities.every((capability) => state.enabled[capability])) {
      return { allowed: false, decision: "needs_connection", reason: `Turn on ${service.name} ${capabilities.filter((capability) => !state.enabled[capability]).join(", ")} in Solum first.`, ...details };
    }
    if (!scopes.every((scope) => state.scopes.includes(scope))) {
      return { allowed: false, decision: "needs_connection", reason: `Connect ${service.name} in Solum again to grant the scopes this needs.`, ...details };
    }

    const existing = this.grants.get(agentId, connectorId, serviceId);
    if (existing && connectionGrantStatus(existing, now, workspaceKey(this.db)) === "active"
      && capabilities.every((capability) => existing.capabilities.includes(capability))
      && scopes.every((scope) => existing.scopes.includes(scope))) {
      return {
        allowed: true,
        decision: "already_granted",
        reason: `Agent ${agentId} already has an active grant for ${service.name}.`,
        ...details,
        expiresAt: existing.expiresAt ?? details.expiresAt,
        grant: existing,
      };
    }
    return { allowed: false, decision: "needs_approval", reason: `The user has to allow agent ${agentId} to use ${service.name}.`, ...details };
  }

  /** Decides a request and writes only the verdict to the audit log. Never creates a grant by itself. */
  connectionsRequest(input: ConnectionRequestInput): ConnectionRequestDecision {
    const decision = this.authorizeConnectionRequest(input);
    if (decision.agentId && decision.connectorId && decision.serviceId) {
      if (decision.decision === "denied") this.note(decision.agentId, decision.connectorId, decision.serviceId, "connections_request", "denied", "deny", decision.grant?.id);
      else if (decision.decision === "already_granted") this.note(decision.agentId, decision.connectorId, decision.serviceId, "connections_request", "used", "allow", decision.grant?.id);
      else this.note(decision.agentId, decision.connectorId, decision.serviceId, "connections_request", "used", "ask");
    }
    return decision;
  }

  /**
   * The permission decision for one `connections_call`, without calling the provider or writing an audit entry.
   * Fail-closed: checks the connector, the adapter and the action, the capability in this build, the connector state
   * in Solum, and then the grant as it is in the database right now.
   */
  authorizeConnectionCall(input: ConnectionCallInput): ConnectionCallDecision {
    if (!input || typeof input !== "object") return deniedCall("invalid", "A connection call needs an object.");
    let agentId: string;
    try { agentId = cleanConnectionAgentId(input.agentId); } catch { return deniedCall("invalid", "Invalid agent id."); }
    if (typeof input.connectorId !== "string" || typeof input.serviceId !== "string") {
      return { ...deniedCall("invalid", "A connection call needs a connector and a service."), agentId };
    }
    const connectorId = normalize(input.connectorId).trim();
    const serviceId = normalize(input.serviceId).trim();
    const withIds = { agentId, connectorId, serviceId };
    const connector = connectorDefinition(connectorId);
    if (!connector) return { ...deniedCall("unknown_connector", "There is no such connector."), ...withIds };
    if (connector.share !== "broker") return { ...deniedCall("not_shareable", `${connector.name} cannot be shared with cloud agents.`), ...withIds };
    const service = connectorService(connectorId, serviceId);
    if (!service) return { ...deniedCall("unknown_service", "There is no such service for this connector."), ...withIds };
    const adapter = this.adapters.get(`${connectorId}/${serviceId}`);
    if (!adapter) return { ...deniedCall("adapter_missing", `${service.name} has no connection adapter in this build.`), ...withIds };

    const action = typeof input.action === "string" ? normalize(input.action).trim() : "";
    if (!action || action.length > 100 || CONTROL_CHARS.test(action) || !AUDIT_ACTION.test(action)) {
      return { ...deniedCall("invalid", "The connection action is not valid."), ...withIds };
    }
    const withAction = { ...withIds, action };
    let capability: ConnectorCapability;
    if (input.capability !== undefined) {
      if (typeof input.capability !== "string" || !(CONNECTOR_CAPABILITIES as readonly string[]).includes(input.capability)) {
        return { ...deniedCall("invalid", `The capability must be one of: ${CONNECTOR_CAPABILITIES.join(", ")}.`), ...withAction };
      }
      capability = input.capability as ConnectorCapability;
    } else {
      const candidates = CONNECTOR_CAPABILITIES.filter((candidate) => adapter.actionsFor(candidate).includes(action));
      if (candidates.length === 1) capability = candidates[0]!;
      else if (candidates.length === 0) return { ...deniedCall("action_not_allowed", `${service.name} does not allow that action.`), ...withAction };
      else return { ...deniedCall("invalid", "Say which capability this action uses."), ...withAction };
    }
    const withCapability = { ...withAction, capability };
    if (!adapter.capabilities.includes(capability) || !isCapabilityAvailable(connectorId, serviceId, capability)) {
      return { ...deniedCall("capability_unavailable", `${service.name} ${capability} is not available in this build.`), ...withCapability };
    }
    if (!adapter.actionsFor(capability).includes(action)) {
      return { ...deniedCall("action_not_allowed", `${service.name} does not allow ${action} for ${capability}.`), ...withCapability };
    }

    const state = this.service(connectorId, serviceId);
    if (!state || !ACTIVE_STATES.includes(state.state)) {
      const denial: ConnectionDenialCode = state?.state === "needs_reauth" ? "needs_reauth" : "not_connected";
      return { ...deniedCall(denial, `${service.name} is not connected in Solum.`), ...withCapability };
    }
    if (!state.enabled[capability]) {
      return { ...deniedCall("capability_disabled", `${service.name} ${capability} is switched off in Solum.`), ...withCapability };
    }
    const neededScopes = scopeStringsFor(connectorId, serviceId, capability);
    if (!neededScopes.every((scope) => state.scopes.includes(scope))) {
      return { ...deniedCall("scope_not_granted", `${service.name} was not connected with the scope this needs.`), ...withCapability };
    }

    const grant = this.grants.get(agentId, connectorId, serviceId);
    if (!grant || (grant.accountId??LEGACY_CONNECTOR_ACCOUNT_ID)!==this.accountId) return { ...deniedCall("no_grant", `Agent ${agentId} has no grant for ${service.name}.`), ...withCapability };
    const status = connectionGrantStatus(grant, this.now(), workspaceKey(this.db));
    if (status === "revoked") return { ...deniedCall("grant_revoked", `The grant for ${service.name} was revoked.`), ...withCapability, grantId: grant.id };
    if (status === "disabled") return { ...deniedCall("grant_disabled", `The grant for ${service.name} is switched off.`), ...withCapability, grantId: grant.id };
    if (status === "expired") return { ...deniedCall("grant_expired", `The grant for ${service.name} has expired.`), ...withCapability, grantId: grant.id };
    if (status === "workspace_changed") return { ...deniedCall("workspace_changed", "The grant belongs to another workspace."), ...withCapability, grantId: grant.id };
    if (!grant.capabilities.includes(capability)) {
      return { ...deniedCall("capability_not_granted", `The grant does not include ${capability} for ${service.name}.`), ...withCapability, grantId: grant.id };
    }
    if (!neededScopes.every((scope) => grant.scopes.includes(scope))) {
      return { ...deniedCall("scope_not_granted", `The grant does not cover the scope ${service.name} needs.`), ...withCapability, grantId: grant.id };
    }
    const refused = adapter.authorizeCall?.({
      capability, action,
      ...(input.input !== undefined && { input: input.input }),
      ...(input.signal !== undefined && { signal: input.signal }),
    });
    if (refused) {
      return { ...deniedCall(refused.denial, refused.reason), ...withCapability, grantId: grant.id };
    }
    return { allowed: true, decision: "allowed", reason: `Allowed by the connection grant for agent ${agentId}.`, ...withCapability, grantId: grant.id };
  }

  /**
   * Decides and runs one `connections_call`. The permission is checked before the adapter runs and again after it
   * returns: a revoke, switch-off or expiry while the provider call was waiting discards the result. Only the name,
   * action and verdict go to the audit log, never the input, result, mail body, token or secret.
   */
  async connectionsCall(input: ConnectionCallInput, hostCurrent: () => boolean = () => true): Promise<ConnectionCallResult> {
    // The host owns this predicate (not the agent's request). A privacy/workspace/transport boundary must
    // suppress both the result and subsequent audit writes, even when an adapter was already waiting.
    const hostDenied = () => deniedCall("workspace_changed", "The connection is not available at the moment.");
    const currentHost = () => { try { return hostCurrent(); } catch { return false; } };
    if (!currentHost()) return hostDenied();
    // The same validated data must be inspected on every pre/post-call check even if a caller mutates its object.
    let snapshot:ConnectionCallInput;
    try { snapshot={...input,...(input.input!==undefined&&{input:structuredClone(input.input)})}; }
    catch { return deniedCall("invalid","The connection input cannot be copied."); }
    let check = this.authorizeConnectionCall(snapshot);
    // A yes counts only with what is saved at this moment. A keychain that does not answer allows nothing, and who is refused anyway
    // cannot bring up its question.
    if (check.allowed && this.google) {
      await this.google.look(snapshot.signal);
      if (!currentHost()) return hostDenied();
      check = this.authorizeConnectionCall(snapshot);
    }
    if (!check.allowed) {
      if (check.agentId && check.connectorId && check.serviceId) {
        this.note(check.agentId, check.connectorId, check.serviceId, check.action ?? "invalid", "denied", "deny", check.grantId);
      }
      return { ...check, allowed: false, decision: "denied" };
    }
    const connectorId = check.connectorId!, serviceId = check.serviceId!, agentId = check.agentId!, action = check.action!, capability = check.capability!;
    const adapter = this.adapters.get(`${connectorId}/${serviceId}`)!;
    const lease = this.google?.lease();
    const signal = lease?.signal ? (snapshot.signal ? AbortSignal.any([snapshot.signal, lease.signal]) : lease.signal) : snapshot.signal;
    const normalized: ConnectionCallInput = { agentId, connectorId, serviceId, action, capability, ...(snapshot.input !== undefined && {input:snapshot.input}), ...(signal && {signal}) };
    const grant = this.grants.get(agentId,connectorId,serviceId);
    if (!grant || grant.id!==check.grantId) return {...check,...deniedCall("grant_revoked","The reviewed grant changed.")};
    const grantSnapshot = JSON.stringify(grant);
    const assertCurrent=()=>{
      if (!currentHost()) throw new Error("The connection host changed.");
      signal?.throwIfAborted();
      if (grantSnapshot!==JSON.stringify(this.grants.get(agentId,connectorId,serviceId)) || !this.authorizeConnectionCall(normalized).allowed)
        throw new Error("The connection grant changed.");
    };
    this.note(agentId, connectorId, serviceId, action, "used", "allow", check.grantId);
    let result:unknown;
    try {
      assertCurrent();
      const call=()=>adapter.call({capability, action, ...(normalized.input !== undefined && {input:normalized.input}), ...(signal && {signal})});
      result = this.google && signal ? await this.google.withLease(signal,assertCurrent,call) : await call();
    } catch(error) {
      if (!currentHost()) return hostDenied();
      const current=this.authorizeConnectionCall(normalized);
      const changed=grantSnapshot!==JSON.stringify(this.grants.get(agentId,connectorId,serviceId));
      if (!lease?.signal.aborted && !changed && current.allowed) throw error;
      this.note(agentId,connectorId,serviceId,action,"denied","deny",check.grantId);
      if (!current.allowed) return {...current,allowed:false,decision:"denied"};
      return {...check,...deniedCall(changed?"grant_revoked":"needs_reauth","The connection or reviewed grant changed. Nothing from that request is returned.")};
    }
    if (!currentHost()) return hostDenied();
    const again = this.authorizeConnectionCall(normalized);
    if (!again.allowed) {
      if (again.agentId && again.connectorId && again.serviceId) {
        this.note(again.agentId, again.connectorId, again.serviceId, again.action ?? action, "denied", "deny", again.grantId ?? check.grantId);
      }
      return { ...again, allowed: false, decision: "denied" };
    }
    if (lease?.signal.aborted || signal?.aborted || grantSnapshot !== JSON.stringify(this.grants.get(agentId,connectorId,serviceId))) {
      this.note(agentId,connectorId,serviceId,action,"denied","deny",check.grantId);
      return {...check,...deniedCall("grant_revoked","The connection or reviewed grant changed. Nothing from that request is returned.")};
    }
    return { ...check, allowed: true, decision: "allowed", result };
  }

  /** A user's explicit yes, for the daemon or a test. The store also writes the grant to the audit log. */
  grantConnection(input: ConnectionGrantInput): ConnectionGrant {
    return this.grants.grant(input);
  }

  private note(agentId: string, connectorId: string, serviceId: string, action: string, event: ConnectionAuditEvent, decision: ConnectionAuditDecision, grantId?: string): void {
    this.audit.record({
      event,
      agentId,
      connectorId: safeAuditId(connectorId),
      accountId: this.accountId,
      serviceId: safeAuditId(serviceId),
      action: safeAuditAction(action),
      decision,
      ...(grantId !== undefined && { grantId }),
    });
  }
}
