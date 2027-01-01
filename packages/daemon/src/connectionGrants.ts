import {
  LEGACY_CONNECTOR_ACCOUNT_ID, PickedDriveFiles, isIncognito,
  assertExecutionAllowed, CalendarAdapterError, CalendarReadOnlyAdapter, CalendarReader, cleanConnectionAgentId, CONNECTION_BROKER_LIMITS, CONNECTION_GRANT_LIMITS, CONNECTOR_CAPABILITIES, connectorDefinition,
  ConnectionBroker, connectionGrantStatus, ConnectorStore, connectorService, ContactsAdapterError, ContactsReadOnlyAdapter, ContactsReader, DocsAdapterError, DocsReadOnlyAdapter, DocsReader, DriveAdapterError, DriveReadOnlyAdapter, DriveReader, FormsAdapterError, FormsReadOnlyAdapter, FormsReader, GmailAdapterError, GoogleLocked, GmailReadOnlyAdapter, GmailReader, isCapabilityAvailable, MeetAdapterError, MeetReadOnlyAdapter, MeetReader,
  scopeStringsFor, scopeWordsFor, serviceScopeStrings, SheetsAdapterError, SheetsReadOnlyAdapter, SheetsReader, SlidesAdapterError, SlidesReadOnlyAdapter, SlidesReader, TasksAdapterError, TasksReadOnlyAdapter, TasksReader, workspaceKey,
  type ConnectionGrant, type ConnectionGrantInput, type ConnectionGrantStatus, type ConnectionRequestDecision, type ConnectionRequestInput, withdrawConnectionAsks, type ConnectorCapability, type OneDb,
} from "@solum/core";
import { fromConnection } from "./agentView.js";
import type { SolumContext } from "./app.js";
import { googleConnectionOf, requireAccountOwner, type GoogleAccountCall } from "./connectors.js";
import { pickedDriveFilesOf } from "./drivePicker.js";
import type { InboxConnectionTools } from "./inboxServer.js";
import { HttpError } from "./refuse.js";
import { InputError, optString, optStrings, reqString, type Input } from "./validate.js";

/**
 * The daemon's part of the connection broker (#521, slice 2b of docs/research/connector-catalog.md): the user's
 * explicit yes for an agent to use a connected service (its capabilities, scopes and lifetime), switching a grant
 * off and on, revoking one or all of them, and the three tools a cloud agent calls on the agent inbox port —
 * `connections_list`, `connections_request` and `connections_call`. The store and every decision are the pure core
 * of #540 (`ConnectionGrants`, `ConnectionBroker`, `GmailReadOnlyAdapter`); this module only reads and changes them.
 *
 * A grant is never made by an agent: `connections_request` answers `needs_approval` at most, and only the user's own
 * `POST /api/connection-grants` writes it. Every change the user makes is audited as a `user_direct` settings change
 * with a fixed target built from the registry's own words; a body, a token, a secret or a mail is never written to
 * the audit log. Every agent decision goes to the broker's own #188 audit record (agent, connector, service, action,
 * verdict only).
 */

const UI_ACTOR = "desktop_ui";
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;

interface GrantCall {
  ctx: SolumContext;
  params: string[];
  body: Input;
}

/** One broker per workspace database: the grants in One DB, the connector state, and the Gmail read-only adapter. */
const brokers = new WeakMap<OneDb,Map<string,ConnectionBroker>>();
const brokerMap=(db:OneDb)=>{let entries=brokers.get(db);if(!entries)brokers.set(db,entries=new Map());return entries;};

