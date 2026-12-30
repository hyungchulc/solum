import {
  assertExecutionAllowed, workspaceKey, CONNECTOR_CAPABILITIES, CONNECTOR_CATALOG, connectorService, isCapabilityAvailable, openGoogleConnection,
  type ConnectorAccount, type ConnectorCapability, type ConnectorDefinition, type ConnectorOs, type ConnectorScope, type ConnectorService,
  type ConnectorServiceState, type ConnectorShare, type ConnectorState, type ConnectorStatus, type GoogleConnection, type OneDb,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError } from "./refuse.js";
import { InputError, optBoolean, optString, optStrings, reqEnum, reqString, type Input } from "./validate.js";

/**
 * The daemon's connector routes (#521, docs/research/connector-catalog.md): the back end of the Connections screen
 * for the Google Workspace connection — the catalog with the state of each service, the user's own Google OAuth
 * client, starting a sign-in, disconnecting, and turning one capability of a service on or off.
 *
 * Everything a connector holds stays where slice 1 put it: the OAuth client and the tokens in `Credentials`
 * (`credentials-connectors`, the OS keychain where there is one) and the account and service states in One DB
 * (`connector_accounts`, `connector_services`). No route ever answers with a token or a client secret; the client ID,
 * which Google does not treat as a secret, is the only part of the client that is shown back.
 *
 * Every change is the user's own and is recorded in the audit log as a `user_direct` `settings_change` with a target
 * built from the registry's own words. No token, secret, sign-in address or provider content is written to that log.
 * A sign-in that waits ends when the browser comes back to the loopback address of this computer, or after ten
 * minutes; a code that is already on its way is not used after cancel or disconnect.
 */

const UI_ACTOR = "desktop_ui";
/** The same characters `GoogleConnection.saveClient` accepts: printable ASCII without spaces. */
const CLIENT_FIELD = /^[\x21-\x7e]{1,2000}$/;
const ACTIVE_STATES: readonly ConnectorState[] = ["authenticated", "connected", "error"];

interface ConnectorCall {
  ctx: SolumContext;
  params: string[];
  body: Input;
  signal?: AbortSignal;
  workspaceSeen?: string;
}

/** One Google connection per workspace database: the OAuth client, the sign-in under way and the tokens. */
const googles = new WeakMap<OneDb, GoogleConnection>();

/** The Google connection of one workspace database, built on first use and kept for the life of that database. */
export function googleConnectionOf(db: OneDb): GoogleConnection {
  let google = googles.get(db);
  if (!google) {
    google = openGoogleConnection(db);
    googles.set(db, google);
  }
  return google;
}

/** Uses this Google connection for the workspace instead of the one built here: a test points it at a fake server. */
export function useGoogleConnection(db: OneDb, google: GoogleConnection): void {
  googles.set(db, google);
}

/** The user's Google OAuth client as the screen may see it: never the secret, only whether one is kept. */
export interface GoogleClientView {
  configured: boolean;
  /** Google does not treat the client ID as a secret. */
  clientId?: string;
  hasClientSecret: boolean;
}

export interface ConnectorServiceView {
  serviceId: string;
  name: string;
  state: ConnectorState;
  /** The scopes Google granted for this service. */
  scopes: string[];
  /** Which capabilities the user turned on. */
  enabled: Record<ConnectorCapability, boolean>;
  /** The capabilities this build can use for the service. Anything else is refused. */
  available: ConnectorCapability[];
  /** The provider scopes of each capability, with the purpose and sensitivity the consent text shows. */
  capabilityScopes: Partial<Record<ConnectorCapability, readonly ConnectorScope[]>>;
  note?: string;
  connectedAt?: string;
  updatedAt?: string;
  lastError?: string;
}

export interface ConnectorView {
  id: string;
  name: string;
  status: ConnectorStatus;
  os: ConnectorOs;
  share: ConnectorShare;
  auth: string;
  note?: string;
  services: ConnectorServiceView[];
  /** The account row of a connector that has code here. Absent until the user saves a client or connects. */
  account?: ConnectorAccount;
  /** Only the Google connector has an OAuth client of the user's own. */
  client?: GoogleClientView;
}

