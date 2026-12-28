import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { DEFAULT_EXCLUSION_RULES } from "../security/ingestFilter.js";
import { getSetting, getSettings, isAgentWritable, SETTING_KEYS, updateSettings } from "./settings.js";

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

const defaults = {
  "appearance.theme": "system",
  "appearance.accent": "blue",
  "appearance.density": "comfortable",
  "models.default": "solum-local",
  "models.auto.order": [],
  "models.auto.byTask": {},
  "models.monthlyBudgetUsd": {},
  "security.exclusionRules": DEFAULT_EXCLUSION_RULES,
};

describe("settings", () => {
  it("starts from defaults that callers cannot change", () => {
    getSetting(db, "security.exclusionRules").excludeApps.length = 0;
    expect(getSettings(db)).toEqual(defaults);
  });

  it("applies changes at once to another process on the workspace, and keeps them", () => {
    const other = new OneDb({ workspaceDir: dir });
    const changed = { ...defaults, "appearance.theme": "dark", "models.default": "codex" };
    expect(updateSettings(db, { "appearance.theme": "dark", "models.default": " codex " })).toEqual(changed);
    expect(getSettings(other)).toEqual(changed);
    expect(updateSettings(other, { "appearance.theme": null })["appearance.theme"]).toBe("system");
    expect(getSetting(db, "appearance.theme")).toBe("system");
    other.close();
  });

  it("cleans exclusion rules", () => {
    const rules = { excludeApps: [" Notes ", "", "Notes"], excludeNotifications: { apps: [], keywords: ["x"] } };
    expect(updateSettings(db, { "security.exclusionRules": rules })["security.exclusionRules"])
      .toEqual({ excludeApps: ["Notes"], excludeNotifications: { apps: [], keywords: ["x"] } });
  });

  it("saves nothing when one of the changes is invalid", () => {
    for (const [key, value] of [
      ["appearance.accent", "teal"], ["models.default", " "], ["models.auto.order", ["claude", "auto"]],
      ["models.auto.byTask", { poetry: "claude" }], ["models.monthlyBudgetUsd", { claude: -1 }], ["security.exclusionRules", { excludeApps: "Notes" }],
      ["security.gate", "off"], ["constructor", null],
    ] as const) {
      expect(() => updateSettings(db, { "appearance.theme": "dark", [key]: value }), key).toThrow(TypeError);
      expect(() => updateSettings(db, { [key]: value }), key).toThrow(key);
    }
    expect(getSettings(db)).toEqual(defaults);
  });

  it("falls back to the default for a stored value this version does not know", () => {
    db.setSetting("appearance.theme", "sepia");
    db.setSetting("security.exclusionRules", { excludeApps: "Notes" });
    expect(getSettings(db)).toEqual(defaults);
  });

  it("lets outside agents change only how Solum looks", () => {
    expect(SETTING_KEYS.filter(isAgentWritable)).toEqual(["appearance.theme", "appearance.accent", "appearance.density"]);
  });
});
