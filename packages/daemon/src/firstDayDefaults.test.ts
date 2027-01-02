import { DatabaseSync } from "node:sqlite";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DEFAULT_EXCLUSION_RULES, DEFAULT_SOLUM_SETTINGS, FIRST_DAY_DEFAULTS_KEY } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let workspaceDir: string, testHome: string, ctx: SolumContext | undefined, server: http.Server | undefined;

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-first-day-daemon-"));
  testHome = await mkdtemp(path.join(os.tmpdir(), "solum-first-day-home-"));
  const bin = path.join(testHome, "bin");
  await mkdir(bin, { recursive: true });
  vi.stubEnv("HOME", testHome); vi.stubEnv("USERPROFILE", testHome); vi.stubEnv("PATH", bin);
  vi.stubEnv("XDG_CONFIG_HOME", testHome); vi.stubEnv("XDG_DATA_HOME", testHome);
  vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1"); vi.stubEnv("SOLUM_CREDENTIALS", "file");
});
afterEach(async () => {
  if (server) { server.closeAllConnections(); await new Promise((resolve) => server!.close(resolve)); }
  ctx?.db.close();
  ctx = undefined; server = undefined;
  vi.unstubAllEnvs();
  await rm(workspaceDir, { recursive: true, force: true, maxRetries: 10 });
  await rm(testHome, { recursive: true, force: true, maxRetries: 10 });
});

async function open() {
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
}
async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${ctx!.port}${route}`, {
    method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : undefined };
}
async function ok(method: string, route: string, body?: unknown) {
  const { status, data } = await call(method, route, body);
  expect(status, JSON.stringify(data)).toBe(200);
  return data;
}
const settingRows = () => (ctx!.db.sqlite.prepare("SELECT key, value FROM settings ORDER BY key").all() as { key: string; value: string }[])
  .filter(({ key }) => { const [section, field] = key.split(".") as [string, string]; return Object.hasOwn(DEFAULT_SOLUM_SETTINGS, section) && Object.hasOwn(DEFAULT_SOLUM_SETTINGS[section as keyof typeof DEFAULT_SOLUM_SETTINGS], field); });

/** A workspace of the whole-section form, as the build of 28 December left it. */
function oldFormWorkspace() {
  const raw = new DatabaseSync(path.join(workspaceDir, "solum.db"));
  raw.exec("CREATE TABLE settings (section TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)");
  const insert = raw.prepare("INSERT INTO settings (section, value_json, updated_at) VALUES (?, ?, ?)");
  const at = "2026-12-28T15:00:00.000Z";
  insert.run("general", JSON.stringify({ defaultLandingView: "Home", language: "system", noticePopups: true }), at);
  insert.run("models", JSON.stringify({ reasoningEffort: "medium", routingMode: "auto", defaultProvider: "codex", providerPriority: ["codex", "claude", "grok", "agy", "cursor-agent", "ollama"], taskOverrides: { chat: "", coding: "", analysis: "", quick_lookup: "", local_private: "ollama" }, monthlyBudgetUsd: 0 }), at);
  insert.run("privacy", JSON.stringify({ gateStrictness: "strict", excludeApps: [...DEFAULT_SOLUM_SETTINGS.privacy.excludeApps], excludeNotificationApps: [...DEFAULT_SOLUM_SETTINGS.privacy.excludeNotificationApps], excludeNotificationKeywords: [...DEFAULT_SOLUM_SETTINGS.privacy.excludeNotificationKeywords] }), at);
  insert.run("advanced", JSON.stringify({ dataRetentionDays: 365 }), at);
  raw.close();
}

describe("rows that are no choice (#939)", () => {
  it("Setup and a page that saves all of its fields leave no row for a setting that was not chosen", async () => {
    await open();
    expect(settingRows()).toEqual([]);
    expect((await ok("GET", "/api/bootstrap")).defaultsNotice).toBeUndefined();
    // Finishing Setup, and a settings page that sends every field of a section with the defaults.
    await ok("PATCH", "/api/settings", { general: { onboardingCompleted: true } });
    await ok("PATCH", "/api/settings", { general: { ...DEFAULT_SOLUM_SETTINGS.general, onboardingCompleted: true } });
    // The Security page saving all three exclusion lists, none of them changed.
    await ok("PUT", "/api/security/exclusions", DEFAULT_EXCLUSION_RULES);
    expect(settingRows().map(({ key }) => key)).toEqual(["general.onboardingCompleted"]);
    expect((await ok("GET", "/api/bootstrap")).defaultsNotice).toBeUndefined();
    // What is changed by hand gets its row.
    await ok("PUT", "/api/security/exclusions", { ...DEFAULT_EXCLUSION_RULES, excludeApps: ["My app"] });
    expect(settingRows().map(({ key }) => key)).toEqual(["general.onboardingCompleted", "privacy.excludeApps"]);
  });
});

describe("an older workspace gets the defaults of today, once (#939)", () => {
  it("takes over the safe ones, asks about the others, and answers the line", async () => {
    oldFormWorkspace();
    await open();
    const first = await ok("GET", "/api/bootstrap");
    expect(first.settings.general.defaultLandingView).toBe("Dashboard");
    expect(first.settings.models.reasoningEffort).toBe("auto");
    expect(first.settings.privacy.gateStrictness).toBe("strict");
    expect(first.settings.advanced.dataRetentionDays).toBe(365);
    expect(first.defaultsNotice).toEqual({
      adopted: ["general.defaultLandingView", "models.reasoningEffort"],
      offers: [
        { path: "advanced.dataRetentionDays", from: 365, to: 0 },
        { path: "privacy.gateStrictness", from: "strict", to: "standard" },
      ],
    });
    // Even a client that still has the previous version's offer cannot accept it.
    const offer = { path: "models.defaultProvider", from: "codex", to: "solum-local" };
    ctx!.db.setSetting(FIRST_DAY_DEFAULTS_KEY, {
      ...first.defaultsNotice, at: new Date().toISOString(), seen: false, offers: [offer, ...first.defaultsNotice.offers],
    });
    expect((await ok("GET", "/api/bootstrap")).defaultsNotice).toEqual(first.defaultsNotice);
    expect((await call("POST", "/api/settings/first-day-defaults", { accept: offer.path })).status).toBe(400);
    const accepted = await ok("POST", "/api/settings/first-day-defaults", { accept: "privacy.gateStrictness" });
    expect(accepted.settings.privacy.gateStrictness).toBe("standard");
    expect(accepted.defaultsNotice.offers.map((offer: { path: string }) => offer.path)).toEqual(["advanced.dataRetentionDays"]);
    const kept = await ok("POST", "/api/settings/first-day-defaults", { keep: "advanced.dataRetentionDays" });
    expect(kept.settings.advanced.dataRetentionDays).toBe(365);
    expect(kept.settings.models).toMatchObject({ routingMode: "quota", defaultProvider: "codex", reasoningEffort: "auto" });
    expect(kept.settings.models.taskOverrides.local_private).toBe("ollama");
    expect(kept.defaultsNotice).toBeUndefined();
    expect(settingRows().map(({ key }) => key)).toEqual(["advanced.dataRetentionDays", "models.defaultProvider", "models.routingMode", "models.taskOverrides"]);
    // It does not come back on the next start.
    ctx!.db.close();
    await new Promise((resolve) => server!.close(resolve)); server = undefined; ctx = undefined;
    await open();
    expect((await ok("GET", "/api/bootstrap")).defaultsNotice).toBeUndefined();
    expect(ctx!.db.getSetting(FIRST_DAY_DEFAULTS_KEY)).toMatchObject({ seen: true });
  });
});
