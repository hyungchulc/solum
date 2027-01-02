import { CAPTION_LANGUAGES } from "../captions/captions.js";
import type { OneDb } from "../db/oneDb.js";
import { VIEW_MODES } from "../db/recordViews.js";
import { languageFor, LANGUAGES, type Language } from "../languages.js";
import { zoneOffset } from "../scheduler/cron.js";
import { DEFAULT_EXCLUSION_RULES } from "../security/ingestFilter.js";
import type { Effort, ExclusionRules, ModelRole, RoleSettings, SettingsPatch, SettingsSection, SolumSettings, Tier } from "../types.js";
import { isTakenShortcut, isValidShortcut, normalizeShortcut, shortcutsClash } from "../shortcuts/shortcuts.js";
import { programIn } from "../models/accountIds.js";
import { OPENCODE_LEARNS, OPENCODE_TERMS_VERSION } from "../models/openCodeTerms.js";
import { PROGRAMS } from "../models/programNames.js";
import { DEFAULT_MEANING_SOURCES, MEANING_SOURCES, OPENAI_EMBEDDING_MODEL_IDS } from "../memory/meaningOptions.js";
import { told } from "../texts.js";
import { normalizeAccent } from "./accent.js";
import { ASSISTANT_ICONS, normalizeAssistantName } from "./assistantIdentity.js";

// The desktop app imports this file too, so nothing here may need Node at run time.

export const TIERS: readonly Tier[] = ["light", "standard", "top"];
export const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];
export const MODEL_ROLES: readonly ModelRole[] = ["chat", "coding", "analysis", "quick_lookup", "summary", "writing", "local_private"];
/** What Solum leaves of a plan where the user has not said how much, in percent. */
export const DEFAULT_RESERVE = 10;
/** Aliases that Claude documents for its newest models. No other program has names that stay, so the user fills those in. */
export const KNOWN_TIERS: SolumSettings["models"]["tierModels"] = { claude: { light: "haiku", top: "opus" } };

/** Every model id that stands for a choice by Solum. "auto_quota" comes only from what earlier versions have stored. */
export const CHOOSING_MODELS = ["auto", "quota", "auto_quota"] as const;
export const isChoosing = (modelId: string): modelId is typeof CHOOSING_MODELS[number] => (CHOOSING_MODELS as readonly string[]).includes(modelId);
/** In the chat, Solum chooses by what is left of each plan and by nothing else. */
export const chatModel = (modelId: string): string => isChoosing(modelId) ? "quota" : modelId;
/** For a worker or a job, it goes by the work too. */
export const workModel = (modelId: string): string => isChoosing(modelId) ? "auto" : modelId;
/** Whom a message without a model of its own goes to. */
export const defaultModelOf = ({ routingMode, defaultProvider }: Pick<SolumSettings["models"], "routingMode" | "defaultProvider">): string =>
  routingMode === "manual" ? defaultProvider : "quota";

const perRole = <T>(make: () => T) => Object.fromEntries(MODEL_ROLES.map((role) => [role, make()])) as Record<ModelRole, T>;

export const DEFAULT_SOLUM_SETTINGS: SolumSettings = {
  general: {
    assistantName: "", assistantIcon: "solum",
    defaultLandingView: "Dashboard", globalShortcut: "CommandOrControl+Shift+Space",
    quickCaptureShortcut: "CommandOrControl+Shift+C", meetingShortcut: "CommandOrControl+Shift+M", captionsShortcut: "CommandOrControl+Shift+L",
    answerShortcut: "CommandOrControl+Shift+A", freezeShortcut: "Control+Shift+X", answerPauseMs: 2500, language: "system", noticePopups: true, noticeBadge: true, personalTouches: true, awakeForTasks: false,
    // Nobody is asked for a newer version, and none is put in place, before the user wants it.
    updateCheck: false, updateInstall: false, updateChannel: "stable",
    dueReminders: true, dueDayHour: 9, dueTaskLeadMin: 0, dueEventLeadMin: 10,
    // The sound leaves this computer, and a message goes without being read first, only once the user says so.
    voiceShortcut: "CommandOrControl+D", voiceLanguage: "", voiceSendOnRelease: false, voiceElsewhere: false,
    // An answer is private until the user wants everybody in the room to hear it.
    voiceAnswers: false, voiceAnswerVoice: "", voiceAnswerSpeed: "normal",
    // Nothing is heard, read or inserted in another app before the user turns it on, and no text of a model lands there unseen.
    quickWrite: false, quickWriteDictateShortcut: "Control+Shift+D", quickWriteAskShortcut: "Control+Shift+W", quickWriteTypeShortcut: "Control+Shift+T",
    quickWriteCleanUp: false, quickWriteContext: true, quickWritePreview: "always", quickWriteHistory: true,
    onboardingCompleted: false, memoryChoiceOffered: false, defaultRecordView: "last",
  },
  appearance: {
    theme: "system", accent: "blue", density: "comfortable", sidebarDefaultOpen: true, inspectorDefaultOpen: true, reducedMotion: "system", highContrast: false, textSize: "default",
    captionSize: 28, captionColor: "white", captionBackdrop: 75, captionLines: 2, captionX: 50, captionY: 90, captionSpoken: "", captionTarget: "",
  },
  models: {
    // Messages and notes leave this computer only once the user picks a program or Quota.
    routingMode: "manual", defaultProvider: "solum-local", openaiAuthMode: "codex-cli", reasoningEffort: "auto", screenAnswers: "quick",
    providerPriority: ["codex", "claude", "ollama"], providersOff: [],
    taskOverrides: perRole(() => ""), roles: perRole((): RoleSettings => ({ effort: "", min: "light", max: "top", order: [] })),
    autoTaskProposals: true, tierModels: {}, reserves: {}, quotaTurns: false,
    monthlyBudgetUsd: 0, autoFallbackOnRateLimit: true, tokenLimits: {}, dailyTokenLimits: {}, tokenCapDay: 0, tokenCapMonth: 0,
    limitWarnings: true, limitWarningPct: 80,
    // "Tell me about new models" in Settings → Models (#527). On, a check only compares free provider metadata and asks before any switch.
    newModelNotices: true,
    // Empty until the user agrees to a model whose terms say that it may learn from what is sent to it.
    learnsConsent: {},
    // Nothing goes to another model or out at another time before the user says so.
    whenOffline: "tell",
  },
  memory: {
    activeSystem: "memory-forest", autoIndexCaptures: true, defaultSearchLimit: 20, timelineWindowDays: 30,
    retrievalMode: "hybrid", keywordWeight: 60, vectorWeight: 40, hierarchyWeight: 20, rerank: true, embeddingModel: "", homePlugin: "",
    openaiEmbedding: "", openaiEmbeddingSources: [...DEFAULT_MEANING_SOURCES], openaiEmbeddingAgreed: "",
  },
  connections: {
    // A new look every 3 seconds as in Reprise, unless the person chooses another pause (#955).
    mcpServerEnabled: true, mcpHttpEnabled: true, repriseCaptureEnabled: false, captureIntervalSec: 3,
    tailscaleBridgeEnabled: false, agentTimelineEnabled: true,
  },
  // Nobody reads pages of the memory to write questions about them before the user picks who.
  scheduler: { enabled: true, timeZone: "", evalAlertPct: 0, briefModel: "", questionModel: "" },
  privacy: {
    homeLocalOnly: false, homeWebSearch: true,
    meetingAutoSummary: "solum-local",
    gateStrictness: "standard", agentAskWait: "hour", flagSuspiciousDirectives: true,
    excludeApps: DEFAULT_EXCLUSION_RULES.excludeApps,
    excludeNotificationApps: DEFAULT_EXCLUSION_RULES.excludeNotifications.apps,
    excludeNotificationKeywords: DEFAULT_EXCLUSION_RULES.excludeNotifications.keywords,
    skipSecureFields: true, scrubCaptures: true, privateMode: false, privateLocalOnly: false, privateNames: [], keepSentText: false, sentRetentionDays: 30,
    // Not asked yet: the first time a picture of the screen would go to a model outside this computer (#520).
    pictureOutside: "",
    telemetryAsked: false, telemetryShare: false, telemetryCollectionAuthorized: false,
  },
  usage: { showCompactIndicator: true, showEstimatedBadges: true, quotaWarningThresholdPct: 80, resetDayOfMonth: 1 },
  // A cap on what captures take, in GB, as Reprise kept one. Off until the user turns it on, so no workspace loses captures by default.
  advanced: { dataRetentionDays: 0, captureStorageLimitGB: 0, shrinkCapturePicturesDays: 7, soundRetentionDays: 0, trashRetentionDays: 0, versionRetentionDays: 0, backupDir: "", backupsKept: 7 },
};

