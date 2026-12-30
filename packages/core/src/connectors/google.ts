import { createHash, randomBytes } from "node:crypto";
import { waitForCallback, type Callback } from "../adapters/mcpCallback.js";
import { isHere, reach, type Reached } from "../adapters/mcpReach.js";
import type { OneDb } from "../db/oneDb.js";
import { Credentials } from "../security/credentials.js";
import { getSettings } from "../settings/settings.js";
import { ConnectorStore } from "./connectorStore.js";
import { PickedDriveFiles } from "./pickedDriveFiles.js";
import {
  CONNECTOR_CAPABILITIES, connectorDefinition, connectorService, isCapabilityAvailable, scopeStringsFor, serviceScopeStrings, type ConnectorCapability,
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
 * Google Forms read (`forms.ts`) and Google Meet read (`meet.ts`). Nothing here sends, drafts or changes anything at Google, and the broad
 * `https://mail.google.com/` scope is never asked.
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
  now?: () => number;
  signInMs?: number;
}

interface Grant { access: string; refresh?: string; expiresIn?: number; scopes?: string[] }

/** In `Credentials`, under `google-tokens`. Never in the database, a backup, an export or a log. */
interface StoredTokens { access: string; refresh?: string; scopes: string[]; renewAt?: number; expiresAt?: number }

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
}

const CLIENT_FILE = "google-client";
const TOKEN_FILE = "google-tokens";
const SIGN_IN_MS = 10 * 60_000;
const ANSWER_MS = 20_000;
const REVOKE_MS = 5_000;
const TOKEN = /^[\x21-\x7e]{6,8192}$/;
const CLIENT_ID = /^[\x21-\x7e]{1,2000}$/;
const CLIENT_SECRET = /^[\x21-\x7e]{1,2000}$/;
const CODE = /^[\x21-\x7e]{1,4000}$/;
const EMAIL = /^[^\s@]{1,254}@[^\s@]{1,253}$/;

const newSecret = () => randomBytes(32).toString("base64url");
const union = (...lists: readonly (readonly string[] | undefined)[]) => [...new Set(lists.flatMap((list) => list ?? []))];
const nowIso = (ms: number) => new Date(ms).toISOString();

/** The scopes still to ask for: what is needed that was not granted before. */
export const scopesToAsk = (needed: readonly string[], granted: readonly string[]): string[] => [...new Set(needed)].filter((scope) => !granted.includes(scope));

