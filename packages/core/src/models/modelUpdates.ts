import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { dirname } from "node:path";
import type { Effort } from "../types.js";

/**
 * Newly released models, noticed without ever switching anything (#527, Slice 1).
 *
 * This module is pure: it compares free metadata lists that the caller already fetched (API model list, installed CLI
 * models, local Ollama tags) with the snapshot seen last time. It makes no network call, no paid or prompted model
 * request, and it never changes `models.defaultProvider`, a role model or Auto/Quota routing. What it returns is a
 * structured "new model available" suggestion; only the user's explicit action applies a switch.
 */

/** Where solumd keeps the last seen catalog and the user's ignore/dismiss/snooze decisions. */
export const MODEL_UPDATES_FILE = "model-updates.json";
export const MODEL_UPDATES_SCHEMA = 1;
/** A snooze with no end given lasts a week. */
export const DEFAULT_SNOOZE_MS = 7 * 86_400_000;

/** The same kinds as `ModelProviderInfo.kind`. */
export type ModelCatalogKind = "api" | "cli" | "local" | "builtin";

export const MODEL_UPDATE_ACTIONS = ["use_default", "use_role", "try_in_chat", "ignore", "snooze", "mute_provider"] as const;
export type ModelUpdateAction = typeof MODEL_UPDATE_ACTIONS[number];

const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];
const KINDS: readonly ModelCatalogKind[] = ["api", "cli", "local", "builtin"];
const DECISION_STATUSES = ["ignored", "dismissed", "snoozed"] as const;

/** One model as a provider's free catalog lists it. Only what the provider actually said belongs here. */
export interface CatalogModel {
  /** The provider's exact model identifier. */
  id: string;
  /** Display name from provider metadata, when one is given. */
  name?: string | null;
  /** Provider-declared version or revision, when known. */
  version?: string | null;
  /** Declared context capacity, when known. Never an estimate. */
  contextLength?: number | null;
  /** Reasoning/thinking levels the provider lists for this model. Omitted/null when unknown. */
  efforts?: readonly Effort[] | null;
  /** Verified Fast-mode support. Omitted/null when the provider did not say (#481). */
  fast?: boolean | null;
  /** Documented price or quota note from the provider. Plain text, never invented. */
  pricingNote?: string | null;
  /** True when the provider trains on or learns from requests (e.g. OpenCode free models, #302). */
  learns?: boolean;
  /** Alias of `learns` for catalogs that call it training. Either flag applies the #302 consent gate. */
  training?: boolean;
  /** ISO date the provider announced its release, when known. */
  releasedAt?: string | null;
}

/** The catalog of one configured or enabled provider. Unconfigured providers are simply not passed in. */
export interface ProviderCatalog {
  /** Provider id, e.g. "claude", "openai", "ollama". */
  provider: string;
  kind: ModelCatalogKind;
  name?: string;
  models: readonly CatalogModel[];
}

/** Verified facts about one model. `null` means the provider did not say, never false or zero. */
export interface ModelFacts {
  name: string | null;
  version: string | null;
  contextLength: number | null;
  /** Levels the provider verified, least to most. Empty when it listed none or did not say. */
  efforts: readonly Effort[];
  fast: boolean | null;
  learns: boolean;
  pricingNote: string | null;
  releasedAt: string | null;
}

