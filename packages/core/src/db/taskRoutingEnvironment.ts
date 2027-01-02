// The conditions around One DB tasks, read from what this workspace already knows, for `TaskRoutingEnvironment`.
// No condition is guessed: a flag is set only when its source proves it, and quota headroom is `true` only for a
// fresh reading that leaves room above the user's reserve. Anything unknown stays `"unknown"` (fail-closed).

import { networkInterfaces } from "node:os";
import { roomOf } from "../models/choice.js";
import { quotaLimits } from "../models/limitChecks.js";
import type { ModelLimit } from "../models/limits.js";
import { canAsk } from "../models/providers.js";
import { ledgerOf } from "../models/namedChoices.js";
import { connectedPrograms, programOrder } from "../models/programOrder.js";
import { atAccount } from "../models/aiAccounts.js";
import { budgetStatus, countsForCap } from "../models/usage.js";
import { privateMode } from "../privacy/privateMode.js";
import { DEFAULT_RESERVE, getSettings } from "../settings/settings.js";
import type { ModelProviderInfo, SolumSettings } from "../types.js";
import type { OneDb } from "./oneDb.js";
import type { QuotaHeadroomSignal } from "./taskRouting.js";
import { quotaHeadroomLabel, type TaskRoutingEnvironment } from "./taskRoutingStore.js";

/** The agent inbox's door in One DB (`AgentInbox.door()`), which must be open for a cloud agent to take a task. */
const INBOX_DOOR_KEY = "agentInbox.door";

/**
 * What the workspace's own sources say about the conditions around a task. Every field is a reading, not a policy:
 * a missing or `false` flag is "not proven", and the assembled environment states the availability explicitly so
 * that the resolver never assumes an executor exists.
 */
export interface TaskRoutingReadings {
  /** `privacy.privateMode` is on: what leaves this computer is personal data to protect. */
  privateMode?: boolean;
  /** `privacy.privateLocalOnly`; only with private mode does it apply, as in `privateMode(db)`. */
  privateLocalOnly?: boolean;
  /** Last limit reports of the model programs (`LimitLog.list(now)`, the same rows `providerLimitSnapshot` returns). */
  limits?: readonly ModelLimit[];
  /** Model providers that may answer for cloud work now, in the user's order. Local providers are not cloud. */
  cloudProviders?: readonly string[];
  /** Percent of each provider's limit kept for the user (`settings.models.reserves`). Missing uses `DEFAULT_RESERVE`. */
  reserves?: Readonly<Record<string, number>>;
  /** The user's own monthly budget or a cap for all models is used up: no cloud model may be asked. */
  budgetExhausted?: boolean;
  /** A program or model that runs on this computer was confirmed available. */
  localExecutor?: boolean;
  /** A connected cloud agent can take a task now (its inbox door is open and an agent holds an active token). */
  cloudAgent?: boolean;
  /** Proven to have no network now. Unknown (an address exists) is not offline. */
  offline?: boolean;
  /** Defaults to now. */
  now?: Date;
}

/**
 * Whether the last limit readings confirm cloud quota headroom, using the same honest room rule as Quota routing
 * (`roomOf` in choice.ts):
 * - `true` only when an eligible cloud provider has a **fresh** report with room left above the user's reserve
 *   (and the week's limit is known, as in `roomOf`);
 * - `false` only when every eligible cloud provider is known to have no room for automatic work — its limit was
 *   reached until a reset it named (`used`), or only the kept reserve is left (`reserve`);
 * - `"unknown"` otherwise: no report, an old report with no confirmation of room, an unknown provider, or none.
 * A missing or stale signal is never treated as headroom.
 */
export function quotaHeadroomOfLimits(
  limits: readonly ModelLimit[],
  cloudProviders: readonly string[],
  reserves: Readonly<Record<string, number>> = {},
  now: Date = new Date(),
): QuotaHeadroomSignal {
  const providers = [...new Set(cloudProviders.map((id) => id.trim()).filter(Boolean))];
  if (!providers.length) return "unknown";
  const rooms = providers.map((id) => roomOf(id, { limits, reserve: (provider) => reserves[provider] ?? DEFAULT_RESERVE, now }));
  if (rooms.some(({ state }) => state === "room")) return true;
  if (rooms.every(({ state }) => state === "used" || state === "reserve")) return false;
  return "unknown";
}