export const SETTINGS_SECTIONS = Object.keys(DEFAULT_SOLUM_SETTINGS) as SettingsSection[];

/**
 * Settings that nothing obeys yet. Saving one is refused, so that no switch looks as if it worked.
 * The change that makes a setting work takes it off this list.
 */
export const STAGED_SETTINGS: ReadonlySet<string> = new Set([
  "models.openaiAuthMode",
  "privacy.telemetryCollectionAuthorized",
]);

/** How long a question of an agent can wait, from the shortest on. */
export const AGENT_ASK_WAITS = ["hour", "evening", "day"] as const satisfies readonly SolumSettings["privacy"]["agentAskWait"][];

/** What lets agents in, and lets them ask for changes. */
const AGENT_SWITCHES: ReadonlySet<string> = new Set(["connections.mcpServerEnabled", "connections.mcpHttpEnabled", "privacy.gateStrictness"]);
/** When one of them is moved, no change of an agent waits any more, so that a question from before does not count again only because it is on again. The inbox has switches of its own. */
function endAgentAsks({ sqlite }: OneDb, paths: readonly string[]) {
  if (paths.some((path) => AGENT_SWITCHES.has(path)) && sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'agent_asks'").get()) sqlite.exec("DELETE FROM agent_asks WHERE state = 'waiting' AND way <> 'inbox'");
}

/** Outside agents may change how Solum looks. Everything else can affect privacy, trust or cost. */
export const isAgentWritable = (path: string) => path.startsWith("appearance.");

const CHOICES: Record<string, readonly string[]> = {
  "general.assistantIcon": ASSISTANT_ICONS,
  "general.defaultLandingView": ["Dashboard", "Home", "One DB", "Memory", "Scheduler", "Connections", "Security"],
  "general.defaultRecordView": [...VIEW_MODES, "last"],
  "general.language": ["system", ...LANGUAGES],
  "general.voiceLanguage": ["", ...CAPTION_LANGUAGES],
  "general.voiceAnswerSpeed": ["slow", "normal", "fast", "faster"],
  "general.quickWritePreview": ["always", "long"],
  "general.updateChannel": ["stable", "beta"],
  "appearance.theme": ["light", "dark", "system"],
  "appearance.accent": ["blue", "purple", "pink", "orange", "green", "graphite"],
  "appearance.density": ["compact", "comfortable", "spacious"],
  "appearance.reducedMotion": ["system", "on", "off"],
  "appearance.textSize": ["default", "large", "larger"],
  "appearance.captionColor": ["white", "yellow", "black"],
  "appearance.captionSpoken": ["", ...CAPTION_LANGUAGES],
  "appearance.captionTarget": ["", ...CAPTION_LANGUAGES],
  "models.routingMode": ["manual", "quota"],
  "memory.retrievalMode": ["hybrid", "keyword", "vector", "hierarchy"],
  "memory.openaiEmbedding": ["", ...OPENAI_EMBEDDING_MODEL_IDS],
  "models.openaiAuthMode": ["codex-cli", "chatgpt-oauth"],
  "models.reasoningEffort": ["auto", ...EFFORTS],
  "models.screenAnswers": ["quick", "chat"],
  "models.roles.*.effort": ["", "auto", ...EFFORTS],
  "models.roles.*.min": TIERS,
  "models.roles.*.max": TIERS,
  "models.whenOffline": ["tell", "wait", "local"],
  "privacy.meetingAutoSummary": ["off","solum-local"],
  "privacy.gateStrictness": ["strict", "standard"],
  "privacy.agentAskWait": AGENT_ASK_WAITS,
  "privacy.pictureOutside": ["", "always", "text_only", "local_only", "never"],
};

/** Whether the value is one from a fixed list, so that it says nothing but which one the user picked. */
export const isChoice = (path: string, value: unknown) => typeof value === "string" && !!CHOICES[path]?.includes(value);

/** What each shortcut of the app is for. No two of them can be the same keys. */
const SHORTCUTS = {
  "general.globalShortcut": { name: "globalShortcut", taken: "This is the shortcut of the timeline. Choose another one." },
  "general.quickCaptureShortcut": { name: "quickCaptureShortcut", taken: "This is the shortcut of Quick note. Choose another one." },
  "general.meetingShortcut": { name: "meetingShortcut", taken: "This is the shortcut of recording a meeting. Choose another one." },
  "general.captionsShortcut": { name: "captionsShortcut", taken: "This is the shortcut of the captions. Choose another one." },
  "general.answerShortcut": { name: "answerShortcut", taken: "This is the shortcut of the answers in a meeting. Choose another one." },
  "general.freezeShortcut": { name: "freezeShortcut", taken: "This is the shortcut of Draw and ask. Choose another one." },
  "general.voiceShortcut": { name: "voiceShortcut", taken: "This is the shortcut of speaking in the chat. Choose another one." },
  "general.quickWriteDictateShortcut": { name: "quickWriteDictateShortcut", taken: "This is a shortcut of Quick write. Choose another one." },
  "general.quickWriteAskShortcut": { name: "quickWriteAskShortcut", taken: "This is a shortcut of Quick write. Choose another one." },
  "general.quickWriteTypeShortcut": { name: "quickWriteTypeShortcut", taken: "This is a shortcut of Quick write. Choose another one." },
} as const;
/** Without keys it is off. The others have a switch of their own. */
const CLEARABLE = new Set(["general.freezeShortcut"]);

/** Budgets and the storage cap may be fractional; the rest are whole numbers. */
const FRACTIONAL = new Set(["models.monthlyBudgetUsd", "advanced.captureStorageLimitGB"]);

/** Inclusive. All are whole numbers except the budget and the storage cap. */
export const SETTING_RANGES: Record<string, readonly [min: number, max: number]> = {
  "models.monthlyBudgetUsd": [0, 1_000_000],
  "general.answerPauseMs": [500, 15_000],
  "general.dueDayHour": [0, 23],
  "general.dueTaskLeadMin": [0, 1440],
  "general.dueEventLeadMin": [0, 1440],
  "appearance.captionSize": [12, 96],
  "appearance.captionBackdrop": [0, 100],
  "appearance.captionLines": [1, 6],
  "appearance.captionX": [0, 100],
  "appearance.captionY": [0, 100],
  /** Of each model. 0 takes the limit away. */
  "models.tokenLimits": [0, 1_000_000_000_000],
  "models.dailyTokenLimits": [0, 1_000_000_000_000],
  "models.tokenCapDay": [0, 1_000_000_000_000],
  "models.tokenCapMonth": [0, 1_000_000_000_000],
  "models.reserves": [0, 90],
  "models.limitWarningPct": [1, 100],
  "memory.defaultSearchLimit": [1, 1000],
  "memory.keywordWeight": [0, 100],
  "memory.vectorWeight": [0, 100],
  "memory.hierarchyWeight": [0, 100],
  "memory.timelineWindowDays": [1, 3650],
  "connections.captureIntervalSec": [1, 86_400],
  "usage.quotaWarningThresholdPct": [1, 100],
  "usage.resetDayOfMonth": [1, 31],
  "scheduler.evalAlertPct": [0, 100],
  "advanced.dataRetentionDays": [0, 36_500],
  /** In GB. 0 turns the cap off; a positive value is read through captureLimitBytes (0.1 to 10,000 GB). */
  "advanced.captureStorageLimitGB": [0, 10_000],
  "advanced.shrinkCapturePicturesDays": [0, 36_500],
  "privacy.sentRetentionDays": [0, 36_500],
  "advanced.soundRetentionDays": [0, 36_500],
  "advanced.trashRetentionDays": [0, 36_500],
  "advanced.versionRetentionDays": [0, 36_500],
  "advanced.backupsKept": [1, 1000],
};

function entries(value: unknown, path: string): [string, unknown][] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError(`${path} must be an object.`);
  return Object.entries(value);
}