export interface SeenModelRecord {
  /** Fingerprint of the version/capability that was last seen. */
  fingerprint: string;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface ProviderSnapshot {
  kind: ModelCatalogKind;
  lastCheckedAt: string;
  /** Model id -> what was last seen. Models removed from the catalog stay here, so a model that comes back is not news. */
  models: Record<string, SeenModelRecord>;
}

export interface ModelCatalogSnapshot {
  version: typeof MODEL_UPDATES_SCHEMA;
  providers: Record<string, ProviderSnapshot>;
}

export type ModelDecisionStatus = typeof DECISION_STATUSES[number];

export interface ModelDecision {
  status: ModelDecisionStatus;
  /** The version/capability fingerprint this decision was made for. A new capability version can be announced again. */
  fingerprint: string;
  /** End of the snooze, as ISO time. Only with `snoozed`. */
  snoozedUntil?: string;
  updatedAt: string;
}

export interface ModelUpdateState {
  version: typeof MODEL_UPDATES_SCHEMA;
  /** Provider -> model id -> the user's decision. Models without one are plain "seen". */
  decisions: Record<string, Record<string, ModelDecision>>;
  /** Providers the user said "Don't ask about this provider". */
  mutedProviders: string[];
}

export type ModelUpdateConsent = "learns-training" | null;

/** One structured "new model available" suggestion. Nothing has been switched. */
export interface ModelUpdateSuggestion {
  /** Stable dedupe id: one notice per provider + model id + version/capability. */
  id: string;
  provider: string;
  providerName: string | null;
  providerKind: ModelCatalogKind;
  modelId: string;
  fingerprint: string;
  discoveredAt: string;
  facts: ModelFacts;
  /** Only verified capabilities are offered (#481); an unsupported reasoning/Fast option is never offered. */
  options: { reasoning: boolean; fast: boolean };
  /** Always false: Solum never switches a default, role or Auto route on its own. */
  autoSwitched: false;
  /** True when the model learns/trains; the #302 terms consent applies before switching or using it. */
  requiresConsent: boolean;
  consent: ModelUpdateConsent;
  actions: readonly ModelUpdateAction[];
}

/** How a provider may be checked under the user's offline / private / local-only settings. */
export interface ModelUpdatePolicy {
  /** Settings → Models: "Tell me about new models". False disables detection completely. */
  enabled?: boolean;
  /** Private mode or `privacy.homeLocalOnly`: only models that run on this computer are checked. */
  localOnly?: boolean;
  /** No connection: only local providers can be listed. */
  offline?: boolean;
}

export interface ModelUpdateDiffInput {
  /** Free metadata from configured/enabled providers only. Pass no catalog for a provider that could not be reached. */
  catalogs: readonly ProviderCatalog[];
  /** What was seen last time. Null (or empty) on the first run, which only records a baseline. */
  snapshot?: ModelCatalogSnapshot | null;
  state?: ModelUpdateState | null;
  now?: Date;
  policy?: ModelUpdatePolicy;
}

export interface ModelUpdateDiff {
  suggestions: ModelUpdateSuggestion[];
  /** The next snapshot to persist. Unchanged when detection is disabled or a provider is not eligible. */
  snapshot: ModelCatalogSnapshot;
  /** True when this check only recorded the models already present and announced none. */
  baseline: boolean;
}

/** How many new-model suggestions wait for the user, for a badge or a dashboard. Counts only; no catalog text. */
export interface ModelUpdateSummary {
  /** One notice per suggestion id: a suggestion passed twice counts once. */
  count: number;
  /** How many waiting suggestions, by provider id. Providers with none are left out. */
  byProvider: Record<string, number>;
  /** How many of them learn/train and so need the #302 terms consent before use. */
  requiresConsent: number;
}

export interface ModelDecisionInput {
  provider: string;
  modelId: string;
  fingerprint: string;
  now: Date;
}

export interface SnoozeModelInput extends ModelDecisionInput {
  /** End of the snooze. Missing means `DEFAULT_SNOOZE_MS` after `now`. */
  until?: Date | string;
}

export type ResolvedModelStatus = "new" | "seen" | "ignored" | "dismissed" | "snoozed" | "muted";

type Json = Record<string, unknown>;
const object = (value: unknown): Json | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Json : undefined;
const nonEmptyText = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim() : null;
const validDate = (value: unknown): string | null => {
  if (typeof value !== "string" || value.length > 64) return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
};
const validContextLength = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
const validEfforts = (value: unknown): Effort[] =>
  Array.isArray(value) ? EFFORTS.filter((effort) => value.includes(effort)) : [];

function factsOf(model: CatalogModel): ModelFacts {
  const rawEfforts = model.efforts;
  return {
    name: nonEmptyText(model.name),
    version: nonEmptyText(model.version),
    contextLength: validContextLength(model.contextLength),
    efforts: rawEfforts === undefined ? [] : validEfforts(rawEfforts),
    fast: typeof model.fast === "boolean" ? model.fast : null,
    learns: model.learns === true || model.training === true,
    pricingNote: nonEmptyText(model.pricingNote),
    releasedAt: validDate(model.releasedAt) ?? nonEmptyText(model.releasedAt),
  };
}

/**
 * A short, stable fingerprint of what makes one version/capability of a model. Cosmetic fields (display name, pricing
 * note text) are left out; version, context, verified reasoning/Fast support and the learns flag are in it.
 */
export function modelFingerprint(provider: string, model: CatalogModel): string {
  const facts = factsOf(model);
  const canonical = JSON.stringify([
    provider, model.id.trim(), facts.version, facts.contextLength, facts.efforts, facts.fast, facts.learns,
  ]);
  return createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}

export function canDetectProvider(kind: ModelCatalogKind, policy: ModelUpdatePolicy = {}): boolean {
  if (policy.enabled === false) return false;
  if (policy.localOnly === true || policy.offline === true) return kind === "local" || kind === "builtin";
  return true;
}

/** Keeps only the catalogs that may be checked under the offline / private / local-only policy. */
export function eligibleCatalogs(catalogs: readonly ProviderCatalog[], policy: ModelUpdatePolicy = {}): ProviderCatalog[] {
  return catalogs.filter((catalog) => canDetectProvider(catalog.kind, policy));
}

function cloneSnapshot(snapshot: ModelCatalogSnapshot | null | undefined): ModelCatalogSnapshot {
  if (!snapshot) return { version: MODEL_UPDATES_SCHEMA, providers: {} };
  const providers: Record<string, ProviderSnapshot> = {};
  for (const [provider, entry] of Object.entries(snapshot.providers ?? {})) {
    const models: Record<string, SeenModelRecord> = {};
    for (const [id, record] of Object.entries(entry.models ?? {})) models[id] = { ...record };
    providers[provider] = { kind: entry.kind, lastCheckedAt: entry.lastCheckedAt, models };
  }
  return { version: MODEL_UPDATES_SCHEMA, providers };
}

function recordSeen(previous: SeenModelRecord | undefined, fingerprint: string, now: string): SeenModelRecord {
  return { fingerprint, firstSeenAt: previous?.firstSeenAt ?? now, lastSeenAt: now };
}

/**
 * Counts the suggestions waiting for the user: all of them, by provider, and how many need the #302 consent first.
 * Pure: nothing is stored and nothing in the suggestions changes. Two suggestions with the same id count once.
 */
export function summarizeModelSuggestions(suggestions: readonly ModelUpdateSuggestion[]): ModelUpdateSummary {
  const byProvider: Record<string, number> = {};
  const seen = new Set<string>();
  let requiresConsent = 0;
  for (const suggestion of suggestions) {
    if (seen.has(suggestion.id)) continue;
    seen.add(suggestion.id);
    byProvider[suggestion.provider] = (byProvider[suggestion.provider] ?? 0) + 1;
    if (suggestion.requiresConsent) requiresConsent++;
  }
  return { count: seen.size, byProvider, requiresConsent };
}

function suggestionFor(catalog: ProviderCatalog, model: CatalogModel, fingerprint: string, now: string): ModelUpdateSuggestion {
  const facts = factsOf(model);
  const requiresConsent = facts.learns;
  return {
    id: `model-update:${catalog.provider}:${model.id}:${fingerprint}`,
    provider: catalog.provider,
    providerName: nonEmptyText(catalog.name),
    providerKind: catalog.kind,
    modelId: model.id,
    fingerprint,
    discoveredAt: now,
    facts,
    options: { reasoning: facts.efforts.length > 0, fast: facts.fast === true },
    autoSwitched: false,
    requiresConsent,
    consent: requiresConsent ? "learns-training" : null,
    actions: MODEL_UPDATE_ACTIONS,
  };
}

/**
 * Compares the fresh catalogs with the last snapshot. A model appears in the suggestions at most once: the returned
 * snapshot already holds it, so checking an unchanged catalog again yields none. Ignored/dismissed models, muted
 * providers and snoozes that have not ended are recorded silently; an expired snooze brings the suggestion back.
 *
 * The first run (no snapshot yet) only records a baseline, so installing Solum does not flood the user with every
 * model already present. Nothing in the input snapshot or state is mutated.
 */
export function diffModelCatalogs({ catalogs, snapshot = null, state = null, now = new Date(), policy = {} }: ModelUpdateDiffInput): ModelUpdateDiff {
  const nowIso = now.toISOString();
  const next = cloneSnapshot(snapshot);
  if (policy.enabled === false) return { suggestions: [], snapshot: next, baseline: false };
  const baseline = snapshot === null || Object.keys(snapshot.providers).length === 0;
  const suggestions: ModelUpdateSuggestion[] = [];
  const checked = new Set<string>();
  for (const catalog of eligibleCatalogs(catalogs, policy)) {
    if (checked.has(catalog.provider)) continue;
    checked.add(catalog.provider);
    const previous = next.providers[catalog.provider];
    const models: Record<string, SeenModelRecord> = { ...(previous?.models ?? {}) };
    const seenIds = new Set<string>();
    for (const raw of catalog.models) {
      const modelId = nonEmptyText(raw.id);
      if (!modelId || seenIds.has(modelId)) continue;
      seenIds.add(modelId);
      const model: CatalogModel = { ...raw, id: modelId };
      const fingerprint = modelFingerprint(catalog.provider, model);
      const known = models[modelId];
      if (known?.fingerprint === fingerprint) {
        models[modelId] = { ...known, lastSeenAt: nowIso };
        continue;
      }
      if (baseline) {
        models[modelId] = recordSeen(known, fingerprint, nowIso);
        continue;
      }
      if (state?.mutedProviders.includes(catalog.provider)) {
        models[modelId] = recordSeen(known, fingerprint, nowIso);
        continue;
      }
      const decision = state?.decisions?.[catalog.provider]?.[modelId];
      const applies = decision !== undefined && decision.fingerprint === fingerprint;
      if (applies && (decision.status === "ignored" || decision.status === "dismissed")) {
        models[modelId] = recordSeen(known, fingerprint, nowIso);
        continue;
      }
      if (applies && decision.status === "snoozed") {
        const until = decision.snoozedUntil ? Date.parse(decision.snoozedUntil) : NaN;
        // Still snoozed: keep the old snapshot entry so the model can come back when the snooze ends.
        if (Number.isFinite(until) && until > now.getTime()) continue;
      }
      suggestions.push(suggestionFor(catalog, model, fingerprint, nowIso));
      models[modelId] = recordSeen(known, fingerprint, nowIso);
    }
    next.providers[catalog.provider] = { kind: catalog.kind, lastCheckedAt: nowIso, models };
  }
  return { suggestions, snapshot: next, baseline };
}

/** Compares two catalog entries using only verified facts; unknown values stay null. */
export interface ModelComparison {
  fromModelId: string;
  toModelId: string;
  contextLength: { from: number | null; to: number | null; delta: number | null };
  efforts: { from: readonly Effort[]; to: readonly Effort[]; added: readonly Effort[]; removed: readonly Effort[] };
  fast: { from: boolean | null; to: boolean | null };
  learns: { from: boolean; to: boolean };
  pricingNote: { from: string | null; to: string | null };
  version: { from: string | null; to: string | null };
}

export function compareModels(current: CatalogModel, candidate: CatalogModel): ModelComparison {
  const from = factsOf(current), to = factsOf(candidate);
  const delta = from.contextLength !== null && to.contextLength !== null ? to.contextLength - from.contextLength : null;
  return {
    fromModelId: current.id,
    toModelId: candidate.id,
    contextLength: { from: from.contextLength, to: to.contextLength, delta },
    efforts: {
      from: from.efforts, to: to.efforts,
      added: to.efforts.filter((effort) => !from.efforts.includes(effort)),
      removed: from.efforts.filter((effort) => !to.efforts.includes(effort)),
    },
    fast: { from: from.fast, to: to.fast },
    learns: { from: from.learns, to: to.learns },
    pricingNote: { from: from.pricingNote, to: to.pricingNote },
    version: { from: from.version, to: to.version },
  };
}

export function emptyModelCatalogSnapshot(): ModelCatalogSnapshot {
  return { version: MODEL_UPDATES_SCHEMA, providers: {} };
}

export function emptyModelUpdateState(): ModelUpdateState {
  return { version: MODEL_UPDATES_SCHEMA, decisions: {}, mutedProviders: [] };
}

/**
 * Drops one model from the snapshot. A suggestion that was announced already sits in the snapshot that the check
 * returned, so a snooze drops it here: while the snooze lasts the decision keeps it quiet, and once the snooze ends the
 * next check can announce it again. Nothing else in the snapshot changes.
 */
export function forgetSeenModel(snapshot: ModelCatalogSnapshot, provider: string, modelId: string): ModelCatalogSnapshot {
  const next = cloneSnapshot(snapshot);
  const id = modelId.trim();
  const entry = next.providers[provider.trim()];
  if (entry && id) delete entry.models[id];
  return next;
}

function withDecision(state: ModelUpdateState, provider: string, modelId: string, decision: ModelDecision): ModelUpdateState {
  return {
    version: MODEL_UPDATES_SCHEMA,
    decisions: { ...state.decisions, [provider]: { ...(state.decisions[provider] ?? {}), [modelId]: decision } },
    mutedProviders: [...state.mutedProviders],
  };
}

/** "Ignore this model": never ask about this provider + model + version/capability again. */
export function ignoreModel(state: ModelUpdateState, { provider, modelId, fingerprint, now }: ModelDecisionInput): ModelUpdateState {
  return withDecision(state, provider, modelId, { status: "ignored", fingerprint, updatedAt: now.toISOString() });
}

/** Dismissed notices stay quiet for the same version/capability too. */
export function dismissModel(state: ModelUpdateState, { provider, modelId, fingerprint, now }: ModelDecisionInput): ModelUpdateState {
  return withDecision(state, provider, modelId, { status: "dismissed", fingerprint, updatedAt: now.toISOString() });
}

/**
 * "Dismiss all": dismisses several suggestions in one go, each with the same decision as `dismissModel`. When two
 * entries name the same provider and model, the last one wins. Every other decision and the muted providers of the
 * state stay as they were; the input state is not mutated.
 */
export function dismissModels(state: ModelUpdateState, decisions: readonly ModelDecisionInput[]): ModelUpdateState {
  const latest = new Map<string, ModelDecisionInput>();
  for (const decision of decisions) latest.set(`${decision.provider}\u0000${decision.modelId}`, decision);
  let next = state;
  for (const decision of latest.values()) next = dismissModel(next, decision);
  return next;
}

/** Ask again after a while. An expired snooze returns the suggestion on the next check. */
export function snoozeModel(state: ModelUpdateState, { provider, modelId, fingerprint, now, until }: SnoozeModelInput): ModelUpdateState {
  const end = until === undefined ? new Date(now.getTime() + DEFAULT_SNOOZE_MS) : until instanceof Date ? until : new Date(until);
  if (!Number.isFinite(end.getTime())) throw new RangeError("snoozedUntil must be a valid time");
  return withDecision(state, provider, modelId, {
    status: "snoozed", fingerprint, snoozedUntil: end.toISOString(), updatedAt: now.toISOString(),
  });
}

export function clearModelDecision(state: ModelUpdateState, provider: string, modelId: string): ModelUpdateState {
  const decisions = { ...state.decisions };
  const forProvider = { ...(decisions[provider] ?? {}) };
  delete forProvider[modelId];
  if (Object.keys(forProvider).length === 0) delete decisions[provider];
  else decisions[provider] = forProvider;
  return { version: MODEL_UPDATES_SCHEMA, decisions, mutedProviders: [...state.mutedProviders] };
}

/** "Don't ask about this provider": new models from it are recorded silently. */
export function muteProvider(state: ModelUpdateState, provider: string): ModelUpdateState {
  return {
    version: MODEL_UPDATES_SCHEMA,
    decisions: { ...state.decisions },
    mutedProviders: state.mutedProviders.includes(provider) ? [...state.mutedProviders] : [...state.mutedProviders, provider],
  };
}

export function unmuteProvider(state: ModelUpdateState, provider: string): ModelUpdateState {
  return {
    version: MODEL_UPDATES_SCHEMA,
    decisions: { ...state.decisions },
    mutedProviders: state.mutedProviders.filter((id) => id !== provider),
  };
}

/**
 * Whether the user's explicit action may switch to this model. A model that learns or trains (#302) needs the
 * training/terms consent first; an ordinary model needs none.
 */
export function canSwitchModel(suggestion: Pick<ModelUpdateSuggestion, "requiresConsent">, consent: { trainingTermsAccepted?: boolean } = {}): boolean {
  return !suggestion.requiresConsent || consent.trainingTermsAccepted === true;
}

/** How one model stands now. "new" means the snapshot has not recorded this version/capability yet. */
export function modelUpdateStatus({
  state = null, snapshot = null, provider, model, now = new Date(),
}: {
  state?: ModelUpdateState | null;
  snapshot?: ModelCatalogSnapshot | null;
  provider: string;
  model: CatalogModel;
  now?: Date;
}): ResolvedModelStatus {
  if (state?.mutedProviders.includes(provider)) return "muted";
  const fingerprint = modelFingerprint(provider, model);
  const decision = state?.decisions?.[provider]?.[model.id.trim()];
  if (decision && decision.fingerprint === fingerprint) {
    if (decision.status === "ignored" || decision.status === "dismissed") return decision.status;
    if (decision.status === "snoozed") {
      const until = decision.snoozedUntil ? Date.parse(decision.snoozedUntil) : NaN;
      if (Number.isFinite(until) && until > now.getTime()) return "snoozed";
    }
  }
  const seen = snapshot?.providers?.[provider]?.models?.[model.id.trim()];
  return seen?.fingerprint === fingerprint ? "seen" : "new";
}

export interface ModelUpdatesStore {
  snapshot: ModelCatalogSnapshot;
  state: ModelUpdateState;
}

export function emptyModelUpdatesStore(): ModelUpdatesStore {
  return { snapshot: emptyModelCatalogSnapshot(), state: emptyModelUpdateState() };
}

function parseSnapshot(value: unknown): ModelCatalogSnapshot {
  const root = object(value);
  if (!root || root.version !== MODEL_UPDATES_SCHEMA) return emptyModelCatalogSnapshot();
  const providers: Record<string, ProviderSnapshot> = {};
  for (const [provider, entry] of Object.entries(object(root.providers) ?? {})) {
    const providerId = nonEmptyText(provider), raw = object(entry);
    if (!providerId || !raw || !KINDS.includes(raw.kind as ModelCatalogKind)) continue;
    const lastCheckedAt = validDate(raw.lastCheckedAt);
    if (!lastCheckedAt) continue;
    const models: Record<string, SeenModelRecord> = {};
    for (const [modelId, recordValue] of Object.entries(object(raw.models) ?? {})) {
      const id = nonEmptyText(modelId), record = object(recordValue);
      const fingerprint = nonEmptyText(record?.fingerprint), firstSeenAt = validDate(record?.firstSeenAt), lastSeenAt = validDate(record?.lastSeenAt);
      if (!id || !fingerprint || !firstSeenAt || !lastSeenAt) continue;
      models[id] = { fingerprint, firstSeenAt, lastSeenAt };
    }
    providers[providerId] = { kind: raw.kind as ModelCatalogKind, lastCheckedAt, models };
  }
  return { version: MODEL_UPDATES_SCHEMA, providers };
}

function parseState(value: unknown): ModelUpdateState {
  const root = object(value);
  if (!root || root.version !== MODEL_UPDATES_SCHEMA) return emptyModelUpdateState();
  const decisions: Record<string, Record<string, ModelDecision>> = {};
  for (const [provider, entry] of Object.entries(object(root.decisions) ?? {})) {
    const providerId = nonEmptyText(provider);
    if (!providerId) continue;
    const forProvider: Record<string, ModelDecision> = {};
    for (const [modelId, recordValue] of Object.entries(object(entry) ?? {})) {
      const id = nonEmptyText(modelId), raw = object(recordValue);
      const status = DECISION_STATUSES.find((candidate) => candidate === raw?.status);
      const fingerprint = nonEmptyText(raw?.fingerprint), updatedAt = validDate(raw?.updatedAt);
      if (!id || !status || !fingerprint || !updatedAt) continue;
      const snoozedUntil = status === "snoozed" ? validDate(raw?.snoozedUntil) : null;
      if (status === "snoozed" && !snoozedUntil) continue;
      forProvider[id] = { status, fingerprint, updatedAt, ...(snoozedUntil ? { snoozedUntil } : {}) };
    }
    if (Object.keys(forProvider).length > 0) decisions[providerId] = forProvider;
  }
  const mutedProviders = Array.isArray(root.mutedProviders)
    ? [...new Set(root.mutedProviders.map(nonEmptyText).filter((id): id is string => id !== null))]
    : [];
  return { version: MODEL_UPDATES_SCHEMA, decisions, mutedProviders };
}

/** Reads the JSON store. Missing, damaged or unknown data yields empty defaults instead of throwing. */
export function readModelUpdatesFile(path: string): ModelUpdatesStore {
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.isSymbolicLink()) return emptyModelUpdatesStore();
    const parsed = object(JSON.parse(readFileSync(path, "utf8")));
    if (!parsed) return emptyModelUpdatesStore();
    return { snapshot: parseSnapshot(parsed.snapshot), state: parseState(parsed.state) };
  } catch {
    return emptyModelUpdatesStore();
  }
}

/**
 * Writes the JSON store atomically: a new file is created exclusively, flushed and renamed over the name, so a stop in
 * the middle leaves the previous file whole. No file is written anywhere but at the given path.
 */
export function writeModelUpdatesFile(path: string, store: ModelUpdatesStore): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(store) + "\n", { flag: "wx", mode: 0o600 });
    const fd = openSync(tmp, "r+");
    try { fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, path);
    try {
      const dir = openSync(dirname(path), "r");
      try { fsyncSync(dir); } finally { closeSync(dir); }
    } catch { /* Some filesystems cannot flush a folder. */ }
  } catch (error) {
    try { rmSync(tmp, { force: true }); } catch { /* nothing to clean */ }
    throw error;
  }
}