/**
 * Whether a detected model or program runs on this computer: a local model available now (Ollama on this computer)
 * or a CLI program installed here. `builtin` (Solum Local, which only quotes notes and builds dashboards) and `api`
 * (a service, or Ollama on another computer) do not run a task here.
 */
export function hasLocalTaskExecutor(models: readonly ModelProviderInfo[]): boolean {
  return models.some((model) => model.available && (model.kind === "local" || model.kind === "cli"));
}

/**
 * The routing conditions the readings prove, as `TaskRoutingEnvironment`. Missing readings are fail-closed:
 * - `localAvailable` and `cloudAvailable` are always stated (`false` unless confirmed), because a missing field in
 *   the environment means "available" to the resolver and nobody confirmed an executor;
 * - quota headroom is `"unknown"` unless a reading confirms it (never `true` for a missing or old signal);
 * - `offline` is set only when offline is proven; an address on this computer is not proof of a connection;
 * - private mode withholds every cloud agent (`privateOnly`) because a task sent to a cloud agent has no outbound
 *   redaction; `privateLocalOnly` additionally keeps the work on this computer (`localOnly`);
 * - `privacy.homeLocalOnly` is not mapped: it is about Home chat messages, not about tasks of the workspace.
 */
export function taskRoutingEnvironmentFrom(readings: TaskRoutingReadings = {}): TaskRoutingEnvironment {
  const now = readings.now ?? new Date();
  const privateOn = readings.privateMode === true;
  const localOnly = privateOn && readings.privateLocalOnly === true;
  const cloudProviders = readings.cloudProviders ?? [];
  const headroom = readings.budgetExhausted === true
    ? false
    : quotaHeadroomOfLimits(readings.limits ?? [], cloudProviders, readings.reserves ?? {}, now);
  return {
    ...(localOnly && { localOnly: true }),
    ...(privateOn && { privateOnly: true }),
    ...(readings.offline === true && { offline: true }),
    localAvailable: readings.localExecutor === true,
    cloudAvailable: readings.cloudAgent === true,
    hasQuotaHeadroom: headroom,
  };
}

/**
 * The routing conditions as a flat, fixed-shape reading for a routing summary snapshot (#517, Slice 6). It speaks the
 * same vocabulary as the `inputs` a recorded routing decision keeps (minus the per-task `requiresLocal`): both
 * availability flags are always stated (`false` unless confirmed), and quota headroom is
 * `"confirmed" | "exhausted" | "unknown"`, so a missing signal shows as `"unknown"` and never as headroom. `offline`,
 * `privateOnly` and `localOnly` are `true` only when proven or switched on; `false` means not proven, not that the
 * opposite was confirmed.
 */
export interface TaskRoutingEnvironmentSnapshot {
  localAvailable: boolean;
  cloudAvailable: boolean;
  /** `"confirmed"` only for `true`; `"exhausted"` only for `false`; missing, `null` and `"unknown"` are `"unknown"`. */
  hasQuotaHeadroom: "confirmed" | "exhausted" | "unknown";
  offline: boolean;
  privateOnly: boolean;
  localOnly: boolean;
}

/** The snapshot of `TaskRoutingEnvironment`, with the resolver's own readings: a missing flag is not `true`. */
export function taskRoutingEnvironmentSnapshot(environment: TaskRoutingEnvironment = {}): TaskRoutingEnvironmentSnapshot {
  if (typeof environment !== "object" || environment === null) throw new TypeError("A routing environment is needed for a snapshot.");
  return {
    localAvailable: environment.localAvailable !== false,
    cloudAvailable: environment.cloudAvailable !== false,
    hasQuotaHeadroom: quotaHeadroomLabel(environment.hasQuotaHeadroom),
    offline: environment.offline === true,
    privateOnly: environment.privateOnly === true,
    localOnly: environment.localOnly === true,
  };
}

