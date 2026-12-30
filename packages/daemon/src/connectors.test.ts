import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { CONNECTOR_CATALOG, openGoogleConnection, type GoogleConnection } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { connectionBrokerOf } from "./connectionGrants.js";
import { useGoogleConnection } from "./connectors.js";

const CLIENT_ID = "1234567890-made-up.apps.googleusercontent.com";
const CLIENT_SECRET = "GOCSPX-made-up-secret";
const READ_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

/** Answers like Google's OAuth authorize, token, revoke and userinfo endpoints, on 127.0.0.1. Made up, like the core tests. */
class FakeGoogle {
  private server?: http.Server;
  origin = "";
  private codes = new Map<string, { challenge: string; redirectUri: string; clientId: string; scopes: string[] }>();
  private accessTokens = new Set<string>();
  private refreshTokens = new Set<string>();
  revoked: string[] = [];
  requests: { method: string; path: string; form: URLSearchParams }[] = [];
  private issued = 0;

  get endpoints() {
    return {
      authorize: `${this.origin}/o/oauth2/v2/auth`,
      token: `${this.origin}/token`,
      revoke: `${this.origin}/revoke`,
      userinfo: `${this.origin}/userinfo`,
      gmail: `${this.origin}/gmail/v1`,
    };
  }

  /** Lets the browser bring this consent back: a code for the PKCE challenge, and the scopes granted. */
  grant(params: URLSearchParams): string {
    const code = `code-${(++this.issued).toString(36)}-cccccccc`;
    this.codes.set(code, {
      challenge: params.get("code_challenge") ?? "", redirectUri: params.get("redirect_uri") ?? "",
      clientId: params.get("client_id") ?? "", scopes: (params.get("scope") ?? "").split(" ").filter(Boolean),
    });
    return code;
  }

  private token(url: URL, form: URLSearchParams): { status: number; body: unknown } {
    const type = form.get("grant_type");
    if (type === "authorization_code") {
      const code = form.get("code") ?? "", entry = this.codes.get(code);
      if (!entry || form.get("client_id") !== entry.clientId || form.get("redirect_uri") !== entry.redirectUri) {
        return { status: 400, body: { error: "invalid_grant" } };
      }
      const verifier = form.get("code_verifier") ?? "";
      if (!verifier || createHash("sha256").update(verifier).digest("base64url") !== entry.challenge) {
        return { status: 400, body: { error: "invalid_grant", error_description: "PKCE check failed" } };
      }
      this.codes.delete(code);
      const n = ++this.issued;
      const access = `ya29.fake-access-${n}-${"a".repeat(16)}`, refresh = `1//fake-refresh-${n}-${"r".repeat(16)}`;
      this.accessTokens.add(access);
      this.refreshTokens.add(refresh);
      return { status: 200, body: { access_token: access, expires_in: 3600, refresh_token: refresh, scope: entry.scopes.join(" "), token_type: "Bearer" } };
    }
    if (type === "refresh_token") {
      const refresh = form.get("refresh_token") ?? "";
      if (!this.refreshTokens.has(refresh)) return { status: 400, body: { error: "invalid_grant" } };
      const n = ++this.issued, access = `ya29.fake-access-${n}-${"a".repeat(16)}`;
      this.accessTokens.add(access);
      return { status: 200, body: { access_token: access, expires_in: 3600, scope: `openid email ${READ_SCOPE}`, token_type: "Bearer" } };
    }
    return { status: 400, body: { error: "unsupported_grant_type" } };
  }

