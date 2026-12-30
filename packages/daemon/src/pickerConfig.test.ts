import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

const ROUTE = "/api/connectors/google/drive/picker-config";
const APP_ID = "123456789012";
const API_KEY = "AIzaSyFake-Picker-Key_1234567890-abcde";
const OTHER_KEY = "AIzaSyOther-Picker-Key_9876543210-zyxwv";

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-picker-config-"));
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  await ctx.inboxServer.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true });
});

interface CallOptions {
  /** Sends the `X-Solum-Request: 1` header of the user's app. */
  asked?: boolean;
  headers?: Record<string, string>;
}

async function call(method: string, route: string, body?: unknown, options: CallOptions = {}) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.asked ? { "X-Solum-Request": "1" } : {}),
    ...(options.headers ?? {}),
  };
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
    method,
    headers,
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
function raw(method: string, route: string, headers: http.OutgoingHttpHeaders, body?: unknown): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({
      host: "127.0.0.1", port: ctx.port, path: route, method,
      headers: { ...headers, ...(payload !== undefined ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}) },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

const settingsAudit = () => ctx.db.listAudit({ limit: 500 }).filter(({ action }) => action === "settings_change");
const credentialsDir = () => path.join(workspaceDir, "credentials-connectors");
const keyPath = () => path.join(credentialsDir(), "google-picker-api-key");
const appIdPath = () => path.join(credentialsDir(), "google-picker-app-id");
const dbBytes = () => [ctx.db.dbPath, `${ctx.db.dbPath}-wal`].filter((file) => existsSync(file)).map((file) => readFileSync(file).toString("latin1")).join("");

describe("Google Drive Picker configuration API (#521, slice 4a)", () => {
  it("starts unconfigured, saves appId and apiKey into Credentials only, never answers with the key, and audits key names only", async () => {
    expect(await ok("GET", ROUTE)).toEqual({ configured: false, appId: null });
    expect(settingsAudit()).toEqual([]);

    // Without the header a PUT is refused before anything is validated, stored or audited.
    const refused = await call("PUT", ROUTE, { appId: APP_ID, apiKey: API_KEY });
    expect(refused.status).toBe(403);
    expect(refused.data.error).toContain("X-Solum-Request: 1");
    expect(await ok("GET", ROUTE)).toEqual({ configured: false, appId: null });
    expect(existsSync(credentialsDir())).toBe(false);
    expect(settingsAudit()).toEqual([]);

    // The app ID alone is kept, but the Picker is not configured until the API key is there too.
    const onlyApp = await ok("PUT", ROUTE, { appId: ` ${APP_ID} ` }, { asked: true });
    expect(onlyApp).toEqual({ configured: false, appId: APP_ID });
    expect(readFileSync(appIdPath(), "utf8")).toBe(APP_ID);
    expect(existsSync(keyPath())).toBe(false);
    expect(settingsAudit()[0]).toMatchObject({
      action: "settings_change", provenance: "user_direct", actor: "desktop_ui", allowed: true,
      target: "save the Google Drive Picker configuration (google-picker-app-id) for Google Workspace",
    });

    // The API key configures it. The answer carries the app ID and never the key; extra fields are ignored.
    const token = "ya29.fake-access-token-never-stored";
    const account = "owner@example.com";
    const saved = await ok("PUT", ROUTE, { apiKey: ` ${API_KEY} `, token, account, clientSecret: "GOCSPX-must-not-be-stored" }, { asked: true });
    expect(saved).toEqual({ configured: true, appId: APP_ID });
    expect(JSON.stringify(saved)).not.toContain(API_KEY);
    expect(JSON.stringify(saved)).not.toContain(token);
    expect(JSON.stringify(saved)).not.toContain(account);

    // Both values are in Credentials (the keychain where there is one) of the connector folder, and nowhere else.
    expect((await readFile(keyPath(), "utf8"))).toBe(API_KEY);
    expect((await readFile(appIdPath(), "utf8"))).toBe(APP_ID);
    expect((await readdir(credentialsDir())).sort()).toEqual(["google-picker-api-key", "google-picker-app-id"]);
    // The database, its WAL and the settings have neither the key nor the app ID.
    expect(dbBytes().includes(API_KEY)).toBe(false);
    expect(dbBytes().includes(APP_ID)).toBe(false);
    expect(dbBytes().includes(token)).toBe(false);
    expect(JSON.stringify(await ok("GET", "/api/settings"))).not.toContain(API_KEY);
    expect(JSON.stringify(await ok("GET", "/api/settings"))).not.toContain(APP_ID);

    // The audit names the credential key only: never the key value, the app ID value, the token or the account.
    const audits = settingsAudit();
    expect(audits[0]).toMatchObject({
      action: "settings_change", provenance: "user_direct", actor: "desktop_ui", allowed: true,
      target: "save the Google Drive Picker configuration (google-picker-api-key) for Google Workspace",
    });
    const auditJson = JSON.stringify(audits);
    for (const secret of [API_KEY, APP_ID, token, account, "GOCSPX-must-not-be-stored"]) expect(auditJson).not.toContain(secret);

    // A GET reads everything back without the key, and reading is never audited.
    const auditsBeforeRead = settingsAudit().length;
    const read = await ok("GET", ROUTE);
    expect(read).toEqual({ configured: true, appId: APP_ID });
    expect(JSON.stringify(read)).not.toContain(API_KEY);
    expect(settingsAudit().length).toBe(auditsBeforeRead);

    // Rotating only the API key keeps the app ID, replaces the stored key and updates the credential file.
    const rotated = await ok("PUT", ROUTE, { apiKey: OTHER_KEY }, { asked: true });
    expect(rotated).toEqual({ configured: true, appId: APP_ID });
    expect(JSON.stringify(rotated)).not.toContain(OTHER_KEY);
    expect(JSON.stringify(rotated)).not.toContain(API_KEY);
    expect((await readFile(keyPath(), "utf8"))).toBe(OTHER_KEY);
    expect((await readFile(appIdPath(), "utf8"))).toBe(APP_ID);
    expect(JSON.stringify(settingsAudit()[0])).not.toContain(OTHER_KEY);
    expect(JSON.stringify(settingsAudit()[0])).not.toContain(API_KEY);
    expect(dbBytes().includes(OTHER_KEY)).toBe(false);
    expect(JSON.stringify(await ok("GET", ROUTE))).not.toContain(OTHER_KEY);

    // Changing only the app ID keeps the stored key and reports the new app ID.
    const newApp = "210987654321";
    const changed = await ok("PUT", ROUTE, { appId: newApp, apiKey: null }, { asked: true });
    expect(changed).toEqual({ configured: true, appId: newApp });
    expect((await readFile(keyPath(), "utf8"))).toBe(OTHER_KEY);
    expect((await readFile(appIdPath(), "utf8"))).toBe(newApp);
    expect(JSON.stringify(changed)).not.toContain(OTHER_KEY);
  });

  it("refuses bad input with 400 without echoing the value, stores nothing and audits nothing", async () => {
    const before = settingsAudit().length;
    const leak = "LeakValueThatMustNotEcho-8X";
    const invalid: unknown[] = [
      null, [], "text", 42, {},
      // appId must be the Cloud project number: digits only, no leading zero, at most 20 characters.
      { appId: "" }, { appId: "   " }, { appId: 123 }, { appId: "12-34" }, { appId: "abc" }, { appId: `12${leak}` },
      { appId: "1".repeat(21) }, { appId: "0123456789" }, { appId: true },
      // apiKey must be 20 to 256 characters of letters, digits, '-' or '_'.
      { apiKey: "" }, { apiKey: "short" }, { apiKey: 42 }, { apiKey: `AIza ${leak}` }, { apiKey: `AIza${leak}$` },
      { apiKey: "x".repeat(257) }, { apiKey: "키".repeat(20) }, { apiKey: true },
      // One bad field refuses the whole request: nothing from the other field is stored either.
      { appId: APP_ID, apiKey: `bad ${leak}` }, { appId: `1${leak}`, apiKey: API_KEY },
      { appId: null, apiKey: null },
    ];
    for (const body of invalid) {
      const { status, text, data } = await call("PUT", ROUTE, body, { asked: true });
      expect(status, JSON.stringify(body)).toBe(400);
      expect(text, JSON.stringify(body)).not.toContain(leak);
      expect(JSON.stringify(data)).not.toContain(leak);
    }
    expect(await ok("GET", ROUTE)).toEqual({ configured: false, appId: null });
    expect(settingsAudit().length).toBe(before);
    expect(existsSync(keyPath())).toBe(false);
    expect(existsSync(appIdPath())).toBe(false);
  });

  it("removes the stored key and app ID only with the header, answers configured false, and audits no-ops nowhere", async () => {
    await ok("PUT", ROUTE, { appId: APP_ID, apiKey: API_KEY }, { asked: true });
    const auditsAfterSave = settingsAudit().length;

    // Without the header the delete does nothing and leaves no audit entry.
    const refused = await call("DELETE", ROUTE);
    expect(refused.status).toBe(403);
    expect(refused.data.error).toContain("X-Solum-Request: 1");
    expect(await ok("GET", ROUTE)).toEqual({ configured: true, appId: APP_ID });
    expect(existsSync(keyPath())).toBe(true);
    expect(existsSync(appIdPath())).toBe(true);
    expect(settingsAudit().length).toBe(auditsAfterSave);

    // With the header both values go and the answer is configured: false with no app ID.
    const removed = await ok("DELETE", ROUTE, undefined, { asked: true });
    expect(removed).toEqual({ configured: false, appId: null });
    expect(existsSync(keyPath())).toBe(false);
    expect(existsSync(appIdPath())).toBe(false);
    expect(await ok("GET", ROUTE)).toEqual({ configured: false, appId: null });
    expect(settingsAudit()[0]).toMatchObject({
      action: "settings_change", provenance: "user_direct", actor: "desktop_ui", allowed: true,
      target: "remove the Google Drive Picker configuration (google-picker-app-id, google-picker-api-key) for Google Workspace",
    });
    const auditJson = JSON.stringify(settingsAudit());
    expect(auditJson).not.toContain(API_KEY);
    expect(auditJson).not.toContain(APP_ID);

    // A second delete changes nothing and is not audited.
    const auditsAfterRemove = settingsAudit().length;
    expect(await ok("DELETE", ROUTE, undefined, { asked: true })).toEqual({ configured: false, appId: null });
    expect(settingsAudit().length).toBe(auditsAfterRemove);

    // An incomplete pair (app ID only) is still removed by the delete and answered as unconfigured.
    await ok("PUT", ROUTE, { appId: APP_ID }, { asked: true });
    expect(existsSync(appIdPath())).toBe(true);
    expect(await ok("DELETE", ROUTE, undefined, { asked: true })).toEqual({ configured: false, appId: null });
    expect(existsSync(appIdPath())).toBe(false);
    expect(existsSync(keyPath())).toBe(false);
  });

  it("keeps the Picker configuration behind the local request boundary: other websites and hosts cannot read or change it", async () => {
    await ok("PUT", ROUTE, { appId: APP_ID, apiKey: API_KEY }, { asked: true });
    const audits = settingsAudit().length;

    // The app's own origin reads the configuration without the key.
    const app = await raw("GET", ROUTE, { Origin: "tauri://localhost", "X-Solum-Request": "1" });
    expect(app.status).toBe(200);
    expect(JSON.parse(app.text)).toEqual({ configured: true, appId: APP_ID });
    expect(app.text).not.toContain(API_KEY);

    // Another website on this computer, or a request its browser marks as cross-site, is refused even with the header.
    for (const headers of [
      { Origin: "https://evil.example" }, { Origin: "http://localhost:3000" }, { Origin: "null" },
      { "Sec-Fetch-Site": "cross-site" }, { "Sec-Fetch-Site": "same-site" },
    ]) {
      for (const method of ["GET", "PUT", "DELETE"]) {
        const answer = await raw(method, ROUTE, { ...headers, "X-Solum-Request": "1" }, method === "PUT" ? { apiKey: OTHER_KEY } : undefined);
        expect(answer.status, `${method} ${JSON.stringify(headers)}`).toBe(403);
        expect(answer.text).not.toContain(API_KEY);
        expect(answer.text).not.toContain(OTHER_KEY);
      }
    }
    // A host name that is not this computer (a rebound name) is refused too, while localhost on this port is local.
    const rebound = await raw("GET", ROUTE, { Host: "evil.example", "X-Solum-Request": "1" });
    expect(rebound.status).toBe(403);
    expect(rebound.text).not.toContain(API_KEY);
    const localhost = await raw("GET", ROUTE, { Host: `localhost:${ctx.port}`, "X-Solum-Request": "1" });
    expect(localhost.status).toBe(200);
    expect(localhost.text).not.toContain(API_KEY);

    // Nothing changed: the configuration saved before is still there, with no new audit entry.
    expect(await ok("GET", ROUTE)).toEqual({ configured: true, appId: APP_ID });
    expect((await readFile(keyPath(), "utf8"))).toBe(API_KEY);
    expect((await readFile(appIdPath(), "utf8"))).toBe(APP_ID);
    expect(settingsAudit().length).toBe(audits);
  });
});