/** Settings with a number for each provider or model. */
const BY_MODEL = new Set(["models.tokenLimits", "models.dailyTokenLimits", "models.reserves"]);

/** It becomes an argument of a program, so it can be no option of that program. */
const MODEL_NAME = /^[A-Za-z0-9][\w.:/-]{0,99}$/;

function parseTierModels(path: string, value: unknown) {
  return Object.fromEntries(entries(value, path).map(([provider, names]) => {
    if (!provider.trim() || provider.length > 200) throw new TypeError(`${path} must name providers.`);
    return [provider, Object.fromEntries(entries(names, `${path}.${provider}`).map(([tier, name]) => {
      if (!TIERS.includes(tier as Tier)) throw new TypeError(`Unknown setting: ${path}.${provider}.${tier}.`);
      const model = typeof name === "string" ? name.trim() : undefined;
      if (model === undefined || (model && !MODEL_NAME.test(model))) throw told(TypeError, "\"{name}\" is not a name of a model that Solum can pass on. Use letters, digits and . _ : / - only.", { name: String(name) });
      // Claude can bill these beyond the plan: https://code.claude.com/docs/en/model-config
      if (provider === "claude" && /fable/i.test(model)) throw told(TypeError, "Claude can charge for {name} beyond your subscription, so Solum never chooses it by itself.", { name: model });
      return [tier, model];
    }))];
  }));
}