  async listen(): Promise<void> {
    this.server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const url = new URL(req.url ?? "/", this.origin || "http://127.0.0.1");
        const body = Buffer.concat(chunks).toString("utf8");
        const form = (req.headers["content-type"] ?? "").includes("application/x-www-form-urlencoded") ? new URLSearchParams(body) : new URLSearchParams();
        this.requests.push({ method: req.method ?? "GET", path: url.pathname, form });
        const answer = (status: number, json: unknown) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(json));
        if (req.method === "POST" && url.pathname === "/token") {
          const { status, body: json } = this.token(url, form);
          answer(status, json);
          return;
        }
        if (req.method === "POST" && url.pathname === "/revoke") {
          this.revoked.push(form.get("token") ?? "");
          answer(200, {});
          return;
        }
        if (req.method === "GET" && url.pathname === "/userinfo") {
          const token = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
          if (this.accessTokens.has(token)) answer(200, { email: "owner@example.com", sub: "1000" });
          else answer(401, { error: "invalid_token" });
          return;
        }
        answer(404, { error: { code: 404, message: "Not found" } });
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

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;
let fake: FakeGoogle;
let google: GoogleConnection;

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-connectors-"));
  fake = new FakeGoogle();
  await fake.listen();
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  // The Google connection the daemon would build by itself, pointing at the fake server on this computer.
  google = openGoogleConnection(ctx.db, { endpoints: fake.endpoints });
  useGoogleConnection(ctx.db, google);
});

afterEach(async () => {
  await google.close();
  await ctx.inboxServer.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await fake.close();
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : undefined };
}

async function ok(method: string, route: string, body?: unknown) {
  const { status, data } = await call(method, route, body);
  expect(status, JSON.stringify(data)).toBe(200);
  return data;
}

const googleOf = (data: { connectors: { id: string }[] }) => data.connectors.find((connector) => connector.id === "google") as Record<string, any>;
const tokensPath = () => path.join(workspaceDir, "credentials-connectors", "google-tokens");

/** What the browser does: opens the consent address, comes back with a code for its PKCE challenge, and waits for the exchange. */
async function completeSignIn(signIn: { address?: string }): Promise<void> {
  expect(signIn.address).toBeDefined();
  const address = new URL(signIn.address!);
  const redirect = address.searchParams.get("redirect_uri") ?? "", state = address.searchParams.get("state") ?? "";
  const code = fake.grant(address.searchParams);
  const url = new URL(redirect);
  url.searchParams.set("state", state);
  url.searchParams.set("code", code);
  const answer = await fetch(url, { headers: { "Accept-Language": "en" } });
  expect(answer.status).toBe(200);
  expect(await answer.text()).toContain("You are signed in");
  await google.settled();
}