/** The broker of one workspace database. Built on first use and kept for the life of that database. */
export function connectionBrokerOf(db: OneDb, accountId=LEGACY_CONNECTOR_ACCOUNT_ID): ConnectionBroker {
  const google = googleConnectionOf(db,accountId);
  const entries=brokerMap(db);let broker=entries.get(accountId);
  if (!broker) {
    // The same Google connection the connector routes use, so a sign-in started there is the one Gmail reads with.
    broker = new ConnectionBroker({
      db,
      connectors: google.store,
      google,
      adapters: [
        new GmailReadOnlyAdapter(new GmailReader(google)),
        new ContactsReadOnlyAdapter(new ContactsReader(google)),
        new CalendarReadOnlyAdapter(new CalendarReader(google)),
        // Slice 4c: with `drive.file` only, reads are limited to the files in `drive_picked_files` (fail-closed);
        // the advanced `drive.readonly` scope, when Google granted it, lifts the allowlist.
        new DriveReadOnlyAdapter(new DriveReader(google), {
          pickedFiles: accountId===LEGACY_CONNECTOR_ACCOUNT_ID?pickedDriveFilesOf(db):new PickedDriveFiles(db,Date.now,accountId),
          grantedScopes: () => google.currentService("drive")?.scopes ?? [],
        }),
        new DocsReadOnlyAdapter(new DocsReader(google)),
        new SheetsReadOnlyAdapter(new SheetsReader(google)),
        new SlidesReadOnlyAdapter(new SlidesReader(google)),
        new TasksReadOnlyAdapter(new TasksReader(google)),
        new FormsReadOnlyAdapter(new FormsReader(google)),
        new MeetReadOnlyAdapter(new MeetReader(google)),
      ],
    });
    entries.set(accountId,broker);
  }
  return broker;
}

/** Uses this broker for the workspace instead of the one built here: a test points it at a fake Google server. */
export function useConnectionBroker(db: OneDb, broker: ConnectionBroker): void {
  if(!broker.belongsTo(db))throw new TypeError("Connection broker belongs to another workspace.");
  brokerMap(db).set(broker.accountId,broker);
}

export interface ConnectionGrantView {
  id: string;
  agentId: string;
  agentName?: string;
  connectorId: string;
  connectorName: string;
  serviceId: string;
  serviceName: string;
  /** Explicit local instance, present for the account-scoped owner surface. */
  accountId?: string;
  /** The account at the provider, for the user's own list. An agent only ever sees it masked. */
  account?: string;
  capabilities: ConnectorCapability[];
  scopes: string[];
  scopesInWords: string[];
  enabled: boolean;
  revoked: boolean;
  expired: boolean;
  active: boolean;
  status: ConnectionGrantStatus;
  createdAt: string;
  updatedAt: string;
  expiresAt?: string;
  revokedAt?: string;
}

const serviceNameOf = (grant: Pick<ConnectionGrant, "connectorId" | "serviceId">) =>
  connectorService(grant.connectorId, grant.serviceId)?.name ?? grant.serviceId;

function viewOf(store: ConnectorStore, grant: ConnectionGrant, now: Date, currentWorkspace: string): ConnectionGrantView {
  const connector = connectorDefinition(grant.connectorId);
  const account = store.account(grant.connectorId)?.account;
  const status = connectionGrantStatus(grant, now, currentWorkspace);
  return {
    id: grant.id,
    agentId: grant.agentId,
    ...(grant.agentName && { agentName: grant.agentName }),
    connectorId: grant.connectorId,
    connectorName: connector?.name ?? grant.connectorId,
    serviceId: grant.serviceId,
    serviceName: serviceNameOf(grant),
    ...(account && { account }),
    capabilities: [...grant.capabilities],
    scopes: [...grant.scopes],
    scopesInWords: scopeWordsFor(grant.connectorId, grant.serviceId, grant.scopes),
    enabled: grant.enabled,
    revoked: Boolean(grant.revokedAt),
    expired: status === "expired",
    active: status === "active",
    status,
    createdAt: grant.createdAt,
    updatedAt: grant.updatedAt,
    ...(grant.expiresAt && { expiresAt: grant.expiresAt }),
    ...(grant.revokedAt && { revokedAt: grant.revokedAt }),
  };
}

/** Every grant in whatever state it is, newest first. Never a token: a grant holds none. */
export function connectionGrantsStatus({ ctx }: { ctx: SolumContext }): { grants: ConnectionGrantView[] } {
  const now = new Date(), current = workspaceKey(ctx.db), store = new ConnectorStore(ctx.db);
  return { grants: connectionBrokerOf(ctx.db).grants.list().map((grant) => viewOf(store, grant, now, current)) };
}

