import { randomUUID } from "node:crypto";
import { addColumn, type OneDb } from "../db/oneDb.js";
import { Outages } from "../connectors/outages.js";
import type { Credentials } from "../security/credentials.js";
import { getSettings } from "../settings/settings.js";
import { textOf, told, type SolumText } from "../texts.js";
import { waitForCallback, type Callback } from "./mcpCallback.js";
import {
  authorizeAddress, codeOf, discover, enteredClient, newSecret, OAuthRefusal, redeemCode, registerClient, renewTokens, revokeTokens, scopesOf,
  type McpChallenge, type OAuthAttempt, type OAuthClient, type OAuthService, type OAuthTokens,
} from "./mcpOauth.js";
import { isHere, McpError } from "./mcpReach.js";
import { SHORTEST_SECRET, toMcpError, type McpAuth } from "./mcpSession.js";

/** The sign-in of the user at an MCP server. Nothing in it is a secret. */
export interface McpAccount {
  /** `needed`: the server wants one, for the first time or again. `out`: the user has signed out. */
  state: "needed" | "in" | "out";
  /** Who has given the tokens, by its own address. Missing before the first time. */
  issuer?: string;
  since?: string;
  scopes?: string[];
  /** What the server wants on top of that, for something that was tried. */
  more?: string[];
  /** The one that the user has entered. */
  clientId?: string;
}

/** An address for the browser of the user. It is good once, and until then. */
export interface McpSignIn {
  address: string;
  /** Where that leads, as the server says. Nobody has checked who that is. */
  host: string;
  issuer: string;
  scopes: string[];
  until: string;
}

export interface McpSignInState {
  account?: McpAccount;
  /** One waits now. */
  signingIn?: { host?: string; until: string };
  /** Why the last one did not work. */
  signInProblem?: { error: string; errorText?: SolumText };
}

/** In the database. `asked` is for the next request, because the service can give less than that. `next` see `renew`. */
interface Stored extends McpAccount { asked?: string[]; file?: string; next?: string }

/** In a file of its own, and nowhere else. It is good only for the address that it was made for. */
interface Kept extends Pick<OAuthService, "local" | "resource" | "issuer" | "token" | "revoke"> {
  url: string;
  client: OAuthClient;
  tokens: OAuthTokens;
  /** In milliseconds. Missing when the service has not said how long. */
  renewAt?: number;
  endsAt?: number;
}

interface Attempt { ended: AbortController; until: string; host?: string }

const SIGN_IN_MS = 10 * 60_000;
const WANTED = "This server wants you to sign in.", AGAIN = "The sign-in at this server has ended. Sign in again under Connections.", OUT = "You are signed out of this server. Sign in again under Connections.";

/** Only then would a token go to a safe place, and only when the user has not given one. */
export const canSignIn = (url: URL, secrets: string[]) => (url.protocol === "https:" || isHere(url)) && !secrets.some((name) => name.toLowerCase() === "authorization");

const union = (...lists: (string[] | undefined)[]) => [...new Set(lists.flatMap((list) => list ?? []))];

function timed(tokens: OAuthTokens): Pick<Kept, "tokens" | "renewAt" | "endsAt"> {
  const ms = tokens.lasts && Math.min(tokens.lasts * 1000, 365 * 86_400_000), now = Date.now();
  // A minute early, so that it does not end on the way. One that lasts less has to be used too.
  return { tokens, ...(ms && { endsAt: now + ms, renewAt: now + ms - Math.min(60_000, ms / 2) }) };
}

/** Signs in, keeps the tokens fresh and forgets them. There is one for a workspace, because only it knows what is going on. */
export class McpAccounts {
  private readonly attempts = new Map<string, Attempt>();
  private readonly problems = new Map<string, NonNullable<McpSignInState["signInProblem"]>>();
  /** By the file with what is renewed, so everybody who needs the new token waits for the same request. */
  private readonly renewing = new Map<string, Promise<void>>();
  private readonly work = new Set<Promise<unknown>>();
  private readonly revoking = new Set<Promise<unknown>>();
  private closing = false;

