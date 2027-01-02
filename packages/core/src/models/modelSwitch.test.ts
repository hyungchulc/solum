import { expect, it } from "vitest";
import { DEFAULT_SOLUM_SETTINGS, mergeSettings } from "../settings/settings.js";
import type { SettingsPatch } from "../types.js";
import { modelSwitches } from "./modelSwitch.js";

const of = (models: SettingsPatch["models"], modelId: string, fast = false) => modelSwitches(mergeSettings(DEFAULT_SOLUM_SETTINGS, { models }).models, { modelId, fast });

it("puts a new model where the chosen default model and those of the roles stand, and keeps Fast only when the new one has it", () => {
  expect(of({ defaultProvider: "codex/gpt-a", taskOverrides: { coding: "codex/gpt-b", writing: "codex/gpt-a" } }, "codex/gpt-c")).toEqual([
    { from: "codex/gpt-a", to: "codex/gpt-c", places: ["default", "writing"] }, { from: "codex/gpt-b", to: "codex/gpt-c", places: ["coding"] },
  ]);
  expect(of({ defaultProvider: "codex/gpt-a/fast" }, "codex/gpt-c", true)).toMatchObject([{ to: "codex/gpt-c/fast" }]);
  expect(of({ defaultProvider: "codex/gpt-a/fast" }, "codex/gpt-c")).toMatchObject([{ to: "codex/gpt-c" }]);
  // The program's own choice is a model of that provider too.
  expect(of({ defaultProvider: "codex" }, "codex/gpt-c")).toMatchObject([{ from: "codex", places: ["default"] }]);
  // One of another provider says which one it would replace.
  expect(of({ defaultProvider: "claude" }, "ollama/new:8b", true)).toEqual([{ from: "claude", to: "ollama/new:8b", places: ["default"] }]);
  expect(of({ defaultProvider: "codex/gpt-c" }, "codex/gpt-c")).toEqual([]);
});

it("looks only at the roles with Quota, once for each model that stands there, and never at the private one", () => {
  const taskOverrides = { chat: "codex/gpt-a", coding: "codex/gpt-a", writing: "codex/gpt-b", analysis: "claude", local_private: "ollama/a:8b" };
  expect(of({ routingMode: "quota", defaultProvider: "codex/gpt-z", taskOverrides }, "codex/gpt-c")).toEqual([
    { from: "codex/gpt-a", to: "codex/gpt-c", places: ["chat", "coding"] }, { from: "codex/gpt-b", to: "codex/gpt-c", places: ["writing"] },
  ]);
  expect(of({ routingMode: "quota", taskOverrides }, "ollama/new:8b")).toEqual([]);
});
