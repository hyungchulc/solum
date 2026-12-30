import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import type { SettingsPatch } from "../types.js";
import { PRESETS, presetChanges, presetOf, startAuto } from "./presets.js";
import { DEFAULT_SOLUM_SETTINGS as defaults, getSettings, mergeSettings, updateSettings } from "./settings.js";

const apply = (settings = defaults, ...presets: typeof PRESETS[number][]) =>
  presets.reduce((current, preset) => mergeSettings(current, { models: presetChanges(preset, current.models) } as SettingsPatch), settings);

describe("presets", () => {
  it("fill in ordinary settings, and any later change makes them the user's own", () => {
    expect(presetOf(defaults.models)).toBeUndefined();
    for (const preset of PRESETS) {
      const settings = apply(defaults, preset);
      expect(presetOf(settings.models)).toBe(preset);
      expect(presetChanges(preset, settings.models)).toEqual({});
      expect(presetOf(mergeSettings(settings, { models: { roles: { coding: { max: "light", min: "light" } } } }).models)).toBe(preset === "here" ? "here" : undefined);
      expect(presetOf(mergeSettings(settings, { models: { routingMode: "manual" } }).models)).toBeUndefined();
    }
  });

  it("keep the user's models, order, names, reserves and limits, but nothing that leads out of this computer when that is the wish", () => {
    const own = mergeSettings(defaults, { models: {
      providerPriority: ["claude", "ollama"], taskOverrides: { coding: "codex", summary: "ollama", chat: "ollama/big:cloud" }, tierModels: { claude: { light: "sonnet" } }, reserves: { claude: 30 },
      tokenLimits: { codex: 5 }, monthlyBudgetUsd: 3, autoFallbackOnRateLimit: false, roles: { chat: { order: ["codex", "ollama"], effort: "max" } },
    } });
    const kept = apply(own, "best", "more", "all", "balanced").models;
    expect(kept).toEqual({ ...own.models, routingMode: "auto", autoDifficulty: true, tierModels: { claude: { light: "sonnet", top: "opus" } } });
    const here = apply(own, "here").models;
    expect(here).toMatchObject({ routingMode: "auto", providerPriority: ["ollama"], taskOverrides: { coding: "", summary: "ollama", chat: "" }, monthlyBudgetUsd: 3 });
    expect(here.roles.chat).toEqual({ effort: "max", min: "light", max: "top", order: ["ollama"] });
    expect(apply(own, "here", "balanced").models.providerPriority).toEqual(defaults.models.providerPriority);
  });
});

describe("the settings of models", () => {
  it("leave Auto as it was for whoever has it, and let only a new choice go by how hard a message is", () => {
    const dir = mkdtempSync(join(tmpdir(), "solum-presets-")), db = new OneDb({ workspaceDir: dir });
    try {
      // As an earlier version has stored them.
      db.setSetting("models.routingMode", "auto");
      db.setSetting("models.taskOverrides", { chat: "claude", coding: "", analysis: "", quick_lookup: "", local_private: "" });
      db.setSetting("models.reasoningEffort", "low");
      expect(getSettings(db).models).toEqual({ ...defaults.models, routingMode: "auto", reasoningEffort: "low", taskOverrides: { ...defaults.models.taskOverrides, chat: "claude" } });
      expect(updateSettings(db, { models: { ...startAuto(getSettings(db).models), roles: { coding: { min: "standard" } } } }).models)
        .toMatchObject({ autoDifficulty: true, tierModels: { claude: { light: "haiku", top: "opus" } }, roles: { coding: { effort: "", min: "standard", max: "top", order: [] }, chat: { min: "light" } } });
      expect(updateSettings(db, { models: { roles: { coding: { effort: "max" } } } }).models.roles.coding).toMatchObject({ effort: "max", min: "standard" });
    } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
  });

  it("save another setting although a range that was stored makes no sense", () => {
    const broken = structuredClone(defaults);
    Object.assign(broken.models.roles.coding, { min: "top", max: "light" });
    expect(mergeSettings(broken, { appearance: { theme: "dark" } }).appearance.theme).toBe("dark");
    expect(mergeSettings(broken, { models: { roles: { chat: { min: "standard" } } } }).models.roles.chat.min).toBe("standard");
    expect(() => mergeSettings(broken, { models: { roles: { coding: { effort: "low" } } } })).toThrow("weakest");
  });

  it.each<[string, unknown]>([
    ["an option in place of a name", { tierModels: { claude: { top: "--dangerously-skip-permissions" } } }], ["a name with a space", { tierModels: { codex: { top: "a -c b" } } }],
    ["a strength that there is not", { tierModels: { claude: { best: "opus" } } }], ["a model that can cost more than the plan", { tierModels: { claude: { top: "claude-fable-5" } } }],
    ["one of these by a name without a dash", { tierModels: { claude: { top: "fable5" } } }],
    ["the long context by its name", { tierModels: { claude: { top: "opus[1m]" } } }],
    ["a floor above the ceiling", { roles: { coding: { min: "top", max: "light" } } }], ["a role that there is not", { roles: { painting: { min: "top" } } }],
    ["a level that there is not", { roles: { coding: { effort: "ultra" } } }], ["another mode", { routingMode: "smart" }], ["all of it as a reserve", { reserves: { claude: 100 } }],
    ["half a token", { dailyTokenLimits: { claude: 0.5 } }],
  ])("refuse %s", (_, models) => {
    expect(() => mergeSettings(defaults, { models } as SettingsPatch)).toThrow(TypeError);
  });

  it("keep no entry that says what holds anyway", () => {
    const set = mergeSettings(defaults, { models: { reserves: { claude: 0, codex: 10 }, dailyTokenLimits: { codex: 5 }, tierModels: { claude: { top: "opus" }, codex: { light: "" } } } });
    expect(set.models).toMatchObject({ reserves: { claude: 0 }, dailyTokenLimits: { codex: 5 }, tierModels: { claude: { top: "opus" } } });
    expect(set.models.reserves).not.toHaveProperty("codex");
    expect(mergeSettings(set, { models: { reserves: { claude: 10 }, dailyTokenLimits: { codex: 0 }, tierModels: { claude: { top: "" } } } }).models).toEqual(defaults.models);
  });
});