/** The consent address for the browser. Nothing is opened by Solum itself. */
export function googleAuthorizeAddress(endpoints: GoogleEndpoints, client: GoogleClient, redirect: string, scopes: readonly string[], state: string, verifier: string): string {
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
    // What was granted before stays granted. A refresh token comes with each consent, so one is always held.
    include_granted_scopes: "true",
    prompt: "consent",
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
function timed(grant: Grant, scopes: string[], now: number): StoredTokens {
  const ms = grant.expiresIn ? Math.min(grant.expiresIn * 1000, 365 * 86_400_000) : 0;
  return {
    access: grant.access,
    ...(grant.refresh && { refresh: grant.refresh }),
    scopes,
    ...(ms > 0 && { expiresAt: now + ms, renewAt: now + ms - Math.min(60_000, ms / 2) }),
  };
}

export class GoogleConnection {
  readonly store: ConnectorStore;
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

  constructor(private readonly db: OneDb, private readonly credentials: Credentials, options: GoogleOptions = {}) {
    this.endpoints = { ...GOOGLE_ENDPOINTS, ...options.endpoints };
    this.now = options.now ?? Date.now;
    this.signInMs = options.signInMs ?? SIGN_IN_MS;
    this.store = options.store ?? new ConnectorStore(db, this.now);
  }

  /** The OAuth client that the user saved, when there is one. */
  client(): GoogleClient | undefined {
    const text = this.credentials.get(CLIENT_FILE);
    if (!text) return undefined;
    try {
      const parsed = JSON.parse(text) as Partial<GoogleClient>;
      if (typeof parsed.clientId !== "string" || !CLIENT_ID.test(parsed.clientId)) return undefined;
      return { clientId: parsed.clientId, ...(typeof parsed.clientSecret === "string" && CLIENT_SECRET.test(parsed.clientSecret) && { clientSecret: parsed.clientSecret }) };
    } catch { return undefined; }
  }

  /**
   * Saves the user's own Google OAuth client. A different client ends the connection that was made with the old one:
   * its tokens are revoked and deleted before the new client is kept.
   */
  async saveClient(given: { clientId: string; clientSecret?: string }): Promise<GoogleClient> {
    const clientId = typeof given?.clientId === "string" ? given.clientId.trim() : "";
    const clientSecret = typeof given?.clientSecret === "string" ? given.clientSecret.trim() || undefined : undefined;
    if (!CLIENT_ID.test(clientId)) throw new TypeError("Write the client ID as Google gave it to you.");
    if (clientSecret !== undefined && !CLIENT_SECRET.test(clientSecret)) throw new TypeError("Write the client secret as Google gave it to you.");
    const client: GoogleClient = { clientId, ...(clientSecret && { clientSecret }) };
    const before = this.client();
    const same = before?.clientId === clientId && (before.clientSecret ?? "") === (clientSecret ?? "");
    if (same) {
      const state = this.store.account("google")?.state;
      if (!state || state === "revoked" || state === "error" || state === "needs_reauth") this.store.markConfigured("google");
      return client;
    }
    if (before || this.kept()) await this.disconnect();
    this.epoch++;
    this.credentials.add(CLIENT_FILE, JSON.stringify(client));
    this.store.markConfigured("google");
    return client;
  }

  /**
   * Starts connecting one service (or turning on one more capability of it). The user opens `address` in a browser;
   * Google comes back to the loopback address on this computer, and the exchange finishes by itself. When the scopes
   * are already granted nothing is asked again.
   */
  async beginSignIn({ serviceId, capabilities = ["read"], signal }: { serviceId: string; capabilities?: readonly ConnectorCapability[]; signal?: AbortSignal }): Promise<GoogleSignIn> {
    const service = connectorService("google", serviceId);
    if (!service) throw new GoogleError(`Google has no service called ${serviceId}.`);
    const wanted = [...new Set(capabilities)];
    if (!wanted.length) throw new GoogleError("Choose at least one capability: read, write or send.");
    for (const capability of wanted) {
      if (!CONNECTOR_CAPABILITIES.includes(capability)) throw new GoogleError(`There is no capability called ${String(capability)}.`);
      if (!isCapabilityAvailable("google", serviceId, capability)) throw new GoogleError(`${service.name} ${capability} is not available in this build.`);
    }
    const client = this.client();
    if (!client) throw new GoogleError("Save your Google OAuth client ID first.");
    this.cancel();
    if (this.closing) throw new GoogleError("This sign-in was ended.");
    const sequence = this.sequence;
    if (!this.store.account("google")) this.store.markConfigured("google");

    const identity = connectorDefinition("google")?.identityScopes?.map((entry) => entry.scope) ?? [];
    const needed = union(identity, ...wanted.map((capability) => scopeStringsFor("google", serviceId, capability)));
    const kept = this.kept();
    const ask = scopesToAsk(needed, kept?.scopes ?? []);
    const ownScopes = serviceScopeStrings("google", serviceId);
    if (!ask.length && kept && (kept.refresh || kept.expiresAt === undefined || kept.expiresAt > this.now())) {
      // Everything was granted before, so there is nothing to ask at Google again.
      this.store.markServiceRequested("google", serviceId);
      this.store.markAuthenticated("google", { serviceId, scopes: union(kept.scopes, needed).filter((scope) => ownScopes.includes(scope)), capabilities: wanted });
      return { scopes: [] };
    }

    const state = newSecret(), verifier = newSecret();
    const callback = await waitForCallback(state, getSettings(this.db).general.language);
    try {
      if (sequence !== this.sequence) throw new GoogleError("This sign-in was ended.");
      signal?.throwIfAborted();
      const address = googleAuthorizeAddress(this.endpoints, client, callback.redirect, ask, state, verifier);
      const attempt: Attempt = { ended: new AbortController(), until: nowIso(this.now() + this.signInMs), serviceId, capabilities: wanted, scopes: ask, state, verifier, redirect: callback.redirect, callback };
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
    const kept = this.kept();
    if (!kept) throw new GoogleSignInNeeded("Google is not connected. Connect it under Connections.");
    const due = kept.renewAt !== undefined && kept.expiresAt !== undefined ? kept.renewAt <= this.now() : kept.expiresAt === undefined || kept.expiresAt <= this.now();
    if (options.fresh || due) await this.refresh(kept, signal);
    const current = this.kept();
    if (!current) throw new GoogleSignInNeeded("Google is not connected. Connect it under Connections.");
    return current.access;
  }

  /**
   * Forgets the sign-in everywhere and tells Google to end the tokens. `revoked` is false when Google did not say
   * that it ended them. The files picked in the Google Drive Picker go with the connection: Google ends the
   * `drive.file` grant then anyway, so their ids mean nothing here afterwards.
   */
  async disconnect(): Promise<{ revoked: boolean }> {
    this.cancel();
    this.epoch++;
    const kept = this.kept(), client = this.client();
    this.credentials.delete(TOKEN_FILE);
    this.store.markRevoked("google");
    try { new PickedDriveFiles(this.db).clear(); } catch { /* The sign-in still ends when the picked files cannot be cleared here. */ }
    if (!kept || !client) return { revoked: false };
    return { revoked: await this.follow(this.revokeRemote(client, kept), this.revoking) };
  }

  /**
   * One GET to a Google API with the connected account. A 401 buys one token anew and one more try. Anything else
   * is the caller's to read. Callers check the service state and the capability before they call.
   */
  async apiGet(address: string, options: { signal?: AbortSignal; most?: number; within?: number } = {}): Promise<Reached> {
    const target = new URL(address), local = isHere(target);
    const send = (token: string) => reach(target, {
      local, ...(options.signal && { signal: options.signal }), ...(options.most !== undefined && { most: options.most }), ...(options.within !== undefined && { within: options.within }),
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    });
    let answer = await send(await this.accessToken(options.signal));
    if (answer.status !== 401) return answer;
    // The access token may have been ended early. One new one, and one more try.
    const fresh = await this.accessToken(options.signal, { fresh: true });
    answer = await send(fresh);
    if (answer.status !== 401) return answer;
    this.signInLost("Google did not accept the sign-in.");
  }

  /** Google ended the sign-in of the account: the tokens go, every service that was in use needs the user again. */
  signInLost(reason: string): never {
    this.credentials.delete(TOKEN_FILE);
    try { this.store.markNeedsReauth("google", reason); } catch { /* Nothing was set up in the store. */ }
    throw new GoogleSignInNeeded("Google no longer accepts the sign-in. Connect it again under Connections.");
  }

  /** Waits for the work of a sign-in that is under way, such as in a test. Does not end anything. */
  async settled(): Promise<void> {
    while (this.work.size) await Promise.allSettled([...this.work]);
  }

  /** Lets nobody sign in any more, and waits for what cannot be done twice. */
  async close(): Promise<void> {
    this.closing = true;
    this.cancel();
    await this.settled();
    await Promise.race([Promise.allSettled([...this.revoking]), new Promise((resolve) => setTimeout(resolve, 1000).unref())]);
  }

  private follow<T>(job: Promise<T>, jobs = this.work): Promise<T> {
    jobs.add(job);
    void job.catch(() => undefined).finally(() => jobs.delete(job));
    return job;
  }

  /** The tokens, when they are there and whole. */
  private kept(): StoredTokens | undefined {
    const text = this.credentials.get(TOKEN_FILE);
    if (!text) return undefined;
    try {
      const parsed = JSON.parse(text) as Partial<StoredTokens>;
      if (typeof parsed.access !== "string" || !TOKEN.test(parsed.access)) return undefined;
      return {
        access: parsed.access,
        ...(typeof parsed.refresh === "string" && TOKEN.test(parsed.refresh) && { refresh: parsed.refresh }),
        scopes: Array.isArray(parsed.scopes) ? parsed.scopes.filter((scope): scope is string => typeof scope === "string") : [],
        ...(typeof parsed.expiresAt === "number" && Number.isFinite(parsed.expiresAt) && { expiresAt: parsed.expiresAt }),
        ...(typeof parsed.renewAt === "number" && Number.isFinite(parsed.renewAt) && { renewAt: parsed.renewAt }),
      };
    } catch { return undefined; }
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

  private async emailOf(access: string, signal?: AbortSignal): Promise<string | undefined> {
    const target = new URL(this.endpoints.userinfo);
    const answer = await reach(target, { local: isHere(target), headers: { Authorization: `Bearer ${access}`, Accept: "application/json" }, ...(signal && { signal }), within: ANSWER_MS });
    if (answer.status !== 200) return undefined;
    const email = jsonOf(answer.text)?.email;
    return typeof email === "string" && EMAIL.test(email) ? email : undefined;
  }

  /** From the moment the user has the address until the tokens are saved, or until one of the two gives up. */
  private async finish(attempt: Attempt, client: GoogleClient): Promise<void> {
    const { signal } = attempt.ended;
    const stop = () => attempt.callback.close(signal.reason instanceof Error ? signal.reason : new GoogleError("This sign-in was ended."));
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    let show: ((worked: boolean) => void) | undefined;
    try {
      const answer = await attempt.callback.answer;
      show = answer.show;
      const code = codeFrom(answer.back);
      const grant = await this.exchange({ grant_type: "authorization_code", code, redirect_uri: attempt.redirect, code_verifier: attempt.verifier }, client, "the sign-in");
      const ended = () => signal.aborted || this.attempt !== attempt;
      const endNow = (): Error => {
        void this.revokeRemote(client, { access: grant.access, ...(grant.refresh && { refresh: grant.refresh }) });
        return signal.aborted && signal.reason instanceof Error ? signal.reason : new GoogleError("This sign-in was ended.");
      };
      if (ended()) throw endNow();
      // The address of the account is nice to have; a userinfo that does not answer does not undo the sign-in.
      const email = await this.emailOf(grant.access, signal).catch(() => undefined);
      if (ended()) throw endNow();
      const now = this.now(), previous = this.kept();
      const scopes = union(grant.scopes, previous?.scopes, attempt.scopes);
      const stored = timed({ ...grant, refresh: grant.refresh ?? previous?.refresh }, scopes, now);
      this.credentials.add(TOKEN_FILE, JSON.stringify(stored));
      const ownScopes = serviceScopeStrings("google", attempt.serviceId);
      this.store.markAuthenticated("google", {
        serviceId: attempt.serviceId, scopes: scopes.filter((scope) => ownScopes.includes(scope)), capabilities: attempt.capabilities, ...(email && { account: email }),
      });
      show(true);
    } catch (error) {
      show?.(false);
      if (this.attempt === attempt) {
        const reason = error instanceof Error ? error.message : "The sign-in did not finish.";
        try { this.store.markError("google", reason, attempt.serviceId); } catch { /* The state it is in already says so. */ }
      }
    } finally {
      signal.removeEventListener("abort", stop);
      if (this.attempt === attempt) this.attempt = undefined;
      try { attempt.callback.close(new GoogleError("This sign-in was ended.")); } catch { /* Closed already. */ }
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
    if (!kept.refresh) this.signInLost("Google did not give a refresh token, so the sign-in cannot be renewed.");
    const client = this.client();
    if (!client) this.signInLost("The Google OAuth client was removed.");
    const epoch = this.epoch;
    let grant: Grant;
    try {
      grant = await this.exchange({ grant_type: "refresh_token", refresh_token: kept.refresh! }, client, "the token renewal");
    } catch (error) {
      if (error instanceof GoogleRefusal && error.final) this.signInLost(error.message);
      throw error;
    }
    if (epoch !== this.epoch || !this.credentials.get(TOKEN_FILE)) {
      // The user disconnected while the new tokens were on their way.
      void this.revokeRemote(client, { access: grant.access, ...(grant.refresh && { refresh: grant.refresh }) });
      throw new GoogleSignInNeeded("You are signed out of Google.");
    }
    const scopes = grant.scopes && grant.scopes.length ? grant.scopes : kept.scopes;
    this.credentials.add(TOKEN_FILE, JSON.stringify(timed({ ...grant, refresh: grant.refresh ?? kept.refresh }, scopes, this.now())));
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