/** What the user sees as the agent: the name it is known by, or its id when it has none. One readable line. */
const labelOf = (name: string | undefined, id: string) => (name ?? "").replace(/\p{C}/gu, "").replace(/\s+/g, " ").trim().slice(0, 100) || id;

/** Every change here is the user's own, so it goes into the audit log as it is made. Only fixed words are in it. */
function authorize(ctx: SolumContext, target: string) {
  assertExecutionAllowed(
    { action: "settings_change", target, provenance: "user_direct", actor: UI_ACTOR },
    (decision) => ctx.db.recordAudit({ ...decision, actor: UI_ACTOR }),
  );
}

function grantById(ctx: SolumContext, id: string): ConnectionGrant {
  const grant = connectionBrokerOf(ctx.db).grants.list().find((candidate) => candidate.id === id);
  if (!grant) throw new HttpError(404, "Connection permission not found.");
  return grant;
}

/**
 * Validates everything a grant needs before anything is audited, so a refused body leaves no audit entry. The store
 * checks the same rules again; nothing invalid reaches it.
 */
function connectionGrantInputOf(body: Input, now: Date): ConnectionGrantInput & { serviceName: string; expiresAt: string } {
  const rawAgentId = reqString(body, "agentId");
  let agentId: string;
  try { agentId = cleanConnectionAgentId(rawAgentId); } catch (error) { throw new InputError((error as Error).message); }
  const connectorId = normalizeKey(reqString(body, "connectorId"), "connectorId");
  const serviceId = normalizeKey(reqString(body, "serviceId"), "serviceId");
  const connector = connectorDefinition(connectorId);
  if (!connector) throw new InputError(`There is no connector called ${connectorId}.`);
  if (connector.share !== "broker") throw new InputError(`${connector.name} cannot be shared with cloud agents.`);
  const service = connectorService(connectorId, serviceId);
  if (!service) throw new InputError(`${connectorId} has no service called ${serviceId}.`);

  const capabilities = optStrings(body, "capabilities");
  if (!capabilities || capabilities.length === 0) throw new InputError(`capabilities must be a non-empty list of: ${CONNECTOR_CAPABILITIES.join(", ")}.`);
  for (const capability of capabilities) {
    if (!(CONNECTOR_CAPABILITIES as readonly string[]).includes(capability)) {
      throw new InputError(`The capability must be one of: ${CONNECTOR_CAPABILITIES.join(", ")}.`);
    }
    if (!isCapabilityAvailable(connectorId, serviceId, capability as ConnectorCapability)) {
      throw new InputError(`${service.name} ${capability} is not available in this build.`);
    }
  }
  const wanted = CONNECTOR_CAPABILITIES.filter((capability) => capabilities.includes(capability));

  const rawScopes = optStrings(body, "scopes");
  let scopes: string[] | undefined;
  if (rawScopes !== undefined) {
    if (rawScopes.length === 0) throw new InputError("A connection grant needs at least one scope.");
    if (rawScopes.length > CONNECTION_GRANT_LIMITS.scopes) throw new InputError(`A grant may name at most ${CONNECTION_GRANT_LIMITS.scopes} scopes.`);
    const allowed = new Set(serviceScopeStrings(connectorId, serviceId));
    for (const scope of rawScopes) {
      if (!scope || scope.length > CONNECTION_GRANT_LIMITS.scope || CONTROL_CHARS.test(scope)) throw new InputError("A scope must be a non-empty scope string.");
      if (!allowed.has(scope.normalize("NFC"))) throw new InputError(`The scope is not listed for ${connectorId} ${serviceId}.`);
    }
    scopes = rawScopes;
  }

  const rawName = optString(body, "agentName");
  let agentName: string | undefined;
  if (rawName !== undefined) {
    if (CONTROL_CHARS.test(rawName)) throw new InputError("The agent name must not contain control characters.");
    const clean = rawName.normalize("NFC").trim().slice(0, CONNECTION_GRANT_LIMITS.name);
    if (clean) agentName = clean;
  }

  const rawExpiresAt = optString(body, "expiresAt");
  const ttlMs = body.ttlMs;
  if (rawExpiresAt !== undefined && ttlMs !== undefined) throw new InputError("Give either expiresAt or ttlMs, not both.");
  let expiresAt: string;
  if (rawExpiresAt !== undefined) {
    const ms = Date.parse(rawExpiresAt);
    if (!Number.isFinite(ms) || ms <= now.getTime()) throw new InputError("The expiry must be a date later than now.");
    expiresAt = new Date(ms).toISOString();
  } else {
    const lifetime = ttlMs ?? CONNECTION_BROKER_LIMITS.defaultTtlMs;
    if (typeof lifetime !== "number" || !Number.isInteger(lifetime) || lifetime <= 0 || lifetime > CONNECTION_BROKER_LIMITS.maxTtlMs) {
      throw new InputError(`The lifetime must be a whole number of milliseconds from 1 to ${CONNECTION_BROKER_LIMITS.maxTtlMs}.`);
    }
    expiresAt = new Date(now.getTime() + lifetime).toISOString();
  }

  return {
    agentId, connectorId, serviceId, capabilities: wanted,
    ...(scopes !== undefined && { scopes }), ...(agentName !== undefined && { agentName }), expiresAt,
    serviceName: service.name,
  };
}