  constructor(private readonly db: OneDb, private readonly credentials: Credentials, private readonly hooks: {
    /** Asks the server without a token, for what it says about signing in. */
    probe(id: string, signal: AbortSignal): Promise<McpChallenge | undefined>;
    /** Ends everything that uses the server now. */
    end(id: string): void;
    look(id: string, signal: AbortSignal): Promise<unknown>;
  }, private readonly signInMs = SIGN_IN_MS) {
    addColumn(db, "mcp_servers", "account", "TEXT");
  }

  /** For the app. A sign-in whose file is gone, such as after a restore, is none. */
  state(id: string): McpSignInState {
    const stored = this.stored(id), attempt = this.attempts.get(id), problem = this.problems.get(id);
    let kept: Kept | undefined;
    try { kept = this.kept(id); } catch { /* A file that cannot be read is no sign-in either. */ }
    if (stored) for (const name of ["asked", "file", "next"] as const) delete stored[name];
    return {
      ...(stored && { account: { ...stored, state: stored.state === "in" && !kept ? "needed" : stored.state } }),
      ...(attempt ? { signingIn: { until: attempt.until, ...(attempt.host && { host: attempt.host }) } } : problem && { signInProblem: problem }),
    };
  }

  /** The files that are in use. */
  files(): string[] {
    return this.db.sqlite.prepare("SELECT account FROM mcp_servers WHERE account IS NOT NULL").all()
      .flatMap(({ account }) => { const { file, next } = JSON.parse(account as string) as Stored; return [file, next].filter((name) => name !== undefined); });
  }

  /** Signs the requests to a server. Without an `id` it is not in the list yet. `alone` when no header of the user goes along. */
  auth(alone: boolean, id?: string): McpAuth {
    /** What the server has got from here or could know, also what was good before. */
    const secrets = new Set<string>();
    const now = () => {
      const stored = id === undefined ? undefined : this.stored(id);
      // It was never signed in, so there is nothing that a request without a token could pretend.
      if (!stored?.issuer) return undefined;
      const kept = stored.state === "in" ? this.kept(id!) : undefined;
      if (!kept) throw told(McpError, stored.state === "out" ? OUT : AGAIN);
      for (const secret of [kept.tokens.access, kept.tokens.refresh, kept.client.secret]) if (secret) secrets.add(secret);
      return kept;
    };
    return {
      secrets: () => [...secrets],
      token: () => now()?.tokens.access,
      ready: async (signal) => {
        const kept = now();
        if (!kept?.renewAt || kept.renewAt > Date.now()) return;
        try {
          await this.renewed(id!, kept, signal);
        } catch (error) {
          // It is still good for a moment, when the service only did not answer.
          if (signal.aborted || !now() || kept.endsAt! <= Date.now()) throw error;
        }
      },
      refused: async (status, challenge, token, again, signal) => {
        if (status === 403) {
          if (challenge?.error !== "insufficient_scope" || token === undefined) return false;
          const stored = this.stored(id!)!, more = scopesOf(challenge.scope).filter((scope) => !stored.asked?.includes(scope) && ![...secrets].some((secret) => scope.includes(secret)));
          // It was asked for already, so asking the user once more would not help.
          if (!more.length) return false;
          this.write(id!, { ...stored, more: union(stored.more, more) });
          throw told(McpError, "The server wants more rights for this: {scopes}. Sign in again under Connections to give them.", { scopes: more.join(", ") });
        }
        if (token === undefined) {
          // More likely one of the headers is wrong.
          if (!alone && !challenge) return false;
          if (id !== undefined) this.write(id, { ...this.stored(id), state: "needed" });
          throw told(McpSignInNeeded, WANTED);
        }
        if (again) throw told(McpError, "The server did not accept the sign-in.");
        const kept = now()!;
        if (kept.tokens.access === token) await this.renewed(id!, kept, signal);
        return true;
      },
    };
  }

