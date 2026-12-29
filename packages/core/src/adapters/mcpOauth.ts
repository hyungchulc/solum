import { createHash, randomBytes } from "node:crypto";
import { told } from "../texts.js";
import { McpError, namedAddress, reach } from "./mcpReach.js";

/**
 * What the MCP specification asks of a client that signs in (2026-07-28, and as far as they differ 2025-11-25 and 2025-06-18):
 * OAuth 2.1 with an authorization code and PKCE, and where the server says that this happens. Nothing here is kept.
 */

type JsonObject = Record<string, unknown>;

/** What a server says when it wants a sign-in, or another one. */
export interface McpChallenge { metadata?: string; scope?: string; error?: string }

/** Solum as the service knows it. */
export interface OAuthClient {
  id: string;
  secret?: string;
  /** How it shows who it is. */
  method: "none" | "client_secret_basic" | "client_secret_post";
  /** The user has entered it. Otherwise Solum has registered itself for one sign-in. */
  entered?: boolean;
}

/** Where the user signs in for a server. Every address in it was looked at with `namedAddress`. */
export interface OAuthService {
  /** The server is on this computer, so all of this may be too. */
  local: boolean;
  /** What the token is for, as the server names itself. */
  resource: string;
  issuer: string;
  authorize: string;
  token: string;
  register?: string;
  revoke?: string;
  /** It says that its answers have `iss`, so one without it is not from there. */
  names: boolean;
  /** What the server needs for the basics. */
  scopes: string[];
  offline: boolean;
  methods: string[];
}

export interface OAuthTokens { access: string; refresh?: string; /** In seconds. */ lasts?: number; scopes?: string[] }

/** The service has said no. */
export class OAuthRefusal extends McpError {
  constructor(message: string, readonly code: string) { super(message); }
  /** The tokens are worth nothing any more. Anything else can be better a moment later. */
  get final() { return ["invalid_grant", "invalid_client", "unauthorized_client"].includes(this.code); }
}

/** Solum could not find a shorter one in what a server says, and one with other letters is none. */
const TOKEN = /^[\x20-\x7e]{6,16384}$/;
const CODES = ["invalid_request", "invalid_client", "invalid_grant", "unauthorized_client", "unsupported_grant_type", "invalid_scope", "invalid_target",
  "access_denied", "unsupported_response_type", "server_error", "temporarily_unavailable", "invalid_redirect_uri", "invalid_client_metadata"];
const MAX_SCOPES = 50;
/** The user waits for it, and the tokens are gone here already. */
const REVOKE_MS = 5000;

/** The first Bearer challenge of a `WWW-Authenticate` header. It can have several, also of other kinds. */
export function bearerChallenge(header: string | null): McpChallenge | undefined {
  const part = /[\s,]*([\w!#$%&'*+.^`|~-]+)(?:\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,"]*)))?/gy, values = new Map<string, string>();
  let scheme = "", found = false;
  for (let match = part.exec(header?.slice(0, 8000) ?? ""); match; match = part.exec(header!.slice(0, 8000))) {
    const [, name, quoted, plain] = match, value = quoted?.replace(/\\(.)/g, "$1") ?? plain;
    if (value === undefined) {
      if (found) break;
      scheme = name!.toLowerCase();
      found = scheme === "bearer";
    } else if (found && !values.has(name!.toLowerCase())) values.set(name!.toLowerCase(), value);
  }
  if (!found) return undefined;
  const metadata = values.get("resource_metadata"), scope = values.get("scope"), error = values.get("error");
  return { ...(metadata !== undefined && { metadata }), ...(scope !== undefined && { scope }), ...(error !== undefined && { error }) };
}

/** Only what can be a scope. The rest is left out. */
export const scopesOf = (value: unknown): string[] => [...new Set((typeof value === "string" ? value.split(" ") : Array.isArray(value) ? value : [])
  .filter((scope): scope is string => typeof scope === "string" && /^[\x21\x23-\x5b\x5d-\x7e]{1,200}$/.test(scope)))].slice(0, MAX_SCOPES);

function objectOf(text: string): JsonObject | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : undefined;
  } catch { return undefined; }
}