function normalizeKey(value: string, field: string): string {
  if (CONTROL_CHARS.test(value)) throw new InputError(`${field} must not contain control characters.`);
  const clean = value.normalize("NFC").trim();
  if (!clean) throw new InputError(`${field} must not be empty.`);
  if (clean.length > CONNECTION_GRANT_LIMITS.id) throw new InputError(`${field} must be at most ${CONNECTION_GRANT_LIMITS.id} characters.`);
  return clean;
}

/**
 * The user's explicit yes for one agent on one service: the capabilities and scopes approved, until the expiry
 * given (or 24 hours by default, at most 7 days). A new yes replaces the earlier grant of that agent and service.
 */
export function grantConnection({ ctx, body }: GrantCall) {
  if (Object.hasOwn(body, "accountId") || (body.connectorId === "google" && new ConnectorStore(ctx.db).accounts("google").some(row => row.accountId !== LEGACY_CONNECTOR_ACCOUNT_ID)))
    throw new InputError("Choose the account-specific connection permission route.");
  const { serviceName, ...input } = connectionGrantInputOf(body, new Date());
  authorize(ctx, `let the agent ${labelOf(input.agentName, input.agentId)} ${input.capabilities.join(" and ")} ${serviceName} until ${input.expiresAt}`);
  const grant = connectionBrokerOf(ctx.db).grantConnection(input);
  return { grant: viewOf(new ConnectorStore(ctx.db), grant, new Date(), workspaceKey(ctx.db)), ...connectionGrantsStatus({ ctx }) };
}

/** Switches an existing grant off at once, keeping its capabilities and expiry. The agent's next call is refused. */
export function disableConnectionGrant({ ctx, params }: GrantCall) {
  const grant = grantById(ctx, params[0] ?? "");
  authorize(ctx, `switch off the connection permission of agent ${labelOf(grant.agentName, grant.agentId)} for ${serviceNameOf(grant)}`);
  const changed = connectionBrokerOf(ctx.db).grants.disable(grant.agentId, grant.connectorId, grant.serviceId);
  return { changed, ...connectionGrantsStatus({ ctx }) };
}