describe("connector accounts API (#521)", () => {
  it("starts with the catalog and an unconfigured Google connector, and disconnecting nothing changes nothing", async () => {
    const { connectors } = await ok("GET", "/api/connectors");
    expect(connectors).toHaveLength(CONNECTOR_CATALOG.length);
    const google = googleOf({ connectors });
    expect(google).toMatchObject({
      id: "google", name: "Google Workspace", status: "available", share: "broker",
      client: { configured: false, hasClientSecret: false },
    });
    expect(google.client.clientId).toBeUndefined();
    expect(google.account).toBeUndefined();
    const gmail = google.services.find((service: { serviceId: string }) => service.serviceId === "gmail");
    expect(gmail).toMatchObject({ serviceId: "gmail", name: "Gmail", state: "discovered", scopes: [], enabled: { read: false, write: false, send: false }, available: ["read"] });
    expect(gmail.capabilityScopes.read[0]).toMatchObject({ scope: READ_SCOPE, sensitivity: "restricted" });
    expect(google.services.find((service: { serviceId: string }) => service.serviceId === "calendar")).toMatchObject({ state: "discovered", available: ["read"] });
    expect(google.services.find((service: { serviceId: string }) => service.serviceId === "drive")).toMatchObject({ state: "discovered", available: ["read"] });
    expect(google.services.find((service: { serviceId: string }) => service.serviceId === "sheets")).toMatchObject({ state: "discovered", available: ["read"] });
    expect(google.services.find((service: { serviceId: string }) => service.serviceId === "slides")).toMatchObject({ state: "discovered", available: ["read"] });
    expect(google.services.find((service: { serviceId: string }) => service.serviceId === "tasks")).toMatchObject({ state: "discovered", available: ["read"] });
    expect(google.services.find((service: { serviceId: string }) => service.serviceId === "docs")).toMatchObject({ state: "discovered", available: ["read"] });
    expect(google.services.find((service: { serviceId: string }) => service.serviceId === "forms")).toMatchObject({ state: "discovered", available: ["read"] });
    expect(google.services.find((service: { serviceId: string }) => service.serviceId === "meet")).toMatchObject({ state: "discovered", available: ["read"] });
    const slack = connectors.find((connector: { id: string }) => connector.id === "slack");
    expect(slack).toMatchObject({ status: "planned", services: [] });
    expect(slack.client).toBeUndefined();

    // Nothing is connected, so disconnecting has nothing to revoke and changes no state.
    const nothing = await ok("POST", "/api/connectors/google/disconnect");
    expect(nothing.revoked).toBe(false);
    expect(googleOf(nothing).account).toBeUndefined();
    expect(googleOf(nothing).services.find((service: { serviceId: string }) => service.serviceId === "gmail")).toMatchObject({ state: "discovered" });
    expect(fake.requests).toEqual([]);
  });

  it("requires an absent client for initial-only setup and never overwrites an existing client",async()=>{
    const first=await ok("PUT","/api/connectors/google/client",{clientId:CLIENT_ID,clientSecret:CLIENT_SECRET,initialOnly:true});
    expect(first.client).toMatchObject({configured:true,clientId:CLIENT_ID,hasClientSecret:true});
    const next=await call("PUT","/api/connectors/google/client",{clientId:"different.apps.googleusercontent.com",initialOnly:true});
    expect(next.status).toBe(409);
    const current=googleOf(await ok("GET","/api/connectors"));
    expect(current.client).toMatchObject({configured:true,clientId:CLIENT_ID,hasClientSecret:true});
    expect(JSON.stringify(next.data)).not.toContain(CLIENT_SECRET);
  });

  it("saves the user's Google OAuth client into Credentials only, answers without the secret, and refuses bad input with 400", async () => {
    const before = ctx.db.listAudit({ limit: 500 }).length;
    const invalid: unknown[] = [
      {}, { clientId: "" }, { clientId: "   " }, { clientId: "has a space" }, { clientId: "x".repeat(2001) }, { clientId: 123 },
      { clientId: CLIENT_ID, clientSecret: "has a space" }, { clientId: CLIENT_ID, clientSecret: "x".repeat(2001) }, { clientId: CLIENT_ID, clientSecret: 42 },
    ];
    for (const body of invalid) expect((await call("PUT", "/api/connectors/google/client", body)).status, JSON.stringify(body)).toBe(400);
    expect(googleOf(await ok("GET", "/api/connectors")).client).toEqual({ configured: false, hasClientSecret: false });
    // Refused bodies are audited nowhere and change nothing.
    expect(ctx.db.listAudit({ limit: 500 }).length).toBe(before);
    expect(existsSync(path.join(workspaceDir, "credentials-connectors", "google-client"))).toBe(false);

    const saved = await ok("PUT", "/api/connectors/google/client", { clientId: ` ${CLIENT_ID} `, clientSecret: CLIENT_SECRET });
    expect(saved.client).toEqual({ configured: true, clientId: CLIENT_ID, hasClientSecret: true });
    expect(JSON.stringify(saved)).not.toContain(CLIENT_SECRET);
    expect(googleOf(saved).client).toEqual(saved.client);
    expect(googleOf(saved).account).toMatchObject({ connectorId: "google", state: "configured" });
    expect(googleOf(saved).services.find((service: { serviceId: string }) => service.serviceId === "gmail")).toMatchObject({ state: "discovered" });

    // The client is in Credentials (the keychain where there is one), never in the database or the audit log.
    expect(JSON.parse(readFileSync(path.join(workspaceDir, "credentials-connectors", "google-client"), "utf8"))).toEqual({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    const dbBytes = [ctx.db.dbPath, `${ctx.db.dbPath}-wal`].filter((file) => existsSync(file)).map((file) => readFileSync(file).toString("latin1")).join("");
    expect(dbBytes.includes(CLIENT_SECRET)).toBe(false);
    const entries = ctx.db.listAudit({ limit: 500 }).filter(({ action }) => action === "settings_change");
    expect(entries.at(-1)).toMatchObject({ target: "save the Google OAuth client for Google Workspace", provenance: "user_direct", actor: "desktop_ui", allowed: true });
    expect(JSON.stringify(ctx.db.listAudit({ limit: 500 }))).not.toContain(CLIENT_SECRET);

    // A client without a secret is taken too, and replaces the one before.
    const other = await ok("PUT", "/api/connectors/google/client", { clientId: "123-other.apps.googleusercontent.com" });
    expect(other.client).toEqual({ configured: true, clientId: "123-other.apps.googleusercontent.com", hasClientSecret: false });
    expect(JSON.parse(readFileSync(path.join(workspaceDir, "credentials-connectors", "google-client"), "utf8"))).toEqual({ clientId: "123-other.apps.googleusercontent.com" });
  });

  it("connects Gmail: refuses a missing client and bad input, returns the consent address, and finishes with the account authenticated and no token in any answer", async () => {
    // No client saved yet: there is nothing to connect with.
    const missing = await call("POST", "/api/connectors/google/connect", { serviceId: "gmail" });
    expect(missing.status).toBe(409);
    expect(missing.data.error).toContain("client ID");
    // A service, capability or body this build cannot connect is 400 and Google is never asked.
    const invalid: unknown[] = [
      {}, { serviceId: "" }, { serviceId: "keep" }, { serviceId: "gmail", capabilities: [] }, { serviceId: "gmail", capabilities: ["read", "write"] },
      { serviceId: "gmail", capabilities: ["delete"] }, { serviceId: "gmail", capabilities: "read" }, { serviceId: "chat" },
    ];
    for (const body of invalid) expect((await call("POST", "/api/connectors/google/connect", body)).status, JSON.stringify(body)).toBe(400);
    expect(fake.requests).toEqual([]);

    await ok("PUT", "/api/connectors/google/client", { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    const started = await ok("POST", "/api/connectors/google/connect", { serviceId: "gmail" });
    const address = new URL(started.signIn.address);
    expect(address.origin + address.pathname).toBe(`${fake.origin}/o/oauth2/v2/auth`);
    expect(address.searchParams.get("scope")).toBe(`openid email ${READ_SCOPE}`);
    expect(address.searchParams.get("scope")).not.toContain("mail.google.com");
    expect(address.searchParams.get("code_challenge_method")).toBe("S256");
    expect(address.searchParams.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(started.signIn).toMatchObject({ scopes: ["openid", "email", READ_SCOPE] });
    expect(started.signIn.host).toBe(new URL(fake.origin).host);
    // Nothing is authenticated until Google answers.
    expect(googleOf(started).services.find((service: { serviceId: string }) => service.serviceId === "gmail")).toMatchObject({ state: "configured", enabled: { read: false } });
    expect(googleOf(started).account).toMatchObject({ state: "configured" });

    await completeSignIn(started.signIn);
    const connected = await ok("GET", "/api/connectors");
    const google = googleOf(connected);
    expect(google.account).toMatchObject({ state: "authenticated", account: "owner@example.com" });
    const gmail = google.services.find((service: { serviceId: string }) => service.serviceId === "gmail");
    expect(gmail).toMatchObject({ state: "authenticated", scopes: [READ_SCOPE], enabled: { read: true, write: false, send: false } });

    // The tokens are in Credentials (the keychain folder) only; no answer and no database row holds them.
    const tokens = JSON.parse(readFileSync(tokensPath(), "utf8")) as { access: string; refresh: string };
    expect(tokens.access).toMatch(/^ya29\./);
    expect(tokens.refresh).toMatch(/^1\/\/fake-refresh-/);
    const answers = JSON.stringify([started, connected]);
    expect(answers).not.toContain(tokens.access);
    expect(answers).not.toContain(tokens.refresh);
    expect(answers).not.toContain(CLIENT_SECRET);
    const stored = JSON.stringify(ctx.db.sqlite.prepare("SELECT * FROM connector_accounts").all())
      + JSON.stringify(ctx.db.sqlite.prepare("SELECT * FROM connector_services").all())
      + JSON.stringify(ctx.db.sqlite.prepare("SELECT * FROM security_audit").all());
    expect(stored).not.toContain(tokens.access);
    expect(stored).not.toContain(tokens.refresh);

    // The connection broker reads the same connection: the service is available to cloud agents, with the account masked.
    const probe = connectionBrokerOf(ctx.db).connectionsList("probe-agent");
    expect(probe.available).toEqual([expect.objectContaining({
      connectorId: "google", connectorName: "Google Workspace", serviceId: "gmail", serviceName: "Gmail", account: "o***@example.com", capabilities: ["read"], state: "authenticated",
    })]);
    expect(JSON.stringify(probe)).not.toContain(tokens.access);
    expect(JSON.stringify(probe)).not.toContain("owner@example.com");

    const audit = ctx.db.listAudit({ limit: 500 }).filter(({ action }) => action === "settings_change");
    expect(audit.map(({ target }) => target)).toContain("connect Gmail to Google Workspace for read");
    expect(audit.every(({ provenance, actor }) => provenance === "user_direct" && actor === "desktop_ui")).toBe(true);

    // A new connect for what was already granted opens nothing at Google again.
    const again = await ok("POST", "/api/connectors/google/connect", { serviceId: "gmail", capabilities: ["read"] });
    expect(again.signIn).toEqual({ scopes: [] });
    expect(again.signIn.address).toBeUndefined();
  });

  it("turns one capability of a service on and off, and refuses unbuilt, unknown or not-connected capabilities", async () => {
    // Gmail is not connected yet: turning read on is refused, turning it off changes nothing.
    const notConnected = await call("POST", "/api/connectors/google/services/gmail/capabilities", { capability: "read", enabled: true });
    expect(notConnected.status).toBe(409);
    expect(notConnected.data.error).toContain("Connect Gmail first");
    const offBefore = await ok("POST", "/api/connectors/google/services/gmail/capabilities", { capability: "read", enabled: false });
    expect(offBefore.service).toMatchObject({ serviceId: "gmail", state: "discovered", enabled: { read: false, write: false, send: false } });

    // An unknown service is 404; a bad capability or switch is 400; nothing this build cannot use can be turned on.
    expect((await call("POST", "/api/connectors/google/services/keep/capabilities", { capability: "read", enabled: true })).status).toBe(404);
    for (const body of [{}, { capability: "delete", enabled: true }, { capability: "read" }, { capability: "read", enabled: "yes" }, { capability: "write", enabled: true }]) {
      expect((await call("POST", "/api/connectors/google/services/gmail/capabilities", body)).status, JSON.stringify(body)).toBe(400);
    }
    // Calendar, Drive, Docs, Sheets, Slides and Tasks read are built now, so turning them on before they are connected is 409; Chat read is not built and is 400.
    const calendarNotConnected = await call("POST", "/api/connectors/google/services/calendar/capabilities", { capability: "read", enabled: true });
    expect(calendarNotConnected.status).toBe(409);
    expect(calendarNotConnected.data.error).toContain("Connect Google Calendar first");
    const driveNotConnected = await call("POST", "/api/connectors/google/services/drive/capabilities", { capability: "read", enabled: true });
    expect(driveNotConnected.status).toBe(409);
    expect(driveNotConnected.data.error).toContain("Connect Google Drive first");
    const docsNotConnected = await call("POST", "/api/connectors/google/services/docs/capabilities", { capability: "read", enabled: true });
    expect(docsNotConnected.status).toBe(409);
    expect(docsNotConnected.data.error).toContain("Connect Google Docs first");
    const sheetsNotConnected = await call("POST", "/api/connectors/google/services/sheets/capabilities", { capability: "read", enabled: true });
    expect(sheetsNotConnected.status).toBe(409);
    expect(sheetsNotConnected.data.error).toContain("Connect Google Sheets first");
    const slidesNotConnected = await call("POST", "/api/connectors/google/services/slides/capabilities", { capability: "read", enabled: true });
    expect(slidesNotConnected.status).toBe(409);
    expect(slidesNotConnected.data.error).toContain("Connect Google Slides first");
    const tasksNotConnected = await call("POST", "/api/connectors/google/services/tasks/capabilities", { capability: "read", enabled: true });
    expect(tasksNotConnected.status).toBe(409);
    expect(tasksNotConnected.data.error).toContain("Connect Google Tasks first");
    const formsNotConnected = await call("POST", "/api/connectors/google/services/forms/capabilities", { capability: "read", enabled: true });
    expect(formsNotConnected.status).toBe(409);
    expect(formsNotConnected.data.error).toContain("Connect Google Forms first");
    const meetNotConnected = await call("POST", "/api/connectors/google/services/meet/capabilities", { capability: "read", enabled: true });
    expect(meetNotConnected.status).toBe(409);
    expect(meetNotConnected.data.error).toContain("Connect Google Meet first");
    expect((await call("POST", "/api/connectors/google/services/chat/capabilities", { capability: "read", enabled: true })).status).toBe(400);

    await ok("PUT", "/api/connectors/google/client", { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    const started = await ok("POST", "/api/connectors/google/connect", { serviceId: "gmail" });
    await completeSignIn(started.signIn);

    const off = await ok("POST", "/api/connectors/google/services/gmail/capabilities", { capability: "read", enabled: false });
    expect(off.service).toMatchObject({ serviceId: "gmail", state: "authenticated", scopes: [READ_SCOPE], enabled: { read: false, write: false, send: false } });
    // With read switched off the service is no longer something an agent may ask for.
    expect(connectionBrokerOf(ctx.db).connectionsList("probe-agent").available).toEqual([]);
    const on = await ok("POST", "/api/connectors/google/services/gmail/capabilities", { capability: "read", enabled: true });
    expect(on.service).toMatchObject({ enabled: { read: true, write: false, send: false } });
    expect(connectionBrokerOf(ctx.db).connectionsList("probe-agent").available).toHaveLength(1);
    expect(googleOf(on).services.find((service: { serviceId: string }) => service.serviceId === "gmail")).toMatchObject({ enabled: { read: true } });

    const targets = ctx.db.listAudit({ limit: 500 }).filter(({ action }) => action === "settings_change").map(({ target }) => target);
    expect(targets).toEqual(expect.arrayContaining([
      "turn off the Gmail read capability of Google Workspace",
      "turn on the Gmail read capability of Google Workspace",
    ]));
    expect(targets.every((target) => !target.includes(CLIENT_SECRET))).toBe(true);
  });

  it("disconnects: the tokens are deleted here and revoked at Google, and saving a different client ends the old connection first", async () => {
    await ok("PUT", "/api/connectors/google/client", { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    const started = await ok("POST", "/api/connectors/google/connect", { serviceId: "gmail" });
    await completeSignIn(started.signIn);
    const tokens = JSON.parse(readFileSync(tokensPath(), "utf8")) as { access: string; refresh: string };

    const disconnected = await ok("POST", "/api/connectors/google/disconnect");
    expect(disconnected.revoked).toBe(true);
    const google = googleOf(disconnected);
    expect(google.account).toMatchObject({ state: "revoked" });
    expect(google.services.find((service: { serviceId: string }) => service.serviceId === "gmail")).toMatchObject({ state: "revoked", scopes: [], enabled: { read: false, write: false, send: false } });
    expect(fake.revoked).toEqual(expect.arrayContaining([tokens.refresh, tokens.access]));
    expect(existsSync(tokensPath())).toBe(false);
    expect(JSON.stringify(disconnected)).not.toContain(tokens.access);
    expect(JSON.stringify(disconnected)).not.toContain(tokens.refresh);
    expect(ctx.db.listAudit({ limit: 500 }).some(({ target, provenance }) => target === "disconnect Google Workspace" && provenance === "user_direct")).toBe(true);
    // With the connection gone, the service is not something an agent may ask for.
    expect(connectionBrokerOf(ctx.db).connectionsList("probe-agent").available).toEqual([]);

    // Connect again, then save a different client: the old connection is revoked at Google and deleted here first.
    const second = await ok("POST", "/api/connectors/google/connect", { serviceId: "gmail" });
    await completeSignIn(second.signIn);
    const secondTokens = JSON.parse(readFileSync(tokensPath(), "utf8")) as { access: string; refresh: string };
    const other = await ok("PUT", "/api/connectors/google/client", { clientId: "123-other.apps.googleusercontent.com" });
    expect(other.client).toEqual({ configured: true, clientId: "123-other.apps.googleusercontent.com", hasClientSecret: false });
    expect(fake.revoked).toEqual(expect.arrayContaining([secondTokens.refresh, secondTokens.access]));
    expect(existsSync(tokensPath())).toBe(false);
    expect(googleOf(other).account).toMatchObject({ state: "configured" });
    expect(googleOf(other).services.find((service: { serviceId: string }) => service.serviceId === "gmail")).toMatchObject({ state: "revoked" });
  });
});
