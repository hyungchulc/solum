import type { ModelRole, SolumSettings } from "../types.js";
import { APPLE_MODEL } from "../models/modelsHere.js";
import { DEFAULT_SOLUM_SETTINGS, MODEL_ROLES } from "./settings.js";

// The desktop app imports this file too, so nothing here may need Node at run time.

type Models = SolumSettings["models"];

export const PRESETS = ["best", "balanced", "more", "all", "here"] as const;
export type Preset = typeof PRESETS[number];

/** Aliases that Claude documents for its newest models. No other program has names that stay, so the user fills those in. */
const withNames = ({ tierModels }: Models): Models["tierModels"] => ({ ...tierModels, claude: { light: "haiku", top: "opus", ...tierModels.claude } });

/** What switching to Auto changes. Someone who had Auto before keeps it as it was until they choose this. */
export const startAuto = (models: Models) => ({ autoDifficulty: true, tierModels: withNames(models) });

const isHere = (id: string) => id === "ollama" || id === APPLE_MODEL || id === "solum-local";
const byRole = <T>(make: (role: ModelRole) => T) => Object.fromEntries(MODEL_ROLES.map((role) => [role, make(role)])) as Record<ModelRole, T>;

/**
 * The settings that a preset fills in, whole. It keeps the models that the user picked for a role, the order, the reserves and all
 * limits. Only "here" takes away what leads out of this computer, and only then do the others bring the usual order back.
 */
export function presetSettings(preset: Preset, models: Models): Partial<Models> {
  const range = (min: Models["roles"]["chat"]["min"], max: Models["roles"]["chat"]["max"]) => byRole((role) => ({ ...models.roles[role], min, max }));
  const providerPriority = models.providerPriority.some((id) => !isHere(id)) ? models.providerPriority : DEFAULT_SOLUM_SETTINGS.models.providerPriority;
  switch (preset) {
    case "best": return { routingMode: "auto", ...startAuto(models), reasoningEffort: "high", roles: range("top", "top"), providerPriority };
    case "balanced": return { routingMode: "auto", ...startAuto(models), reasoningEffort: "auto", roles: range("light", "top"), providerPriority };
    case "more": return { routingMode: "auto_quota", ...startAuto(models), quotaTurns: true, reasoningEffort: "auto", roles: range("light", "standard"), providerPriority };
    case "all": return { routingMode: "quota", quotaTurns: false, reasoningEffort: "auto", roles: range("light", "top"), providerPriority };
    // "ollama" stands for the models that run on this computer. One by its name can be on a server.
    case "here": return {
      // The one of the Mac only where the user has it in the list already.
      routingMode: "auto", providerPriority: ["ollama", ...models.providerPriority.filter((id) => id === APPLE_MODEL)], taskOverrides: byRole((role) => isHere(models.taskOverrides[role]) ? models.taskOverrides[role] : ""),
      roles: byRole((role) => ({ ...models.roles[role], order: models.roles[role].order.filter(isHere) })),
    };
  }
}

/** The order of the keys says nothing. */
const text = (value: unknown): string => JSON.stringify(value, (_, item: unknown) => item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : 1)) : item);

/** The part of a preset that is not so already. */
export const presetChanges = (preset: Preset, models: Models): Partial<Models> =>
  Object.fromEntries(Object.entries(presetSettings(preset, models)).filter(([key, value]) => text(value) !== text(models[key as keyof Models])));

/** The preset that the settings are the same as. Undefined for settings of the user's own. */
export const presetOf = (models: Models): Preset | undefined => PRESETS.find((preset) => !Object.keys(presetChanges(preset, models)).length);