/** Switches an existing grant back on. A revoked, expired or other-workspace grant needs a new explicit yes. */
export function enableConnectionGrant({ ctx, params }: GrantCall) {
  const grant = grantById(ctx, params[0] ?? "");
  const label = labelOf(grant.agentName, grant.agentId), name = serviceNameOf(grant);
  const status = connectionGrantStatus(grant, new Date(), workspaceKey(ctx.db));
  if (status === "revoked") throw new HttpError(409, `The connection permission of agent ${label} for ${name} was revoked. Grant it again to let the agent use it.`);
  if (status === "expired") throw new HttpError(409, `The connection permission of agent ${label} for ${name} has expired. Grant it again to let the agent use it.`);
  if (status === "workspace_changed") throw new HttpError(409, `The connection permission of agent ${label} for ${name} belongs to another workspace. Grant it again to let the agent use it.`);
  authorize(ctx, `switch on the connection permission of agent ${label} for ${name}`);
  if (!connectionBrokerOf(ctx.db).grants.enable(grant.agentId, grant.connectorId, grant.serviceId)) {
    throw new HttpError(409, `The connection permission of agent ${label} for ${name} cannot be switched on any more. Grant it again to let the agent use it.`);
  }
  return connectionGrantsStatus({ ctx });
}

/** Revokes the agent's grant on that service for good: the next call is refused and it cannot be switched on again. */
export function revokeConnectionGrant({ ctx, params }: GrantCall) {
  const grant = grantById(ctx, params[0] ?? "");
  if (grant.revokedAt) return { revoked: false, ...connectionGrantsStatus({ ctx }) };
  authorize(ctx, `revoke the connection permission of agent ${labelOf(grant.agentName, grant.agentId)} for ${serviceNameOf(grant)}`);
  return { revoked: connectionBrokerOf(ctx.db).grants.revoke(grant.agentId, grant.connectorId, grant.serviceId), ...connectionGrantsStatus({ ctx }) };
}

/** Revokes every grant that is not revoked yet, and says how many there were. */
export function revokeAllConnectionGrants({ ctx }: GrantCall) {
  authorize(ctx, "revoke the connection permission of every agent");
  return { revoked: connectionBrokerOf(ctx.db).grants.revokeAll(), ...connectionGrantsStatus({ ctx }) };
}

/** Account-specific owner endpoints, bound to the same managed transport as the Google account panel. */
function googleGrantScope(call: GoogleAccountCall) {
  requireAccountOwner(call);
  const accountId = call.params[0];
  if (!accountId) throw new InputError("Choose a Google account connection.");
  const google = googleConnectionOf(call.ctx.db, accountId);
  const broker = connectionBrokerOf(call.ctx.db, accountId);
  const current = workspaceKey(call.ctx.db);
  const view = (grant: ConnectionGrant): ConnectionGrantView => ({
    ...viewOf(google.store, grant, new Date(), current), accountId,
  });
  const list = () => ({ grants: broker.grants.list().filter(grant => grant.connectorId === "google").map(view) });
  const byId = (id: string | undefined) => {
    const grant = broker.grants.list().find(g => g.connectorId === "google" && g.id === id);
    if (!grant) throw new HttpError(404, "Connection permission not found in this account.");
    return grant;
  };
  const requireService = async (input: ConnectionGrantInput) => {
    if (input.connectorId !== "google") throw new InputError("Choose a Google Workspace service for this account.");
    await google.look();
    requireAccountOwner(call);
    const evidence = google.accountEvidence(), service = google.currentService(input.serviceId, evidence);
    const scopes = input.scopes ?? input.capabilities.flatMap(capability => scopeStringsFor("google", input.serviceId, capability));
    if (!evidence.bound || !service || !["authenticated", "connected", "error"].includes(service.state)
      || !input.capabilities.every(capability => service.enabled[capability])
      || !scopes.every(scope => service.scopes.includes(scope)))
      throw new HttpError(409, "Connect the chosen Google account and enable the reviewed service scopes first.");
    const agent = call.ctx.inbox.agent(input.agentId);
    if (!agent || agent.token !== "active") throw new HttpError(409, "Choose a connected inbox agent with an active token.");
    return agent;
  };
  return { accountId, broker, current, view, list, byId, requireService };
}

export function googleAccountGrantsStatus(call: GoogleAccountCall) {
  return googleGrantScope(call).list();
}

