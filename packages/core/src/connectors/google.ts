import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import { waitForCallback, type Callback } from "../adapters/mcpCallback.js";
import { isHere, reach, type Reached } from "../adapters/mcpReach.js";
import type { OneDb } from "../db/oneDb.js";
import { Credentials } from "../security/credentials.js";
import { lockedAs } from "../security/passwordGate.js";
import { getSettings } from "../settings/settings.js";
import { told } from "../texts.js";
import { ConnectorStore, connectorCredentialName, LEGACY_CONNECTOR_ACCOUNT_ID, assertConnectorAccountId, type ConnectorAccount, type ConnectorServiceState } from "./connectorStore.js";
import { ConnectionAudit } from "./brokerAudit.js";
import { ConnectionGrants } from "./connectionGrants.js";
import { PickedDriveFiles } from "./pickedDriveFiles.js";
import {
  CONNECTOR_CAPABILITIES, connectorDefinition, connectorService, isCapabilityUsable, scopeStringsFor, serviceScopeStrings, type ConnectorCapability,
} from "./registry.js";

/**
 * The Google account of the connector layer (#521, slice 1 of docs/research/connector-catalog.md): OAuth 2.0
 * authorization code with PKCE and a loopback redirect on 127.0.0.1, the user's own Google OAuth client, tokens in
 * `Credentials` (the keychain where there is one) and never in the database, renewal with the refresh token,
 * incremental scope requests per service, and revoke on disconnect.
 *
 * Only the hidden capabilities of the registry can be asked for: this build has Gmail read (`gmail.ts`), Contacts
 * read (`contacts.ts`), Google Calendar read (`calendar.ts`), Google Drive read (`drive.ts`), Google Docs read
 * (`docs.ts`), Google Sheets read (`sheets.ts`), Google Slides read (`slides.ts`), Google Tasks read (`tasks.ts`),
 * Google Forms read (`forms.ts`) and Google Meet read (`meet.ts`). Only `apiSend` changes something at Google, and only the sync of calendars and tasks that the
 * user has switched on uses it (`calendar/googleServer.ts`, #143, #144). The broad `https://mail.google.com/` scope is never asked.
 */

export interface GoogleEndpoints {
  authorize: string;
  token: string;
  revoke: string;
  userinfo: string;
  /** The root of the Gmail API, ending before `/users/me`. */
  gmail: string;
  /** The root of the People API (Google Contacts), ending before `/people/me`. */
  people: string;
  /** The root of the Google Calendar API v3, ending before `/users/me` and `/calendars/...`. */
  calendar: string;
  /** The root of the Google Drive API v3, ending before `/files` and `/files/...`. */
  drive: string;
  /** The root of the Google Docs API v1, ending before `/documents/...`. */
  docs: string;
  /** The root of the Google Sheets API v4, ending before `/spreadsheets` and `/spreadsheets/...`. */
  sheets: string;
  /** The root of the Google Slides API v1, ending before `/presentations/...`. */
  slides: string;
  /** The root of the Google Tasks API v1, ending before `/users/@me/lists` and `/lists/...`. */
  tasks: string;
  /** The root of the Google Forms API v1, ending before `/forms/...`. */
  forms: string;
  /** The root of the Google Meet API v2, ending before `/spaces/...` and `/conferenceRecords`. */
  meet: string;
}

export const GOOGLE_ENDPOINTS: GoogleEndpoints = {
  authorize: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  revoke: "https://oauth2.googleapis.com/revoke",
  userinfo: "https://openidconnect.googleapis.com/v1/userinfo",
  gmail: "https://gmail.googleapis.com/gmail/v1",
  people: "https://people.googleapis.com/v1",
  calendar: "https://www.googleapis.com/calendar/v3",
  drive: "https://www.googleapis.com/drive/v3",
  docs: "https://docs.googleapis.com/v1",
  sheets: "https://sheets.googleapis.com/v4",
  slides: "https://slides.googleapis.com/v1",
  tasks: "https://tasks.googleapis.com/tasks/v1",
  forms: "https://forms.googleapis.com/v1",
  meet: "https://meet.googleapis.com/v2",
};

export interface GoogleClient {
  /** The OAuth client ID that the user made in Google Cloud (a Desktop app client). Not a secret. */
  clientId: string;
  /** Google gives one to a Desktop app client. It is kept with the client ID, in `Credentials`. */
  clientSecret?: string;
}

/** Google did not do its part, or Solum could not reach it. The message is for the user. */
export class GoogleError extends Error {}

/** There is no usable sign-in: the user has to connect again under Connections. */
export class GoogleSignInNeeded extends GoogleError {}

/** The keychain did not give out what is saved. That says nothing about the sign-in, so its state stays as it is. */
export class GoogleLocked extends GoogleError {}

/** Google answered with an OAuth error. `final`: the same token or client will not work later either. */
export class GoogleRefusal extends GoogleError {
  constructor(message: string, readonly code: string, readonly status = 0) {
    super(message);
  }
  get final(): boolean {
    return ["invalid_grant", "invalid_client", "unauthorized_client"].includes(this.code);
  }
}

/** What a sign-in asks for, and where the user opens it. */
export interface GoogleSignIn {
  /** The consent screen in the browser. Missing when everything asked for was granted before, so nothing is asked again. */
  address?: string;
  host?: string;
  /** The scopes this attempt asks Google for: the identity scopes and the ones this service and capability needs that are not granted yet. */
  scopes: string[];
  until?: string;
}

export interface GoogleOptions {
  endpoints?: Partial<GoogleEndpoints>;
  store?: ConnectorStore;
  /** Host-selected opaque local account instance; the legacy account is the default only for old callers. */
  accountId?: string;
  now?: () => number;
  signInMs?: number;
}

interface Grant { access: string; refresh?: string; expiresIn?: number; scopes?: string[] }

/** In `Credentials`, under `google-tokens`. Never in the database, a backup, an export or a log. */
interface StoredTokens { subject: string; access: string; refresh?: string; scopes: string[]; renewAt?: number; expiresAt?: number }

/** What is saved for one account, as it is at one moment. It is read for one step and kept nowhere. */
interface Held { client?: GoogleClient; kept?: StoredTokens; /** Something is saved as tokens, whole or not. */ tokens: boolean; subject?: string; /** Something is saved as the account. */ bound: boolean; pending: boolean }
/** What the state of the connection needs of that, without a secret: for a look at it, which reads nothing. */
interface Facts extends Pick<Held, "tokens" | "bound" | "pending" | "subject"> { client?: { clientId: string; hasClientSecret: boolean }; kept?: Pick<StoredTokens, "subject" | "scopes" | "expiresAt"> & { renews: boolean } }