/** Returns the value to store, or throws. The default shows which kind of value belongs there. */
function parse(path: string, value: unknown, fallback: unknown): unknown {
  if (Array.isArray(fallback)) {
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) throw new TypeError(`${path} must be a list of strings.`);
    if (path === "memory.openaiEmbeddingSources") {
      const sources = [...new Set(value.map((item: string) => item.trim()).filter(Boolean))];
      if (sources.some((source) => !(MEANING_SOURCES as readonly string[]).includes(source))) throw new TypeError(`${path} must be a list of: ${MEANING_SOURCES.join(", ")}.`);
      return MEANING_SOURCES.filter((source) => sources.includes(source));
    }
    return [...new Set(value.map((item: string) => item.trim()).filter(Boolean))];
  }
  // Any model can have one, also one that is not installed now.
  if (path === "models.tierModels") return parseTierModels(path, value);
  // Model id to the version of its terms that the user agreed to. An empty version takes the yes back.
  if (path === "models.learnsConsent") {
    return Object.fromEntries(entries(value, path).map(([id, version]) => {
      if (!id.trim() || id.length > 200) throw new TypeError(`${path} must name models.`);
      if (typeof version !== "string" || !/^[\w.:-]{0,40}$/.test(version)) throw new TypeError(`${path} must hold a version.`);
      return [id, version];
    }));
  }
  if (BY_MODEL.has(path)) {
    const [min, max] = SETTING_RANGES[path]!;
    return Object.fromEntries(entries(value, path).map(([model, tokens]) => {
      if (!model.trim() || model.length > 200) throw new TypeError(`${path} must name models.`);
      if (!Number.isInteger(tokens) || (tokens as number) < min || (tokens as number) > max) throw new TypeError(`${path} must hold whole numbers from ${min} to ${max}.`);
      return [model, tokens];
    }));
  }
  if (typeof fallback === "object") {
    return Object.fromEntries(entries(value, path).map(([key, item]) => {
      if (!Object.hasOwn(fallback!, key)) throw new TypeError(`Unknown setting: ${path}.${key}.`);
      return [key, parse(`${path}.${key}`, item, (fallback as Record<string, unknown>)[key])];
    }));
  }
  if (typeof value !== typeof fallback) throw new TypeError(`${path} must be a ${typeof fallback}.`);
  if (typeof value === "string") {
    if (path === "general.assistantName") {
      const name = normalizeAssistantName(value);
      if (name === undefined) throw new TypeError("general.assistantName must be at most 40 characters without control characters.");
      return name;
    }
    if (path === "appearance.accent") {
      const accent = normalizeAccent(value);
      if (!accent) throw new TypeError("appearance.accent must be a preset or #RRGGBB.");
      return accent;
    }
    // Earlier versions and their backups name two more ways of choosing.
    if ((path === "models.routingMode" || path === "models.defaultProvider") && isChoosing(value.trim())) return chatModel(value.trim());
    if (path === "scheduler.briefModel" && isChoosing(value.trim())) return workModel(value.trim());
    const allowed = CHOICES[path.replace(/^(models\.roles\.)\w+/, "$1*")];
    if (allowed && !allowed.includes(value)) throw new TypeError(`${path} must be one of: ${allowed.join(", ")}.`);
    if (path === "memory.activeSystem" && !/^(memory-forest|llm-wiki|custom:[a-z0-9-]+)$/.test(value)) {
      throw new TypeError(`${path} must be memory-forest, llm-wiki or custom: and the id of a memory plugin.`);
    }
    if (path === "memory.homePlugin" && value && !/^custom:[a-z0-9-]+$/.test(value)) throw new TypeError(`${path} must be custom: and the id of a memory plugin, or empty.`);
    if (path === "memory.openaiEmbeddingAgreed") {
      // Only a token of the agreement (meaningConsent) or empty; anything else is no agreement, and the engine checks which.
      if (value.length > 200 || !/^[\w.:,+-]*$/.test(value)) throw new TypeError(`${path} must be the agreement to one model and its places, or empty.`);
    }
    if (path === "scheduler.timeZone" && value.trim()) {
      try {
        zoneOffset(value.trim());
      } catch {
        throw told(TypeError, "{setting} must be a time zone such as Asia/Seoul, or empty for this computer's.", { setting: path });
      }
    }
    // It asks at night, so it is one model by name, and Solum Local writes nothing.
    if (path === "scheduler.questionModel" && value.trim() && (isChoosing(value.trim()) || value.trim() === DEFAULT_SOLUM_SETTINGS.models.defaultProvider || value.length > 200)) throw told(TypeError, "Solum cannot run the model \"{model}\".", { model: value });
    // Solum Local writes no sentences, and one that nobody can run would fail each morning.
    if (path === "scheduler.briefModel" && value.trim() && !isChoosing(value.trim()) && (value.trim() === "solum-local" || !/^[\w.:/-]{1,200}$/.test(value.trim()))) {
      throw told(TypeError, "Solum cannot run the model \"{model}\".", { model: value.trim().slice(0, 100) });
    }
    // Only this window knows which voices there are.
    if (path === "general.voiceAnswerVoice" && (value.length > 300 || /\p{Cc}/u.test(value))) throw new TypeError(`${path} must be the address of a voice.`);
    // An empty text is only an answer where the default is empty too, or where it means off.
    if (CLEARABLE.has(path) && !value.trim()) return "";
    if (fallback && !value.trim()) throw told(TypeError, "{setting} must not be empty.", { setting: path });
    if (Object.hasOwn(SHORTCUTS, path)) {
      if (!isValidShortcut(value)) throw told(TypeError, "{setting} must be a shortcut with Command, Control or Alt, such as CommandOrControl+Shift+C.", { setting: path });
      return normalizeShortcut(value)!;
    }
    return value.trim();
  }
  if (typeof value === "number") {
    const [min, max] = SETTING_RANGES[path]!;
    const whole = !FRACTIONAL.has(path);
    if (!(value >= min && value <= max) || (whole && !Number.isInteger(value))) {
      throw whole ? told(TypeError, "{setting} must be a whole number from {min} to {max}.", { setting: path, min, max })
        : new TypeError(`${path} must be a number from ${min} to ${max}.`);
    }
  }
  return value;
}

/** Checks every value and refuses unknown names, so a credential can never be stored as a setting. */
export function validateSettingsPatch(raw: unknown): SettingsPatch {
  return Object.fromEntries(entries(raw, "Settings").map(([section, fields]) => {
    if (!Object.hasOwn(DEFAULT_SOLUM_SETTINGS, section)) throw new TypeError(`Unknown setting: ${section}.`);
    const checked = parse(section, fields, DEFAULT_SOLUM_SETTINGS[section as SettingsSection]) as Record<string, unknown>;
    // Only for a new choice. One that is stored stays when Solum takes its keys later, and then goes before what Solum does with them.
    for (const [field, value] of Object.entries(checked)) {
      if (Object.hasOwn(SHORTCUTS, `${section}.${field}`) && isTakenShortcut(value as string)) throw told(TypeError, "Solum or your other apps already use this shortcut. Choose another one.");
    }
    return [section, checked];
  }));
}

const mergeRoles = (roles: Record<ModelRole, RoleSettings>, changed: Partial<Record<ModelRole, Partial<RoleSettings>>> = {}) =>
  Object.fromEntries(MODEL_ROLES.map((role) => [role, { ...roles[role], ...changed[role] }])) as Record<ModelRole, RoleSettings>;

/** Lists are replaced, everything else is merged. */
export function mergeSettings(current: SolumSettings, patch: SettingsPatch): SolumSettings {
  const valid = validateSettingsPatch(patch);
  const next = structuredClone(current);
  for (const section of SETTINGS_SECTIONS) Object.assign(next[section], valid[section]);
  for (const { name } of Object.values(SHORTCUTS)) {
    if (!valid.general?.[name]) continue;
    const other = Object.values(SHORTCUTS).find((item) => item.name !== name && shortcutsClash(next.general[name], next.general[item.name]));
    if (other) throw told(TypeError, other.taken);
  }
  const { models } = current, changed = (valid.models ?? {}) as Partial<SolumSettings["models"]>;
  next.models.taskOverrides = { ...models.taskOverrides, ...changed.taskOverrides };
  next.models.roles = mergeRoles(models.roles, changed.roles);
  for (const role of Object.keys(changed.roles ?? {}) as ModelRole[]) {
    const { min, max } = next.models.roles[role];
    if (TIERS.indexOf(min) > TIERS.indexOf(max)) throw told(TypeError, "The weakest model for a role must not be stronger than the strongest one.");
  }
  // What means the same as no entry is taken out, so that nothing is left of a model that is gone.
  const byModel = (key: "tokenLimits" | "dailyTokenLimits" | "reserves", none: number) =>
    Object.fromEntries(Object.entries({ ...models[key], ...changed[key] }).filter(([, value]) => value !== none));
  next.models.tokenLimits = byModel("tokenLimits", 0);
  next.models.dailyTokenLimits = byModel("dailyTokenLimits", 0);
  next.models.reserves = byModel("reserves", DEFAULT_RESERVE);
  next.models.learnsConsent = Object.fromEntries(Object.entries({ ...models.learnsConsent, ...changed.learnsConsent }).filter(([, version]) => version));
  next.models.tierModels = Object.fromEntries([...new Set([...Object.keys(models.tierModels), ...Object.keys(changed.tierModels ?? {})])].flatMap((id) => {
    const names = Object.entries({ ...models.tierModels[id], ...changed.tierModels?.[id] }).filter(([, name]) => name);
    return names.length ? [[id, Object.fromEntries(names)]] : [];
  }));
  return next;
}

