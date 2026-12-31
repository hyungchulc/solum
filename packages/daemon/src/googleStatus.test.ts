import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { CONNECTOR_CATALOG, DRIVE_READONLY_SCOPE, openGoogleConnection, type GoogleConnection } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { useGoogleConnection } from "./connectors.js";

const ROUTE = "/api/connectors/google/status";
const CLIENT_ID = "1234567890-made-up.apps.googleusercontent.com";
const CLIENT_SECRET = "GOCSPX-made-up-secret";
const ACCOUNT = "owner@example.com";
const ACCOUNT_LABEL = "o***@example.com";
const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const PICKER_APP_ID = "123456789012";
const PICKER_API_KEY = "AIzaSyFake-Picker-Key_1234567890-abcde";

/** The ten Google services this build can read (every catalog service except Chat, which has no built capability). */
const BUILT = ["gmail", "calendar", "drive", "docs", "sheets", "slides", "tasks", "contacts", "meet", "forms"];
/** How many read scopes each built service asks for: Calendar and Forms ask for two, the rest for one. */
const READ_SCOPES: Record<string, number> = {
  gmail: 1, calendar: 2, drive: 1, docs: 1, sheets: 1, slides: 1, tasks: 1, contacts: 1, meet: 1, forms: 2,
};

/** Answers like Google's OAuth authorize, token, revoke and userinfo endpoints, on 127.0.0.1. Made up, like the core tests. */
class FakeGoogle {
  private server?: http.Server;
  origin = "";
  private codes = new Map<string, { challenge: string; redirectUri: string; clientId: string; scopes: string[] }>();
  private accessTokens = new Set<string>();
  private refreshTokens = new Set<string>();
  requests: { method: string; path: string }[] = [];
  private issued = 0;

