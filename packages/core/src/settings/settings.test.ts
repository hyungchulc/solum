import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { DEFAULT_EXCLUSION_RULES, evaluateIngestFilter } from "../security/ingestFilter.js";
import { DEFAULT_RETRIEVAL_CONFIG, DEFAULT_SOLUM_SETTINGS, SETTINGS_SECTIONS, mergeSettings, settingsToExclusionRules, validateSettingsPatch } from "./settings.js";

let dir: string;
let db: OneDb;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-settings-")); db = new OneDb({ workspaceDir: dir }); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

describe("settings contract", () => {
  it("deep-merges partial retrieval and weight patches, persists them, and resets independently", () => {
    const original = structuredClone(DEFAULT_SOLUM_SETTINGS);
    const patch = { memory: { retrieval: { weights: { vector: 0.7 } } } };
    const merged = mergeSettings(original, patch);
    expect(merged.memory.retrieval).toEqual({ ...DEFAULT_RETRIEVAL_CONFIG, weights: { ...DEFAULT_RETRIEVAL_CONFIG.weights, vector: 0.7 } });
    merged.memory.retrieval.weights.keyword = 0;
    expect(original).toEqual(DEFAULT_SOLUM_SETTINGS); expect(patch.memory.retrieval.weights).toEqual({ vector: 0.7 });
    db.updateSettings(patch);
    db.updateSettings({ memory: { retrieval: { mode: "keyword", topK: 3, rerank: false } } });
    db.updateSettings({ memory: { retrieval: { weights: { hierarchy: 0.9 } } } });
    const saved = db.getSettings();
    expect(saved.memory.retrieval).toEqual({ mode: "keyword", topK: 3, rerank: false, weights: { keyword: 0.45, vector: 0.7, hierarchy: 0.9 } });
    expect(saved.memory.defaultSearchLimit).toBe(20);
    db.close(); db = new OneDb({ workspaceDir: dir });
    expect(db.getSettings()).toEqual(saved);
    expect(db.resetSettings("memory").memory.retrieval).toEqual(DEFAULT_RETRIEVAL_CONFIG);
  });

  it("loads pre-retrieval settings rows with the new defaults", () => {
    const { retrieval: _retrieval, ...legacy } = DEFAULT_SOLUM_SETTINGS.memory;
    db.sqlite.prepare("UPDATE settings SET value_json = ? WHERE section = 'memory'").run(JSON.stringify({ ...legacy, defaultSearchLimit: 31 }));
    expect(db.getSettings().memory).toMatchObject({ defaultSearchLimit: 31, retrieval: DEFAULT_RETRIEVAL_CONFIG });
  });

  it.each([
    { mode: "unknown" }, { weights: null }, { weights: { keyword: -0.1 } }, { weights: { vector: 1.1 } },
    { weights: { hierarchy: NaN } }, { weights: { keyword: Infinity } }, { weights: { vector: "0.7" } },
    { weights: { other: 0.5 } }, { topK: 0 }, { topK: 101 }, { topK: 2.5 }, { topK: NaN },
    { rerank: "false" }, { mode: null }, { unexpected: true },
  ])("rejects malformed retrieval config %j atomically", retrieval => {
    expect(() => db.updateSettings({ memory: { retrieval } } as never)).toThrow();
    expect(db.getSettings()).toEqual(DEFAULT_SOLUM_SETTINGS);
  });

  it("defaults every section and preserves the default exclusion policy", () => {
    const settings = db.getSettings();
    expect(Object.keys(settings)).toEqual(SETTINGS_SECTIONS);
    expect(settings).toEqual(DEFAULT_SOLUM_SETTINGS);
    expect(settings.general.language).toBe("system");
    expect(settings.models).toMatchObject({ routingMode: "auto", openaiAuthMode: "codex-cli" });
    expect(settings.appearance.density).toBe("comfortable");
    expect(settingsToExclusionRules(settings)).toEqual(DEFAULT_EXCLUSION_RULES);
    settings.privacy.excludeApps.push("Only this copy");
    expect(db.getSettings()).toEqual(DEFAULT_SOLUM_SETTINGS);
  });

  it.each([
    null, [], "dark", { unknown: {} }, { general: null }, { appearance: { theme: "sepia" } },
    { general: { language: "fr" } }, { appearance: { accent: "red" } }, { appearance: { density: "dense" } },
    { models: { routingMode: "random" } }, { models: { openaiAuthMode: "api-key" } },
    { models: { reasoningEffort: "extreme" } }, { memory: { activeSystem: "Invalid Backend" } },
    { privacy: { gateStrictness: "off" } }, { advanced: { logLevel: "trace" } },
    { general: { defaultLandingView: "unknown" } }, { models: { taskOverrides: { other: "codex" } } },
    { models: { claudeAuthMode: "oauth" } }, { models: { grokOAuth: true } }, { models: { geminiAuthMode: "oauth" } },
    { models: { accessToken: "not-a-real-token" } }, { models: { defaultProvider: "" } },
    { advanced: { daemonPort: 65536 } }, { advanced: { daemonPort: 0 } }, { advanced: { daemonPort: 47821.5 } },
    { scheduler: { nightlyMaintenanceHour: 24 } }, { scheduler: { nightlyMaintenanceHour: -1 } },
    { memory: { defaultSearchLimit: 0 } }, { memory: { timelineWindowDays: 3651 } },
    { connections: { captureIntervalSec: 0 } }, { models: { monthlyBudgetUsd: -1 } },
    { models: { monthlyBudgetUsd: Infinity } }, { models: { monthlyBudgetUsd: NaN } },
    { usage: { quotaWarningThresholdPct: 101 } }, { usage: { resetDayOfMonth: 32 } },
    { advanced: { dataRetentionDays: 0 } }, { general: { launchAtLogin: "true" } },
    { privacy: { excludeApps: [3] } }, { privacy: { excludeApps: [""] } },
  ])("rejects invalid patch %j without changing SQLite", raw => {
    expect(() => validateSettingsPatch(raw)).toThrow();
    expect(() => db.updateSettings(raw as never)).toThrow();
    expect(db.getSettings()).toEqual(DEFAULT_SOLUM_SETTINGS);
  });

  it("merges nested overrides and replaces arrays without mutating inputs", () => {
    const patch = { models: { taskOverrides: { coding: "claude" }, providerPriority: ["claude", "codex"], monthlyBudgetUsd: 12.5, openaiAuthMode: "chatgpt-oauth" as const } };
    const result = mergeSettings(DEFAULT_SOLUM_SETTINGS, patch);
    expect(result.models.taskOverrides).toEqual({ ...DEFAULT_SOLUM_SETTINGS.models.taskOverrides, coding: "claude" });
    expect(result.models.providerPriority).toEqual(["claude", "codex"]);
    result.models.providerPriority.push("ollama");
    expect(patch.models.providerPriority).toEqual(["claude", "codex"]);
    expect(DEFAULT_SOLUM_SETTINGS.models.taskOverrides.coding).toBe("");
  });

  it("persists across reopen and supports independent section and full resets", () => {
    const changed = db.updateSettings({ general: { language: "ko" }, appearance: { theme: "dark" }, privacy: { excludeApps: ["Private Notes"] } });
    db.close(); db = new OneDb({ workspaceDir: dir });
    expect(db.getSettings()).toEqual(changed);
    expect(db.sqlite.prepare("SELECT section, value_json, updated_at FROM settings").all()).toHaveLength(9);
    expect(db.resetSettings("appearance")).toMatchObject({ appearance: DEFAULT_SOLUM_SETTINGS.appearance, general: { language: "ko" } });
    expect(() => db.resetSettings("invalid" as never)).toThrow();
    expect(db.resetSettings()).toEqual(DEFAULT_SOLUM_SETTINGS);
    db.close(); db = new OneDb({ workspaceDir: dir });
    expect(db.getSettings()).toEqual(DEFAULT_SOLUM_SETTINGS);
  });

  it("keeps privacy and existing exclusion setters in sync on every read", () => {
    db.updateSettings({ privacy: { excludeApps: ["Diary"], excludeNotificationApps: ["Secret Mail"], excludeNotificationKeywords: ["private code"] } });
    expect(evaluateIngestFilter({ kind: "capture", appName: "Diary" }, db.getExclusionRules()).allowed).toBe(false);
    expect(evaluateIngestFilter({ kind: "notification", body: "private code 123" }, db.getExclusionRules()).allowed).toBe(false);
    expect(evaluateIngestFilter({ kind: "notification", appName: "Secret Mail" }, db.getExclusionRules()).allowed).toBe(false);
    const rules = db.setExclusionRules({ excludeApps: [" Journal ", "Journal", ""], excludeNotifications: { apps: [], keywords: ["sensitive"] } });
    expect(db.getSettings().privacy).toMatchObject({ excludeApps: ["Journal"], excludeNotificationApps: [], excludeNotificationKeywords: ["sensitive"] });
    expect(db.getExclusionRules()).toEqual(rules);
    db.resetSettings("privacy");
    expect(db.getExclusionRules()).toEqual(DEFAULT_EXCLUSION_RULES);
  });

  it("migrates the original key/value table without losing internal preferences", () => {
    db.close(); rmSync(join(dir, "solum.db"));
    const old = new DatabaseSync(join(dir, "solum.db"));
    old.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)");
    const set = old.prepare("INSERT INTO settings VALUES (?, ?, ?)");
    set.run("security.exclusionRules", JSON.stringify({ excludeApps: ["Legacy"], excludeNotifications: { apps: [], keywords: ["code"] } }), "2026-01-01");
    set.run("memory.active", JSON.stringify("llm-wiki"), "2026-01-01");
    set.run("reprise.enabled", "true", "2026-01-01");
    set.run("memory.connectedDirs", JSON.stringify({ "llm-wiki": "/existing" }), "2026-01-01");
    old.close(); db = new OneDb({ workspaceDir: dir });
    expect(db.getSettings()).toMatchObject({ memory: { activeSystem: "llm-wiki" }, connections: { repriseCaptureEnabled: true }, privacy: { excludeApps: ["Legacy"] } });
    expect(db.getSetting("memory.connectedDirs")).toEqual({ "llm-wiki": "/existing" });
    db.resetSettings();
    expect(db.getSetting("memory.connectedDirs")).toEqual({ "llm-wiki": "/existing" });
  });
});

// Custom slugs are valid settings; the daemon checks that they are registered.
it("accepts built-in and custom memory backend slugs", () => {
  for (const activeSystem of ["memory-forest", "llm-wiki", "other", "my-notes"]) {
    expect(validateSettingsPatch({ memory: { activeSystem } })).toEqual({ memory: { activeSystem } });
  }
  for (const activeSystem of ["", "a", "My-notes", "my_notes", "../notes", "my notes", "x".repeat(50), "notes\n"]) {
    expect(() => validateSettingsPatch({ memory: { activeSystem } })).toThrow();
  }
});