export function settingsToExclusionRules({ privacy }: SolumSettings): ExclusionRules {
  return {
    excludeApps: privacy.excludeApps,
    excludeNotifications: { apps: privacy.excludeNotificationApps, keywords: privacy.excludeNotificationKeywords },
  };
}

/** The names in a patch, such as "appearance.theme". */
export const settingPaths = (patch: SettingsPatch) =>
  Object.entries(patch).flatMap(([section, fields]) => Object.keys(fields).map((field) => `${section}.${field}`));

/**
 * Reads the database every time, so a change applies at once, also in other processes on the workspace.
 * Only changed settings are stored, each in a row of its own, so better defaults still reach everyone else.
 */
export const getSettings = (db: Pick<OneDb, "sqlite">): SolumSettings => settingsIn(db.sqlite).settings;

/**
 * Earlier versions asked only who was on the list. Whoever stood on it from the start and was taken off stays off, and a list with
 * nothing but models on this computer lets no program be asked.
 */
function offBefore(list: readonly string[]): string[] {
  const on = new Set(list.map(programIn)), { providerPriority } = DEFAULT_SOLUM_SETTINGS.models;
  return [...new Set([...PROGRAMS.some((program) => on.has(program)) ? [] : PROGRAMS, ...providerPriority])].filter((program) => !on.has(program));
}

/** Also for a database that no engine has open. `unread` names the stored ones that this version cannot read, which are at their defaults. */
export function settingsIn(sqlite: OneDb["sqlite"]): { settings: SolumSettings; unread: string[] } {
  const unread: string[] = [], stored = new Set<string>();
  const settings = structuredClone(DEFAULT_SOLUM_SETTINGS) as unknown as Record<string, Record<string, unknown>>;
  for (const row of sqlite.prepare("SELECT key, value FROM settings").all()) {
    const [section, field] = (row.key as string).split(".") as [string, string];
    // The table also holds Solum's own notes, which are not settings.
    if (!Object.hasOwn(settings, section) || !Object.hasOwn(settings[section]!, field)) continue;
    stored.add(row.key as string);
    try {
      let saved: unknown = JSON.parse(row.value as string);
      // Versions before the three-way choice stored Reduce motion as true or false. false followed the system setting.
      if (row.key === "appearance.reducedMotion" && typeof saved === "boolean") saved = saved ? "on" : "system";
      const value = parse(row.key as string, saved, settings[section]![field]);
      const standard = settings[section]![field];
      // Another version can know fewer roles.
      settings[section]![field] = field === "taskOverrides" ? { ...standard as object, ...value as object }
        : field === "roles" ? mergeRoles(standard as SolumSettings["models"]["roles"], value as object) : value;
    } catch {
      // Another version of Solum may have stored a value this one does not know. The default stays.
      unread.push(row.key as string);
    }
  }
  if (stored.has("models.providerPriority") && !stored.has("models.providersOff")) settings.models!.providersOff = offBefore(settings.models!.providerPriority as string[]);
  return { settings: settings as unknown as SolumSettings, unread };
}

/** Whether a value is the same as what Solum starts with. Key order of two objects says nothing. */
function sameSetting(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => sameSetting(item, b[index]));
  const left = Object.entries(a as Record<string, unknown>), right = Object.entries(b as object);
  return left.length === right.length && left.every(([key, value]) => Object.hasOwn(b as object, key) && sameSetting(value, (b as Record<string, unknown>)[key]));
}

const defaultOf = (path: string): unknown => {
  const [section, field] = path.split(".") as [string, string];
  return (DEFAULT_SOLUM_SETTINGS[section as SettingsSection] as unknown as Record<string, unknown>)[field];
};

/** Whether a setting has the value that a new workspace has (#939). Such a value is no choice and stays in no row. */
export const isDefaultSetting = (path: string, value: unknown): boolean => {
  const [section, field] = path.split(".") as [string, string];
  const fields = DEFAULT_SOLUM_SETTINGS[section as SettingsSection] as unknown as Record<string, unknown> | undefined;
  return !!fields && Object.hasOwn(fields, field) && sameSetting(value, fields[field]);
};

/** What an older version can say in another way when there is no row: under another name, see `OLD_SETTINGS`, or by another setting, see `offBefore`. */
const oldNamedPaths = () => new Set([...Object.values(OLD_SETTINGS).flatMap(({ paths }) => paths), "models.providersOff"]);

/** Stores a choice, or takes its row out when the value is what Solum starts with, so that no row looks like a choice (#939). */
function storeChoice(db: OneDb, path: string, value: unknown): void {
  if (!isDefaultSetting(path, value)) { db.setSetting(path, value); return; }
  // The folder of backups is remembered beside the database too; OneDb forgets it when it is written as empty.
  if (path === "advanced.backupDir") db.setSetting(path, value);
  db.sqlite.prepare("DELETE FROM settings WHERE key = ?").run(path);
}

/** Only the fields of a patch that differ from what Solum starts with. */
function chosenFieldsOnly(patch: SettingsPatch): SettingsPatch {
  return Object.fromEntries(Object.entries(patch).flatMap(([section, fields]) => {
    const kept = Object.entries(fields as Record<string, unknown>).filter(([field, value]) => !isDefaultSetting(`${section}.${field}`, value));
    return kept.length ? [[section, Object.fromEntries(kept)]] : [];
  })) as SettingsPatch;
}

/**
 * Only a value that differs from what Solum starts with is stored, each in a row of its own. A value that is the default is taken
 * out, so that no row looks like a choice the user made and better defaults still reach everyone (#939). A setting that an older
 * name can fill stays as an explicit row even when it has the default, so that the old name of another value cannot take its place.
 */
function store(db: OneDb, patch: SettingsPatch) {
  const next = mergeSettings(getSettings(db), patch) as unknown as Record<string, Record<string, unknown>>;
  const keep = oldNamedPaths();
  for (const path of settingPaths(patch)) {
    const [section, field] = path.split(".") as [string, string];
    const value = next[section]![field];
    if (isDefaultSetting(path, value) && !keep.has(path)) storeChoice(db, path, value);
    else db.setSetting(path, value);
  }
}