const catalogFields = (connector: ConnectorDefinition) => ({
  id: connector.id, name: connector.name, status: connector.status, os: connector.os, share: connector.share, auth: connector.auth,
  ...(connector.note && { note: connector.note }),
});

const discoveredService = (connectorId: string, serviceId: string): ConnectorServiceState => ({
  connectorId, serviceId, state: "discovered", scopes: [], enabled: { read: false, write: false, send: false },
});

function serviceView(service: ConnectorService, state: ConnectorServiceState): ConnectorServiceView {
  return {
    serviceId: service.id,
    name: service.name,
    state: state.state,
    scopes: [...state.scopes],
    enabled: { ...state.enabled },
    available: [...service.available],
    capabilityScopes: service.scopes,
    ...(service.note && { note: service.note }),
    ...(state.connectedAt && { connectedAt: state.connectedAt }),
    ...(state.updatedAt && { updatedAt: state.updatedAt }),
    ...(state.lastError && { lastError: state.lastError }),
  };
}

function googleClientView(google: GoogleConnection): GoogleClientView {
  const client = google.client();
  return client ? { configured: true, clientId: client.clientId, hasClientSecret: Boolean(client.clientSecret) } : { configured: false, hasClientSecret: false };
}

/** The catalog with the state of every connector and service. Never a token and never a client secret. */
export function connectorsStatus({ ctx }: { ctx: SolumContext }): { connectors: ConnectorView[] } {
  const google = googleConnectionOf(ctx.db), evidence = google.accountEvidence();
  return {
    connectors: CONNECTOR_CATALOG.map((connector): ConnectorView => {
      if (connector.id !== "google") {
        return {
          ...catalogFields(connector),
          services: connector.services.map((service) => serviceView(service, discoveredService(connector.id, service.id))),
        };
      }
      const account = google.currentAccount(evidence);
      return {
        ...catalogFields(connector),
        services: connector.services.map((service) => serviceView(service, google.currentService(service.id, evidence)!)),
        ...(account && { account }),
        client: googleClientView(google),
      };
    }),
  };
}

/** Every change here is the user's own, so it goes into the audit log as it is made. Only fixed words are in it. */
function authorize(ctx: SolumContext, target: string) {
  assertExecutionAllowed(
    { action: "settings_change", target, provenance: "user_direct", actor: UI_ACTOR },
    (decision) => ctx.db.recordAudit({ ...decision, actor: UI_ACTOR }),
  );
}

/** The catalog and the state of every connector. Reading changes nothing. */
export function listConnectors({ ctx }: { ctx: SolumContext }) {
  return connectorsStatus({ ctx });
}

/**
 * Saves the user's own Google OAuth client (Desktop app client). A different client ends the connection made with
 * the old one first: its tokens are revoked at Google and deleted here. The client is kept in `Credentials`, never
 * in the database, and the secret is never answered back.
 */
function requireCurrentConnector(call: ConnectorCall) {
  call.signal?.throwIfAborted();
  if (call.ctx.recoveryOnly || workspaceKey(call.ctx.db) !== call.ctx.workspaceKey || (call.workspaceSeen !== undefined && call.workspaceSeen !== call.ctx.workspaceKey))
    throw new HttpError(409, "Solum has another workspace open now, or a backup was restored in this one. Nothing was done. Refresh to see it.");
}