async function metadataAt(address: string, local: boolean, signal: AbortSignal): Promise<JsonObject | undefined> {
  const { status, text } = await reach(namedAddress(address, local), { local, signal, headers: { "MCP-Protocol-Version": "2025-06-18" } });
  return status === 200 ? objectOf(text) : undefined;
}

const RESOURCE = "/.well-known/oauth-protected-resource";
const withoutSlash = (path: string) => path.replace(/\/+$/, "");

/**
 * Whether metadata that was found at `from` may speak for this server. It names either exactly its address, or a place above it.
 * The second only counts from where the owner of the whole host answers, so that one server on a shared host cannot get a token
 * that is good for the others.
 */
function speaksFor(resource: string, server: URL, from: URL): boolean {
  if (!URL.canParse(resource)) return false;
  const named = new URL(resource), above = withoutSlash(named.pathname);
  if (named.href === server.href) return !named.hash;
  return !named.hash && !named.search && !named.username && !named.password && named.origin === server.origin
    && (server.pathname === above || server.pathname.startsWith(above + "/"))
    && from.origin === server.origin && (from.pathname === RESOURCE || from.pathname.startsWith(RESOURCE + "/"));
}

/** What the server says about where to sign in (RFC 9728), and what is said there about itself (RFC 8414 or OpenID Connect). */
export async function discover(server: URL, challenge: McpChallenge | undefined, local: boolean, signal: AbortSignal): Promise<OAuthService> {
  const path = withoutSlash(server.pathname);
  // The one that the server names counts alone. Otherwise there are two places for it.
  const places = challenge?.metadata !== undefined ? [challenge.metadata] : [...new Set([server.origin + RESOURCE + path + server.search, server.origin + RESOURCE])];
  let about: JsonObject | undefined, from = server;
  for (const place of places) {
    about = await metadataAt(place, local, signal);
    if (about) { from = new URL(place); break; }
  }
  const [issuer] = Array.isArray(about?.authorization_servers) ? about.authorization_servers as unknown[] : [];
  if (!about || typeof issuer !== "string") throw told(McpError, "The server does not say where to sign in, so Solum cannot do it. If it takes an access token, remove it and add it again with the token.");
  if (typeof about.resource !== "string" || !speaksFor(about.resource, server, from)) throw told(McpError, "What the server says about signing in is for another address, so Solum does not use it.");

  const base = namedAddress(issuer, local), tenant = withoutSlash(base.pathname);
  if (base.search) throw told(McpError, "The server named an address that Solum cannot use.");
  const oauth = "/.well-known/oauth-authorization-server", openid = "/.well-known/openid-configuration";
  let meta: JsonObject | undefined, others = false;
  for (const place of tenant ? [oauth + tenant, openid + tenant, tenant + openid] : [oauth, openid]) {
    const found = await metadataAt(base.origin + place, local, signal);
    // Exactly the same letters. What says that it is somebody else is not used.
    if (found?.issuer === issuer) { meta = found; break; }
    others ||= found !== undefined;
  }
  if (!meta) throw others ? told(McpError, "{host} says that it is another service, so Solum does not sign in there.", { host: base.host }) : told(McpError, "{host} does not say how to sign in there.", { host: base.host });
  const lists = (name: string, value: string) => meta[name] === undefined || (Array.isArray(meta[name]) && (meta[name] as unknown[]).includes(value));
  if (meta.code_challenge_methods_supported === undefined || !lists("code_challenge_methods_supported", "S256") || !lists("response_types_supported", "code") || !lists("grant_types_supported", "authorization_code")) {
    throw told(McpError, "{host} does not offer the safe way to sign in that Solum needs (a code with PKCE).", { host: base.host });
  }
  const address = (name: string) => namedAddress(meta[name], local).href, supported = scopesOf(meta.scopes_supported);
  return {
    local, resource: about.resource, issuer, authorize: address("authorization_endpoint"), token: address("token_endpoint"),
    ...(meta.registration_endpoint !== undefined && { register: address("registration_endpoint") }), ...(meta.revocation_endpoint !== undefined && { revoke: address("revocation_endpoint") }),
    names: meta.authorization_response_iss_parameter_supported === true, scopes: scopesOf(challenge?.scope ?? about.scopes_supported), offline: supported.includes("offline_access"),
    // What is meant when it says nothing (RFC 8414).
    methods: Array.isArray(meta.token_endpoint_auth_methods_supported) ? (meta.token_endpoint_auth_methods_supported as unknown[]).map(String) : ["client_secret_basic", "none"],
  };
}