/** Applies every change or, when one of them is refused, none. */
export const updateSettings = (db: OneDb, raw: unknown): SolumSettings => db.transaction(() => putSettings(db, raw));

/** The same, for a caller that holds the transaction. */
export function putSettings(db: OneDb, raw: unknown): SolumSettings {
  const patch = validateSettingsPatch(raw);
  const staged = settingPaths(patch).find((path) => STAGED_SETTINGS.has(path));
  if (staged) throw new TypeError(`${staged} cannot be changed yet, because nothing in this version uses it.`);
  store(db, patch);
  endAgentAsks(db, settingPaths(patch));
  return getSettings(db);
}

/** Puts one section, or everything, back to the defaults. That Setup is done is no choice on the General tab, so only everything takes it along.
 * With `keys` it is only those of the section, because its settings can stand on more than one page. */
export function resetSettings(db: OneDb, section?: SettingsSection, keys?: readonly string[]): SolumSettings {
  const sections = section ? [section] : SETTINGS_SECTIONS;
  const remove = db.sqlite.prepare("DELETE FROM settings WHERE key = ?");
  db.transaction(() => {
    const paths = sections.flatMap((name) => settingPaths({ [name]: DEFAULT_SOLUM_SETTINGS[name] }))
      .filter((path) => !section || !keys || keys.some((key) => path === `${section}.${key}` || path.startsWith(`${section}.${key}.`)));
    for (const path of paths) {
      // A reset never changes the connected storage or asks for it again.
      if (path === "memory.activeSystem") continue;
      if (path === "general.memoryChoiceOffered" && (section || db.getSetting("memory.activeSystem") !== null)) continue;
      if (path === "general.onboardingCompleted" && section) continue;
      remove.run(path);
    }
    if (!section && db.sqlite.prepare("SELECT 1 FROM settings WHERE key = ?").get(FIRST_DAY_DEFAULTS_KEY)) {
      // A full reset returns to Setup. Keep the migration marker so the legacy backup cannot trigger it again.
      db.setSetting(FIRST_DAY_DEFAULTS_KEY, { at: new Date().toISOString(), adopted: [], offers: [], seen: true } satisfies FirstDayDefaultsNote);
    }
    endAgentAsks(db, paths);
  });
  return getSettings(db);
}

/** Programs that the list once held from the start, although Solum could not run them. */
const NEVER_ASKED = ["grok", "agy", "cursor-agent"];
const LIST_CLEARED = "auto.listCleared";
const LEARNS_CLEARED = "models.learnsCleared";

/**
 * Names under which versions before the settings schema stored choices, what each is turned into, and the settings that it fills.
 * A restore reads them too, in a database that nobody has open.
 */
export const OLD_SETTINGS: Record<string, { paths: string[]; convert(value: never): SettingsPatch }> = {
  "security.exclusionRules": {
    paths: ["privacy.excludeApps", "privacy.excludeNotificationApps", "privacy.excludeNotificationKeywords"],
    convert: (rules: ExclusionRules) => ({ privacy: {
      excludeApps: rules.excludeApps,
      excludeNotificationApps: rules.excludeNotifications.apps,
      excludeNotificationKeywords: rules.excludeNotifications.keywords,
    } }),
  },
  "memory.active": { paths: ["memory.activeSystem"], convert: (activeSystem: SolumSettings["memory"]["activeSystem"]) => ({ memory: { activeSystem } }) },
  "reprise.enabled": { paths: ["connections.repriseCaptureEnabled"], convert: (repriseCaptureEnabled: boolean) => ({ connections: { repriseCaptureEnabled } }) },
};

/**
 * A model whose terms say that what is sent to it may learn from it is not asked because an older version left it in a list or a
 * choice. To choose it, Solum needs a yes for the current version of the terms, for that model alone, and nothing of that existed before.
 */
