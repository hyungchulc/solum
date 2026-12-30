import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

/** Made up. No real Google account, client or token has these. */
export const CLIENT_ID = "1234567890-made-up.apps.googleusercontent.com";
export const CLIENT_SECRET = "GOCSPX-made-up-secret";
export const REFRESH_PREFIX = "1//fake-refresh-";

export type FakeAnswer = { status?: number; headers?: Record<string, string>; body?: unknown; text?: string };
export interface FakeRequest { method: string; url: URL; headers: http.IncomingHttpHeaders; form: URLSearchParams; body: string; auth?: string }
type Handler = (request: FakeRequest) => FakeAnswer | undefined | Promise<FakeAnswer | undefined>;

/** Answers like Google's OAuth, token, revoke, userinfo, Gmail, People, Calendar, Drive, Docs, Sheets, Slides, Tasks, Forms and Meet endpoints, on 127.0.0.1. */
export class FakeGoogle {
  private server?: http.Server;
  origin = "";
  requests: FakeRequest[] = [];
  /** Codes the browser may bring back, by the code: the PKCE challenge and the request of the consent screen. */
  codes = new Map<string, { challenge: string; redirectUri: string; clientId: string; scopes: string[]; subject?: string; email?: string }>();
  accessTokens = new Map<string, { scopes: string[]; subject?: string; email?: string }>();
  refreshTokens = new Map<string, { clientId: string; scopes: string[]; subject?: string; email?: string }>();
  revoked: string[] = [];
  /** The next refresh answers with this OAuth error and `refreshStatus`. */
  refreshFailure?: string;
  refreshStatus = 400;
  /** A refresh answer also carries a new refresh token, as Google sometimes does. */
  rotateRefresh = false;
  revokeStatus = 200;
  /** Simulate Google project-wide token revocation for the single subject in this fixture. */
  revokeSharedGrant = false;
  /** When set, bind issued tokens to the chosen account, rather than changing the identity of every fake token. */
  bindIdentityPerToken = false;
  beforeUserinfo?: () => Promise<void>;
  email = "owner@example.com";
  subject = "1000";
  userinfoStatus = 200;
  expiresIn = 3600;
  private issued = 0;
  private handlers: { match: string | RegExp; answer: Handler }[] = [];

  get endpoints() {
    return {
      authorize: `${this.origin}/o/oauth2/v2/auth`,
      token: `${this.origin}/token`,
      revoke: `${this.origin}/revoke`,
      userinfo: `${this.origin}/userinfo`,
      gmail: `${this.origin}/gmail/v1`,
      people: `${this.origin}/people/v1`,
      calendar: `${this.origin}/calendar/v3`,
      drive: `${this.origin}/drive/v3`,
      docs: `${this.origin}/docs/v1`,
      sheets: `${this.origin}/sheets/v4`,
      slides: `${this.origin}/slides/v1`,
      tasks: `${this.origin}/tasks/v1`,
      forms: `${this.origin}/forms/v1`,
      meet: `${this.origin}/meet/v2`,
    };
  }

  /** A handler for Gmail paths (a path, or a pattern of the pathname). */
  on(match: string | RegExp, answer: Handler): void {
    this.handlers.push({ match, answer });
  }

  /** Lets the browser bring this consent back: a code for the PKCE challenge, and the scopes granted. */
  grant(params: URLSearchParams, scopes?: string[]): string {
    const code = `code-${(++this.issued).toString(36)}-${"c".repeat(8)}`;
    this.codes.set(code, {
      challenge: params.get("code_challenge") ?? "", redirectUri: params.get("redirect_uri") ?? "", clientId: params.get("client_id") ?? "",
      scopes: scopes ?? (params.get("scope") ?? "").split(" ").filter(Boolean),
      ...(this.bindIdentityPerToken && {subject:this.subject,email:this.email}),
    });
    return code;
  }

  private async handle(request: FakeRequest): Promise<FakeAnswer> {
    const { url, form, method } = request;
    if (method === "POST" && url.pathname === "/token") return this.token(request);
    if (method === "POST" && url.pathname === "/revoke") {
      const token = form.get("token") ?? "";
      if (this.revokeStatus === 200) {
        this.revoked.push(token);
        if (this.revokeSharedGrant) {
          if (!this.bindIdentityPerToken) { this.accessTokens.clear(); this.refreshTokens.clear(); }
          else {
            const subject = this.accessTokens.get(token)?.subject ?? this.refreshTokens.get(token)?.subject;
            if (subject) {
              for (const [key,value] of this.accessTokens) if(value.subject===subject)this.accessTokens.delete(key);
              for (const [key,value] of this.refreshTokens) if(value.subject===subject)this.refreshTokens.delete(key);
            }
          }
        }
      }
      return { status: this.revokeStatus, body: this.revokeStatus === 200 ? {} : { error: "invalid_token" } };
    }
    if (method === "GET" && url.pathname === "/userinfo") {
      await this.beforeUserinfo?.();
      const token = request.auth?.replace(/^Bearer\s+/i, "") ?? "";
      const identity=this.accessTokens.get(token);
      return identity && this.userinfoStatus === 200 ? { status: 200, body: { email: identity.email ?? this.email, sub: identity.subject ?? this.subject } } : { status: 401, body: { error: "invalid_token" } };
    }
    for (const handler of this.handlers) {
      const matches = typeof handler.match === "string" ? url.pathname === handler.match : handler.match.test(url.pathname);
      if (!matches) continue;
      const answer = await handler.answer(request);
      if (answer) return answer;
    }
    return { status: 404, body: { error: { code: 404, message: "Not found" } } };
  }