  /** The user goes to the address that this gives. Solum opens nothing by itself. */
  async start(id: string, url: URL, given: { clientId?: string; clientSecret?: string } = {}, signal?: AbortSignal): Promise<McpSignIn> {
    const clientId = given.clientId?.trim() || undefined, clientSecret = given.clientSecret?.trim() || undefined;
    if ([clientId, clientSecret].some((value) => value !== undefined && !/^[\x20-\x7e]{1,2000}$/.test(value)) || (clientSecret && !clientId)) throw told(TypeError, "Write the client ID as the service gave it to you. A client secret needs one.");
    if (clientSecret && clientSecret.length < SHORTEST_SECRET) throw told(TypeError, "A client secret needs at least {count} characters.", { count: SHORTEST_SECRET });
    this.cancel(id);
    if (this.closing) throw told(McpError, "This sign-in was ended.");
    const attempt: Attempt = { ended: new AbortController(), until: new Date(Date.now() + this.signInMs).toISOString() }, ended = attempt.ended.signal;
    this.attempts.set(id, attempt);
    const timer = setTimeout(() => attempt.ended.abort(told(McpError, "Nobody came back from the sign-in in time.")), this.signInMs);
    timer.unref();
    const during = signal ? AbortSignal.any([signal, ended]) : ended;
    let callback: Callback | undefined;
    try {
      const local = isHere(url), service = await discover(url, await this.hooks.probe(id, during), local, during);
      const state = newSecret(), stored = this.stored(id), kept = this.kept(id);
      callback = await waitForCallback(state, getSettings(this.db).general.language);
      // What was given before stays, so that a sign-in for more does not take something away.
      const before = stored?.state === "out" ? [] : union(stored?.asked, stored?.more), scopes = before.length ? union(before, service.scopes) : service.scopes;
      const wanted = union(scopes, service.offline ? ["offline_access"] : []);
      const client = clientId ? enteredClient(service, clientId, clientSecret ?? (kept?.client.id === clientId && kept.issuer === service.issuer ? kept.client.secret : undefined))
        : await this.clientOf(service, kept, callback.redirect, wanted, during);
      during.throwIfAborted();
      const back: OAuthAttempt = { state, verifier: newSecret(), redirect: callback.redirect, client, scopes: wanted }, address = authorizeAddress(service, back), { host } = new URL(address);
      attempt.host = host;
      this.follow(this.finish(id, attempt, callback, url, service, back).finally(() => clearTimeout(timer)));
      return { address, host, issuer: service.issuer, scopes: wanted, until: attempt.until };
    } catch (error) {
      clearTimeout(timer);
      callback?.close(error as Error);
      if (this.attempts.get(id) === attempt) this.attempts.delete(id);
      signal?.throwIfAborted();
      throw ended.aborted ? ended.reason : toMcpError(error);
    }
  }

  /** Ends one that waits. A code that is on its way is not used any more. */
  cancel(id: string): boolean {
    this.problems.delete(id);
    const attempt = this.attempts.get(id);
    this.attempts.delete(id);
    attempt?.ended.abort(told(McpError, "This sign-in was ended."));
    return !!attempt;
  }

  /** At once here, and then there. `revoked` is false when the service has not said that the tokens are worth nothing now. */
  async signOut(id: string): Promise<{ revoked: boolean }> {
    this.cancel(id);
    const kept = this.forget(id);
    const { issuer, clientId } = this.stored(id) ?? {};
    if (issuer) this.write(id, { state: "out", issuer, ...(clientId && { clientId }) }, true);
    return { revoked: kept ? await this.revoke(kept, kept.client, kept.tokens) : false };
  }

  /** The server goes, and so does everything here. The service hears of it, but nobody waits for that. */
  remove(id: string): void {
    this.cancel(id);
    // Even when no sign-in is stored for it (a header of the user's own, or none), a call that is under way still
    // uses the server: forget() runs the end hook once, which ends that running session too.
    const kept = this.forget(id);
    if (kept) void this.revoke(kept, kept.client, kept.tokens);
  }

  /** Lets nobody sign in any more, and waits for what cannot be done twice: new tokens that are on their way. */
  async close(): Promise<void> {
    this.closing = true;
    for (const id of [...this.attempts.keys()]) this.cancel(id);
    while (this.work.size) await Promise.allSettled([...this.work]);
    // Tokens that end by themselves are not worth a stop that hangs.
    await Promise.race([Promise.allSettled([...this.revoking]), new Promise((resolve) => setTimeout(resolve, 1000).unref())]);
  }

