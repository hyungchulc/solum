import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import {
  answerFirstDayDefaults, DEFAULT_SOLUM_SETTINGS, FIRST_DAY_DEFAULTS_KEY, firstDayDefaultsNotice, getSettings, moveFirstDayDefaults, moveOldSettings, resetSettings, updateSettings,
} from "./settings.js";

/** What the settings of the whole-section table of 28 December held: every field, with the defaults of that build. */
const FIRST_DAY = {
  general: { launchAtLogin: false, defaultLandingView: "Home", globalShortcut: "CommandOrControl+Shift+Space", quickCaptureShortcut: "CommandOrControl+Shift+C", language: "system" },
  appearance: { theme: "system", accent: "blue", density: "comfortable", sidebarDefaultOpen: true, inspectorDefaultOpen: true, reducedMotion: false },
  models: { routingMode: "auto", defaultProvider: "codex", openaiAuthMode: "codex-cli", reasoningEffort: "medium", providerPriority: ["codex", "claude", "grok", "agy", "cursor-agent", "ollama"], taskOverrides: { chat: "", coding: "", analysis: "", quick_lookup: "", local_private: "ollama" }, monthlyBudgetUsd: 0, autoFallbackOnRateLimit: true },
  memory: { activeSystem: "memory-forest", autoIndexCaptures: true, defaultSearchLimit: 20, timelineWindowDays: 30 },
  connections: { mcpServerEnabled: true, mcpHttpEnabled: true, repriseCaptureEnabled: false, captureIntervalSec: 10, tailscaleBridgeEnabled: false },
  scheduler: { enabled: true, timeZone: "", evalAlertPct: 0 },
  privacy: { gateStrictness: "strict", flagSuspiciousDirectives: true, excludeApps: [...DEFAULT_SOLUM_SETTINGS.privacy.excludeApps], excludeNotificationApps: [...DEFAULT_SOLUM_SETTINGS.privacy.excludeNotificationApps], excludeNotificationKeywords: [...DEFAULT_SOLUM_SETTINGS.privacy.excludeNotificationKeywords], skipSecureFields: true, scrubCaptures: true, keepSentText: false, sentRetentionDays: 30 },
  usage: { showCompactIndicator: true, showEstimatedBadges: true, quotaWarningThresholdPct: 80, resetDayOfMonth: 1 },
  advanced: { dataRetentionDays: 365, soundRetentionDays: 0, trashRetentionDays: 0, backupDir: "", backupsKept: 7 },
};
const AT = "2026-12-28T15:00:00.000Z";
let dir: string | undefined;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });

/** An untouched workspace of the whole-section form, as the build of 28 December left it. */
function oldWorkspace(sections: Record<string, Record<string, unknown>> = FIRST_DAY): OneDb {
  dir = mkdtempSync(join(tmpdir(), "solum-first-day-"));
  const raw = new DatabaseSync(join(dir, "solum.db"));
  raw.exec("CREATE TABLE settings (section TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)");
  const insert = raw.prepare("INSERT INTO settings (section, value_json, updated_at) VALUES (?, ?, ?)");
  for (const [section, value] of Object.entries(sections)) insert.run(section, JSON.stringify(value), AT);
  raw.close();
  return new OneDb({ workspaceDir: dir });
}
const changed = <T extends Record<string, unknown>>(section: T, patch: Partial<T>): Record<string, unknown> => ({ ...section, ...patch });
const rows = (db: OneDb) => db.sqlite.prepare("SELECT key, value FROM settings ORDER BY key").all() as { key: string; value: string }[];