export async function grantGoogleAccountConnection(call: GoogleAccountCall) {
  const scope = googleGrantScope(call);
  // The owner-selected instance lives only in the path. Do not accept aliases or silently ignore a second account ID.
  const allowed = ["agentId", "connectorId", "serviceId", "capabilities", "scopes", "expiresAt", "ttlMs"];
  if (Object.keys(call.body).some(key => !allowed.includes(key))) throw new InputError("Unexpected account permission field.");
  const { serviceName, ...input } = connectionGrantInputOf(call.body, new Date());
  const agent = await scope.requireService(input);
  authorize(call.ctx, `let inbox agent ${labelOf(agent.name, agent.id)} ${input.capabilities.join(" and ")} ${serviceName} on Google account ${scope.accountId} until ${input.expiresAt}`);
  const grant = scope.broker.grantConnection({ ...input, agentName: agent.name });
  return { grant: scope.view(grant), ...scope.list() };
}

export async function updateGoogleAccountGrant(call: GoogleAccountCall) {
  const scope = googleGrantScope(call), grant = scope.byId(call.params[1]);
  if (Object.keys(call.body).length !== 1 || typeof call.body.action !== "string" || !["enable", "disable", "revoke"].includes(call.body.action))
    throw new InputError("Choose enable, disable or revoke for this permission.");
  const action = call.body.action;
  if (action === "enable") {
    const status = connectionGrantStatus(grant, new Date(), scope.current);
    if (!["active", "disabled"].includes(status)) throw new HttpError(409, "A new explicit permission grant is required.");
    await scope.requireService(grant);
  }
  authorize(call.ctx, `${action} Google account ${scope.accountId} permission for inbox agent ${labelOf(grant.agentName, grant.agentId)} and ${serviceNameOf(grant)}`);
  const operation = action === "enable" ? scope.broker.grants.enable.bind(scope.broker.grants)
    : action === "disable" ? scope.broker.grants.disable.bind(scope.broker.grants)
      : scope.broker.grants.revoke.bind(scope.broker.grants);
  const changed = operation(grant.agentId, grant.connectorId, grant.serviceId);
  return { changed, ...scope.list() };
}

export type InboxAgentRevokeReason = "token_revoked" | "removed" | "permission_taken_back";

const INBOX_REVOKE_WORDS: Record<InboxAgentRevokeReason, string> = {
  token_revoked: "its inbox token was revoked",
  removed: "it was removed from the inbox",
  permission_taken_back: "its inbox permission was taken back",
};

/**
 * An inbox agent whose token is revoked or that is removed from the inbox loses every connection grant at once:
 * the token is what its grants were made to, so nothing outlives it. Each grant is revoked in the store (the
 * broker's own #188 log records it) and, when any was still live, one `user_direct` settings change is written with
 * fixed words only. Returns how many grants were revoked.
 */
export function revokeConnectionsOfInboxAgent(ctx: SolumContext, agentId: string, agentName: string, why: InboxAgentRevokeReason): number {
  withdrawConnectionAsks(ctx.db, agentId);
  const revoked = connectionBrokerOf(ctx.db).grants.revokeAgent(agentId);
  if (revoked > 0) authorize(ctx, `revoke every connection permission of agent ${labelOf(agentName, agentId)} because ${INBOX_REVOKE_WORDS[why]}`);
  return revoked;
}

/** What an agent is told of an account is never taken from a state that nobody has checked. Nothing is read where that state already says no. */
async function isBound(db: OneDb, accountId?: string): Promise<boolean> {
  const google = googleConnectionOf(db, accountId);
  if (google.accountEvidence().bound) await google.look();
  return google.accountEvidence().bound;
}

/**
 * The three tools a cloud agent has on the agent inbox port, under the identity of its token. The agent id always
 * comes from the token and never from an argument; nothing here can grant anything — only the user's own route does.
 */
export function connectionToolsOf(db: OneDb): InboxConnectionTools {
  return {
    list: async (agent) => { await isBound(db); return connectionBrokerOf(db).connectionsList(agent); },
    request: async (agent, args) => { await isBound(db); return connectionBrokerOf(db).connectionsRequest(connectionRequestOf(agent, args)); },
    call: (agent, args) => callConnection(db, agent, args),
  };
}