  private follow<T>(job: Promise<T>, jobs = this.work): Promise<T> {
    jobs.add(job);
    void job.catch(() => undefined).finally(() => jobs.delete(job));
    return job;
  }

  private revoke(...what: Parameters<typeof revokeTokens>): Promise<boolean> {
    return this.follow(revokeTokens(...what), this.revoking);
  }

  private stored(id: string): Stored | undefined {
    const row = this.db.sqlite.prepare("SELECT account FROM mcp_servers WHERE id = ?").get(id);
    return row?.account ? JSON.parse(row.account as string) as Stored : undefined;
  }

  /** `other`: a yes to a call from before does not count any more. */
  write(id: string, account: Stored | null, other = false): void {
    this.db.sqlite.prepare("UPDATE mcp_servers SET account = ?, offs = offs + ? WHERE id = ?").run(account && JSON.stringify(account), Number(other), id);
  }

  /** The tokens, when they are there and for this address. */
  private kept(id: string): Kept | undefined {
    const stored = this.stored(id);
    if (!stored?.file) return undefined;
    // Solum has stopped right after the new ones were saved. The old ones are used up.
    const next = stored.next && this.credentials.get(stored.next);
    if (next) {
      const { file, next: _, ...rest } = stored;
      this.write(id, { ...rest, file: stored.next });
      this.credentials.delete(file!);
    }
    const text = next || this.credentials.get(stored.file), kept = text ? JSON.parse(text) as Kept : undefined;
    const row = this.db.sqlite.prepare("SELECT url FROM mcp_servers WHERE id = ?").get(id);
    if (kept?.url === row?.url && kept?.issuer === stored.issuer) return kept;
    // Made for something else, so they are good for nothing here.
    this.credentials.delete(next ? stored.next! : stored.file);
    return undefined;
  }

  /** Ends what uses the tokens, and says what there was. */
  private end(id: string): { kept?: Kept; files: string[] } {
    let kept: Kept | undefined;
    try { kept = this.kept(id); } catch { /* Then nobody can use it, and the file goes all the same. */ }
    this.hooks.end(id);
    const { file, next } = this.stored(id) ?? {};
    return { ...(kept && { kept }), files: [file, next].filter((name) => name !== undefined) };
  }

  /** Also takes them away. Gives them for the last time. */
  private forget(id: string): Kept | undefined {
    const { kept, files } = this.end(id);
    for (const name of files) this.credentials.delete(name);
    return kept;
  }

  private async clientOf(service: OAuthService, kept: Kept | undefined, redirect: string, scopes: string[], signal: AbortSignal): Promise<OAuthClient> {
    if (!kept?.client.entered) return registerClient(service, redirect, scopes, signal);
    // The user has got it from somebody else, so it is not shown to this one.
    if (kept.issuer !== service.issuer) throw told(McpError, "The server sends you to {host} now, and your client ID is for {other}. Enter one for {host}.", { host: new URL(service.issuer).host, other: new URL(kept.issuer).host });
    return kept.client;
  }