/** Changes of saved sign-ins go one after the other, also of two accounts, because no two may have the same person. */
const changing = new WeakMap<OneDb, Promise<unknown>>();

interface Attempt {
  ended: AbortController;
  until: string;
  serviceId: string;
  capabilities: ConnectorCapability[];
  scopes: string[];
  state: string;
  verifier: string;
  redirect: string;
  callback: Callback;
  /** Host-owned current workspace/privacy authority, never copied from OAuth or agent input. */
  current?: () => boolean;
}

const CLIENT_FILE = "google-client";
const TOKEN_FILE = "google-tokens";
// Kept after token expiry/revocation until an explicit local disconnect. Never a display email or database key.
const SUBJECT_FILE = "google-account-subject";
const DISCONNECT_PENDING_FILE = "google-disconnect-pending";
const SIGN_IN_MS = 10 * 60_000;
const ANSWER_MS = 20_000;
const REVOKE_MS = 5_000;
const TOKEN = /^[\x21-\x7e]{6,8192}$/;
const CLIENT_ID = /^[\x21-\x7e]{1,2000}$/;
const CLIENT_SECRET = /^[\x21-\x7e]{1,2000}$/;
const CODE = /^[\x21-\x7e]{1,4000}$/;
const SUBJECT = /^[\x21-\x7e]{1,255}$/;
const validSubject = (value: unknown): value is string => typeof value === "string" && SUBJECT.test(value);
const PICKED_ID = /^[A-Za-z0-9_-]{1,256}$/;
const EMAIL = /^[^\s@]{1,254}@[^\s@]{1,253}$/;

const newSecret = () => randomBytes(32).toString("base64url");
const union = (...lists: readonly (readonly string[] | undefined)[]) => [...new Set(lists.flatMap((list) => list ?? []))];
const nowIso = (ms: number) => new Date(ms).toISOString();

/** The scopes still to ask for: what is needed that was not granted before. */
export const scopesToAsk = (needed: readonly string[], granted: readonly string[]): string[] => [...new Set(needed)].filter((scope) => !granted.includes(scope));

/** The consent address for the browser. Nothing is opened by Solum itself. */
export function googleAuthorizeAddress(endpoints: GoogleEndpoints, client: GoogleClient, redirect: string, scopes: readonly string[], state: string, verifier: string, extra: Record<string, string> = {}): string {
  const url = new URL(endpoints.authorize);
  const values: Record<string, string> = {
    client_id: client.clientId,
    redirect_uri: redirect,
    response_type: "code",
    scope: scopes.join(" "),
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    access_type: "offline",
    // Installed-app OAuth does not support incremental authorization. Request the full explicit scope set.
    prompt: "consent",
    ...extra,
  };
  for (const [name, value] of Object.entries(values)) url.searchParams.set(name, value);
  return url.href;
}