  private token({ form }: FakeRequest): FakeAnswer {
    const type = form.get("grant_type");
    if (type === "authorization_code") {
      const code = form.get("code") ?? "", entry = this.codes.get(code);
      if (!entry || form.get("client_id") !== entry.clientId || form.get("redirect_uri") !== entry.redirectUri) return { status: 400, body: { error: "invalid_grant" } };
      const verifier = form.get("code_verifier") ?? "";
      if (!verifier || createHash("sha256").update(verifier).digest("base64url") !== entry.challenge) return { status: 400, body: { error: "invalid_grant", error_description: "PKCE check failed" } };
      // A code is good once.
      this.codes.delete(code);
      const n = ++this.issued;
      const access = `ya29.fake-access-${n}-${"a".repeat(16)}`, refresh = `${REFRESH_PREFIX}${n}-${"r".repeat(16)}`;
      this.accessTokens.set(access, { scopes: entry.scopes, ...(entry.subject && {subject:entry.subject,email:entry.email}) });
      this.refreshTokens.set(refresh, { clientId: entry.clientId, scopes: entry.scopes, ...(entry.subject && {subject:entry.subject,email:entry.email}) });
      return { status: 200, body: { access_token: access, expires_in: this.expiresIn, refresh_token: refresh, scope: entry.scopes.join(" "), token_type: "Bearer" } };
    }
    if (type === "refresh_token") {
      const refresh = form.get("refresh_token") ?? "", entry = this.refreshTokens.get(refresh);
      if (this.refreshFailure) return { status: this.refreshStatus, body: { error: this.refreshFailure } };
      if (!entry) return { status: 400, body: { error: "invalid_grant" } };
      const n = ++this.issued, access = `ya29.fake-access-${n}-${"a".repeat(16)}`;
      this.accessTokens.set(access, { scopes: entry.scopes, ...(entry.subject && {subject:entry.subject,email:entry.email}) });
      let nextRefresh: string | undefined;
      if (this.rotateRefresh) {
        nextRefresh = `${REFRESH_PREFIX}${n}-${"r".repeat(16)}`;
        this.refreshTokens.delete(refresh);
        this.refreshTokens.set(nextRefresh, entry);
      }
      return { status: 200, body: { access_token: access, expires_in: this.expiresIn, ...(nextRefresh && { refresh_token: nextRefresh }), scope: entry.scopes.join(" "), token_type: "Bearer" } };
    }
    return { status: 400, body: { error: "unsupported_grant_type" } };
  }

  async listen(): Promise<void> {
    this.server = http.createServer({ requestTimeout: 10_000, headersTimeout: 10_000 }, (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        void (async () => {
          const url = new URL(req.url ?? "/", this.origin || "http://127.0.0.1");
          const body = Buffer.concat(chunks).toString("utf8");
          const form = (req.headers["content-type"] ?? "").includes("application/x-www-form-urlencoded") ? new URLSearchParams(body) : new URLSearchParams();
          const request: FakeRequest = { method: req.method ?? "GET", url, headers: req.headers, form, body, ...(req.headers.authorization && { auth: req.headers.authorization }) };
          this.requests.push(request);
          try {
            const answer = await this.handle(request);
            // A reader that stops at its byte limit closes the connection while the fake is still writing.
            res.on("error", () => undefined);
            for (const [name, value] of Object.entries(answer.headers ?? {})) res.setHeader(name, value);
            if (answer.status && answer.status !== 200) res.writeHead(answer.status, { "Content-Type": "application/json" });
            else res.writeHead(200, { "Content-Type": answer.text !== undefined ? "text/plain; charset=utf-8" : "application/json" });
            res.end(answer.text ?? JSON.stringify(answer.body ?? {}));
          } catch {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "server_error" }));
          }
        })();
      });
    });
    await new Promise<void>((resolve, reject) => { this.server!.once("error", reject); this.server!.listen(0, "127.0.0.1", resolve); });
    this.origin = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    this.server.unref();
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** What the browser sends back to the loopback address of Solum. */
export async function visitCallback(redirect: string, query: Record<string, string>): Promise<{ status: number; text: string }> {
  const url = new URL(redirect);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  const response = await fetch(url, { headers: { "Accept-Language": "en" } });
  return { status: response.status, text: await response.text() };
}
