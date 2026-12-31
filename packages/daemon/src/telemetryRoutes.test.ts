import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { TELEMETRY_CONSENT_KEY, TELEMETRY_PAYLOAD_KEYS, TELEMETRY_TERMS_VERSION, telemetryDir } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { osReleaseOf } from "./telemetryRoutes.js";

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-telemetry-api-"));
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
    method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : undefined };
}

/** The header of the user's app that a consent change needs. */
const ASKED = { "X-Solum-Request": "1" };

describe("telemetry API (#170, Slice 1: local preview and consent, nothing sent)", () => {
  it("starts off: the preview shows the field list, no payload and no history, and a read writes nothing", async () => {
    const { status, data } = await call("GET", "/api/telemetry");
    expect(status).toBe(200);
    expect(data).toMatchObject({
      allowed: false, transport: "none", next: null, last: null, history: [],
      gate: { allowed: false, share: false, crash: false, reason: "off" },
      consent: { share: false, crash: false, termsVersion: null, since: null },
    });
    expect(data.schema.fields.map(({ name }: { name: string }) => name)).toEqual([...TELEMETRY_PAYLOAD_KEYS]);
    expect(data.schema.transport).toBe("none");
    expect(data.schema.termsVersion).toBe(TELEMETRY_TERMS_VERSION);
    expect(existsSync(telemetryDir(workspaceDir))).toBe(false);
  });

  it("refuses a consent change without the app header, with unknown fields, or without the current field-list version", async () => {
    expect((await call("PUT", "/api/telemetry/consent", { share: true, crash: false, termsVersion: TELEMETRY_TERMS_VERSION })).status).toBe(403);
    expect((await call("PUT", "/api/telemetry/consent", { share: true, crash: false, termsVersion: TELEMETRY_TERMS_VERSION, extra: 1 }, ASKED)).status).toBe(400);
    expect((await call("PUT", "/api/telemetry/consent", { share: true, crash: false }, ASKED)).status).toBe(400);
    expect((await call("PUT", "/api/telemetry/consent", { share: true, crash: false, termsVersion: 99 }, ASKED)).status).toBe(400);
    expect((await call("PUT", "/api/telemetry/consent", { share: "yes", termsVersion: TELEMETRY_TERMS_VERSION }, ASKED)).status).toBe(400);
    // Nothing was stored by any refused call.
    expect(ctx.db.getSetting(TELEMETRY_CONSENT_KEY)).toBeNull();
    expect(existsSync(telemetryDir(workspaceDir))).toBe(false);
  });

  it("saves the explicit opt-in locally, previews the exact next payload, resets the install ID, and revokes", async () => {
    const saved = await call("PUT", "/api/telemetry/consent", { share: true, crash: false, termsVersion: TELEMETRY_TERMS_VERSION }, ASKED);
    expect(saved.status, JSON.stringify(saved.data)).toBe(200);
    expect(saved.data).toMatchObject({ allowed: true, transport: "none", last: null, history: [], gate: { allowed: true, share: true, crash: false } });
    expect(saved.data.consent).toMatchObject({ share: true, crash: false, termsVersion: TELEMETRY_TERMS_VERSION });
    const next = saved.data.next;
    expect(next).toBeTruthy();
    expect(next.installId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(Object.keys(next)).toEqual([...TELEMETRY_PAYLOAD_KEYS]);
    expect(next.crashes).toEqual([]);
    expect(next.version).toBe("0.1.0");
    expect(next.firstSeenDay).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(next.lastSeenDay >= next.firstSeenDay).toBe(true);
    // The local files are there; nothing was sent, so there is no last payload and no history yet.
    expect(existsSync(path.join(telemetryDir(workspaceDir), "install.json"))).toBe(true);
    expect(existsSync(path.join(telemetryDir(workspaceDir), "history.jsonl"))).toBe(false);

    expect((await call("POST", "/api/telemetry/install-id/reset")).status).toBe(403);
    const reset = await call("POST", "/api/telemetry/install-id/reset", undefined, ASKED);
    expect(reset.status, JSON.stringify(reset.data)).toBe(200);
    expect(reset.data.next.installId).not.toBe(next.installId);
    expect(reset.data.next.installId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

    const off = await call("PUT", "/api/telemetry/consent", { share: false }, ASKED);
    expect(off.status).toBe(200);
    expect(off.data).toMatchObject({ allowed: false, next: null, last: null, history: [] });
    expect(ctx.db.getSetting(TELEMETRY_CONSENT_KEY)).toBeNull();
    expect(existsSync(telemetryDir(workspaceDir))).toBe(false);
  });

  it("ends the consent at once when the Settings switch is turned off through /api/settings, and clears the telemetry folder with it", async () => {
    expect((await call("PUT", "/api/telemetry/consent", { share: true, crash: false, termsVersion: TELEMETRY_TERMS_VERSION }, ASKED)).status).toBe(200);
    expect((await call("GET", "/api/telemetry")).data.allowed).toBe(true);
    const folder = telemetryDir(workspaceDir);
    const kept = path.join(folder, "install.json");
    expect(existsSync(kept)).toBe(true);
    // The switch alone can be set through the existing settings route; it is not a consent, and turning it off ends one
    // and takes the install ID, the crash summaries and the send history with it.
    const patch = await call("PATCH", "/api/settings", { privacy: { telemetryShare: false } });
    expect(patch.status, JSON.stringify(patch.data)).toBe(200);
    expect(ctx.db.getSetting(TELEMETRY_CONSENT_KEY)).toBeNull();
    expect(existsSync(folder)).toBe(false);
    const after = await call("GET", "/api/telemetry");
    expect(after.data).toMatchObject({ allowed: false, next: null, last: null, history: [], gate: { allowed: false, reason: "off" } });
    // Turning it on through /api/settings without the explicit consent record still builds no payload.
    expect((await call("PATCH", "/api/settings", { privacy: { telemetryShare: true } })).status).toBe(200);
    const switched = await call("GET", "/api/telemetry");
    expect(switched.data).toMatchObject({ allowed: false, next: null, gate: { allowed: false, reason: "not-consented" } });
  });

  it("clears the telemetry folder when the privacy settings are reset through /api/settings/reset", async () => {
    expect((await call("PUT", "/api/telemetry/consent", { share: true, crash: true, termsVersion: TELEMETRY_TERMS_VERSION }, ASKED)).status).toBe(200);
    expect(existsSync(path.join(telemetryDir(workspaceDir), "install.json"))).toBe(true);
    const reset = await call("POST", "/api/settings/reset", { section: "privacy" });
    expect(reset.status, JSON.stringify(reset.data)).toBe(200);
    expect(reset.data.settings.privacy.telemetryShare).toBe(false);
    expect(ctx.db.getSetting(TELEMETRY_CONSENT_KEY)).toBeNull();
    expect(existsSync(telemetryDir(workspaceDir))).toBe(false);
  });

  it("reports the macOS product version as osVersion instead of the Darwin kernel version", () => {
    const plist = (version: string) => `<?xml version="1.0" encoding="UTF-8"?><plist><dict>\n<key>ProductName</key><string>macOS</string>\n<key>ProductVersion</key>\n<string>${version}</string>\n<key>BuildVersion</key><string>25A1</string>\n</dict></plist>`;
    expect(osReleaseOf("darwin", "25.2.0", () => plist("26.1"))).toBe("26.1");
    expect(osReleaseOf("darwin", "25.2.0", () => plist("15.7.1"))).toBe("15.7.1");
    // A plist that cannot be read, or has no usable version, keeps the release; anything unusable becomes unknown later.
    expect(osReleaseOf("darwin", "25.2.0", () => { throw new Error("missing"); })).toBe("25.2.0");
    expect(osReleaseOf("darwin", "25.2.0", () => plist("26.1 beta"))).toBe("25.2.0");
    expect(osReleaseOf("darwin", "25.2.0", () => plist("26.1<"))).toBe("25.2.0");
    // Every other system reports its own release.
    expect(osReleaseOf("linux", "6.8.0-45-generic", () => plist("26.1"))).toBe("6.8.0-45-generic");
    expect(osReleaseOf("win32", "10.0.22631")).toBe("10.0.22631");
  });
});
