import {
  assertExecutionAllowed, CalendarAdapterError, CalendarReadOnlyAdapter, CalendarReader, cleanConnectionAgentId, CONNECTION_BROKER_LIMITS, CONNECTION_GRANT_LIMITS, CONNECTOR_CAPABILITIES, connectorDefinition,
  ConnectionBroker, connectionGrantStatus, ConnectorStore, connectorService, ContactsAdapterError, ContactsReadOnlyAdapter, ContactsReader, DocsAdapterError, DocsReadOnlyAdapter, DocsReader, DriveAdapterError, DriveReadOnlyAdapter, DriveReader, FormsAdapterError, FormsReadOnlyAdapter, FormsReader, GmailAdapterError, GmailReadOnlyAdapter, GmailReader, isCapabilityAvailable, MeetAdapterError, MeetReadOnlyAdapter, MeetReader,
  scopeWordsFor, serviceScopeStrings, SheetsAdapterError, SheetsReadOnlyAdapter, SheetsReader, SlidesAdapterError, SlidesReadOnlyAdapter, SlidesReader, TasksAdapterError, TasksReadOnlyAdapter, TasksReader, workspaceKey,
  type ConnectionGrant, type ConnectionGrantInput, type ConnectionGrantStatus, type ConnectionRequestInput, type ConnectorCapability, type OneDb,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { googleConnectionOf } from "./connectors.js";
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
const brokers = new WeakMap<OneDb, ConnectionBroker>();

/** The broker of one workspace database. Built on first use and kept for the life of that database. */
export function connectionBrokerOf(db: OneDb): ConnectionBroker {
  let broker = brokers.get(db);
  if (!broker) {
    // The same Google connection the connector routes use, so a sign-in started there is the one Gmail reads with.
    const google = googleConnectionOf(db);
    broker = new ConnectionBroker({
      db,
      connectors: google.store,
      adapters: [
        new GmailReadOnlyAdapter(new GmailReader(google)),
        new ContactsReadOnlyAdapter(new ContactsReader(google)),
        new CalendarReadOnlyAdapter(new CalendarReader(google)),
        // Slice 4c: with `drive.file` only, reads are limited to the files in `drive_picked_files` (fail-closed);
        // the advanced `drive.readonly` scope, when Google granted it, lifts the allowlist.
        new DriveReadOnlyAdapter(new DriveReader(google), {
          pickedFiles: pickedDriveFilesOf(db),
          grantedScopes: () => google.store.service("google", "drive")?.scopes ?? [],
        }),
        new DocsReadOnlyAdapter(new DocsReader(google)),
        new SheetsReadOnlyAdapter(new SheetsReader(google)),
        new SlidesReadOnlyAdapter(new SlidesReader(google)),
        new TasksReadOnlyAdapter(new TasksReader(google)),
        new FormsReadOnlyAdapter(new FormsReader(google)),
        new MeetReadOnlyAdapter(new MeetReader(google)),
      ],
    });
    brokers.set(db, broker);
  }
  return broker;
}

/** Uses this broker for the workspace instead of the one built here: a test points it at a fake Google server. */
export function useConnectionBroker(db: OneDb, broker: ConnectionBroker): void {
  brokers.set(db, broker);
}

export interface ConnectionGrantView {
  id: string;
  agentId: string;
  agentName?: string;
  connectorId: string;
  connectorName: string;
  serviceId: string;
  serviceName: string;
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
  const revoked = connectionBrokerOf(ctx.db).grants.revokeAgent(agentId);
  if (revoked > 0) authorize(ctx, `revoke every connection permission of agent ${labelOf(agentName, agentId)} because ${INBOX_REVOKE_WORDS[why]}`);
  return revoked;
}

/**
 * The three tools a cloud agent has on the agent inbox port, under the identity of its token. The agent id always
 * comes from the token and never from an argument; nothing here can grant anything — only the user's own route does.
 */
export function connectionToolsOf(db: OneDb): InboxConnectionTools {
  return {
    list: (agent) => connectionBrokerOf(db).connectionsList(agent),
    request: (agent, args) => connectionBrokerOf(db).connectionsRequest(connectionRequestOf(agent, args)),
    call: (agent, args) => callConnection(db, agent, args),
  };
}

function connectionRequestOf(agent: string, args: Input): ConnectionRequestInput {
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

async function callConnection(db: OneDb, agent: string, args: Input) {
  const connectorId = reqString(args, "connectorId"), serviceId = reqString(args, "serviceId"), action = reqString(args, "action");
  const capability = optString(args, "capability");
  const input = args.input;
  if (input !== undefined && (typeof input !== "object" || input === null || Array.isArray(input))) {
    throw new InputError("input must be an object with the fields of the action.");
  }
  try {
    return await connectionBrokerOf(db).connectionsCall({
      agentId: agent, connectorId, serviceId, action,
      ...(capability !== undefined && { capability: capability as ConnectorCapability }),
      ...(input !== undefined && { input }),
    });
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