function connectionRequestOf(agent: string, args: Input): ConnectionRequestInput {
  if (Object.hasOwn(args, "accountId")) throw new InputError("Account selection requires the explicit account-scoped connection tools.");
  const connectorId = reqString(args, "connectorId"), serviceId = reqString(args, "serviceId");
  const capabilities = args.capabilities;
  if (!Array.isArray(capabilities)) throw new InputError(`capabilities must be a list of: ${CONNECTOR_CAPABILITIES.join(", ")}.`);
  const ttlMs = args.ttlMs;
  if (ttlMs !== undefined && typeof ttlMs !== "number") throw new InputError("ttlMs must be a number of milliseconds.");
  const reason = optString(args, "reason"), agentName = optString(args, "agentName");
  return {
    agentId: agent, connectorId, serviceId, capabilities: capabilities as ConnectorCapability[],
    ...(ttlMs !== undefined && { ttlMs }), ...(reason !== undefined && { reason }), ...(agentName !== undefined && { agentName }),
  };
}

async function callConnection(db: OneDb, agent: string, args: Input, broker = connectionBrokerOf(db), current:()=>boolean = ()=>true) {
  if (Object.hasOwn(args, "accountId")) throw new InputError("Account selection requires the explicit account-scoped connection tools.");
  const connectorId = reqString(args, "connectorId"), serviceId = reqString(args, "serviceId"), action = reqString(args, "action");
  const capability = optString(args, "capability");
  const input = args.input;
  if (input !== undefined && (typeof input !== "object" || input === null || Array.isArray(input))) {
    throw new InputError("input must be an object with the fields of the action.");
  }
  try {
    const answer = await broker.connectionsCall({
      agentId: agent, connectorId, serviceId, action,
      ...(capability !== undefined && { capability: capability as ConnectorCapability }),
      ...(input !== undefined && { input }),
    }, current);
    return answer.allowed ? { ...answer, ...fromConnection(db, action, answer.result) } : answer;
  } catch (error) {
    // A field of the action that Gmail or the adapter refuses is the caller's input, not a broken connection.
    if (error instanceof GmailAdapterError || error instanceof ContactsAdapterError || error instanceof CalendarAdapterError || error instanceof DriveAdapterError || error instanceof DocsAdapterError || error instanceof SheetsAdapterError || error instanceof SlidesAdapterError || error instanceof TasksAdapterError || error instanceof FormsAdapterError || error instanceof MeetAdapterError || error instanceof TypeError || error instanceof RangeError) throw new InputError(error.message);
    // Gmail or Google did not answer well (rate limit, outage, sign-in): the permission stood, the call did not.
    return {
      allowed: false, decision: "error", denial: "provider_error",
      reason: error instanceof Error ? error.message : "The connection call failed.",
      agentId: agent, connectorId, serviceId, action,
    };
  }
}

/** Scoped inbox adapter for HTTP/MCP, including a fixed legacy-only compatibility path.
 * The host supplies the token's agent ID. The agent cannot enumerate unrelated account IDs or choose an ambient account.
 */
