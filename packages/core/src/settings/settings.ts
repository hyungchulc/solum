import { MEMORY_BACKEND_ID_PATTERN } from "../memory/memoryManifest.js";
import { DEFAULT_EXCLUSION_RULES } from "../security/ingestFilter.js";
import type { ExclusionRules, RetrievalConfig, SettingsPatch, SettingsSection, SolumSettings } from "../types.js";

export const DEFAULT_RETRIEVAL_CONFIG: RetrievalConfig = {
  mode: "hybrid", weights: { keyword: 0.45, vector: 0.35, hierarchy: 0.2 }, topK: 10, rerank: true,
};

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  "general", "appearance", "models", "memory", "connections", "scheduler", "privacy", "usage", "advanced",
];

export const DEFAULT_SOLUM_SETTINGS: SolumSettings = {
  general: { launchAtLogin: false, defaultLandingView: "Home", globalShortcut: "CommandOrControl+Shift+Space", quickCaptureShortcut: "CommandOrControl+Shift+C", language: "system" },
  appearance: { theme: "system", accent: "blue", density: "comfortable", sidebarDefaultOpen: true, inspectorDefaultOpen: true, reducedMotion: false },
  models: { routingMode: "auto", defaultProvider: "codex", openaiAuthMode: "codex-cli", reasoningEffort: "medium", providerPriority: ["codex", "claude", "grok", "agy", "cursor-agent", "ollama"], taskOverrides: { chat: "", coding: "", analysis: "", quick_lookup: "", local_private: "ollama" }, monthlyBudgetUsd: 0, autoFallbackOnRateLimit: true },
  memory: { activeSystem: "memory-forest", autoIndexCaptures: true, requireApprovalForUpperLayers: true, defaultSearchLimit: 20, timelineWindowDays: 30, retrieval: structuredClone(DEFAULT_RETRIEVAL_CONFIG) },
  connections: { mcpServerEnabled: true, mcpHttpEnabled: true, repriseCaptureEnabled: false, captureIntervalSec: 10, tailscaleBridgeEnabled: false, enabledChannels: [] },
  scheduler: { enabled: true, singleOwnerEnforcement: true, nightlyMaintenanceHour: 3, runRetrievalEval: true, runAnswerEval: true },
  privacy: { gateStrictness: "strict", flagSuspiciousDirectives: true, auditAllDecisions: true, excludeApps: [...DEFAULT_EXCLUSION_RULES.excludeApps], excludeNotificationApps: [...DEFAULT_EXCLUSION_RULES.excludeNotifications.apps], excludeNotificationKeywords: [...DEFAULT_EXCLUSION_RULES.excludeNotifications.keywords] },
  usage: { trackUsage: true, showCompactIndicator: true, showEstimatedBadges: true, quotaWarningThresholdPct: 80, resetDayOfMonth: 1 },
  advanced: { daemonPort: 47821, logLevel: "info", dataRetentionDays: 365, developerMode: false },
};

const enums: Record<string, readonly string[]> = {
  "general.defaultLandingView": ["Home", "One DB", "Memory", "Scheduler", "Connections", "Security"],
  "general.language": ["system", "en", "ko"],
  "appearance.theme": ["light", "dark", "system"],
  "appearance.accent": ["blue", "purple", "pink", "orange", "green", "graphite"],
  "appearance.density": ["compact", "comfortable", "spacious"],
  "models.routingMode": ["auto", "manual"],
  "models.openaiAuthMode": ["codex-cli", "chatgpt-oauth"],
  "models.reasoningEffort": ["low", "medium", "high"],
  "memory.retrieval.mode": ["hybrid", "keyword", "vector", "hierarchy"],
  "privacy.gateStrictness": ["strict", "standard"],
  "advanced.logLevel": ["error", "warn", "info", "debug"],
};
// Inclusive ranges. Budgets and retrieval weights allow fractions.
const ranges: Record<string, readonly [number, number]> = {
  "models.monthlyBudgetUsd": [0, 1_000_000], "memory.defaultSearchLimit": [1, 1000],
  "memory.retrieval.topK": [1, 100],
  "memory.retrieval.weights.keyword": [0, 1], "memory.retrieval.weights.vector": [0, 1],
  "memory.retrieval.weights.hierarchy": [0, 1],
  "memory.timelineWindowDays": [1, 3650], "connections.captureIntervalSec": [1, 86400],
  "scheduler.nightlyMaintenanceHour": [0, 23], "usage.quotaWarningThresholdPct": [1, 100],
  "usage.resetDayOfMonth": [1, 31], "advanced.daemonPort": [1, 65535], "advanced.dataRetentionDays": [1, 36500],
};

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

/** Allowlist every field; OAuth credentials and non-OpenAI auth settings have no schema entry. */
export function validateSettingsPatch(raw: unknown): SettingsPatch {
  function validate(value: unknown, template: unknown, path: string): unknown {
    if (Array.isArray(template)) {
      if (!Array.isArray(value) || value.length > 1000 || value.some(item => typeof item !== "string" || !item.trim() || item.length > 256)) {
        throw new TypeError(`${path} must be a list of non-empty strings (maximum 1000).`);
      }
      return [...new Set(value.map(item => (item as string).trim()))];
    }
    if (object(template)) {
      if (!object(value)) throw new TypeError(`${path || "Settings"} must be an object.`);
      const result: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(value)) {
        if (!Object.hasOwn(template, key)) throw new TypeError(`Unknown setting: ${path ? path + "." : ""}${key}. Only OpenAI supports an auth mode; other providers use their official CLI login.`);
        result[key] = validate(child, template[key], path ? `${path}.${key}` : key);
      }
      return result;
    }
    if (typeof value !== typeof template) throw new TypeError(`${path} must be a ${typeof template}.`);
    if (typeof value === "string") {
      if ((path === "memory.activeSystem" && !MEMORY_BACKEND_ID_PATTERN.test(value)) || value.length > 256 || (enums[path] && !enums[path]!.includes(value))) throw new TypeError(`Invalid value for ${path}.`);
      if (path === "models.defaultProvider" && !value.trim()) throw new TypeError(`${path} must not be empty.`);
    }
    if (typeof value === "number") {
      const [min, max] = ranges[path]!;
      const fractional = path === "models.monthlyBudgetUsd" || path.startsWith("memory.retrieval.weights.");
      if (!Number.isFinite(value) || value < min || value > max || (!fractional && !Number.isInteger(value))) {
        throw new RangeError(`${path} must be ${fractional ? "a number" : "an integer"} from ${min} to ${max}.`);
      }
    }
    return value;
  }
  return validate(raw, DEFAULT_SOLUM_SETTINGS, "") as SettingsPatch;
}

export function mergeSettings(current: SolumSettings, patch: SettingsPatch): SolumSettings {
  const valid = validateSettingsPatch(patch);
  const next = structuredClone(current);
  for (const section of SETTINGS_SECTIONS) {
    Object.assign(next[section], valid[section]);
  }
  next.models.taskOverrides = { ...current.models.taskOverrides, ...valid.models?.taskOverrides };
  next.memory.retrieval = {
    ...current.memory.retrieval, ...valid.memory?.retrieval,
    weights: { ...current.memory.retrieval.weights, ...valid.memory?.retrieval?.weights },
  };
  return structuredClone(next);
}

export function settingsToExclusionRules(settings: SolumSettings): ExclusionRules {
  return { excludeApps: [...settings.privacy.excludeApps], excludeNotifications: {
    apps: [...settings.privacy.excludeNotificationApps], keywords: [...settings.privacy.excludeNotificationKeywords],
  } };
}