export async function saveGoogleClient(call: ConnectorCall) {
  const {ctx, body}=call;
  requireCurrentConnector(call);
  const clientId = reqString(body, "clientId").trim();
  if (!CLIENT_FIELD.test(clientId)) throw new InputError("Write the client ID as Google gave it to you.");
  const rawSecret = optString(body, "clientSecret");
  const clientSecret = rawSecret === undefined ? undefined : rawSecret.trim() || undefined;
  if (clientSecret !== undefined && !CLIENT_FIELD.test(clientSecret)) throw new InputError("Write the client secret as Google gave it to you.");
  const google = googleConnectionOf(ctx.db);
  if (body.initialOnly === true && (google.client() || ["authenticated", "connected", "error", "needs_reauth"].includes(google.store.account("google")?.state ?? "")))
    throw new HttpError(409, "A Google OAuth client or connection already exists. Nothing was changed.");
  authorize(ctx, "save the Google OAuth client for Google Workspace");
  await google.saveClient({ clientId, ...(clientSecret && { clientSecret }) });
  return { client: googleClientView(google), ...connectorsStatus({ ctx }) };
}

/**
 * Starts connecting one service of Google (or turning on one more capability of it). The answer carries the consent
 * address for the user to open; Google comes back to the loopback address on this computer and the exchange finishes
 * there. When the scopes were already granted before, nothing is opened at Google and there is no address.
 */
export async function connectGoogleService(call: ConnectorCall) {
  const {ctx,body,signal}=call;
  requireCurrentConnector(call);
  const serviceId = reqString(body, "serviceId").trim();
  const service = connectorService("google", serviceId);
  if (!service) throw new InputError(`Google Workspace has no service called ${serviceId}.`);
  const raw = optStrings(body, "capabilities") ?? ["read"];
  if (raw.length === 0) throw new InputError("Choose at least one capability: read, write or send.");
  for (const capability of raw) {
    if (!(CONNECTOR_CAPABILITIES as readonly string[]).includes(capability)) {
      throw new InputError(`The capability must be one of: ${CONNECTOR_CAPABILITIES.join(", ")}.`);
    }
    if (!isCapabilityAvailable("google", serviceId, capability as ConnectorCapability)) {
      throw new InputError(`${service.name} ${capability} is not available in this build.`);
    }
  }
  const capabilities = CONNECTOR_CAPABILITIES.filter((capability) => raw.includes(capability));
  const google = googleConnectionOf(ctx.db);
  if (!google.client()) throw new HttpError(409, "Save your Google OAuth client ID first.");
  authorize(ctx, `connect ${service.name} to Google Workspace for ${capabilities.join(" and ")}`);
  const signIn = await google.beginSignIn({ serviceId, capabilities, signal });
  return { signIn, ...connectorsStatus({ ctx }) };
}

/** Disconnects the Google account: the tokens are deleted here first and Google is asked to end them. */
export async function disconnectGoogle({ ctx }: ConnectorCall) {
  authorize(ctx, "disconnect Google Workspace");
  const { revoked } = await googleConnectionOf(ctx.db).disconnect();
  return { revoked, ...connectorsStatus({ ctx }) };
}

/**
 * Turns one capability of a Google service on or off. On needs a connected service and a capability this build
 * uses; off always works. Turning off stops Solum from using the scope; Google ends the grant only on disconnect.
 */
export function setGoogleServiceCapability({ ctx, params, body }: ConnectorCall) {
  const serviceId = params[0] ?? "";
  const service = connectorService("google", serviceId);
  if (!service) throw new HttpError(404, "Google Workspace has no such service.");
  const capability = reqEnum(body, "capability", CONNECTOR_CAPABILITIES);
  const enabled = optBoolean(body, "enabled");
  if (enabled === undefined) throw new InputError("enabled must be true or false.");
  const google = googleConnectionOf(ctx.db);
  if (enabled) {
    if (!isCapabilityAvailable("google", serviceId, capability)) throw new InputError(`${service.name} ${capability} is not available in this build.`);
    const state = google.currentService(serviceId)!;
    if (!ACTIVE_STATES.includes(state.state)) throw new HttpError(409, `Connect ${service.name} first.`);
  }
  authorize(ctx, `turn ${enabled ? "on" : "off"} the ${service.name} ${capability} capability of Google Workspace`);
  const changed = google.store.setEnabled("google", serviceId, capability, enabled);
  return { service: serviceView(service, changed), ...connectorsStatus({ ctx }) };
}