export interface TaskRoutingEnvironmentOptions {
  /** Defaults to now. */
  now?: Date;
  /** Models detected now (`detectAvailableModels()`): a local model or a CLI program here makes `localAvailable` true. */
  models?: readonly ModelProviderInfo[];
  /** A caller that proved the connection state. Missing reads this computer's network addresses. */
  offline?: boolean;
  /** Overrides the agent inbox reading (such as in a test). Missing reads the inbox and its door. */
  cloudAgent?: boolean;
}

/** The limit reports kept in One DB. Reading creates no table, so a read of routing conditions changes nothing. */
function storedLimits(db: OneDb, now: Date): ModelLimit[] {
  if (!db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'model_limits'").get()) return [];
  return quotaLimits(db, now).limits;
}

/** The providers that could answer for cloud work: every connected one that the user has not switched off, minus local ones and ones Solum cannot ask. Without `models`, the ones that the user has put in order. */
function cloudProvidersOf(settings: SolumSettings, models?: readonly ModelProviderInfo[]): string[] {
  return [...new Set(programOrder(settings.models, models ? connectedPrograms(models) : settings.models.providerPriority).filter((id) => canAsk(id) && countsForCap(id)).map((id) => ledgerOf(atAccount(id))))];
}

/** Whether a cloud agent can take a task now: agents allowed, the inbox door open, and an agent with a live token. */
function connectedCloudAgent(db: OneDb, settings: SolumSettings): boolean {
  if (settings.connections.mcpServerEnabled === false) return false;
  const door = db.getSetting<{ enabled?: unknown } | null>(INBOX_DOOR_KEY);
  if (door?.enabled !== true) return false;
  if (!db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'inbox_agents'").get()) return false;
  return db.sqlite.prepare("SELECT 1 FROM inbox_agents WHERE token_hash IS NOT NULL AND (token_ends_at IS NULL OR token_ends_at > ?) LIMIT 1").get(Date.now()) !== undefined;
}

/** No address in any network: nothing outside can be reached (the same reading as `ChatQueue`). Unknown is not offline. */
function noNetworkAddress(): boolean {
  try {
    const found = Object.values(networkInterfaces()).flatMap((all) => all ?? [])
      .some(({ internal, address }) => !internal && !/^(fe[89ab]|169\.254\.)/i.test(address));
    return !found;
  } catch {
    return false;
  }
}

/** The user's monthly budget or a cap for all models is used up. No usage table yet means nothing was spent. */
function budgetExhausted(db: OneDb, now: Date): boolean {
  if (!db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'model_usage'").get()) return false;
  const budget = budgetStatus(db, now);
  return budget.usedUp || (budget.caps ?? []).some((cap) => cap.usedUp && cap.model === undefined);
}

/**
 * The conditions around a task in this workspace, from the workspace's own sources: private mode (`privacy.*`), the
 * last limit reports (`LimitLog`, the rows `providerLimitSnapshot` returns), the user's budget and caps, the agent
 * inbox (`inbox_agents` and its door), the models detected on this computer (`options.models`), and this computer's
 * network addresses. Whatever cannot be proven stays unknown or unavailable (fail-closed).
 */
export function taskRoutingEnvironmentOf(db: OneDb, options: TaskRoutingEnvironmentOptions = {}): TaskRoutingEnvironment {
  const now = options.now ?? new Date();
  const settings = getSettings(db);
  const mode = privateMode(db);
  return taskRoutingEnvironmentFrom({
    privateMode: mode.on,
    privateLocalOnly: settings.privacy.privateLocalOnly,
    limits: storedLimits(db, now),
    cloudProviders: cloudProvidersOf(settings, options.models),
    reserves: settings.models.reserves,
    budgetExhausted: budgetExhausted(db, now),
    localExecutor: options.models !== undefined && hasLocalTaskExecutor(options.models),
    cloudAgent: options.cloudAgent ?? connectedCloudAgent(db, settings),
    offline: options.offline ?? noNetworkAddress(),
    now,
  });
}