const hostOf = (address: string) => new URL(address).host;

/** The one that the user has got from the service. */
export function enteredClient({ methods, issuer }: OAuthService, id: string, secret?: string): OAuthClient {
  if (!secret) return { id, method: "none", entered: true };
  const method = (["client_secret_basic", "client_secret_post"] as const).find((name) => methods.includes(name));
  if (!method) throw told(McpError, "{host} takes no client secret in a way that Solum knows.", { host: hostOf(issuer) });
  return { id, secret, method, entered: true };
}

/**
 * Registers Solum there (RFC 7591), for this one sign-in, because the port of the address to come back to is another one each time.
 * A client ID that is an address (Client ID Metadata Documents) needs a public website, which Solum does not have.
 */
export async function registerClient(service: OAuthService, redirect: string, scopes: string[], signal: AbortSignal): Promise<OAuthClient> {
  const host = hostOf(service.issuer);
  if (!service.register) throw told(McpError, "{host} lets no app register itself, and Solum is not known there. If you can get a client ID there, enter it here.", { host });
  const method = (["none", "client_secret_basic", "client_secret_post"] as const).find((name) => service.methods.includes(name));
  const { status, text } = await reach(namedAddress(service.register, service.local), { local: service.local, signal, json: {
    client_name: "Solum", application_type: "native", redirect_uris: [redirect], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
    token_endpoint_auth_method: method ?? "none", ...(scopes.length && { scope: scopes.join(" ") }),
  } });
  const answer = objectOf(text), id = answer?.client_id, secret = answer?.client_secret || undefined;
  if ((status !== 201 && status !== 200) || typeof id !== "string" || !/^[\x20-\x7e]{1,2000}$/.test(id)) {
    throw told(McpError, "{host} did not take Solum as a new app ({reason}). If you can get a client ID there, enter it here.", { host, reason: reasonOf(status, answer) });
  }
  // It may have changed what was asked for.
  const now = answer!.token_endpoint_auth_method ?? (secret ? "client_secret_basic" : "none"), uris = answer!.redirect_uris;
  if ((secret !== undefined && !(typeof secret === "string" && TOKEN.test(secret))) || (uris !== undefined && !(Array.isArray(uris) && uris.includes(redirect)))
    || (now !== "none" && now !== "client_secret_basic" && now !== "client_secret_post") || (now !== "none" && !secret)) throw told(McpError, "{host} registered Solum in a way that it cannot use.", { host });
  return { id, ...(now !== "none" && { secret: secret as string }), method: now };
}

/** One attempt to sign in: what goes to the service, and what stays here until the code is back. */
export interface OAuthAttempt { state: string; verifier: string; redirect: string; client: OAuthClient; scopes: string[] }

export const newSecret = () => randomBytes(32).toString("base64url");