  /** From the moment that the user has the address until the tokens are saved, or until one of the two gives up. */
  private async finish(id: string, attempt: Attempt, callback: Callback, url: URL, service: OAuthService, back: OAuthAttempt): Promise<void> {
    const { signal } = attempt.ended, stop = () => callback.close(signal.reason as Error);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    let show: ((worked: boolean) => void) | undefined;
    try {
      const answer = await callback.answer;
      show = answer.show;
      const tokens = await redeemCode(service, back, codeOf(service, answer.back)), { client } = back;
      // Everything can have changed since the user was sent there.
      const row = this.db.sqlite.prepare("SELECT url, enabled FROM mcp_servers WHERE id = ?").get(id);
      if (signal.aborted || this.attempts.get(id) !== attempt || row?.url !== url.href || row.enabled !== 1) {
        void this.revoke(service, client, tokens);
        throw signal.aborted ? signal.reason : told(McpError, "This sign-in was ended.");
      }
      const { local, resource, issuer, token, revoke } = service;
      const kept: Kept = { url: url.href, local, resource, issuer, token, ...(revoke && { revoke }), client, ...timed(tokens) }, file = randomUUID();
      try {
        this.credentials.add(file, JSON.stringify(kept));
      } catch (error) {
        void this.revoke(service, client, tokens);
        throw error;
      }
      const old = this.end(id), secrets = [tokens.access, tokens.refresh, client.secret].filter((value) => value !== undefined);
      this.write(id, {
        state: "in", issuer, since: new Date().toISOString(), scopes: (tokens.scopes ?? back.scopes).filter((scope) => !secrets.some((secret) => scope.includes(secret))),
        asked: back.scopes, ...(client.entered && { clientId: client.id }), file,
      }, true);
      for (const name of old.files) this.credentials.delete(name);
      // With the same client, the service could end the new ones along with these.
      if (old.kept && old.kept.client.id !== client.id) void this.revoke(old.kept, old.kept.client, old.kept.tokens);
      show(true);
      await this.hooks.look(id, signal).catch(() => undefined);
    } catch (error) {
      show?.(false);
      if (this.attempts.get(id) === attempt) {
        const problem = toMcpError(error), errorText = textOf(problem);
        this.problems.set(id, { error: problem.message, ...(errorText && { errorText }) });
      }
    } finally {
      signal.removeEventListener("abort", stop);
      if (this.attempts.get(id) === attempt) this.attempts.delete(id);
      callback.close(told(McpError, "This sign-in was ended."));
    }
  }

  /** Waits for the new token. The request goes on when nobody waits any more, because the old one is used up by then. */
  private async renewed(id: string, kept: Kept, signal: AbortSignal): Promise<void> {
    const { file } = this.stored(id)!;
    let job = this.renewing.get(file!);
    if (!job) {
      job = this.follow(this.renew(id, file!, kept).finally(() => this.renewing.delete(file!)));
      this.renewing.set(file!, job);
    }
    signal.throwIfAborted();
    let stop!: () => void;
    try {
      await Promise.race([job, new Promise((_, reject) => { stop = () => reject(signal.reason as Error); signal.addEventListener("abort", stop, { once: true }); })]);
    } catch (error) {
      signal.throwIfAborted();
      throw toMcpError(error);
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }

  /** A service can end the old refresh token as soon as it has answered, so the name of the file for the new one is written down before. */
  private async renew(id: string, file: string, { tokens: old, ...kept }: Kept): Promise<void> {
    const mine = () => { const stored = this.stored(id); return stored?.state === "in" && stored.file === file ? stored : undefined; };
    const over = () => {
      const stored = mine();
      if (!stored) return;
      const { file: _, next, more, ...rest } = stored;
      this.write(id, { ...rest, state: "needed" });
      new Outages(this.db).stopped("mcp", id, "sign_in");
      for (const name of [file, next]) if (name) this.credentials.delete(name);
    };
    if (!old.refresh) { over(); throw told(McpError, AGAIN); }
    const next = randomUUID();
    this.write(id, { ...mine()!, next });
    let tokens: OAuthTokens;
    try {
      tokens = await renewTokens(kept, kept.client, old.refresh);
    } catch (error) {
      if (!(error instanceof OAuthRefusal) || !error.final) throw error;
      over();
      throw told(McpError, AGAIN);
    }
    const stored = mine();
    if (!stored) {
      // The user has signed out meanwhile, or anew.
      if (this.kept(id)?.client.id !== kept.client.id) void this.revoke(kept, kept.client, tokens);
      throw told(McpError, OUT);
    }
    // Without a new one, the old one stays good.
    this.credentials.add(next, JSON.stringify({ ...kept, ...timed({ refresh: old.refresh, ...tokens }) }));
    const { next: _, ...rest } = stored;
    this.write(id, { ...rest, file: next });
    this.credentials.delete(file);
  }
}

/** Not a failure of the server: it has answered, and wants to know who asks. */
export class McpSignInNeeded extends McpError {}
