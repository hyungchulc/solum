import {
  assertExecutionAllowed, CONNECTOR_CAPABILITIES, CONNECTOR_CATALOG, connectorService, isCapabilityUsable, scopeStringsFor, openGoogleConnection, ConnectorStore, LEGACY_CONNECTOR_ACCOUNT_ID, newConnectorAccountId, assertConnectorAccountId, workspaceKey, isIncognito, homeLooks, googleHomeLook, GOOGLE_HOME_SERVICES,
  type ConnectorAccount, type ConnectorCapability, type ConnectorDefinition, type ConnectorOs, type ConnectorScope, type ConnectorService,
  type ConnectorServiceState, type ConnectorShare, type ConnectorState, type ConnectorStatus, type GoogleConnection, type GoogleHomeService, type OneDb,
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

/** One canonical Google connection per workspace AND host-selected account. No arbitrary path creates an instance. */
const googles = new WeakMap<OneDb, Map<string,GoogleConnection>>();
const closedGoogleWorkspaces=new WeakSet<OneDb>();
const googleDrains=new WeakMap<OneDb,Promise<void>>();
const googleLifetimes=new WeakMap<OneDb,()=>()=>boolean>();
const googleMap=(db:OneDb)=>{let map=googles.get(db);if(!map)googles.set(db,map=new Map());return map;};
function buildGoogleConnection(db:OneDb,accountId:string):GoogleConnection {
  if(closedGoogleWorkspaces.has(db))throw new HttpError(409,"Google workspace is closing.");
  const map=googleMap(db);let google=map.get(accountId);
  if(!google){google=openGoogleConnection(db,{accountId});const lease=googleLifetimes.get(db);if(lease)google.bindWorkspaceLifetime(lease);map.set(accountId,google);}
  return google;
}
export function googleConnectionOf(db: OneDb, accountId = LEGACY_CONNECTOR_ACCOUNT_ID): GoogleConnection {
  try{assertConnectorAccountId(accountId);}catch{throw new HttpError(404,"Google account connection not found.");}
  if(accountId!==LEGACY_CONNECTOR_ACCOUNT_ID&&!new ConnectorStore(db).accounts("google").some(row=>row.accountId===accountId))throw new HttpError(404,"Google account connection not found.");
  return buildGoogleConnection(db,accountId);
}
/** Synthetic tests can inject an appropriately bound instance; a different workspace is rejected. */
export function useGoogleConnection(db: OneDb, google: GoogleConnection): void {
  if(closedGoogleWorkspaces.has(db)||!google.store.belongsTo(db))throw new TypeError("Google connection belongs to another workspace.");
  const lease=googleLifetimes.get(db);if(lease)google.bindWorkspaceLifetime(lease);
  googleMap(db).set(google.accountId,google);
}
/** Called by the workspace owner lifecycle on close/restore before disposing of the database. */
export function closeGoogleConnections(db:OneDb):Promise<void>{
  const existing=googleDrains.get(db);if(existing)return existing;
  closedGoogleWorkspaces.add(db);const map=googles.get(db);googles.delete(db);
  const drain=Promise.allSettled([...(map?.values()??[])].map(connection=>Promise.resolve().then(()=>connection.close()))).then(()=>undefined);
  googleDrains.set(db,drain);return drain;
}

/** The user's Google OAuth client as the screen may see it: never the secret, only whether one is kept. */
export interface GoogleClientView {
  configured: boolean;
  /** Google does not treat the client ID as a secret. Missing until something has needed the client since Solum started, because a look at the state reads nothing of the keychain. */
  clientId?: string;
  /** False as well until then. */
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
  /** Whether Home may look there too. Only for an account, and only for a service where it can. */
  home?: boolean;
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

const googleClientView = (google: GoogleConnection): GoogleClientView => google.clientState();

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
  if (body.initialOnly === true && (await google.client() || ["authenticated", "connected", "error", "needs_reauth"].includes(google.store.account("google")?.state ?? "")))
    throw new HttpError(409, "A Google OAuth client or connection already exists. Nothing was changed.");
  // The keychain can have taken its time.
  requireCurrentConnector(call);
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
    if (!isCapabilityUsable("google", serviceId, capability as ConnectorCapability)) {
      throw new InputError(`${service.name} ${capability} is not available in this build.`);
    }
  }
  const capabilities = CONNECTOR_CAPABILITIES.filter((capability) => raw.includes(capability));
  const google = googleConnectionOf(ctx.db);
  if (!await google.client()) throw new HttpError(409, "Save your Google OAuth client ID first.");
  requireCurrentConnector(call);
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
export async function setGoogleServiceCapability(call: ConnectorCall) {
  const { ctx, params, body } = call;
  const serviceId = params[0] ?? "";
  const service = connectorService("google", serviceId);
  if (!service) throw new HttpError(404, "Google Workspace has no such service.");
  const capability = reqEnum(body, "capability", CONNECTOR_CAPABILITIES);
  const enabled = optBoolean(body, "enabled");
  if (enabled === undefined) throw new InputError("enabled must be true or false.");
  const google = googleConnectionOf(ctx.db);
  if (enabled) {
    if (!isCapabilityUsable("google", serviceId, capability)) throw new InputError(`${service.name} ${capability} is not available in this build.`);
    await google.look();
    requireCurrentConnector(call);
    const state = google.currentService(serviceId)!;
    if (!ACTIVE_STATES.includes(state.state)) throw new HttpError(409, `Connect ${service.name} first.`);
  }
  authorize(ctx, `turn ${enabled ? "on" : "off"} the ${service.name} ${capability} capability of Google Workspace`);
  const changed = google.store.setEnabled("google", serviceId, capability, enabled);
  return { service: serviceView(service, changed), ...connectorsStatus({ ctx }) };
}

/** Explicit managed-owner-only account routes. */
export interface GoogleAccountCall extends ConnectorCall { taskAuthorized?:boolean;workspaceSeen?:string;asked?:boolean;signal?:AbortSignal }
export function requireAccountOwner(call:GoogleAccountCall):void {
  if(call.ctx.recoveryOnly||call.taskAuthorized!==true||call.workspaceSeen!==call.ctx.workspaceKey||call.workspaceSeen!==workspaceKey(call.ctx.db)||call.asked!==true)
    throw new HttpError(403,"Authenticated current workspace account request required.");
  call.signal?.throwIfAborted();call.ctx.closing?.signal.throwIfAborted();
  // The user can reconnect after a session, but a pending consent must not persist across it.
  if(isIncognito(call.ctx.db))throw new HttpError(409,"Leave incognito before managing connected accounts.");
}
/** Host-owned long-lived scope. An OAuth callback may arrive after the HTTP response ends, so the request's
 * abort signal is checked at admission/return, not used as the callback lifetime. The owned workspace/session is. */
function googleWorkspaceCurrent(ctx:SolumContext):()=>boolean {
  const db=ctx.db, key=ctx.workspaceKey, dir=ctx.workspaceDir, version=ctx.incognito.version;
  return ()=>{
    try { return ctx.db===db&&ctx.workspaceKey===key&&ctx.workspaceDir===dir&&!ctx.recoveryOnly&&!ctx.closing?.signal.aborted&&ctx.incognito.version===version&&workspaceKey(db)===key&&!isIncognito(db)&&!closedGoogleWorkspaces.has(db); }
    catch {return false;}
  };
}
export function ownerAccountCurrent(call: GoogleAccountCall): () => boolean {
  requireAccountOwner(call);return googleWorkspaceCurrent(call.ctx);
}
/** Bind before any actual connector use, including a renewal shared by several authorized agents. */
export function bindGoogleWorkspaceLifetime(ctx:SolumContext):void {
  if(ctx.recoveryOnly)return;
  const db=ctx.db, lease=()=>googleWorkspaceCurrent(ctx);googleLifetimes.set(db,lease);
  for(const google of googles.get(db)?.values()??[])google.bindWorkspaceLifetime(lease);
}
export function assertOwnerAccountCurrent(call: GoogleAccountCall,current:()=>boolean) {
  call.signal?.throwIfAborted();
  if(!current())throw new HttpError(409,"The account operation's workspace or privacy state changed. Refresh to see current status.");
}
export function accountBody(body:Input,allowed:readonly string[]):void {
  if(Object.keys(body).some(key=>!allowed.includes(key)))throw new InputError("Unexpected account connection field.");
}
function accountClientInput(body:Input){
  accountBody(body,["clientId","clientSecret"]);
  const clientId=reqString(body,"clientId").trim(),clientSecret=optString(body,"clientSecret")?.trim()||undefined;
  if(!CLIENT_FIELD.test(clientId)||clientSecret!==undefined&&!CLIENT_FIELD.test(clientSecret))throw new InputError("Use the Google OAuth desktop client ID and secret as supplied by Google.");
  return {clientId,...(clientSecret&&{clientSecret})};
}
export interface GoogleAccountView {accountId:string; identityVerified:boolean; account?:ConnectorAccount;client:GoogleClientView;services:ConnectorServiceView[]}
export function googleAccountView(db:OneDb,google:GoogleConnection):GoogleAccountView {
  const definition=CONNECTOR_CATALOG.find(item=>item.id==="google")!,evidence=google.accountEvidence(),account=google.currentAccount(evidence),looks=homeLooks(db);
  return {accountId:google.accountId,identityVerified:evidence.bound,...(account&&{account}),client:googleClientView(google),services:definition.services.map(service=>({...serviceView(service,google.currentService(service.id,evidence)!),...(GOOGLE_HOME_SERVICES.some(id=>id===service.id)&&{home:looks.has(googleHomeLook(google.accountId,service.id as GoogleHomeService))})}))};
}
function viewsOf(db:OneDb):GoogleAccountView[] {
  const legacy=googleConnectionOf(db),ids=new Set(legacy.store.accounts("google").map(row=>row.accountId));
  if(legacy.clientState().configured||legacy.accountEvidence().needsReview)ids.add(LEGACY_CONNECTOR_ACCOUNT_ID);
  return [...ids].map(id=>googleAccountView(db,googleConnectionOf(db,id)));
}
export function listGoogleAccounts(call:GoogleAccountCall){requireAccountOwner(call);return {accounts:viewsOf(call.ctx.db)};}
export async function createGoogleAccount(call:GoogleAccountCall){
  const current=ownerAccountCurrent(call),client=accountClientInput(call.body),db=call.ctx.db;
  const existing=new ConnectorStore(db).accounts("google");
  if(existing.length>=32)throw new HttpError(409,"Reconnect an existing account before adding more Google account connections.");
  const id=newConnectorAccountId();authorize(call.ctx,`configure a new Google Workspace account ${id}`);
  const google=buildGoogleConnection(db,id);await google.saveClient(client,current);assertOwnerAccountCurrent(call,current);return {account:googleAccountView(call.ctx.db,google)};
}
export function chosenAccount(call:GoogleAccountCall):GoogleConnection{
  requireAccountOwner(call);const id=call.params[0];if(!id)throw new InputError("Choose a Google account connection.");return googleConnectionOf(call.ctx.db,id);
}
export async function saveGoogleAccountClient(call:GoogleAccountCall){
  const google=chosenAccount(call),current=ownerAccountCurrent(call),client=accountClientInput(call.body);
  authorize(call.ctx,`save the Google OAuth client for account ${google.accountId}`);await google.saveClient(client,current);assertOwnerAccountCurrent(call,current);return {account:googleAccountView(call.ctx.db,google)};
}
export async function connectGoogleAccountService(call:GoogleAccountCall){
  const google=chosenAccount(call),current=ownerAccountCurrent(call);accountBody(call.body,["serviceId","capabilities"]);
  const serviceId=reqString(call.body,"serviceId").trim(),service=connectorService("google",serviceId);
  if(!service)throw new InputError("Google Workspace has no such service.");
  const raw=optStrings(call.body,"capabilities")??["read"];
  if(!raw.length||raw.some(capability=>!(CONNECTOR_CAPABILITIES as readonly string[]).includes(capability)||!isCapabilityUsable("google",serviceId,capability as ConnectorCapability)))throw new InputError("Choose supported capabilities for this Google service.");
  const capabilities=CONNECTOR_CAPABILITIES.filter(capability=>raw.includes(capability));
  if(!await google.client())throw new HttpError(409,"Save this account's Google OAuth client ID first.");
  assertOwnerAccountCurrent(call,current);
  authorize(call.ctx,`connect ${service.name} for ${capabilities.join(" and ")} for Google account ${google.accountId}`);
  const signIn=await google.beginSignIn({serviceId,capabilities,signal:call.signal,current});assertOwnerAccountCurrent(call,current);return {account:googleAccountView(call.ctx.db,google),signIn};
}
export async function disconnectGoogleAccount(call:GoogleAccountCall){
  const google=chosenAccount(call),current=ownerAccountCurrent(call);accountBody(call.body,[]);authorize(call.ctx,`disconnect Google account ${google.accountId}`);
  const {revoked}=await google.disconnect();assertOwnerAccountCurrent(call,current);return {account:googleAccountView(call.ctx.db,google),revoked};
}
export async function setGoogleAccountCapability(call:GoogleAccountCall){
  const google=chosenAccount(call);accountBody(call.body,["capability","enabled"]);
  const serviceId=call.params[1]??"",service=connectorService("google",serviceId);
  if(!service)throw new HttpError(404,"Google Workspace has no such service.");
  const capability=reqEnum(call.body,"capability",CONNECTOR_CAPABILITIES),enabled=optBoolean(call.body,"enabled");
  if(enabled===undefined)throw new InputError("enabled must be true or false.");
  if(enabled){if(!isCapabilityUsable("google",serviceId,capability))throw new InputError("This service capability is not available.");
    await google.look();requireAccountOwner(call);
    const state=google.currentService(serviceId)!;
    if(!ACTIVE_STATES.includes(state.state)||!scopeStringsFor("google",serviceId,capability).every(scope=>state.scopes.includes(scope)))throw new HttpError(409,"Connect this capability first.");}
  authorize(call.ctx,`turn ${enabled?"on":"off"} ${service.name} ${capability} for Google account ${google.accountId}`);
  google.store.setEnabled("google",serviceId,capability,enabled);return {account:googleAccountView(call.ctx.db,google)};
}