  get endpoints() {
    return {
      authorize: `${this.origin}/o/oauth2/v2/auth`,
      token: `${this.origin}/token`,
      revoke: `${this.origin}/revoke`,
      userinfo: `${this.origin}/userinfo`,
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

  private token(form: URLSearchParams): { status: number; body: unknown } {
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
      return { status: 200, body: { access_token: access, expires_in: 3600, token_type: "Bearer" } };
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
        this.requests.push({ method: req.method ?? "GET", path: url.pathname });
        const answer = (status: number, json: unknown) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(json));
        if (req.method === "POST" && url.pathname === "/token") {
          const { status, body: json } = this.token(form);
          answer(status, json);
          return;
        }
        if (req.method === "POST" && url.pathname === "/revoke") {
          answer(200, {});
          return;
        }
        if (req.method === "GET" && url.pathname === "/userinfo") {
          const token = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
          if (this.accessTokens.has(token)) answer(200, { email: ACCOUNT, sub: "1000" });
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
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-google-status-"));
  fake = new FakeGoogle();
  await fake.listen();
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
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

interface CallOptions {
  /** Sends the `X-Solum-Request: 1` header of the user's app. */
  asked?: boolean;
}

async function call(method: string, route: string, body?: unknown, options: CallOptions = {}) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
    method,
    headers: { "Content-Type": "application/json", ...(options.asked ? { "X-Solum-Request": "1" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : undefined, text };
}

async function ok(method: string, route: string, body?: unknown, options: CallOptions = {}) {
  const { status, data, text } = await call(method, route, body, options);
  expect(status, text).toBe(200);
  return data;
}

/** `fetch` does not let a program set Host or Sec-Fetch-Site, so the local-boundary cases go through http.request. */
function raw(method: string, route: string, headers: http.OutgoingHttpHeaders): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: ctx.port, path: route, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end();
  });
}

const auditCount = () => ctx.db.listAudit({ limit: 500 }).length;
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
  await answer.text();
  await google.settled();
}

async function connectService(serviceId: string): Promise<void> {
  const started = await ok("POST", "/api/connectors/google/connect", { serviceId });
  await completeSignIn(started.signIn);
}

type Row = { id: string; available: string[]; state: string; scopesCount: number; grantedRead: boolean; hasAdvancedDriveReadonly?: boolean };
const rowsOf = (status: { services: Row[] }) => Object.fromEntries(status.services.map((row) => [row.id, row]));

describe("Google Workspace status summary API (#521, slice 5a)", () => {
  it("starts unconnected: no account label, every catalog service discovered, picker unset and no picks, read with no header and nothing written or audited", async () => {
    const settingsBefore = JSON.stringify(await ok("GET", "/api/settings"));
    const auditsBefore = auditCount();

    // No X-Solum-Request header is needed for a read.
    const status = await ok("GET", ROUTE);

    // The exact shape: only these keys, never a token or a full address.
    expect(Object.keys(status).sort()).toEqual(["accountLabel", "connected", "picker", "services"]);
    expect(status.connected).toBe(false);
    expect(status.accountLabel).toBeNull();
    expect(Object.keys(status.picker).sort()).toEqual(["appId", "configured", "pickedCount"]);
    expect(status.picker).toEqual({ configured: false, appId: null, pickedCount: 0 });

    // Every service of the Google connector in catalog order: the ten built read paths plus Chat, listed but not built.
    const google = CONNECTOR_CATALOG.find((connector) => connector.id === "google")!;
    expect(status.services.map((row: Row) => row.id)).toEqual(google.services.map((service) => service.id));
    expect(status.services).toHaveLength(google.services.length);
    const built = status.services.filter((row: Row) => row.available.length > 0);
    expect(built.map((row: Row) => row.id)).toEqual(BUILT);
    for (const row of built) expect(row.available).toEqual(["read"]);
    for (const row of status.services as Row[]) {
      expect(Object.keys(row).sort(), row.id).toEqual(["available", "grantedRead", "id", "scopesCount", "state", ...(row.id === "drive" ? ["hasAdvancedDriveReadonly"] : [])].sort());
      expect(row.state, row.id).toBe("discovered");
      expect(row.scopesCount, row.id).toBe(0);
      expect(row.grantedRead, row.id).toBe(false);
    }
    expect(rowsOf(status).chat).toEqual({ id: "chat", available: [], state: "discovered", scopesCount: 0, grantedRead: false });
    expect("hasAdvancedDriveReadonly" in rowsOf(status).gmail).toBe(false);
    expect(rowsOf(status).drive.hasAdvancedDriveReadonly).toBe(false);

    // Reading wrote nothing, audited nothing, changed no setting and never called Google.
    expect(auditCount()).toBe(auditsBefore);
    expect(JSON.stringify(await ok("GET", "/api/settings"))).toBe(settingsBefore);
    expect(fake.requests).toEqual([]);
  });

  it("connects all ten built services: each is reported authenticated with its scopes counted and read granted, the account is masked, and no token, secret or full address is in the serialized answer", async () => {
    await ok("PUT", "/api/connectors/google/client", { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    for (const serviceId of BUILT) await connectService(serviceId);
    const tokens = JSON.parse(readFileSync(tokensPath(), "utf8")) as { access: string; refresh: string };
    expect(tokens.access).toMatch(/^ya29\./);
    expect(tokens.refresh).toMatch(/^1\/\/fake-refresh-/);
    expect(fake.requests.some((request) => request.path === "/userinfo")).toBe(true);

    const auditsBefore = auditCount(), requestsBefore = fake.requests.length;
    const status = await ok("GET", ROUTE);
    // The status call is a plain read: no audit row, no request to Google.
    expect(auditCount()).toBe(auditsBefore);
    expect(fake.requests.length).toBe(requestsBefore);

    expect(status.connected).toBe(true);
    expect(status.accountLabel).toBe(ACCOUNT_LABEL);
    const text = JSON.stringify(status);
    for (const secret of [tokens.access, tokens.refresh, CLIENT_SECRET, CLIENT_ID, ACCOUNT]) expect(text).not.toContain(secret);
    expect(text).toContain(ACCOUNT_LABEL);

    const rows = rowsOf(status);
    for (const serviceId of BUILT) {
      expect(rows[serviceId], serviceId).toMatchObject({ id: serviceId, state: "authenticated", grantedRead: true, scopesCount: READ_SCOPES[serviceId] });
      expect(rows[serviceId].available).toEqual(["read"]);
    }
    expect(rows.drive.hasAdvancedDriveReadonly).toBe(false);
    // Chat is still not built and nothing was granted for it.
    expect(rows.chat).toEqual({ id: "chat", available: [], state: "discovered", scopesCount: 0, grantedRead: false });
    expect(status.services).toHaveLength(11);
    expect(status.picker).toEqual({ configured: false, appId: null, pickedCount: 0 });
  });

  it("reports partial states: connected, error and needs_reauth per service, and grantedRead follows the grant and the active state", async () => {
    await ok("PUT", "/api/connectors/google/client", { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    for (const serviceId of BUILT) await connectService(serviceId);

    // A read that succeeded: Google keeps the sign-in, the service is connected.
    google.store.markConnected("google", "gmail");
    // A provider error on one service: still signed in, grant intact, read still usable.
    google.store.markError("google", "Google did not answer for Sheets.", "sheets");
    // Google ended the sign-in for one service: the stored scopes stay, but read is not usable until the user signs in again.
    google.store.markNeedsReauth("google", "Docs reading was not granted or was revoked at Google.", "docs");
    // The user switches the Calendar read capability off: the grant stays, so grantedRead (about Google's grant) is unchanged.
    await ok("POST", "/api/connectors/google/services/calendar/capabilities", { capability: "read", enabled: false });

    const auditsBefore = auditCount();
    const status = await ok("GET", ROUTE);
    expect(auditCount()).toBe(auditsBefore);
    expect(status.connected).toBe(true);
    expect(status.accountLabel).toBe(ACCOUNT_LABEL);

    const rows = rowsOf(status);
    expect(rows.gmail).toMatchObject({ state: "connected", scopesCount: 1, grantedRead: true });
    expect(rows.sheets).toMatchObject({ state: "error", scopesCount: 1, grantedRead: true });
    expect(rows.docs).toMatchObject({ state: "needs_reauth", scopesCount: 1, grantedRead: false });
    expect(rows.calendar).toMatchObject({ state: "authenticated", scopesCount: 2, grantedRead: true });
    // The other seven are untouched and still authenticated.
    for (const serviceId of ["drive", "slides", "tasks", "contacts", "meet", "forms"]) {
      expect(rows[serviceId], serviceId).toMatchObject({ state: "authenticated", grantedRead: true });
    }
    // Reading the summary did not repair or touch any of those states.
    expect(rowsOf(await ok("GET", ROUTE))).toEqual(rows);
    expect(JSON.stringify(status)).not.toContain(ACCOUNT);
  });

  it("reports the Picker configuration and only the count of picked files, and the advanced drive.readonly grant for Drive", async () => {
    await ok("PUT", "/api/connectors/google/client", { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    await connectService("drive");
    expect(rowsOf(await ok("GET", ROUTE)).drive).toMatchObject({ state: "authenticated", scopesCount: 1, grantedRead: true, hasAdvancedDriveReadonly: false });

    // Picker configured with the user's Cloud project number and API key; the answer never carries the key.
    const saved = await ok("PUT", "/api/connectors/google/drive/picker-config", { appId: PICKER_APP_ID, apiKey: PICKER_API_KEY }, { asked: true });
    expect(saved).toEqual({ configured: true, appId: PICKER_APP_ID });

    // Three files picked in the Picker. Only their count is in the status: no file id, name or MIME type.
    const picks = [
      { fileId: "file-SECRET-id-1", name: "Salary-2026.pdf", mimeType: "application/pdf" },
      { fileId: "file-SECRET-id-2", name: "Medical-Records.txt", mimeType: "text/plain" },
      { fileId: "file-SECRET-id-3", name: "Contract-DRAFT.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
    ];
    for (const pick of picks) await ok("POST", "/api/connectors/google/drive/picked", pick, { asked: true });

    const auditsBefore = auditCount(), requestsBefore = fake.requests.length;
    const status = await ok("GET", ROUTE);
    expect(auditCount()).toBe(auditsBefore);
    expect(fake.requests.length).toBe(requestsBefore);
    expect(status.picker).toEqual({ configured: true, appId: PICKER_APP_ID, pickedCount: 3 });
    const text = JSON.stringify(status);
    expect(text).not.toContain(PICKER_API_KEY);
    for (const pick of picks) {
      expect(text).not.toContain(pick.fileId);
      expect(text).not.toContain(pick.name);
    }
    expect(text).not.toContain("application/pdf");
    expect(rowsOf(status).drive).toMatchObject({ scopesCount: 1, grantedRead: true, hasAdvancedDriveReadonly: false });

    // Google grants the advanced whole-Drive scope as well: both token and stored scope evidence agree.
    const advancedToken=JSON.parse(readFileSync(tokensPath(),"utf8"));
    writeFileSync(tokensPath(),JSON.stringify({...advancedToken,scopes:[...advancedToken.scopes,DRIVE_READONLY_SCOPE]}));
    google.store.markAuthenticated("google", { serviceId: "drive", scopes: [DRIVE_FILE_SCOPE, DRIVE_READONLY_SCOPE], capabilities: ["read"] });
    await ok("POST", "/api/connectors/google/drive/picked", { fileId: "file-SECRET-id-4", name: "One-More.csv", mimeType: "text/csv" }, { asked: true });
    // A look at the state reads no token: it knows what the last use of the sign-in has found.
    await google.look();
    const advanced = await ok("GET", ROUTE);
    expect(rowsOf(advanced).drive).toMatchObject({ state: "authenticated", scopesCount: 2, grantedRead: true, hasAdvancedDriveReadonly: true });
    expect(advanced.picker.pickedCount).toBe(4);
    expect(JSON.stringify(advanced)).not.toContain("One-More.csv");

    // With only the advanced drive.readonly granted (and not drive.file), read still counts as granted because it lifts the allowlist.
    google.store.markAuthenticated("google", { serviceId: "drive", scopes: [DRIVE_READONLY_SCOPE], capabilities: ["read"] });
    expect(rowsOf(await ok("GET", ROUTE)).drive).toMatchObject({ scopesCount: 1, grantedRead: true, hasAdvancedDriveReadonly: true });

    // Removing the Picker configuration and every pick is reflected on the next read.
    await ok("DELETE", "/api/connectors/google/drive/picker-config", undefined, { asked: true });
    await ok("DELETE", "/api/connectors/google/drive/picked", undefined, { asked: true });
    expect((await ok("GET", ROUTE)).picker).toEqual({ configured: false, appId: null, pickedCount: 0 });

    // Disconnecting ends the sign-in: not connected, the stored address is no longer shown, and every service is revoked with nothing granted.
    const disconnected = await ok("POST", "/api/connectors/google/disconnect");
    expect(disconnected.revoked).toBe(true);
    const after = await ok("GET", ROUTE);
    expect(after.connected).toBe(false);
    expect(after.accountLabel).toBeNull();
    const afterRows = rowsOf(after);
    // Drive was connected, so it is revoked; every service that was never connected stays discovered.
    expect(afterRows.drive).toMatchObject({ state: "revoked", scopesCount: 0, grantedRead: false, hasAdvancedDriveReadonly: false });
    for (const serviceId of BUILT.filter((id) => id !== "drive")) {
      expect(afterRows[serviceId], serviceId).toMatchObject({ state: "discovered", scopesCount: 0, grantedRead: false });
    }
    expect(JSON.stringify(after)).not.toContain(ACCOUNT);
  });

  it("stays behind the local request boundary: other websites and rebound hosts are refused and offered no status", async () => {
    await ok("PUT", "/api/connectors/google/client", { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    await connectService("gmail");
    const auditsBefore = auditCount();

    // The app's own origin reads the summary with no header.
    const app = await raw("GET", ROUTE, { Origin: "tauri://localhost" });
    expect(app.status).toBe(200);
    expect(JSON.parse(app.text)).toMatchObject({ connected: true, accountLabel: ACCOUNT_LABEL });

    // Another website on this computer, a page its browser marks as cross-site, or a rebound name is refused, even with the header.
    for (const headers of [
      { Origin: "https://evil.example" }, { Origin: "http://localhost:3000" }, { Origin: "null" },
      { "Sec-Fetch-Site": "cross-site" }, { "Sec-Fetch-Site": "same-site" }, { Host: "evil.example" },
    ]) {
      const answer = await raw("GET", ROUTE, { ...headers, "X-Solum-Request": "1" });
      expect(answer.status, JSON.stringify(headers)).toBe(403);
      expect(answer.text).not.toContain(ACCOUNT_LABEL);
      expect(answer.text).not.toContain("services");
    }
    // localhost on this port is this computer.
    const localhost = await raw("GET", ROUTE, { Host: `localhost:${ctx.port}` });
    expect(localhost.status).toBe(200);
    expect(JSON.parse(localhost.text)).toMatchObject({ connected: true });

    // Refused reads change nothing either.
    expect(auditCount()).toBe(auditsBefore);
  });
});

it("shows legacy or missing account identity as reauthorization required without an outbound request", async () => {
  await ok("PUT", "/api/connectors/google/client", { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
  await connectService("gmail");
  expect((await ok("GET", ROUTE)).connected).toBe(true);
  const token=JSON.parse(readFileSync(tokensPath(),"utf8"));
  delete token.subject;
  writeFileSync(tokensPath(),JSON.stringify(token));
  unlinkSync(path.join(workspaceDir,"credentials-connectors","google-account-subject"));
  const before=fake.requests.length, audits=auditCount();
  // A look at the state reads no token. The first use finds it out.
  await google.look();
  const status=await ok("GET",ROUTE);
  expect(status.connected).toBe(false);
  expect(rowsOf(status).gmail).toMatchObject({state:"needs_reauth",scopesCount:0,grantedRead:false});
  const catalog=await ok("GET","/api/connectors");
  const googleView=catalog.connectors.find((c:{id:string})=>c.id==="google");
  expect(googleView.account.state).toBe("needs_reauth");
  expect(googleView.services.find((service:{serviceId:string})=>service.serviceId==="gmail")).toMatchObject({state:"needs_reauth",enabled:{read:false}});
  expect(fake.requests.length).toBe(before);
  expect(auditCount()).toBe(audits);
});