describe("the defaults of the first day (#939)", () => {
  it("takes over first page and thinking for an untouched old workspace, keeps the privacy ones and asks for them", () => {
    const db = oldWorkspace();
    try {
      moveFirstDayDefaults(db); moveOldSettings(db);
      const settings = getSettings(db);
      expect(settings.general.defaultLandingView).toBe("Dashboard");
      expect(settings.models.reasoningEffort).toBe("auto");
      // The pause of Reprise (#955): the first day's 10 seconds is no choice of the person, so 3 seconds takes over.
      expect(settings.connections.captureIntervalSec).toBe(3);
      // Nothing about privacy, permissions or what is deleted gets less strict by itself.
      expect(settings.models).toMatchObject({ routingMode: "quota", defaultProvider: "codex", taskOverrides: { local_private: "ollama" } });
      expect(settings.privacy.gateStrictness).toBe("strict");
      expect(settings.advanced.dataRetentionDays).toBe(365);
      expect(firstDayDefaultsNotice(db)).toEqual({
        adopted: ["general.defaultLandingView", "models.reasoningEffort", "connections.captureIntervalSec"],
        offers: [
          { path: "advanced.dataRetentionDays", from: 365, to: 0 },
          { path: "privacy.gateStrictness", from: "strict", to: "standard" },
        ],
      });
      // No row is left for what nobody chose; the ones that keep the old value stay.
      expect(rows(db).map(({ key }) => key)).not.toContain("general.defaultLandingView");
      expect(rows(db).map(({ key }) => key)).not.toContain("models.reasoningEffort");
      expect(rows(db).map(({ key }) => key)).not.toContain("connections.captureIntervalSec");
      expect(rows(db).map(({ key }) => key)).toContain("privacy.gateStrictness");
      expect(rows(db).map(({ key }) => key)).toContain("advanced.dataRetentionDays");
    } finally { db.close(); }
  });

  it("leaves settings chose by hand before, and one changed after the migration, as they are", () => {
    const db = oldWorkspace({
      ...FIRST_DAY,
      general: changed(FIRST_DAY.general, { defaultLandingView: "Memory" }),
      models: changed(FIRST_DAY.models, { reasoningEffort: "high", routingMode: "manual", defaultProvider: "claude", taskOverrides: { ...FIRST_DAY.models.taskOverrides, local_private: "" } }),
      connections: changed(FIRST_DAY.connections, { captureIntervalSec: 20 }),
      advanced: changed(FIRST_DAY.advanced, { dataRetentionDays: 90 }),
    });
    try {
      // Changed after the migration: strict → standard → strict, and the row now has a later time.
      db.setSetting("privacy.gateStrictness", "standard");
      db.setSetting("privacy.gateStrictness", "strict");
      moveFirstDayDefaults(db); moveOldSettings(db);
      const settings = getSettings(db);
      expect([settings.general.defaultLandingView, settings.models.reasoningEffort, settings.connections.captureIntervalSec, settings.advanced.dataRetentionDays, settings.privacy.gateStrictness])
        .toEqual(["Memory", "high", 20, 90, "strict"]);
      expect(firstDayDefaultsNotice(db)).toBeUndefined();
      expect(db.getSetting(FIRST_DAY_DEFAULTS_KEY)).toMatchObject({ adopted: [], offers: [], seen: true });
    } finally { db.close(); }
  });

  it("does it once and changes nothing on the next start", () => {
    const db = oldWorkspace();
    try {
      moveFirstDayDefaults(db); moveOldSettings(db);
      const before = rows(db);
      moveFirstDayDefaults(db);
      expect(rows(db)).toEqual(before);
    } finally { db.close(); }
  });

  it("shows the line once, takes a privacy default over only when asked, and keeps the old one when not", () => {
    const db = oldWorkspace();
    try {
      moveFirstDayDefaults(db); moveOldSettings(db);
      const answered = answerFirstDayDefaults(db, { accept: "privacy.gateStrictness" });
      expect(answered.changed).toBe(true);
      expect(answered.settings.privacy.gateStrictness).toBe("standard");
      expect(rows(db).map(({ key }) => key)).not.toContain("privacy.gateStrictness");
      expect(answered.notice?.offers.map(({ path }) => path)).toEqual(["advanced.dataRetentionDays"]);
      answerFirstDayDefaults(db, { keep: "advanced.dataRetentionDays" });
      const settings = getSettings(db);
      expect([settings.advanced.dataRetentionDays, settings.models.defaultProvider, settings.models.taskOverrides.local_private]).toEqual([365, "codex", "ollama"]);
      expect(firstDayDefaultsNotice(db)).toBeUndefined();
      expect(db.getSetting(FIRST_DAY_DEFAULTS_KEY)).toMatchObject({ seen: true, offers: [] });
    } finally { db.close(); }
  });

  it("discards obsolete stored model offers on read and answer without changing working routes (#1009)", () => {
    const db = oldWorkspace();
    try {
      moveFirstDayDefaults(db); moveOldSettings(db);
      const obsolete = [
        { path: "models.defaultProvider", from: "codex", to: "solum-local" },
        { path: "models.routingMode", from: "auto", to: "manual" },
        { path: "models.taskOverrides", from: FIRST_DAY.models.taskOverrides, to: DEFAULT_SOLUM_SETTINGS.models.taskOverrides },
      ];
      const notice = firstDayDefaultsNotice(db)!;
      const stored = { ...notice, at: new Date().toISOString(), seen: false };
      db.setSetting(FIRST_DAY_DEFAULTS_KEY, { ...stored, offers: [...obsolete, ...notice.offers] });
      moveFirstDayDefaults(db);
      expect(firstDayDefaultsNotice(db)).toEqual(notice);
      for (const { path } of obsolete) expect(() => answerFirstDayDefaults(db, { accept: path })).toThrow("No new default");
      db.setSetting(FIRST_DAY_DEFAULTS_KEY, { ...stored, adopted: [], offers: obsolete });
      expect(firstDayDefaultsNotice(db)).toBeUndefined();
      expect(getSettings(db).models).toMatchObject({ routingMode: "quota", defaultProvider: "codex", taskOverrides: { local_private: "ollama" } });
    } finally { db.close(); }
  });

  it("rejects outdated targets and changes made since the offer, including a return to the old value (#1009)", () => {
    const db = oldWorkspace();
    try {
      moveFirstDayDefaults(db); moveOldSettings(db);
      const retention = "advanced.dataRetentionDays", gate = "privacy.gateStrictness";
      const notice = firstDayDefaultsNotice(db)!;
      db.setSetting(FIRST_DAY_DEFAULTS_KEY, {
        ...notice, at: new Date().toISOString(), seen: false,
        offers: notice.offers.map(offer => offer.path === gate ? { ...offer, to: "strict" } : offer),
      });
      expect(firstDayDefaultsNotice(db)?.offers.map(({ path }) => path)).toEqual([retention]);
      updateSettings(db, { advanced: { dataRetentionDays: 90 }, general: { defaultLandingView: "Home" } });
      expect(firstDayDefaultsNotice(db)).toEqual({ adopted: ["models.reasoningEffort", "connections.captureIntervalSec"], offers: [] });
      for (const path of [retention, gate]) expect(() => answerFirstDayDefaults(db, { accept: path })).toThrow("No new default");
      expect(getSettings(db).advanced.dataRetentionDays).toBe(90);
      updateSettings(db, { advanced: { dataRetentionDays: 365 } });
      db.sqlite.prepare("UPDATE settings SET updated_at = ? WHERE key = ?").run(new Date(Date.now() + 1000).toISOString(), retention);
      expect(() => answerFirstDayDefaults(db, { accept: retention })).toThrow("No new default");
      expect(getSettings(db).advanced.dataRetentionDays).toBe(365);
      resetSettings(db);
      moveFirstDayDefaults(db);
      expect(firstDayDefaultsNotice(db)).toBeUndefined();
    } finally { db.close(); }
  });

  it("closes the line when it is closed, and refuses an answer about nothing", () => {
    const db = oldWorkspace();
    try {
      moveFirstDayDefaults(db); moveOldSettings(db);
      expect(() => answerFirstDayDefaults(db, { accept: "appearance.theme" })).toThrow("No new default");
      expect(() => answerFirstDayDefaults(db, {})).toThrow(TypeError);
      expect(firstDayDefaultsNotice(db)).toBeDefined();
      answerFirstDayDefaults(db, { close: true });
      expect(firstDayDefaultsNotice(db)).toBeUndefined();
      expect(answerFirstDayDefaults(db, { accept: "privacy.gateStrictness" }).changed).toBe(false);
      expect(getSettings(db).privacy.gateStrictness).toBe("strict");
    } finally { db.close(); }
  });

  it("does nothing for a workspace that has no whole-section table behind it", () => {
    dir = mkdtempSync(join(tmpdir(), "solum-first-day-new-"));
    const db = new OneDb({ workspaceDir: dir });
    try {
      moveFirstDayDefaults(db);
      expect(getSettings(db)).toEqual(DEFAULT_SOLUM_SETTINGS);
      expect(firstDayDefaultsNotice(db)).toBeUndefined();
    } finally { db.close(); }
  });

  it("stores no row for a value that is the default of today, and takes one out when it goes back", () => {
    dir = mkdtempSync(join(tmpdir(), "solum-first-day-store-"));
    const db = new OneDb({ workspaceDir: dir });
    try {
      updateSettings(db, { appearance: { theme: "dark" }, general: { defaultLandingView: "Home" } });
      expect(rows(db).map(({ key }) => key)).toEqual(["appearance.theme", "general.defaultLandingView"]);
      updateSettings(db, { appearance: { theme: "system" }, general: { defaultLandingView: "Dashboard" } });
      expect(rows(db)).toEqual([]);
    } finally { db.close(); }
  });
});
