import type { OneDb } from "../db/oneDb.js";
import { cleanExclusionRules, DEFAULT_EXCLUSION_RULES } from "../security/ingestFilter.js";
import type { ExclusionRules } from "../types.js";

export const THEMES = ["system", "light", "dark"] as const;
export const ACCENTS = ["blue", "purple", "pink", "orange", "green", "graphite"] as const;
export const DENSITIES = ["comfortable", "compact"] as const;

export const TASKS = ["quick", "chat", "coding", "analysis"] as const;
export type ModelTask = (typeof TASKS)[number];

export interface Settings {
  "appearance.theme": (typeof THEMES)[number];
  "appearance.accent": (typeof ACCENTS)[number];
  "appearance.density": (typeof DENSITIES)[number];
  /** The chat model used when a request names none. */
  "models.default": string;
  /** The models Auto may ask, in the user's order. Each one receives messages and notes, so the list starts empty. */
  "models.auto.order": string[];
  /** The model Auto asks first for a kind of task. */
  "models.auto.byTask": Partial<Record<ModelTask, string>>;
  /** Auto stops asking a model once its reported cost this month reaches this. */
  "models.monthlyBudgetUsd": Record<string, number>;
  "security.exclusionRules": ExclusionRules;
}

export type SettingKey = keyof Settings;
/** Null puts a setting back to its default. */
export type SettingsPatch = { [K in SettingKey]?: Settings[K] | null };

interface Definition<T> {
  fallback: T;
  /** Returns the value to store, or throws a TypeError. */
  parse(value: unknown): T;
  /** Whether an outside agent may change it. Anything that affects privacy, trust or cost is the user's alone. */
  agentWritable?: boolean;
}

const choice = <T extends string>(allowed: readonly T[], fallback: T): Definition<T> => ({
  fallback,
  agentWritable: true,
  parse(value) {
    if (!allowed.includes(value as T)) throw new TypeError(`must be one of: ${allowed.join(", ")}`);
    return value as T;
  },
});

function modelId(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new TypeError("must be a model id");
  return value.trim();
}

function autoModelId(value: unknown): string {
  const id = modelId(value);
  if (id === "auto") throw new TypeError("must not contain Auto itself");
  return id;
}

function record<T>(value: unknown, parse: (item: unknown, key: string) => T): Record<string, T> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError("must be an object");
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, parse(item, key)]));
}

const DEFINITIONS: { [K in SettingKey]: Definition<Settings[K]> } = {
  "appearance.theme": choice(THEMES, "system"),
  "appearance.accent": choice(ACCENTS, "blue"),
  "appearance.density": choice(DENSITIES, "comfortable"),
  "models.default": { fallback: "solum-local", parse: modelId },
  "models.auto.order": {
    fallback: [],
    parse(value) {
      if (!Array.isArray(value)) throw new TypeError("must be a list of model ids");
      return [...new Set(value.map(autoModelId))];
    },
  },
  "models.auto.byTask": {
    fallback: {},
    parse: (value) => record(value, (id, task) => {
      if (!TASKS.includes(task as ModelTask)) throw new TypeError(`must use only these tasks: ${TASKS.join(", ")}`);
      return autoModelId(id);
    }),
  },
  "models.monthlyBudgetUsd": {
    fallback: {},
    parse: (value) => record(value, (amount) => {
      if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) throw new TypeError("must hold amounts of 0 or more");
      return amount;
    }),
  },
  "security.exclusionRules": { fallback: DEFAULT_EXCLUSION_RULES, parse: cleanExclusionRules },
};

export const SETTING_KEYS = Object.keys(DEFINITIONS) as SettingKey[];

function definition(key: string): Definition<unknown> {
  if (!Object.hasOwn(DEFINITIONS, key)) throw new TypeError(`Unknown setting: ${key}`);
  return DEFINITIONS[key as SettingKey];
}

export const isAgentWritable = (key: string) => definition(key).agentWritable === true;

function parse(key: string, value: unknown): unknown {
  const { parse } = definition(key);
  try {
    return parse(value);
  } catch (error) {
    throw new TypeError(`${key} ${(error as Error).message}`);
  }
}

/** Reads from the database every time, so a change applies at once, also in other processes on the workspace. */
export function getSetting<K extends SettingKey>(db: OneDb, key: K): Settings[K] {
  const stored = db.getSetting(key);
  if (stored !== null) {
    try {
      return parse(key, stored) as Settings[K];
    } catch {
      // Another version of Solum may have stored a value this one does not know.
    }
  }
  return structuredClone(DEFINITIONS[key].fallback) as Settings[K];
}

export function getSettings(db: OneDb): Settings {
  return Object.fromEntries(SETTING_KEYS.map((key) => [key, getSetting(db, key)])) as unknown as Settings;
}

/** Applies every change or, when one of them is invalid, none. */
export function updateSettings(db: OneDb, patch: Record<string, unknown>): Settings {
  const changes = Object.entries(patch).map(([key, value]) => {
    definition(key);
    return [key, value === null ? null : parse(key, value)] as const;
  });
  db.transaction(() => {
    for (const [key, value] of changes) db.setSetting(key, value);
  });
  return getSettings(db);
}