export function accountScopedConnectionToolsOf(db: OneDb, host?: SolumContext | (()=>SolumContext), legacyProtocol=false, ask?: (decision: ConnectionRequestDecision, accountId: string, ttlMs: number | undefined) => string): InboxConnectionTools {
  const privateSession = () => isIncognito(db);
  const hostCurrent = (agent: string, doorCurrent:()=>boolean = ()=>true) => {
    const ctx=typeof host==="function"?host():host;
    const key=ctx?.workspaceKey, dir=ctx?.workspaceDir, version=ctx?.incognito.version;
    return () => {
      try { return doorCurrent()&&!privateSession()&&(!ctx||ctx.db===db&&ctx.workspaceKey===key&&ctx.workspaceDir===dir&&workspaceKey(db)===key&&!ctx.recoveryOnly&&!ctx.closing?.signal.aborted&&ctx.incognito.version===version&&ctx.inbox.agent(agent)?.token==="active"); }
      catch { return false; }
    };
  };
  const unavailable = () => ({ allowed: false, decision: "denied", denial: "no_grant",
    reason: "Choose a connection account granted to this agent by the owner." });
  async function selected(agent: string, args: Input) {
    if (privateSession()) return undefined;
    const connectorId = reqString(args, "connectorId"), serviceId = reqString(args, "serviceId");
    const explicit=Object.hasOwn(args,"accountId");
    const accountId = explicit ? optString(args, "accountId") : legacyProtocol?LEGACY_CONNECTOR_ACCOUNT_ID:undefined;
    // An older request without an account ID can only address its original fixed legacy instance.
    // Never select a newly linked account by omission, position or provider name.
    if (accountId === undefined || !accountId || (connectorId !== "google" && accountId !== LEGACY_CONNECTOR_ACCOUNT_ID)) return undefined;
    try {
      const broker = connectionBrokerOf(db, accountId);
      if (accountId !== LEGACY_CONNECTOR_ACCOUNT_ID && !broker.grants.get(agent, connectorId, serviceId)) return undefined;
      if (connectorId === "google" && !await isBound(db, accountId) && explicit) return undefined;
      const { accountId: _accountId, ...rest } = args;
      return { broker, accountId, rest };
    } catch (error) {
      if (error instanceof GoogleLocked) throw error;
      return undefined;
    }
  }
  return {
    list: async agent => {
      const current = hostCurrent(agent);
      if (!current()) return { agentId: agent, connections: [], available: [] };
      const others = new ConnectorStore(db).accounts("google").filter(row => row.accountId !== LEGACY_CONNECTOR_ACCOUNT_ID && connectionBrokerOf(db, row.accountId).grants.listForAgent(agent).length);
      const legacyBound = await isBound(db);
      for (const row of others) await isBound(db, row.accountId);
      if (!current()) return { agentId: agent, connections: [], available: [] };
      const legacy = connectionBrokerOf(db), view = legacy.connectionsList(agent);
      const connections = view.connections.map(row => ({
        ...row, ...(row.connectorId === "google" && !legacyBound && { account: undefined, active: false, state: "needs_reauth" as const }),
        accountId: LEGACY_CONNECTOR_ACCOUNT_ID,
      }));
      const available = view.available.filter(row => row.connectorId !== "google" || legacyBound)
        .map(row => ({ ...row, accountId: LEGACY_CONNECTOR_ACCOUNT_ID }));
      for (const row of others) {
        const broker = connectionBrokerOf(db, row.accountId);
        if (!broker.grants.listForAgent(agent).length) continue;
        const scoped = broker.connectionsList(agent);
        // The owner grants an account and service first; do not advertise its other connected services.
        connections.push(...scoped.connections.map(grant => ({
          ...grant, ...(grant.active ? {} : { account: undefined }), accountId: row.accountId,
        })));
      }
      return { agentId: view.agentId, connections, available };
    },
    request: async (agent, args) => {
      const current=hostCurrent(agent);
      if(!current())return unavailable();
      const scope = await selected(agent, args);
      if (!scope || !current()) return unavailable();
      const wish = connectionRequestOf(agent, scope.rest), decision = scope.broker.connectionsRequest(wish);
      // Here the user hears of it. What came of that goes to the agent beside the decision, which stays what it is.
      if (ask && decision.decision === "needs_approval") decision.reason += " " + ask(decision, scope.accountId, wish.ttlMs);
      return { ...decision, accountId: scope.accountId };
    },
    call: async (agent, args, doorCurrent) => {
      const current=hostCurrent(agent,doorCurrent);
      if(!current())return unavailable();
      const scope = await selected(agent, args);
      if (!scope || !current()) return unavailable();
      const result=await callConnection(db, agent, scope.rest, scope.broker,current);
      return current()?{...result,accountId:scope.accountId}:unavailable();
    },
  };
}
