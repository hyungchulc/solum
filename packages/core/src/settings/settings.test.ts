import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { DEFAULT_EXCLUSION_RULES } from "../security/ingestFilter.js";
import type { SettingsPatch } from "../types.js";
import {
  DEFAULT_SOLUM_SETTINGS as defaults, getSettings, isAgentWritable, mergeSettings, moveOldSettings, resetSettings, settingPaths,
  settingsToExclusionRules, STAGED_SETTINGS, updateSettings, validateSettingsPatch,
} from "./settings.js";

let dir: string;
let db: OneDb;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-settings-"));
  db = new OneDb({ workspaceDir: dir });
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const storedKeys = () => db.sqlite.prepare("SELECT key FROM settings ORDER BY key").all().map((row) => row.key);

describe("settings", () => {
  it("starts from defaults that callers cannot change, and sends nothing out by default", () => {
    getSettings(db).privacy.excludeApps.length = 0;
    expect(getSettings(db)).toEqual(defaults);
    expect(settingsToExclusionRules(getSettings(db))).toEqual(DEFAULT_EXCLUSION_RULES);
    expect(defaults.models).toMatchObject({ routingMode: "manual", defaultProvider: "solum-local" });
  });

  it("applies changes at once to another process on the workspace, and stores only those", () => {
    const other = new OneDb({ workspaceDir: dir });
    const patch: SettingsPatch = { appearance: { theme: "dark" }, models: { defaultProvider: " codex " }, privacy: { excludeApps: [" Notes ", "", "Notes"] } };
    const changed = updateSettings(db, patch);
    expect(changed).toMatchObject({ appearance: { theme: "dark", accent: "blue" }, models: { defaultProvider: "codex" }, privacy: { excludeApps: ["Notes"] } });
    expect(getSettings(other)).toEqual(changed);
    expect(storedKeys()).toEqual(["appearance.theme", "models.defaultProvider", "privacy.excludeApps"]);
    other.close();
  });

  it("resets one section or everything, and leaves Solum's own notes alone", () => {
    db.setSetting("memory.connectedDirs", { "llm-wiki": "/notes" });
    updateSettings(db, { appearance: { theme: "dark" }, memory: { activeSystem: "llm-wiki" } });
    expect(resetSettings(db, "memory")).toEqual({ ...defaults, appearance: { ...defaults.appearance, theme: "dark" } });
    expect(resetSettings(db)).toEqual(defaults);
    expect(storedKeys()).toEqual(["memory.connectedDirs"]);
  });

  it.each([
    [null], [[]], ["dark"], [{ appearance: null }], [{ appearance: { theme: "sepia" } }], [{ general: { language: "" } }],
    [{ models: { defaultProvider: " " } }], [{ models: { accessToken: "not-a-real-token" } }], [{ models: { taskOverrides: { other: "codex" } } }],
    [{ models: { monthlyBudgetUsd: -1 } }], [{ models: { monthlyBudgetUsd: NaN } }], [{ advanced: { daemonPort: 47821.5 } }],
    [{ connections: { captureIntervalSec: 0 } }], [{ connections: { repriseCaptureEnabled: "true" } }], [{ privacy: { excludeApps: "Notes" } }],
    [{ privacy: { excludeApps: [3] } }], [{ constructor: {} }], [JSON.parse('{"__proto__":{"theme":"dark"}}')],
  ])("refuses %j", (raw) => {
    expect(() => validateSettingsPatch(raw)).toThrow(TypeError);
    expect(() => updateSettings(db, raw)).toThrow(TypeError);
    expect(storedKeys()).toEqual([]);
  });

  it("refuses the whole change when nothing obeys one of the settings yet", () => {
    expect(() => updateSettings(db, { appearance: { theme: "dark" }, privacy: { gateStrictness: "standard" } })).toThrow("privacy.gateStrictness cannot be changed yet");
    expect(getSettings(db)).toEqual(defaults);
    const all = settingPaths(defaults);
    expect([...STAGED_SETTINGS].filter((path) => !all.includes(path))).toEqual([]);
  });

  it("merges per-task choices and replaces lists", () => {
    const next = mergeSettings(defaults, { models: { taskOverrides: { coding: "claude" }, providerPriority: ["claude"], monthlyBudgetUsd: 12.5 } });
    expect(next.models).toMatchObject({ taskOverrides: { chat: "", coding: "claude" }, providerPriority: ["claude"], monthlyBudgetUsd: 12.5 });
    expect(defaults.models.taskOverrides.coding).toBe("");
  });

  it("falls back to the default for a stored value this version does not know", () => {
    db.setSetting("appearance.theme", "sepia");
    db.setSetting("privacy.excludeApps", "Notes");
    expect(getSettings(db)).toEqual(defaults);
  });

  it("moves the choices that older versions stored, once", () => {
    db.setSetting("security.exclusionRules", { excludeApps: ["Diary"], excludeNotifications: { apps: [], keywords: ["code"] } });
    db.setSetting("memory.active", "llm-wiki");
    db.setSetting("reprise.enabled", true);
    db.setSetting("memory.connectedDirs", { "llm-wiki": "/notes" });
    moveOldSettings(db);
    const moved = getSettings(db);
    expect(moved).toMatchObject({
      memory: { activeSystem: "llm-wiki" }, connections: { repriseCaptureEnabled: true },
      privacy: { excludeApps: ["Diary"], excludeNotificationApps: [], excludeNotificationKeywords: ["code"] },
    });
    expect(db.getSetting("memory.connectedDirs")).toEqual({ "llm-wiki": "/notes" });
    updateSettings(db, { memory: { activeSystem: "memory-forest" } });
    moveOldSettings(db);
    expect(getSettings(db).memory.activeSystem).toBe("memory-forest");
  });

  it("lets outside agents change only how Solum looks", () => {
    expect(settingPaths(defaults).filter(isAgentWritable)).toEqual(Object.keys(defaults.appearance).map((field) => `appearance.${field}`));
  });
});

it("activates and persists the validated timeline shortcut in SQLite across reopening", () => {
  expect(STAGED_SETTINGS.has("general.globalShortcut")).toBe(false);
  updateSettings(db, { general: { globalShortcut: "Control+Alt+T" } });
  expect(db.getSetting("general.globalShortcut")).toBe("Control+Alt+T");
  db.close(); db = new OneDb({ workspaceDir: dir });
  expect(getSettings(db).general.globalShortcut).toBe("Control+Alt+T");
  expect(() => updateSettings(db, { general: { globalShortcut: "Ctrl++" }, appearance: { theme: "dark" } })).toThrow();
  expect(getSettings(db).general.globalShortcut).toBe("Control+Alt+T");
  expect(getSettings(db).appearance.theme).toBe(defaults.appearance.theme);
});