/** For the browser of the user. */
export function authorizeAddress(service: OAuthService, { state, verifier, redirect, client, scopes }: OAuthAttempt): string {
  const url = new URL(service.authorize);
  const values = { response_type: "code", client_id: client.id, redirect_uri: redirect, state, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", resource: service.resource, scope: scopes.join(" ") };
  for (const [name, value] of Object.entries(values)) if (value) url.searchParams.set(name, value); else url.searchParams.delete(name);
  return url.href;
}

/** The code in what came back, when it is from the service that was asked. Nothing else in it is used before that is known (RFC 9207). */
export function codeOf({ issuer, names }: OAuthService, back: URLSearchParams): string {
  const only = (name: string) => { const all = back.getAll(name); return all.length === 1 ? all[0]! : undefined; };
  const host = hostOf(issuer);
  if (back.has("iss") ? only("iss") !== issuer : names) throw told(McpError, "The answer to the sign-in did not come from {host}, so Solum did not use it.", { host });
  const error = back.get("error");
  if (error === "access_denied") throw told(McpError, "The sign-in was declined at {host}.", { host });
  const code = only("code");
  if (error !== null || !code) throw told(OAuthRefusal, "{host} refused the sign-in ({reason}).", { host, reason: CODES.includes(error!) ? error! : "?" }, error ?? "");
  return code;
}

/** Only codes that OAuth has, because everything else could repeat what was sent. */
const reasonOf = (status: number, answer?: JsonObject) => CODES.includes(answer?.error as string) ? answer!.error as string : `HTTP ${status}`;

type Known = Pick<OAuthService, "local" | "issuer" | "token" | "revoke" | "resource">;

/** With the client in it, in the way that was agreed. */
function send(address: string, { local }: Known, client: OAuthClient, values: Record<string, string>, signal?: AbortSignal) {
  const form = new URLSearchParams(values), encoded = (text: string) => new URLSearchParams({ x: text }).toString().slice(2);
  if (client.method !== "client_secret_basic") form.set("client_id", client.id);
  if (client.method === "client_secret_post") form.set("client_secret", client.secret!);
  return reach(namedAddress(address, local), { form, local, signal,
    ...(client.method === "client_secret_basic" && { headers: { Authorization: "Basic " + Buffer.from(`${encoded(client.id)}:${encoded(client.secret!)}`).toString("base64") } }) });
}

/** Not to be called off: when the answer is lost, so is what it has replaced. */
async function tokensFor(service: Known, client: OAuthClient, values: Record<string, string>): Promise<OAuthTokens> {
  const { status, text } = await send(service.token, service, client, { ...values, resource: service.resource }), answer = objectOf(text), host = hostOf(service.issuer);
  if (status !== 200) throw told(OAuthRefusal, "{host} refused the sign-in ({reason}).", { host, reason: reasonOf(status, answer) }, status < 500 ? String(answer?.error ?? "") : "");
  const { access_token: access, refresh_token: refresh, token_type: type, expires_in: lasts, scope } = answer ?? {};
  if (typeof access !== "string" || !TOKEN.test(access) || /\s/.test(access) || typeof type !== "string" || type.toLowerCase() !== "bearer" || (refresh !== undefined && refresh !== null && refresh !== "" && !(typeof refresh === "string" && TOKEN.test(refresh)))) {
    throw told(McpError, "{host} sent no token that Solum can use.", { host });
  }
  const seconds = Number(lasts);
  return { access, ...(refresh ? { refresh: refresh as string } : {}), ...(seconds > 0 && Number.isFinite(seconds) && { lasts: seconds }), ...(typeof scope === "string" && { scopes: scopesOf(scope) }) };
}

export const redeemCode = (service: Known, { client, redirect, verifier }: OAuthAttempt, code: string) =>
  tokensFor(service, client, { grant_type: "authorization_code", code, redirect_uri: redirect, code_verifier: verifier });

export const renewTokens = (service: Known, client: OAuthClient, refresh: string) => tokensFor(service, client, { grant_type: "refresh_token", refresh_token: refresh });

/**
 * Asks the service to end the tokens (RFC 7009). True only when it has said so for each of them: ending the refresh token does not
 * have to end the access token, which can then be good until its time is over.
 */
export async function revokeTokens(service: Known, client: OAuthClient, { access, refresh }: Pick<OAuthTokens, "access" | "refresh">): Promise<boolean> {
  if (!service.revoke) return false;
  const all: [string, string][] = [...(refresh ? [["refresh_token", refresh] as [string, string]] : []), ["access_token", access]];
  const late = AbortSignal.timeout(REVOKE_MS);
  const done = await Promise.all(all.map(([kind, token]) => send(service.revoke!, service, client, { token, token_type_hint: kind }, late).then(({ status }) => status === 200, () => false)));
  return done.every(Boolean);
}