function clearLearnsChoices(db: OneDb): void {
  const learns = new Set<string>(OPENCODE_LEARNS), without = (list: unknown) => Array.isArray(list) ? list.filter((name) => !learns.has(name)) : list;
  const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
  const list = db.getSetting("models.providerPriority");
  if (Array.isArray(list)) storeChoice(db, "models.providerPriority", without(list));
  const provider = db.getSetting("models.defaultProvider");
  if (typeof provider === "string" && learns.has(provider)) storeChoice(db, "models.defaultProvider", DEFAULT_SOLUM_SETTINGS.models.defaultProvider);
  const overrides = db.getSetting("models.taskOverrides");
  if (object(overrides)) storeChoice(db, "models.taskOverrides", Object.fromEntries(Object.entries(overrides).map(([role, model]) => [role, typeof model === "string" && learns.has(model) ? "" : model])));
  const roles = db.getSetting("models.roles");
  if (object(roles)) storeChoice(db, "models.roles", Object.fromEntries(Object.entries(roles).map(([role, value]) => [role, object(value) && Array.isArray(value.order) ? { ...value, order: without(value.order) } : value])));
  const tiers = db.getSetting("models.tierModels");
  if (object(tiers)) {
    const short = new Set(OPENCODE_LEARNS.map((id) => id.replace(/^opencode\//, "")));
    storeChoice(db, "models.tierModels", Object.fromEntries(Object.entries(tiers).filter(([id]) => !learns.has(id)).map(([id, of]) => [id,
      object(of) ? Object.fromEntries(Object.entries(of).filter(([, name]) => !(typeof name === "string" && short.has(name.trim())))) : of])));
  }
  // A yes to another version of the terms than the one that is read now does not count.
  const consent = db.getSetting("models.learnsConsent");
  if (object(consent)) storeChoice(db, "models.learnsConsent", Object.fromEntries(Object.entries(consent).filter(([, version]) => version === OPENCODE_TERMS_VERSION)));
}

/** Moves the choices that versions before the settings schema stored under names of their own to where they are now. */
export function moveOldSettings(db: OneDb): void {
  db.transaction(() => {
    for (const [key, { convert }] of Object.entries(OLD_SETTINGS)) {
      // Explicit canonical choices always win, including false and empty arrays. Old aliases fill only absent fields.
      if (!db.sqlite.prepare("SELECT 1 FROM settings WHERE key = ?").get(key)) continue;
      let checked: SettingsPatch | undefined;
      try {
        const value = db.getSetting(key);
        if (value !== null) {
          const patch = convert(value as never);
          const missing = Object.fromEntries(Object.entries(patch).map(([section, fields]) => [section, Object.fromEntries(
            Object.entries(fields).filter(([field]) => !db.sqlite.prepare("SELECT 1 FROM settings WHERE key = ?").get(`${section}.${field}`)),
          )]));
          // Validate the complete subset before writing any field of one legacy alias.
          checked = validateSettingsPatch(missing);
        }
      } catch {
        // A malformed alias is not a new choice. Preserve its raw row for diagnosis and leave existing values alone.
        console.error(`Kept the default or current setting, because the old setting ${key} is damaged.`);
        continue;
      }
      // Write outside validation catch: a failed database write rolls back the whole migration transaction.
      // A value that is the default of today was no choice of the old alias either, so it leaves no row (#939).
      const chosen = checked && chosenFieldsOnly(checked);
      if (chosen && settingPaths(chosen).length) store(db, chosen);
      db.sqlite.prepare("DELETE FROM settings WHERE key = ?").run(key);
    }
    if (!db.getSetting(LEARNS_CLEARED)) {
      clearLearnsChoices(db);
      db.setSetting(LEARNS_CLEARED, true);
    }
    // Nobody has chosen them, so a version that can run one must not find it on a list and start it. Once, because that will be a choice.
    if (db.getSetting(LIST_CLEARED)) return;
    const list = db.getSetting("models.providerPriority");
    if (Array.isArray(list)) storeChoice(db, "models.providerPriority", list.filter((name) => !NEVER_ASKED.includes(name)));
    db.setSetting(LIST_CLEARED, true);
  });
}

/** The language of the computer, or English when Solum does not have it. macOS gives a program no locale, so the app names it when it starts solumd. */
export const computerLanguage = (): Language => languageFor(process.env.SOLUM_LANGUAGE || new Intl.DateTimeFormat().resolvedOptions().locale) ?? "en";

/** The one that the user chose for the app, or that of the computer. */
export function appLanguage(db: OneDb): Language {
  const { language } = getSettings(db).general;
  return language === "system" ? computerLanguage() : language;
}

/**
 * The settings whose default moved since the whole-section settings table of 28 December wrote every field into every workspace (#939).
 * `adopt` ones only change how Solum looks when it starts and how long a model thinks, so the default of today takes over; `ask` ones
 * affect who may act or what is deleted. Keep providers, routing and per-task choices out of this migration: the offline
 * fallback of a new workspace is not a chat model, and the three routing settings can change where a message goes together.
 */
export const FIRST_DAY_DEFAULTS = [
  { path: "general.defaultLandingView", old: "Home", takeOver: "adopt" },
  { path: "models.reasoningEffort", old: "medium", takeOver: "adopt" },
  // The pause of Reprise (#955): a workspace that kept the first day's 10 seconds and chose no other takes 3 seconds.
  { path: "connections.captureIntervalSec", old: 10, takeOver: "adopt" },
  { path: "advanced.dataRetentionDays", old: 365, takeOver: "ask" },
  { path: "privacy.gateStrictness", old: "strict", takeOver: "ask" },
] as const satisfies readonly { path: string; old: unknown; takeOver: "adopt" | "ask" }[];

/** The paths of `FIRST_DAY_DEFAULTS`, in the order the line names them. */
const FIRST_DAY_PATHS: readonly string[] = FIRST_DAY_DEFAULTS.map(({ path }) => path);
/** The settings that the migration of the old section table merges with the defaults and sorts. */
const EXCLUSION_SETTINGS: ReadonlySet<string> = new Set(["privacy.excludeApps", "privacy.excludeNotificationApps", "privacy.excludeNotificationKeywords"]);

/** Solum's own note that the first-day defaults were taken out, what it changed, and what it still asks. Not a setting. */
export const FIRST_DAY_DEFAULTS_KEY = "settings.firstDayDefaults";

export interface FirstDayDefaultsOffer { path: string; from: unknown; to: unknown }
/** What the line above the page tells once, after an older workspace took over the defaults of today (#939). */
export interface FirstDayDefaultsNotice { adopted: string[]; offers: FirstDayDefaultsOffer[] }
interface FirstDayDefaultsNote { at: string; adopted: string[]; offers: FirstDayDefaultsOffer[]; seen: boolean }

function readFirstDayNote(sqlite: OneDb["sqlite"]): FirstDayDefaultsNote | undefined {
  const row = sqlite.prepare("SELECT value FROM settings WHERE key = ?").get(FIRST_DAY_DEFAULTS_KEY) as { value?: string } | undefined;
  if (!row?.value) return undefined;
  let stored: Partial<FirstDayDefaultsNote> | null;
  try { stored = JSON.parse(row.value); } catch { return undefined; }
  if (!stored || typeof stored !== "object" || Array.isArray(stored) || stored.seen !== false || typeof stored.at !== "string") return undefined;

  // Older versions persisted offers, including their target values. Recheck them on display and in the answer transaction.
  const current = sqlite.prepare("SELECT value, updated_at FROM settings WHERE key = ?");
  const adopted: string[] = [], offers: FirstDayDefaultsOffer[] = [];
  for (const { path, old, takeOver } of FIRST_DAY_DEFAULTS) {
    const setting = current.get(path);
    if (takeOver === "adopt") {
      if (!setting && Array.isArray(stored.adopted) && stored.adopted.includes(path)) adopted.push(path);
      continue;
    }
    const to = defaultOf(path);
    if (!setting || setting.value !== JSON.stringify(old) || sameSetting(old, to)) continue;
    if (Date.parse(String(setting.updated_at)) > Date.parse(stored.at)) continue;
    if (Array.isArray(stored.offers) && stored.offers.some(offer =>
      offer?.path === path && sameSetting(offer.from, old) && sameSetting(offer.to, to))) offers.push({ path, from: old, to });
  }
  return { at: stored.at, adopted, offers, seen: false };
}

/** The line to show once, or nothing when it was shown or an older workspace had no default that moved. */
export function firstDayDefaultsNotice(db: Pick<OneDb, "sqlite">): FirstDayDefaultsNotice | undefined {
  const note = readFirstDayNote(db.sqlite);
  if (!note || (!note.adopted.length && !note.offers.length)) return undefined;
  return { adopted: [...note.adopted], offers: note.offers.map((offer) => ({ ...offer })) };
}

/** The fields the whole-section table wrote, by their current name, with the time each row of it had. */
function legacySectionFields(sqlite: OneDb["sqlite"]): Map<string, { value: unknown; updatedAt: string }[]> {
  const found = new Map<string, { value: unknown; updatedAt: string }[]>();
  const backups = sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'settings_legacy_backup%'").all() as { name: string }[];
  for (const { name } of backups) {
    const quoted = `"${name.replaceAll('"', '""')}"`;
    const columns = new Set((sqlite.prepare(`PRAGMA table_info(${quoted})`).all() as { name: string }[]).map(({ name: column }) => column));
    if (!columns.has("section") || !columns.has("value_json")) continue;
    const at = columns.has("updated_at") ? "updated_at" : "'' AS updated_at";
    for (const row of sqlite.prepare(`SELECT section, value_json, ${at} FROM ${quoted}`).all() as { section?: unknown; value_json?: unknown; updated_at?: unknown }[]) {
      const section = typeof row.section === "string" ? row.section.trim() : "";
      if (!section) continue;
      const raw = typeof row.value_json === "string" ? row.value_json : JSON.stringify(row.value_json ?? null);
      let parsed: unknown;
      try { parsed = JSON.parse(raw); } catch { continue; }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      const updatedAt = typeof row.updated_at === "string" ? row.updated_at : "";
      for (const [field, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (!field) continue;
        const key = `${section}.${field}`;
        found.set(key, [...found.get(key) ?? [], { value, updatedAt }]);
      }
    }
  }
  return found;
}

/** When the whole-section table had no time, the migration wrote every row of the section with one and the same time. */
function stampedWithItsSection(sqlite: OneDb["sqlite"], path: string, updatedAt: string): boolean {
  const section = path.split(".")[0]!, rows = sqlite.prepare("SELECT updated_at FROM settings WHERE key LIKE ?").all(`${section}.%`) as { updated_at: string }[];
  return rows.filter((row) => row.updated_at === updatedAt).length >= 2;
}

/**
 * One time, for a workspace that came from the whole-section settings table (#939): take out the rows that still hold the default the
 * build of the first day wrote and were not changed since. Then what nobody chose is the default of today again. A setting about
 * privacy, permissions or what is deleted keeps its old value and is asked about in the line; the row of a safe one is taken out and
 * the new default shows. A note in the settings says it was done, so it happens once.
 */
export function moveFirstDayDefaults(db: OneDb): void {
  db.transaction(() => {
    if (db.sqlite.prepare("SELECT 1 FROM settings WHERE key = ?").get(FIRST_DAY_DEFAULTS_KEY)) return;
    const legacy = legacySectionFields(db.sqlite), rowOf = db.sqlite.prepare("SELECT value, updated_at FROM settings WHERE key = ?");
    const forget = db.sqlite.prepare("DELETE FROM settings WHERE key = ?"), byPath = new Map<string, typeof FIRST_DAY_DEFAULTS[number]>(FIRST_DAY_DEFAULTS.map((entry) => [entry.path, entry]));
    const adopted: string[] = [], offers: FirstDayDefaultsOffer[] = [];
    for (const [path, fields] of legacy) {
      const [section, field] = path.split(".") as [string, string];
      const defaults = DEFAULT_SOLUM_SETTINGS[section as SettingsSection] as unknown as Record<string, unknown> | undefined;
      // A field that this Solum does not have any more is left to the backup table.
      if (!defaults || !Object.hasOwn(defaults, field)) continue;
      const row = rowOf.get(path) as { value?: string; updated_at?: string } | undefined;
      if (!row?.value) continue;
      let value: unknown;
      try { value = JSON.parse(row.value); } catch { continue; }
      // What the migration wrote, and unchanged since: the time of that whole-section row, and its value. The migration merges
      // and sorts the three exclusion lists with the defaults of its time, so their value alone may read another order.
      const sortableList = EXCLUSION_SETTINGS.has(path);
      const writtenByMigration = fields.some((item) => (sameSetting(item.value, value) || sortableList)
        && (item.updatedAt ? item.updatedAt === row.updated_at : stampedWithItsSection(db.sqlite, path, row.updated_at!)));
      if (!writtenByMigration) continue;
      const asDefault = isDefaultSetting(path, value) || sortableList && Array.isArray(value) && sameSetting([...value].sort(), [...defaultOf(path) as string[]].sort());
      const entry = byPath.get(path);
      if (!entry) {
        // A field whose default of the first day is still the default of today, or reads the same (Reduce motion false is system):
        // it leaves no row and nothing to say. Any other value was chosen by hand and stays. While an older name of the same
        // setting is still waiting for `moveOldSettings`, the row stays as the canonical choice that the old name may not override.
        const olderNameWaiting = Object.entries(OLD_SETTINGS).some(([key, { paths }]) => paths.includes(path) && rowOf.get(key) !== undefined);
        if (!olderNameWaiting && (asDefault || path === "appearance.reducedMotion" && value === false)) forget.run(path);
        continue;
      }
      // Only the default of that first day. Something the user chose before the migration has another value and stays.
      if (!sameSetting(value, entry.old)) continue;
      if (entry.takeOver === "adopt") {
        forget.run(path);
        adopted.push(path);
      } else {
        const to = defaultOf(path);
        if (!sameSetting(entry.old, to)) offers.push({ path, from: entry.old, to });
      }
    }
    // In the order of the table: the first page and thinking first, then what asks.
    offers.sort((a, b) => FIRST_DAY_PATHS.indexOf(a.path) - FIRST_DAY_PATHS.indexOf(b.path));
    db.setSetting(FIRST_DAY_DEFAULTS_KEY, { at: new Date().toISOString(), adopted, offers, seen: adopted.length === 0 && offers.length === 0 } satisfies FirstDayDefaultsNote);
  });
}

/**
 * Answers the line about the defaults of today (#939): take over the new default of a setting that asked, keep the old one, or close
 * the line. The line is shown once; once answered or closed it does not come again. Accepting writes the new default, and because it
 * is what Solum starts with, its row is taken out.
 */
export function answerFirstDayDefaults(db: OneDb, raw: unknown): { settings: SolumSettings; notice?: FirstDayDefaultsNotice; changed: boolean } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new TypeError("An answer about the new defaults must be an object.");
  const body = raw as Record<string, unknown>;
  if (body.close !== undefined && typeof body.close !== "boolean") throw new TypeError("close must be true or false.");
  for (const name of ["accept", "keep"] as const) if (body[name] !== undefined && typeof body[name] !== "string") throw new TypeError(`${name} must be the name of a setting.`);
  if (body.accept === undefined && body.keep === undefined && body.close !== true) throw new TypeError("Say what to do with the new defaults.");
  return db.transaction(() => {
    const note = readFirstDayNote(db.sqlite);
    if (!note) return { settings: getSettings(db), changed: false };
    let changed = false;
    for (const name of ["accept", "keep"] as const) {
      const path = body[name] as string | undefined;
      if (path === undefined) continue;
      const offer = note.offers.find((item) => item.path === path);
      if (!offer) throw new TypeError(`No new default waits for an answer at ${path}.`);
      if (name === "accept") {
        const [section, field] = path.split(".") as [string, string];
        putSettings(db, { [section]: { [field]: offer.to } } as SettingsPatch);
        changed = true;
      }
      note.offers = note.offers.filter((item) => item.path !== path);
    }
    if (body.close === true) note.offers = [];
    if (note.offers.length === 0) note.seen = true;
    db.setSetting(FIRST_DAY_DEFAULTS_KEY, note);
    const settings = getSettings(db), notice = firstDayDefaultsNotice(db);
    return { settings, changed, ...(notice && { notice }) };
  });
}