function jsonOf(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

/** The client, when it is there and whole. */
function clientOf(text: string | undefined): GoogleClient | undefined {
  const parsed = text ? jsonOf(text) as Partial<GoogleClient> | undefined : undefined;
  if (typeof parsed?.clientId !== "string" || !CLIENT_ID.test(parsed.clientId)) return undefined;
  return { clientId: parsed.clientId, ...(typeof parsed.clientSecret === "string" && CLIENT_SECRET.test(parsed.clientSecret) && { clientSecret: parsed.clientSecret }) };
}

/** The tokens, when they are there and whole. */
function keptOf(text: string | undefined): StoredTokens | undefined {
  const parsed = text ? jsonOf(text) as Partial<StoredTokens> | undefined : undefined;
  if (typeof parsed?.access !== "string" || !TOKEN.test(parsed.access)) return undefined;
  return {
    subject: validSubject(parsed.subject) ? parsed.subject : "",
    access: parsed.access,
    ...(typeof parsed.refresh === "string" && TOKEN.test(parsed.refresh) && { refresh: parsed.refresh }),
    scopes: Array.isArray(parsed.scopes) ? parsed.scopes.filter((scope): scope is string => typeof scope === "string") : [],
    ...(typeof parsed.expiresAt === "number" && Number.isFinite(parsed.expiresAt) && { expiresAt: parsed.expiresAt }),
    ...(typeof parsed.renewAt === "number" && Number.isFinite(parsed.renewAt) && { renewAt: parsed.renewAt }),
  };
}

/** The one code in what came back to the loopback address, when Google sent one. */
function codeFrom(back: URLSearchParams): string {
  const error = back.get("error");
  if (error === "access_denied") throw new GoogleRefusal("The sign-in was declined at Google.", "access_denied");
  const codes = back.getAll("code");
  if (error !== null || codes.length !== 1 || !codes[0] || !CODE.test(codes[0])) {
    throw new GoogleRefusal(`Google refused the sign-in (${error ?? "no code"}).`, error ?? "no_code");
  }
  return codes[0];
}

function tokensOf(status: number, text: string, what: string): Grant {
  const body = jsonOf(text), code = typeof body?.error === "string" ? body.error : "";
  if (status !== 200) throw new GoogleRefusal(`Google refused ${what} (${code || `HTTP ${status}`}).`, code, status);
  const { access_token: access, refresh_token: refresh, token_type: type, scope, expires_in: expires } = body ?? {};
  const seconds = Number(expires);
  if (typeof access !== "string" || !TOKEN.test(access) || typeof type !== "string" || type.toLowerCase() !== "bearer"
    || (refresh !== undefined && refresh !== null && refresh !== "" && !(typeof refresh === "string" && TOKEN.test(refresh)))
    || (expires !== undefined && !(Number.isFinite(seconds) && seconds > 0))) {
    throw new GoogleError(`Google sent an answer to ${what} that Solum cannot use.`);
  }
  const scopes = typeof scope === "string" ? scope.split(" ").filter((name) => name.length > 0) : undefined;
  return { access, ...(typeof refresh === "string" && refresh && { refresh }), ...(Number.isFinite(seconds) && seconds > 0 && { expiresIn: seconds }), ...(scopes && { scopes }) };
}

/** When the access token ends and when it is renewed: a minute early, so that it does not end on the way. */
function timed(grant: Grant, scopes: string[], now: number, subject: string): StoredTokens {
  const ms = grant.expiresIn ? Math.min(grant.expiresIn * 1000, 365 * 86_400_000) : 0;
  return {
    subject, access: grant.access,
    ...(grant.refresh && { refresh: grant.refresh }),
    scopes,
    ...(ms > 0 && { expiresAt: now + ms, renewAt: now + ms - Math.min(60_000, ms / 2) }),
  };
}

export class GoogleConnection {
  readonly store: ConnectorStore;
  /** Opaque in-process binding, never serialized or derived from provider identity. */
  readonly accountBinding = Symbol("google-connection");
  private generation = new AbortController();
  private readonly operation = new AsyncLocalStorage<{signal:AbortSignal;check:()=>void}>();
  /** Where Google is. Only a test has another place. */
  readonly endpoints: GoogleEndpoints;
  private readonly now: () => number;
  private readonly signInMs: number;
  private attempt?: Attempt;
  private renewing?: Promise<void>;
  /** Goes up on disconnect and on a new client, so a token that was being renewed meanwhile is not put back. */
  private epoch = 0;
  /** Goes up when a sign-in is cancelled or another one starts, so two beginnings cannot both wait. */
  private sequence = 0;
  private readonly work = new Set<Promise<unknown>>();
  private readonly revoking = new Set<Promise<unknown>>();
  private closing = false;
  private workspaceLease?:()=>()=>boolean;
  private disconnecting?: Promise<{ revoked: boolean }>;
  /** Goes up with each change of what is saved, so that nobody works with a mix of before and after. */
  private revision = 0;
  /** Since the first time that somebody needed the sign-in. Until then the database and the list of saved passwords say how it is. */
  private facts?: Facts;
  get accountId(): string { return this.store.accountId; }

  constructor(private readonly db: OneDb, private readonly credentials: Credentials, options: GoogleOptions = {}) {
    if (!credentials.belongsTo(db.workspaceDir, CONNECTOR_CREDENTIALS_FOLDER)) throw new GoogleError("Google credentials belong to another workspace or folder.");
    this.endpoints = { ...GOOGLE_ENDPOINTS, ...options.endpoints };
    this.now = options.now ?? Date.now;
    this.signInMs = options.signInMs ?? SIGN_IN_MS;
    const accountId = options.accountId ?? LEGACY_CONNECTOR_ACCOUNT_ID;
    assertConnectorAccountId(accountId);
    this.store = options.store ?? new ConnectorStore(db, this.now, accountId);
    if (this.store.accountId !== accountId || !this.store.belongsTo(db)) throw new GoogleError("Google connection store does not belong to this account or workspace.");
  }

  /** Installed by the workspace owner, not by a provider or agent. Refresh is single-flight per account, so
   * its durable identity/credential update must depend on the workspace lifetime, not one caller's grant. */
  bindWorkspaceLifetime(lease:()=>()=>boolean):void { this.workspaceLease=lease; }
  private workspaceCheck():()=>void {
    const current=this.workspaceLease?.();
    return ()=>{if(this.closing||current?.()===false)throw new GoogleSignInNeeded("The Google workspace is not available. Try again after leaving private mode.");};
  }

  /** A host lease ties every subrequest of one broker operation to the same account generation. */
  lease(): { signal: AbortSignal } { return {signal:this.generation.signal}; }
  /** Host-owned per-operation authorization; every Google API request rechecks it, including nested reader calls. */
  withLease<T>(signal:AbortSignal, check:()=>void, use:()=>Promise<T>):Promise<T> {
    signal.throwIfAborted();check();
    return this.operation.run({signal,check},use);
  }
  ownsSelections(store:PickedDriveFiles):boolean {return store.accountId===this.accountId&&store.belongsTo(this.db);}
  private advance(): void {
    this.epoch++;
    this.generation.abort(new GoogleSignInNeeded("The Google connection changed. Try again."));
    this.generation = new AbortController();
  }

  private key(name: string): string { return connectorCredentialName(this.accountId, name); }

  private read(name: string, signal?: AbortSignal): Promise<string | undefined> {
    return this.credentials.get(name, signal).catch((error: unknown) => { throw lockedAs(error, (key) => told(GoogleLocked, key)); });
  }

  /** Everything that is saved now. Without an answer of the keychain this fails, and never says that nothing is there. */
  private async load(signal?: AbortSignal): Promise<Held> {
    for (;;) {
      const { revision } = this, [client, tokens, subject, pending] = [
        await this.read(this.key(CLIENT_FILE), signal), await this.read(this.key(TOKEN_FILE), signal), await this.read(this.key(SUBJECT_FILE), signal), await this.read(this.key(DISCONNECT_PENDING_FILE), signal),
      ];
      if (revision !== this.revision) continue;
      const held: Held = {
        client: clientOf(client), kept: keptOf(tokens), tokens: !!tokens, ...(validSubject(subject) && { subject }), bound: !!subject, pending: pending !== undefined,
      };
      this.facts = {
        tokens: held.tokens, bound: held.bound, pending: held.pending, subject: held.subject,
        ...(held.client && { client: { clientId: held.client.clientId, hasClientSecret: !!held.client.clientSecret } }),
        ...(held.kept && { kept: { subject: held.kept.subject, scopes: held.kept.scopes, expiresAt: held.kept.expiresAt, renews: !!held.kept.refresh } }),
      };
      return held;
    }
  }

  /** Before a decision about what somebody else may do: what the state says from here on was read just now. */
  async look(signal?: AbortSignal): Promise<void> { await this.load(signal); }

  /** Saves, or deletes without a value. Only within `change`. */
  private async save(name: string, value?: string): Promise<void> {
    try {
      await (value === undefined ? this.credentials.delete(this.key(name)) : this.credentials.add(this.key(name), value));
    } catch (error) {
      throw lockedAs(error, (key) => told(GoogleLocked, key));
    } finally {
      this.revision++;
    }
  }

  private change<T>(work: () => Promise<T>): Promise<T> {
    const mine = (changing.get(this.db) ?? Promise.resolve()).then(async () => {
      try { return await work(); } finally { if (this.facts) await this.load().catch(() => { this.facts = undefined; }); }
    });
    changing.set(this.db, mine.catch(() => {}));
    return mine;
  }

  /** No account may attach to the same verified subject as a separately retained connection. Unknown prior
   * identity evidence must be reviewed, not treated as a different account. Called within `change`. */
  private async requireDistinctIdentity(subject: string): Promise<void> {
    const accounts = this.store.accounts("google");
    const otherIds = new Set([LEGACY_CONNECTOR_ACCOUNT_ID, ...accounts.map(account => account.accountId)]);
    otherIds.delete(this.accountId);
    for (const id of otherIds) {
      const bound = await this.read(connectorCredentialName(id, SUBJECT_FILE));
      if (validSubject(bound)) {
        if (bound === subject) throw new GoogleError("This Google account is already connected. Reconnect the existing account instead.");
        continue;
      }
      const account = accounts.find(candidate => candidate.accountId === id);
      const hasOldEvidence = bound !== undefined || await this.read(connectorCredentialName(id, TOKEN_FILE)) !== undefined
        || await this.read(connectorCredentialName(id, DISCONNECT_PENDING_FILE)) !== undefined
        || !!account?.authenticatedAt || new ConnectorStore(this.db, this.now, id).services("google").some(service => service.enabled.read || service.enabled.write || service.enabled.send)
        || new PickedDriveFiles(this.db, this.now, id).count() > 0
        || new ConnectionGrants(this.db, () => new Date(this.now()), undefined, id).list().some(grant => grant.connectorId === "google" && !grant.revokedAt);
      if (hasOldEvidence) throw new GoogleSignInNeeded("Review or disconnect the existing unverified Google connection before connecting another account.");
    }
  }

  /**
   * Device-local evidence only: never return the subject, token or credential path to a view. It reads no password. As long as nobody
   * has needed the sign-in since Solum started, it goes by what is saved and by the scopes of the database, which are never more than
   * what the token had. Whoever decides about access calls `look` first.
   */
  accountEvidence(): { bound: boolean; scopes: readonly string[]; needsReview: boolean } {
    const saved = (name: string) => this.credentials.saved(this.key(name)), { facts } = this;
    const { tokens, bound, pending } = facts ?? { tokens: saved(TOKEN_FILE), bound: saved(SUBJECT_FILE), pending: saved(DISCONNECT_PENDING_FILE) };
    if (!facts && tokens && bound && !pending) return { bound: true, scopes: union(...this.store.services("google").map(({ scopes }) => scopes)), needsReview: false };
    const kept = facts?.kept;
    if (pending || !facts?.subject || !kept || kept.subject !== facts.subject || (!kept.renews && kept.expiresAt !== undefined && kept.expiresAt <= this.now())) return { bound: false, scopes: [], needsReview: pending || tokens || bound };
    return { bound: true, scopes: kept.scopes, needsReview: false };
  }

  /** Display a stored account only as connected when its local credential still has a verified binding. */
  currentAccount(evidence = this.accountEvidence()): ConnectorAccount | undefined {
    const account = this.store.account("google");
    if (!account || evidence.bound || (!evidence.needsReview && !["authenticated", "connected", "error"].includes(account.state))) return account;
    return { ...account, state: "needs_reauth" };
  }

  /** Scope evidence is the intersection of state and the actual bound token. Never grant permission by reading status. */
  currentService(serviceId: string, evidence = this.accountEvidence()): ConnectorServiceState | undefined {
    const service = this.store.service("google", serviceId);
    if (!service) return undefined;
    if (!evidence.bound) {
      const state = ["authenticated", "connected", "error"].includes(service.state) ? "needs_reauth" : service.state;
      return { ...service, state, scopes: [], enabled: { read: false, write: false, send: false } };
    }
    const scopes = service.scopes.filter(scope => evidence.scopes.includes(scope));
    const missing = CONNECTOR_CAPABILITIES.some(capability => service.enabled[capability]
      && !scopeStringsFor("google", serviceId, capability).every(scope => scopes.includes(scope))
      && !(serviceId === "drive" && capability === "read" && scopes.includes("https://www.googleapis.com/auth/drive.readonly")));
    const state = missing && ["authenticated", "connected", "error"].includes(service.state) ? "needs_reauth" : service.state;
    return { ...service, state, scopes };
  }

  /** The OAuth client that the user saved, when there is one. */
  async client(signal?: AbortSignal): Promise<GoogleClient | undefined> { return clientOf(await this.read(this.key(CLIENT_FILE), signal)); }

  /** Whether there is one, without reading it. What else is known of it is there once somebody has needed it. */
  clientState(): { configured: boolean; clientId?: string; hasClientSecret: boolean } {
    const { client } = this.facts ?? {};
    return client ? { configured: true, ...client } : { configured: !this.facts && this.credentials.saved(this.key(CLIENT_FILE)), hasClientSecret: false };
  }

  /**
   * Saves the user's own Google OAuth client. A different client ends the connection that was made with the old one:
   * its tokens are revoked and deleted before the new client is kept.
   */
  async saveClient(given: { clientId: string; clientSecret?: string }, current: () => boolean = () => true): Promise<GoogleClient> {
    if (!current()) throw new GoogleError("The Google account operation is no longer current.");
    const clientId = typeof given?.clientId === "string" ? given.clientId.trim() : "";
    const clientSecret = typeof given?.clientSecret === "string" ? given.clientSecret.trim() || undefined : undefined;
    if (!CLIENT_ID.test(clientId)) throw new TypeError("Write the client ID as Google gave it to you.");
    if (clientSecret !== undefined && !CLIENT_SECRET.test(clientSecret)) throw new TypeError("Write the client secret as Google gave it to you.");
    const client: GoogleClient = { clientId, ...(clientSecret && { clientSecret }) };
    const { client: before, tokens, bound, pending } = await this.load();
    const same = before?.clientId === clientId && (before.clientSecret ?? "") === (clientSecret ?? "");
    if (same) {
      const state = this.store.account("google")?.state;
      if (!state || state === "revoked" || state === "error" || state === "needs_reauth") this.store.markConfigured("google");
      return client;
    }
    if (before || tokens || bound || pending) await this.disconnect();
    await this.change(async () => {
      if (!current()) throw new GoogleError("The Google account operation is no longer current.");
      this.advance();
      await this.save(CLIENT_FILE, JSON.stringify(client));
    });
    if (!current()) throw new GoogleError("The Google account operation is no longer current.");
    this.store.markConfigured("google");
    return client;
  }

  /**
   * Starts connecting one service (or turning on one more capability of it). The user opens `address` in a browser;
   * Google comes back to the loopback address on this computer, and the exchange finishes by itself. When the scopes
   * are already granted nothing is asked again.
   */
  async beginSignIn({ serviceId, capabilities = ["read"], signal, current }: { serviceId: string; capabilities?: readonly ConnectorCapability[]; signal?: AbortSignal; current?: () => boolean }): Promise<GoogleSignIn> {
    signal?.throwIfAborted();
    if (current?.() === false) throw new GoogleError("This sign-in was ended.");
    const service = connectorService("google", serviceId);
    if (!service) throw new GoogleError(`Google has no service called ${serviceId}.`);
    const wanted = [...new Set(capabilities)];
    if (!wanted.length) throw new GoogleError("Choose at least one capability: read, write or send.");
    for (const capability of wanted) {
      if (!CONNECTOR_CAPABILITIES.includes(capability)) throw new GoogleError(`There is no capability called ${String(capability)}.`);
      if (!isCapabilityUsable("google", serviceId, capability)) throw new GoogleError(`${service.name} ${capability} is not available in this build.`);
    }
    const held = await this.load(signal), { client, kept } = held;
    if (current?.() === false) throw new GoogleError("This sign-in was ended.");
    if (!client) throw new GoogleError("Save your Google OAuth client ID first.");
    this.cancel();
    if (this.closing) throw new GoogleError("This sign-in was ended.");
    const sequence = this.sequence;
    if (!this.store.account("google")) this.store.markConfigured("google");

    const identity = connectorDefinition("google")?.identityScopes?.map((entry) => entry.scope) ?? [];
    const needed = union(identity, ...wanted.map((capability) => scopeStringsFor("google", serviceId, capability)));
    this.requireBoundOrFresh(held);
    const missing = scopesToAsk(needed, kept?.scopes ?? []);
    const ownScopes = serviceScopeStrings("google", serviceId);
    if (!missing.length && kept && (kept.refresh || kept.expiresAt === undefined || kept.expiresAt > this.now())) {
      // Everything was granted before, so there is nothing to ask at Google again.
      this.store.markServiceRequested("google", serviceId);
      this.store.markAuthenticated("google", { serviceId, scopes: union(kept.scopes, needed).filter((scope) => ownScopes.includes(scope)), capabilities: wanted });
      return { scopes: [] };
    }

    // Google desktop OAuth cannot depend on web-client incremental scope merging. The new consent
    // explicitly requests previously granted same-account scopes plus the selected capability and identity.
    const ask = union(needed, kept?.scopes);
    const state = newSecret(), verifier = newSecret();
    const callback = await waitForCallback(state, getSettings(this.db).general.language);
    try {
      if (sequence !== this.sequence || current?.() === false) throw new GoogleError("This sign-in was ended.");
      signal?.throwIfAborted();
      const address = googleAuthorizeAddress(this.endpoints, client, callback.redirect, ask, state, verifier);
      const attempt: Attempt = { ended: new AbortController(), until: nowIso(this.now() + this.signInMs), serviceId, capabilities: wanted, scopes: ask, state, verifier, redirect: callback.redirect, callback, ...(current && { current }) };
      this.store.markServiceRequested("google", serviceId);
      this.attempt = attempt;
      const timer = setTimeout(() => attempt.ended.abort(new GoogleError("Nobody came back from the sign-in in time.")), this.signInMs);
      timer.unref();
      this.follow(this.finish(attempt, client).finally(() => clearTimeout(timer)));
      return { address, host: new URL(address).host, scopes: ask, until: attempt.until };
    } catch (error) {
      // The loopback address is not waited for when the sign-in did not start.
      if (this.attempt?.callback !== callback) callback.close(error as Error);
      throw error;
    }
  }

  /**
   * Google's own page for picking files (#521): the documented picker for desktop apps, opened in the browser with
   * `trigger_onepick` instead of being built into a page of Solum. It asks for `drive.file` and nothing else, because
   * Google refuses it together with another scope, and it comes back to the loopback address like a sign-in.
   *
   * Nothing about the connection changes: the code is exchanged, as Google's guide has it, and what comes for it is
   * dropped. It is not revoked, since that can end the whole grant. Files are read with the token that is kept, so a
   * file that was picked in another Google account cannot be read here. `signal` ends the wait, and so do a
   * disconnect, another client, a new sign-in and an incognito session.
   */
  async pickAtGoogle(signal: AbortSignal): Promise<{ address: string; picked: Promise<{ ids: string[]; show(worked: boolean): void }> }> {
    const [scope] = scopeStringsFor("google", "drive", "read"), workspaceCheck = this.workspaceCheck(), ended = AbortSignal.any([signal, this.generation.signal]);
    workspaceCheck();
    const held = await this.load(ended), { client, kept } = held;
    workspaceCheck(); ended.throwIfAborted();
    if (!client || !kept || !scope || !kept.scopes.includes(scope)) throw new GoogleSignInNeeded("Connect Google Drive for this account first.");
    this.requireBoundOrFresh(held);
    const state = newSecret(), verifier = newSecret(), account = this.store.account("google")?.account;
    const callback = await waitForCallback(state, getSettings(this.db).general.language, "pick");
    const stop = () => callback.close(ended.reason instanceof Error ? ended.reason : new GoogleError("This choice of files was ended."));
    ended.addEventListener("abort", stop, { once: true });
    if (ended.aborted) { stop(); ended.throwIfAborted(); }
    const address = googleAuthorizeAddress(this.endpoints, client, callback.redirect, [scope], state, verifier, {
      access_type: "online", trigger_onepick: "true", allow_multiple: "true",
      // Google knows this address already. It opens the picker in the account that is connected here.
      ...(account && EMAIL.test(account) && { login_hint: account }),
    });
    const picked = this.follow((async () => {
      const { back, show } = await callback.answer;
      try {
        workspaceCheck(); ended.throwIfAborted();
        const code = codeFrom(back), ids = [...new Set(back.getAll("picked_file_ids").flatMap((list) => list.split(",")).map((id) => id.trim()).filter((id) => PICKED_ID.test(id)))];
        await this.exchange({ grant_type: "authorization_code", code, redirect_uri: callback.redirect, code_verifier: verifier }, client, "the choice of files", ended);
        workspaceCheck(); ended.throwIfAborted();
        return { ids, show };
      } catch (error) { show(false); throw error; }
    })().finally(() => { ended.removeEventListener("abort", stop); callback.close(new GoogleError("This choice of files was ended.")); }));
    return { address, picked };
  }

  /** Ends a sign-in that waits. A code that is on its way is not used any more. */
  cancel(): boolean {
    this.sequence++;
    const attempt = this.attempt;
    this.attempt = undefined;
    if (!attempt) return false;
    attempt.ended.abort(new GoogleError("This sign-in was ended."));
    return true;
  }

  /**
   * The access token for a call to a Google API. Renews it from the refresh token when it is due (or when `fresh`
   * is set, after Google refused the old one). When Google ended the sign-in, the tokens go and every service that
   * was in use moves to `needs_reauth`.
   */
  async accessToken(signal?: AbortSignal, options: { fresh?: boolean } = {}): Promise<string> {
    signal?.throwIfAborted();
    if (this.closing) throw new GoogleSignInNeeded("The Google connection is closing.");
    const { epoch } = this, held = await this.load(signal), { kept } = held;
    if (epoch !== this.epoch || this.disconnecting) throw new GoogleSignInNeeded("The Google connection changed. Try again.");
    if (!kept) throw new GoogleSignInNeeded("Google is not connected. Connect it under Connections.");
    this.requireBoundOrFresh(held);
    const due = kept.renewAt !== undefined && kept.expiresAt !== undefined ? kept.renewAt <= this.now() : kept.expiresAt === undefined || kept.expiresAt <= this.now();
    if (!options.fresh && !due) return kept.access;
    await this.refresh(kept, signal);
    signal?.throwIfAborted();
    const { kept: current, subject } = await this.load(signal);
    if (!current || current.subject !== kept.subject || subject !== kept.subject) throw new GoogleSignInNeeded("Google is not connected to the requested account. Connect it under Connections.");
    return current.access;
  }

  /**
   * Forgets the sign-in everywhere and tells Google to end the tokens. `revoked` is false when Google did not say
   * that it ended them. The files picked in the Google Drive Picker go with the connection: Google ends the
   * `drive.file` grant then anyway, so their ids mean nothing here afterwards.
   */
  async disconnect(): Promise<{ revoked: boolean }> {
    if (this.disconnecting) return this.disconnecting;
    const work = this.disconnectNow();
    this.disconnecting = work;
    try { return await work; } finally { if (this.disconnecting === work) this.disconnecting = undefined; }
  }

  private async disconnectNow(): Promise<{ revoked: boolean }> {
    this.cancel();
    this.advance();
    const { kept, client } = await this.change(async () => {
      // A sign-in that was just being saved is over now, and what it has saved goes too.
      const held = await this.load();
      // Durable first, so a failed or interrupted cleanup cannot turn old local access back on.
      await this.save(DISCONNECT_PENDING_FILE, "1");
      await this.save(TOKEN_FILE);
      return held;
    });
    this.store.markRevoked("google");
    // Do not release the account boundary until local account-specific access and selections are cleared.
    let cleanupFailed = false;
    try {
      new PickedDriveFiles(this.db, this.now, this.accountId).clear();
      new ConnectionGrants(this.db, () => new Date(this.now()), new ConnectionAudit(this.db), this.accountId).revokeConnector("google");
    } catch { cleanupFailed = true; }
    const revoked = kept && client ? await this.follow(this.revokeRemote(client, kept), this.revoking) : false;
    // Do not allow the same identity to be attached elsewhere while revocation is still underway.
    if (!cleanupFailed) try {
      await this.change(async () => {
        await this.save(SUBJECT_FILE);
        await this.save(DISCONNECT_PENDING_FILE);
      });
    } catch { cleanupFailed = true; }
    if (cleanupFailed) throw new GoogleError("The local Google connection was ended, but its selections or permissions could not be cleared. Disconnect again before connecting another account.");
    return { revoked };
  }

  /**
   * One GET to a Google API with the connected account. A 401 buys one token anew and one more try. Anything else
   * is the caller's to read. Callers check the service state and the capability before they call.
   */
  apiGet(address: string, options: { signal?: AbortSignal; most?: number; within?: number } = {}): Promise<Reached> { return this.request(address, options, {}); }

  /** One change at a Google API, in the same way. The caller has checked that the user lets Solum write there. It is sent again only after a 401, when nothing was done. */
  apiSend(method: "POST" | "PATCH" | "DELETE", address: string, options: { json?: object; headers?: Record<string, string>; signal?: AbortSignal; most?: number; within?: number }): Promise<Reached> {
    const { json, headers, ...rest } = options;
    return this.request(address, rest, { method, ...(json && { json }), ...(headers && { headers }) });
  }

  private async request(address: string, options: { signal?: AbortSignal; most?: number; within?: number }, { headers, ...how }: { method?: string; json?: object; headers?: Record<string, string> }): Promise<Reached> {
    const target = new URL(address), local = isHere(target);
    const epoch = this.epoch;
    const operation=this.operation.getStore(), workspaceCheck=this.workspaceCheck();
    const signal = AbortSignal.any([this.generation.signal,...(options.signal?[options.signal]:[]),...(operation?[operation.signal]:[])]);
    const current = () => { workspaceCheck(); signal.throwIfAborted(); if (epoch !== this.epoch) throw new GoogleSignInNeeded("The Google connection changed. Try again."); operation?.check(); };
    current();
    const send = (token: string) => { current(); return reach(target, {
      local, signal, ...(options.most !== undefined && { most: options.most }), ...(options.within !== undefined && { within: options.within }),
      ...how, headers: { ...headers, Authorization: `Bearer ${token}`, Accept: "application/json" },
    }); };
    let answer:Reached;
    try { answer=await send(await this.accessToken(signal)); } catch(error) { current(); throw error; }
    current();
    if (answer.status !== 401) return answer;
    // The access token may have been ended early. One new one, and one more try.
    const fresh = await this.accessToken(signal, { fresh: true });
    try { answer=await send(fresh); } catch(error) { current(); throw error; }
    current();
    if (answer.status !== 401) return answer;
    return this.signInLost("Google did not accept the sign-in.");
  }

  /** Google ended the sign-in of the account: the tokens go, every service that was in use needs the user again. */
  async signInLost(reason: string): Promise<never> {
    this.advance();
    try { this.store.markNeedsReauth("google", reason); } catch { /* Nothing was set up in the store. */ }
    const { epoch } = this;
    await this.change(async () => { if (epoch === this.epoch) await this.save(TOKEN_FILE); });
    throw new GoogleSignInNeeded("Google no longer accepts the sign-in. Connect it again under Connections.");
  }

  /** Waits for the work of a sign-in that is under way, such as in a test. Does not end anything. */
  async settled(): Promise<void> {
    while (this.work.size) await Promise.allSettled([...this.work]);
  }

  /** Lets nobody sign in any more, and waits for what cannot be done twice. */
  async close(): Promise<void> {
    this.closing = true;
    this.advance();
    this.cancel();
    await this.settled();
    await Promise.race([Promise.allSettled([...this.revoking]), new Promise((resolve) => setTimeout(resolve, 1000).unref())]);
  }

  private follow<T>(job: Promise<T>, jobs = this.work): Promise<T> {
    jobs.add(job);
    void job.catch(() => undefined).finally(() => jobs.delete(job));
    return job;
  }

  /** Older stored credentials lack evidence of a common account. Keep them for deliberate disconnect, never use them. */
  private requireBoundOrFresh({ kept, subject, tokens, bound, pending }: Held): void {
    if (pending) throw new GoogleSignInNeeded("Finish disconnecting Google before connecting an account again.");
    if ((kept && subject && kept.subject === subject) || (!kept && subject)) return;
    const account = this.store.account("google");
    const existing = tokens || bound
      || !!account?.authenticatedAt || this.store.services("google").some(service => service.enabled.read || service.enabled.write || service.enabled.send)
      || new PickedDriveFiles(this.db, this.now, this.accountId).count() > 0
      || new ConnectionGrants(this.db, () => new Date(this.now()), undefined, this.accountId).list().some(grant => grant.connectorId === "google" && !grant.revokedAt);
    if (!existing && !subject) return;
    const reason = "Google account identity needs confirmation. Disconnect the old connection, then connect it again.";
    try { this.store.markNeedsReauth("google", reason); } catch { /* No compatible saved state. */ }
    throw new GoogleSignInNeeded(reason);
  }

  private async post(address: string, values: Record<string, string>, signal?: AbortSignal, within = ANSWER_MS): Promise<Reached> {
    const target = new URL(address);
    try {
      return await reach(target, { form: new URLSearchParams(values), local: isHere(target), ...(signal && { signal }), within });
    } catch (error) {
      throw error instanceof GoogleError ? error : new GoogleError(error instanceof Error ? error.message : "Google could not be reached.");
    }
  }

  private async exchange(values: Record<string, string>, client: GoogleClient, what: string, signal?: AbortSignal): Promise<Grant> {
    const answer = await this.post(this.endpoints.token, { ...values, client_id: client.clientId, ...(client.clientSecret && { client_secret: client.clientSecret }) }, signal);
    return tokensOf(answer.status, answer.text, what);
  }

  private async identityOf(access: string, signal?: AbortSignal): Promise<{ subject: string; email?: string }> {
    const target = new URL(this.endpoints.userinfo);
    const answer = await reach(target, { local: isHere(target), headers: { Authorization: `Bearer ${access}`, Accept: "application/json" }, ...(signal && { signal }), within: ANSWER_MS });
    const info = answer.status === 200 ? jsonOf(answer.text) : undefined;
    if (!validSubject(info?.sub)) throw new GoogleError("Google account identity could not be verified. Try signing in again.");
    const email = typeof info.email === "string" && EMAIL.test(info.email) ? info.email : undefined;
    return { subject: info.sub, ...(email && { email }) };
  }

  /** From the moment the user has the address until the tokens are saved, or until one of the two gives up. */
  private async finish(attempt: Attempt, client: GoogleClient): Promise<void> {
    const { signal } = attempt.ended;
    const stop = () => attempt.callback.close(signal.reason instanceof Error ? signal.reason : new GoogleError("This sign-in was ended."));
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    let show: ((worked: boolean) => void) | undefined;
    const hostCurrent = () => { try { return attempt.current?.() !== false; } catch { return false; } };
    const ended = () => signal.aborted || this.attempt !== attempt || !hostCurrent();
    const endNow = (): Error => signal.aborted && signal.reason instanceof Error ? signal.reason : new GoogleError("This sign-in was ended.");
    try {
      const answer = await attempt.callback.answer;
      show = answer.show;
      if (ended()) throw endNow();
      const code = codeFrom(answer.back);
      const grant = await this.exchange({ grant_type: "authorization_code", code, redirect_uri: attempt.redirect, code_verifier: attempt.verifier }, client, "the sign-in", signal);
      // An abandoned grant was never installed locally. Google revocation can invalidate the associated user's
      // whole project grant, including credentials already in use. Cancellation, an unverifiable subject, or
      // rejected replacement is not an explicit disconnect. Drop these uncommitted credentials without revoking.
      if (ended()) throw endNow();
      const identity = await this.identityOf(grant.access, signal);
      if (ended()) throw endNow();
      const accepted = await this.change(async () => {
        if (ended()) throw endNow();
        const held = await this.load(), { kept: previous, subject } = held;
        this.requireBoundOrFresh(held);
        await this.requireDistinctIdentity(identity.subject);
        if (ended()) throw endNow();
        const now = this.now();
        if (subject && subject !== identity.subject) {
          throw new GoogleError("This Google connection belongs to another account. Connect the same account, or disconnect it first.");
        }
        const scopes = [...new Set(grant.scopes ?? attempt.scopes)];
        const required = union(...attempt.capabilities.map(capability => scopeStringsFor("google", attempt.serviceId, capability)));
        // A narrower provider response cannot be expanded by saved local scope metadata.
        const stored = timed({ ...grant, refresh: grant.refresh ?? previous?.refresh }, scopes, now, identity.subject);
        // Store identity first: an interrupted save cannot leave a token usable without its account binding.
        await this.save(SUBJECT_FILE, identity.subject);
        // What was cancelled while the keychain was asked leaves nothing behind.
        const undo = async () => { await (previous ? this.save(TOKEN_FILE, JSON.stringify(previous)) : this.save(TOKEN_FILE)); if (!subject) await this.save(SUBJECT_FILE); throw endNow(); };
        if (ended()) await undo();
        this.advance();
        // Narrow old scope evidence before placing the new token. Interrupted writes cannot preserve broader local access.
        this.store.retainGrantedScopes("google", scopes);
        await this.save(TOKEN_FILE, JSON.stringify(stored));
        if (ended()) await undo();
        return this.db.transaction(() => {
          const ownScopes = serviceScopeStrings("google", attempt.serviceId);
          const grantedCapabilities = attempt.capabilities.filter(capability => scopeStringsFor("google", attempt.serviceId, capability).every(scope => scopes.includes(scope)));
          this.store.markAuthenticated("google", {
            serviceId: attempt.serviceId, scopes: scopes.filter((scope) => ownScopes.includes(scope)), capabilities: grantedCapabilities, ...(identity.email !== undefined ? { account: identity.email } : !subject ? { account: "" } : {}),
          });
          this.reconcileScopes(scopes);
          if (!required.every(scope => scopes.includes(scope))) {
            this.store.markNeedsReauth("google", "Google did not grant all the requested access.", attempt.serviceId);
            return false;
          }
          return true;
        });
      });
      show(accepted);
    } catch (error) {
      show?.(false);
      if (this.attempt === attempt && hostCurrent()) {
        const reason = error instanceof Error ? error.message : "The sign-in did not finish.";
        try { this.store.markError("google", reason, attempt.serviceId); } catch { /* The state it is in already says so. */ }
      }
    } finally {
      signal.removeEventListener("abort", stop);
      if (this.attempt === attempt) this.attempt = undefined;
      try { attempt.callback.close(new GoogleError("This sign-in was ended.")); } catch { /* Closed already. */ }
    }
  }

  /** Stored capability flags express user intent, not proof that a new token still has those scopes. */
  private reconcileScopes(scopes: readonly string[]): void {
    for (const service of this.store.services("google")) {
      if (!["authenticated", "connected", "error"].includes(service.state)) continue;
      const required = union(...CONNECTOR_CAPABILITIES.filter(capability => service.enabled[capability]).map(capability => scopeStringsFor("google", service.serviceId, capability)));
      if (!required.every(scope => scopes.includes(scope))) this.store.markNeedsReauth("google", "Google did not grant all the requested access.", service.serviceId);
    }
  }

  /** Waits for a renewal that is already on its way. A caller that stops waiting does not stop it: the old token is used up then. */
  private async refresh(kept: StoredTokens, signal?: AbortSignal): Promise<void> {
    let job = this.renewing;
    if (!job) {
      job = this.follow(this.renew(kept).finally(() => { if (this.renewing === job) this.renewing = undefined; }));
      this.renewing = job;
    }
    signal?.throwIfAborted();
    if (!signal) return job;
    let stop!: () => void;
    try {
      await Promise.race([job, new Promise<never>((_, reject) => { stop = () => reject(signal.reason instanceof Error ? signal.reason : new Error("Aborted")); signal.addEventListener("abort", stop, { once: true }); })]);
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }

  private async renew(kept: StoredTokens): Promise<void> {
    // Before anything waits, so that a disconnect from here on counts.
    const { epoch } = this, workspaceCheck=this.workspaceCheck();workspaceCheck();
    if (!kept.refresh) return this.signInLost("Google did not give a refresh token, so the sign-in cannot be renewed.");
    const { client } = await this.load();
    if (!client) return this.signInLost("The Google OAuth client was removed.");
    let grant: Grant;
    try {
      grant = await this.exchange({ grant_type: "refresh_token", refresh_token: kept.refresh! }, client, "the token renewal");
    } catch (error) {
      workspaceCheck();
      if (epoch === this.epoch && error instanceof GoogleRefusal && error.final) return this.signInLost(error.message);
      throw error;
    }
    workspaceCheck();
    if (!(await this.load()).tokens || epoch !== this.epoch) {
      // A late refresh belongs to an ended local connection. Explicit disconnect already handles the saved grant;
      // do not revoke uncommitted late material, which could end a new grant for the same project and user.
      throw new GoogleSignInNeeded("The Google connection changed. Try again.");
    }
    const identity = await this.identityOf(grant.access);
    // Discard late provider material without revoking the unrelated grant or pretending that a rotated old token still works.
    workspaceCheck();
    const changed = async () => { const { subject, tokens, pending } = await this.load(); return subject !== kept.subject || !tokens || pending || epoch !== this.epoch; };
    if (await changed()) throw new GoogleSignInNeeded("The Google connection changed. Try again.");
    if (identity.subject !== kept.subject) return this.signInLost("Google account identity changed during renewal.");
    const scopes = grant.scopes ?? kept.scopes;
    await this.change(async () => {
      if (await changed()) throw new GoogleSignInNeeded("The Google connection changed. Try again.");
      workspaceCheck();
      this.store.retainGrantedScopes("google", scopes);
      await this.save(TOKEN_FILE, JSON.stringify(timed({ ...grant, refresh: grant.refresh ?? kept.refresh }, scopes, this.now(), kept.subject)));
    });
    if (epoch !== this.epoch) throw new GoogleSignInNeeded("The Google connection changed. Try again.");
    this.reconcileScopes(scopes);
    if (kept.scopes.some(scope => !scopes.includes(scope))) {
      this.advance();
      // The read that prompted this renewal was admitted using the earlier permission snapshot.
      throw new GoogleSignInNeeded("Google access changed. Review the connection and try again.");
    }
  }

  private async revokeRemote(client: GoogleClient, tokens: { access: string; refresh?: string }): Promise<boolean> {
    const all = [...(tokens.refresh ? [tokens.refresh] : []), tokens.access];
    const late = AbortSignal.timeout(REVOKE_MS);
    const done = await Promise.all(all.map(async (token) => {
      try {
        const answer = await this.post(this.endpoints.revoke, { token }, late);
        return answer.status === 200;
      } catch { return false; }
    }));
    return done.every(Boolean);
  }
}

/** The folder of the connector credentials: the client and the tokens of every connector are there, nowhere else. */
export const CONNECTOR_CREDENTIALS_FOLDER = "credentials-connectors";

/**
 * The Google connection of one workspace: the client and the tokens in `Credentials` under
 * `credentials-connectors` (the keychain where there is one), and the connector state in the workspace database.
 */
export function openGoogleConnection(db: OneDb, options: GoogleOptions = {}): GoogleConnection {
  return new GoogleConnection(db, new Credentials(db.workspaceDir, CONNECTOR_CREDENTIALS_FOLDER), options);
}
