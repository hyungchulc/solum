import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { defaultModelOf } from "../settings/settings.js";
import type { Effort, SolumSettings } from "../types.js";
import { replaceFileSync } from "../replaceFile.js";

/**
 * Newly released models, noticed without ever switching anything (#527, Slice 1; comparison and change reason in
 * Slice 4; the decision list, expired-snooze pruning and reopening one model in Slice 5; durable pending suggestions
 * in Slice FQ).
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
  /** What is listed when this provider is met for the first time is no news, such as a whole account of an AI that was just connected. */
  silentAtFirst?: true;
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
  /**
   * Verified facts of the version/capability last seen (#527, Slice 4). Optional: a store written before Slice 4 has
   * none, and then a later change is reported without naming fields instead of guessing them.
   */
  facts?: ModelFacts;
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

/** The verified fields that make up a fingerprint: only these can make a seen model news again (#527, Slice 4). */
export type ModelChangedFieldName = "version" | "contextLength" | "efforts" | "fast" | "learns";

/** One verified field whose value differs from the version recorded before. Cosmetic fields are never listed. */
export type ModelChangedField =
  | { field: "version"; from: string | null; to: string | null }
  | { field: "contextLength"; from: number | null; to: number | null }
  | { field: "efforts"; from: readonly Effort[]; to: readonly Effort[] }
  | { field: "fast"; from: boolean | null; to: boolean | null }
  | { field: "learns"; from: boolean; to: boolean };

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
  /**
   * Present when this is a new version/capability of a model the snapshot recorded before (#527, Slice 4): the
   * fingerprint recorded then. Absent for a model that was not in the snapshot.
   */
  previousFingerprint?: string;
  /**
   * Present with `previousFingerprint` when the snapshot held that version's verified facts: the fields that differ.
   * Absent when the previous facts are unknown (a store from before Slice 4, or a snooze that dropped the record).
   */
  changedFields?: readonly ModelChangedField[];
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
const cloneFacts = (facts: ModelFacts): ModelFacts => ({ ...facts, efforts: [...facts.efforts] });

/** Reads facts back from the store; anything malformed yields undefined so an unknown previous value is never guessed. */
function parseFacts(value: unknown): ModelFacts | undefined {
  const raw = object(value);
  if (!raw || typeof raw.learns !== "boolean") return undefined;
  const fast = raw.fast;
  if (fast !== null && typeof fast !== "boolean") return undefined;
  const context = raw.contextLength;
  if (context !== null && validContextLength(context) === null) return undefined;
  if (![raw.name, raw.version, raw.pricingNote, raw.releasedAt].every((text) => text === null || typeof text === "string")) return undefined;
  if (!Array.isArray(raw.efforts) || raw.efforts.some((effort) => !EFFORTS.includes(effort as Effort))) return undefined;
  return {
    name: nonEmptyText(raw.name),
    version: nonEmptyText(raw.version),
    contextLength: validContextLength(context),
    efforts: validEfforts(raw.efforts),
    fast,
    learns: raw.learns,
    pricingNote: nonEmptyText(raw.pricingNote),
    releasedAt: raw.releasedAt === null ? null : validDate(raw.releasedAt) ?? nonEmptyText(raw.releasedAt),
  };
}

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
    for (const [id, record] of Object.entries(entry.models ?? {})) {
      models[id] = record.facts ? { ...record, facts: cloneFacts(record.facts) } : { ...record };
    }
    providers[provider] = { kind: entry.kind, lastCheckedAt: entry.lastCheckedAt, models };
  }
  return { version: MODEL_UPDATES_SCHEMA, providers };
}

function recordSeen(previous: SeenModelRecord | undefined, fingerprint: string, facts: ModelFacts, now: string): SeenModelRecord {
  return { fingerprint, firstSeenAt: previous?.firstSeenAt ?? now, lastSeenAt: now, facts: cloneFacts(facts) };
}

/**
 * What changed between the verified facts recorded for a model before and its facts now (#527, Slice 4). Only the
 * fields that make up the fingerprint are compared; cosmetic fields (display name, pricing note, release date) are
 * left out, because they never make a suggestion on their own. `null` means the previous facts are unknown (a store
 * written before Slice 4), so no field is named; nothing is guessed.
 */
export function changedModelFields(previous: ModelFacts | null | undefined, current: ModelFacts): ModelChangedField[] | null {
  if (!previous) return null;
  const changes: ModelChangedField[] = [];
  if (previous.version !== current.version) changes.push({ field: "version", from: previous.version, to: current.version });
  if (previous.contextLength !== current.contextLength) {
    changes.push({ field: "contextLength", from: previous.contextLength, to: current.contextLength });
  }
  if (previous.efforts.length !== current.efforts.length || previous.efforts.some((effort, index) => effort !== current.efforts[index])) {
    changes.push({ field: "efforts", from: [...previous.efforts], to: [...current.efforts] });
  }
  if (previous.fast !== current.fast) changes.push({ field: "fast", from: previous.fast, to: current.fast });
  if (previous.learns !== current.learns) changes.push({ field: "learns", from: previous.learns, to: current.learns });
  return changes;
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

function suggestionFor(catalog: ProviderCatalog, model: CatalogModel, fingerprint: string, now: string, known?: SeenModelRecord): ModelUpdateSuggestion {
  const facts = factsOf(model);
  const requiresConsent = facts.learns;
  const changed = known ? changedModelFields(known.facts, facts) : null;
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
    // Only a version the snapshot recorded before has something to compare with; a brand new model has none.
    ...(known ? { previousFingerprint: known.fingerprint } : {}),
    ...(changed !== null ? { changedFields: changed } : {}),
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
    const firstLook = baseline || (catalog.silentAtFirst === true && previous === undefined);
    const models: Record<string, SeenModelRecord> = { ...(previous?.models ?? {}) };
    const seenIds = new Set<string>();
    for (const raw of catalog.models) {
      const modelId = nonEmptyText(raw.id);
      if (!modelId || seenIds.has(modelId)) continue;
      seenIds.add(modelId);
      const model: CatalogModel = { ...raw, id: modelId };
      const fingerprint = modelFingerprint(catalog.provider, model);
      const facts = factsOf(model);
      const known = models[modelId];
      if (known?.fingerprint === fingerprint) {
        models[modelId] = { ...known, lastSeenAt: nowIso, facts: cloneFacts(facts) };
        continue;
      }
      if (firstLook) {
        models[modelId] = recordSeen(known, fingerprint, facts, nowIso);
        continue;
      }
      if (state?.mutedProviders.includes(catalog.provider)) {
        models[modelId] = recordSeen(known, fingerprint, facts, nowIso);
        continue;
      }
      const decision = state?.decisions?.[catalog.provider]?.[modelId];
      const applies = decision !== undefined && decision.fingerprint === fingerprint;
      if (applies && (decision.status === "ignored" || decision.status === "dismissed")) {
        models[modelId] = recordSeen(known, fingerprint, facts, nowIso);
        continue;
      }
      if (applies && decision.status === "snoozed") {
        const until = decision.snoozedUntil ? Date.parse(decision.snoozedUntil) : NaN;
        // Still snoozed: keep the old snapshot entry so the model can come back when the snooze ends.
        if (Number.isFinite(until) && until > now.getTime()) continue;
      }
      suggestions.push(suggestionFor(catalog, model, fingerprint, nowIso, known));
      models[modelId] = recordSeen(known, fingerprint, facts, nowIso);
    }
    next.providers[catalog.provider] = { kind: catalog.kind, lastCheckedAt: nowIso, models };
  }
  return { suggestions, snapshot: next, baseline };
}

/** Compares two sets of verified facts; unknown values stay null and a delta is given only when both sides know. */
export interface ModelFactComparison {
  contextLength: { from: number | null; to: number | null; delta: number | null };
  efforts: { from: readonly Effort[]; to: readonly Effort[]; added: readonly Effort[]; removed: readonly Effort[] };
  fast: { from: boolean | null; to: boolean | null };
  learns: { from: boolean; to: boolean };
  pricingNote: { from: string | null; to: string | null };
  version: { from: string | null; to: string | null };
}

/** Compares two catalog entries using only verified facts; unknown values stay null. */
export interface ModelComparison extends ModelFactComparison {
  fromModelId: string;
  toModelId: string;
}

export function compareModelFacts(from: ModelFacts, to: ModelFacts): ModelFactComparison {
  const delta = from.contextLength !== null && to.contextLength !== null ? to.contextLength - from.contextLength : null;
  return {
    contextLength: { from: from.contextLength, to: to.contextLength, delta },
    efforts: {
      from: [...from.efforts], to: [...to.efforts],
      added: to.efforts.filter((effort) => !from.efforts.includes(effort)),
      removed: from.efforts.filter((effort) => !to.efforts.includes(effort)),
    },
    fast: { from: from.fast, to: to.fast },
    learns: { from: from.learns, to: to.learns },
    pricingNote: { from: from.pricingNote, to: to.pricingNote },
    version: { from: from.version, to: to.version },
  };
}

export function compareModels(current: CatalogModel, candidate: CatalogModel): ModelComparison {
  return { fromModelId: current.id, toModelId: candidate.id, ...compareModelFacts(factsOf(current), factsOf(candidate)) };
}

/** Why a suggestion could not be compared with the current default model. */
export type DefaultModelComparisonUnavailable = "not-manual" | "same-as-default" | "default-not-in-catalog" | "ambiguous";

/** A suggestion's verified comparison with the model that `defaultModelOf` picks now (#527, Slice 4). */
export interface ModelDefaultComparison {
  /** What `defaultModelOf` returns now: the default model's id in manual mode, or the routing mode. */
  defaultModel: string;
  /** Verified-fact comparison from the default model to the suggestion; null when it cannot be verified. */
  comparison: ModelComparison | null;
  /** Why `comparison` is null. Absent when the comparison is given. */
  unavailable?: DefaultModelComparisonUnavailable;
}

/**
 * Compares one suggestion with the current default model, using only the verified facts read in this check.
 *
 * Only a manually chosen default is a single model: in Auto/Quota the default is a routing mode, so nothing is
 * compared ("not-manual"). The default model's facts come only from the catalogs read now; when it is not listed
 * there (Solum Local, or a CLI account model without listed ids) no facts are borrowed from the snapshot or
 * anywhere else ("default-not-in-catalog"), and two different facts under the same id are not resolved by guessing
 * ("ambiguous"). A suggestion of the default model itself has no other model to compare with
 * ("same-as-default") — its `changedFields` tells what changed from the previous version instead.
 */
export function compareWithDefaultModel(
  suggestion: Pick<ModelUpdateSuggestion, "modelId" | "facts">,
  models: Pick<SolumSettings["models"], "routingMode" | "defaultProvider">,
  catalogs: readonly ProviderCatalog[],
): ModelDefaultComparison {
  const defaultModel = defaultModelOf(models);
  if (models.routingMode !== "manual") return { defaultModel, comparison: null, unavailable: "not-manual" };
  const defaultId = defaultModel.trim();
  if (suggestion.modelId === defaultId) return { defaultModel, comparison: null, unavailable: "same-as-default" };
  const matches: ModelFacts[] = [];
  for (const catalog of catalogs) for (const model of catalog.models) {
    if (model.id.trim() === defaultId) matches.push(factsOf(model));
  }
  if (matches.length === 0) return { defaultModel, comparison: null, unavailable: "default-not-in-catalog" };
  const key = (facts: ModelFacts) => JSON.stringify([facts.version, facts.contextLength, facts.efforts, facts.fast, facts.learns, facts.pricingNote]);
  const first = matches[0]!;
  if (matches.some((facts) => key(facts) !== key(first))) return { defaultModel, comparison: null, unavailable: "ambiguous" };
  return {
    defaultModel,
    comparison: { fromModelId: defaultId, toModelId: suggestion.modelId, ...compareModelFacts(first, suggestion.facts) },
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

/** One ignore, dismiss or snooze decision as the management list shows it (#527, Slice 5). */
export interface ModelSuggestionStateEntry {
  provider: string;
  modelId: string;
  status: ModelDecisionStatus;
  /** The version/capability the decision was made for. */
  fingerprint: string;
  updatedAt: string;
  /** End of the snooze as ISO time. Only with `snoozed`. */
  snoozedUntil?: string;
  /** True when this is a snooze whose end has passed: the next check asks about the model again. */
  expired: boolean;
}

/** What the user decided about new-model suggestions, for Settings → Models (#527, Slice 5). */
export interface ModelSuggestionStateView {
  /** Every decision, ordered by provider and then model id. */
  entries: ModelSuggestionStateEntry[];
  /** Providers the user said "Don't ask about this provider" for. */
  mutedProviders: string[];
  counts: { ignored: number; dismissed: number; snoozed: number; expiredSnoozes: number };
}

/** A snooze whose end has passed (or whose end cannot be read) asks again on the next check. */
function snoozeEnded(decision: Pick<ModelDecision, "status" | "snoozedUntil">, nowMs: number): boolean {
  if (decision.status !== "snoozed") return false;
  const until = decision.snoozedUntil ? Date.parse(decision.snoozedUntil) : NaN;
  return !Number.isFinite(until) || until <= nowMs;
}

/**
 * Lists what the user decided about new-model suggestions — ignored, dismissed and snoozed models, with the end of
 * each snooze and whether it has passed — plus the muted providers and the counts (#527, Slice 5). Pure read: nothing
 * is pruned, written or changed, so Settings → Models can show "show again" / "release" beside each one. An expired
 * snooze stays listed with `expired: true` until the next recorded check prunes it and asks about the model again.
 */
export function listModelSuggestionState(state: ModelUpdateState, now: Date = new Date()): ModelSuggestionStateView {
  const nowMs = now.getTime();
  const entries: ModelSuggestionStateEntry[] = [];
  for (const [provider, decisions] of Object.entries(state.decisions)) {
    for (const [modelId, decision] of Object.entries(decisions)) {
      entries.push({
        provider, modelId, status: decision.status, fingerprint: decision.fingerprint, updatedAt: decision.updatedAt,
        ...(decision.status === "snoozed" && decision.snoozedUntil ? { snoozedUntil: decision.snoozedUntil } : {}),
        expired: snoozeEnded(decision, nowMs),
      });
    }
  }
  entries.sort((a, b) => (a.provider === b.provider ? (a.modelId < b.modelId ? -1 : a.modelId > b.modelId ? 1 : 0) : (a.provider < b.provider ? -1 : 1)));
  const counts = { ignored: 0, dismissed: 0, snoozed: 0, expiredSnoozes: 0 };
  for (const entry of entries) {
    counts[entry.status]++;
    if (entry.expired) counts.expiredSnoozes++;
  }
  return { entries, mutedProviders: [...state.mutedProviders], counts };
}

export interface PrunedModelSnoozes {
  state: ModelUpdateState;
  /** How many expired snooze decisions were dropped. */
  pruned: number;
}

/**
 * Drops every snooze whose end has passed (#527, Slice 5). A snooze already dropped the model from the snapshot when
 * it was made, so the check after the end announces the model again; this only removes the left-over decision from
 * the store. Ignored and dismissed decisions, snoozes that still run and muted providers stay. Pure: the input state
 * is not mutated.
 */
export function pruneExpiredSnoozes(state: ModelUpdateState, now: Date = new Date()): PrunedModelSnoozes {
  const nowMs = now.getTime();
  const decisions: Record<string, Record<string, ModelDecision>> = {};
  let pruned = 0;
  for (const [provider, forProvider] of Object.entries(state.decisions)) {
    const kept: Record<string, ModelDecision> = {};
    for (const [modelId, decision] of Object.entries(forProvider)) {
      if (snoozeEnded(decision, nowMs)) { pruned++; continue; }
      kept[modelId] = decision;
    }
    if (Object.keys(kept).length > 0) decisions[provider] = kept;
  }
  if (pruned === 0) return { state, pruned: 0 };
  return { state: { version: MODEL_UPDATES_SCHEMA, decisions, mutedProviders: [...state.mutedProviders] }, pruned };
}

export interface ReopenedModelSuggestion {
  state: ModelUpdateState;
  snapshot: ModelCatalogSnapshot;
  /** True when a decision was taken back and the model is asked about again on the next check. */
  reopened: boolean;
}

/**
 * "Show again" for one model (#527, Slice 5): takes back the user's ignore, dismiss or snooze decision for that
 * provider and model, and drops the model's seen record from the snapshot so the next check announces it again
 * instead of treating it as already seen. Other decisions and the muted providers stay as they were; a provider that
 * is still muted keeps the model quiet (unmute it separately). A model with no decision is left alone (`reopened:
 * false`), and the snapshot is not touched for it. Pure: the inputs are not mutated.
 */
export function reopenModelSuggestion(
  state: ModelUpdateState, snapshot: ModelCatalogSnapshot, provider: string, modelId: string,
): ReopenedModelSuggestion {
  const providerId = provider.trim(), id = modelId.trim();
  if (!providerId || !id || state.decisions[providerId]?.[id] === undefined) {
    return { state, snapshot, reopened: false };
  }
  const hadSeen = snapshot.providers[providerId]?.models?.[id] !== undefined;
  return {
    state: clearModelDecision(state, providerId, id),
    snapshot: hadSeen ? forgetSeenModel(snapshot, providerId, id) : snapshot,
    reopened: true,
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
  /**
   * Announced suggestions the user has not decided yet (#527, Slice FQ). One entry per provider + model id: a newer
   * version/capability replaces the older pending entry. Kept apart from the snapshot, which only remembers what was
   * seen, so re-opening Settings or restarting the daemon cannot swallow an undecided notice.
   */
  pending: ModelUpdateSuggestion[];
  /** The last recorded check, with what stood then for the installed AI programs. A look in the background goes by it. */
  look?: { at: string; programs: string };
}

/** Models that the user can use and has not heard of, together with what the same check found. */
export interface FoundModels {
  at: string;
  models: { provider: string; name: string }[];
}

/**
 * What the bell says about new models, newest first: one entry for each check that found some, so that a decision about one of them
 * makes no new notice of the others. It goes by the file alone and checks nothing. Only a model counts that the last check has
 * still seen and that the settings of now allow, and one that is there for the first time. Another version of a known one is
 * shown in Settings only.
 */
export function foundModels({ snapshot, state, pending, look }: ModelUpdatesStore, policy: ModelUpdatePolicy = {}, now: Date = new Date()): FoundModels[] {
  const found = new Map<string, FoundModels>();
  for (const { provider, providerKind, modelId, facts, discoveredAt, previousFingerprint } of mergePendingModelSuggestions(pending, [], state, now)) {
    const seen = snapshot.providers[provider]?.models[modelId]?.lastSeenAt;
    if (previousFingerprint || !look || seen !== look.at || !canDetectProvider(providerKind, policy)) continue;
    const entry = found.get(discoveredAt) ?? { at: discoveredAt, models: [] };
    entry.models.push({ provider, name: facts.name ?? modelId });
    found.set(discoveredAt, entry);
  }
  return [...found.values()].sort((a, b) => b.at.localeCompare(a.at));
}

export function emptyModelUpdatesStore(): ModelUpdatesStore {
  return { snapshot: emptyModelCatalogSnapshot(), state: emptyModelUpdateState(), pending: [] };
}

function cloneChangedField(field: ModelChangedField): ModelChangedField {
  return field.field === "efforts"
    ? { field: "efforts", from: [...field.from], to: [...field.to] }
    : { ...field };
}

function cloneSuggestion(suggestion: ModelUpdateSuggestion): ModelUpdateSuggestion {
  return {
    ...suggestion,
    facts: cloneFacts(suggestion.facts),
    options: { ...suggestion.options },
    actions: [...suggestion.actions],
    ...(suggestion.changedFields ? { changedFields: suggestion.changedFields.map(cloneChangedField) } : {}),
  };
}

/** A pending suggestion is decided, muted, or actively snoozed when the state says so for the same fingerprint. */
function pendingSuppressed(suggestion: ModelUpdateSuggestion, state: ModelUpdateState | null, nowMs: number): boolean {
  if (!state) return false;
  if (state.mutedProviders.includes(suggestion.provider)) return true;
  const decision = state.decisions?.[suggestion.provider]?.[suggestion.modelId];
  if (!decision || decision.fingerprint !== suggestion.fingerprint) return false;
  if (decision.status === "ignored" || decision.status === "dismissed") return true;
  if (decision.status !== "snoozed") return false;
  const until = decision.snoozedUntil ? Date.parse(decision.snoozedUntil) : NaN;
  return Number.isFinite(until) && until > nowMs;
}

/**
 * Merges stored pending suggestions with the suggestions a fresh check found (#527, Slice FQ), for storage. One entry
 * is kept per provider + model id: a newer announcement replaces the older pending entry in place, so a changed
 * version never duplicates the card. Pending entries already covered by an ignore/dismiss decision, a running snooze
 * or a muted provider are dropped. Pure: inputs are not mutated, and the order is the stored order with new models
 * appended. This keeps entries that are not currently actionable; use `reconcilePendingModelSuggestions` before
 * presenting them.
 */
export function mergePendingModelSuggestions(
  pending: readonly ModelUpdateSuggestion[] | null | undefined,
  fresh: readonly ModelUpdateSuggestion[] = [],
  state: ModelUpdateState | null = null,
  now: Date = new Date(),
): ModelUpdateSuggestion[] {
  const nowMs = now.getTime(), out: ModelUpdateSuggestion[] = [], positions = new Map<string, number>();
  const put = (suggestion: ModelUpdateSuggestion) => {
    if (pendingSuppressed(suggestion, state, nowMs)) return;
    const key = `${suggestion.provider}\u0000${suggestion.modelId}`;
    const at = positions.get(key);
    if (at === undefined) {
      positions.set(key, out.length);
      out.push(cloneSuggestion(suggestion));
    } else {
      out[at] = cloneSuggestion(suggestion);
    }
  };
  for (const suggestion of pending ?? []) put(suggestion);
  for (const suggestion of fresh) put(suggestion);
  return out;
}

/** Removes the pending entries whose provider, model id and fingerprint the user just decided. */
export function removePendingModelSuggestions(
  pending: readonly ModelUpdateSuggestion[],
  decisions: readonly Pick<ModelDecisionInput, "provider" | "modelId" | "fingerprint">[],
): ModelUpdateSuggestion[] {
  const targets = new Set(decisions.map((decision) =>
    `${decision.provider.trim()}\u0000${decision.modelId.trim()}\u0000${decision.fingerprint.trim()}`));
  return pending
    .filter((suggestion) => !targets.has(`${suggestion.provider}\u0000${suggestion.modelId}\u0000${suggestion.fingerprint}`))
    .map(cloneSuggestion);
}

/** Removes the pending entries of one provider, used when the user says "Don't ask about this provider". */
export function removePendingProviderSuggestions(
  pending: readonly ModelUpdateSuggestion[], provider: string,
): ModelUpdateSuggestion[] {
  const id = provider.trim();
  return pending.filter((suggestion) => suggestion.provider !== id).map(cloneSuggestion);
}

interface CurrentCatalogModel {
  catalog: ProviderCatalog;
  model: CatalogModel;
  fingerprint: string;
}

/** First catalog/model per provider + model id, the same entries `diffModelCatalogs` reads. */
function currentCatalogModels(catalogs: readonly ProviderCatalog[]): Map<string, CurrentCatalogModel> {
  const models = new Map<string, CurrentCatalogModel>(), providers = new Set<string>();
  for (const catalog of catalogs) {
    if (providers.has(catalog.provider)) continue;
    providers.add(catalog.provider);
    const seen = new Set<string>();
    for (const raw of catalog.models) {
      const id = nonEmptyText(raw.id);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const model: CatalogModel = { ...raw, id };
      models.set(`${catalog.provider}\u0000${id}`, {
        catalog, model, fingerprint: modelFingerprint(catalog.provider, model),
      });
    }
  }
  return models;
}

function refreshedPendingSuggestion(
  entry: ModelUpdateSuggestion, catalog: ProviderCatalog, model: CatalogModel, fingerprint: string,
): ModelUpdateSuggestion {
  const facts = factsOf(model), requiresConsent = facts.learns;
  return {
    id: `model-update:${catalog.provider}:${entry.modelId}:${fingerprint}`,
    provider: catalog.provider,
    providerName: nonEmptyText(catalog.name),
    providerKind: catalog.kind,
    modelId: entry.modelId,
    fingerprint,
    discoveredAt: entry.discoveredAt,
    facts,
    options: { reasoning: facts.efforts.length > 0, fast: facts.fast === true },
    autoSwitched: false,
    requiresConsent,
    consent: requiresConsent ? "learns-training" : null,
    actions: MODEL_UPDATE_ACTIONS,
    ...(entry.previousFingerprint ? { previousFingerprint: entry.previousFingerprint } : {}),
    ...(entry.changedFields ? { changedFields: entry.changedFields.map(cloneChangedField) } : {}),
  };
}

export interface ReconciledPendingModelSuggestions {
  /** Undecided entries to keep on disk, including models temporarily absent from the eligible catalogs. */
  pending: ModelUpdateSuggestion[];
  /** Entries actionable now: present in an eligible current catalog with the same fingerprint and refreshed facts. */
  suggestions: ModelUpdateSuggestion[];
}

/**
 * Reconciles pending suggestions with the catalogs eligible under the current settings (#527, Slice FQ).
 *
 * An entry is actionable only when the current eligible catalog still lists that provider + model id with the same
 * fingerprint; its verified facts are refreshed from that catalog (for example a changed price note or display name
 * that is not part of the fingerprint), while its discovered time and change reason stay. An entry whose provider or
 * model is not in the current eligible catalogs (offline/local-only policy, a removed CLI or model, or a temporarily
 * unreachable provider) stays in `pending` so a later check can bring it back, but is left out of `suggestions` and the
 * summary count. An entry the eligible catalog confirms has been superseded by another fingerprint is dropped rather
 * than offered as the old version. Pure: nothing is mutated.
 */
export function reconcilePendingModelSuggestions(
  pending: readonly ModelUpdateSuggestion[],
  catalogs: readonly ProviderCatalog[],
  state: ModelUpdateState | null = null,
  now: Date = new Date(),
): ReconciledPendingModelSuggestions {
  const current = currentCatalogModels(catalogs), kept: ModelUpdateSuggestion[] = [], actionable: ModelUpdateSuggestion[] = [];
  for (const entry of mergePendingModelSuggestions(pending, [], state, now)) {
    const listed = current.get(`${entry.provider}\u0000${entry.modelId}`);
    if (!listed) {
      kept.push(entry);
      continue;
    }
    if (listed.fingerprint !== entry.fingerprint) continue;
    const refreshed = refreshedPendingSuggestion(entry, listed.catalog, listed.model, listed.fingerprint);
    kept.push(refreshed);
    actionable.push(cloneSuggestion(refreshed));
  }
  return { pending: kept, suggestions: actionable };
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
      const facts = parseFacts(record?.facts);
      models[id] = { fingerprint, firstSeenAt, lastSeenAt, ...(facts ? { facts } : {}) };
    }
    providers[providerId] = { kind: raw.kind as ModelCatalogKind, lastCheckedAt, models };
  }
  return { version: MODEL_UPDATES_SCHEMA, providers };
}

function parseChangedFields(value: unknown): ModelChangedField[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const fields: ModelChangedField[] = [];
  const textOrNull = (raw: unknown): raw is string | null => raw === null || typeof raw === "string";
  const contextOrNull = (raw: unknown): raw is number | null => raw === null || validContextLength(raw) !== null;
  const fastOrNull = (raw: unknown): raw is boolean | null => raw === null || typeof raw === "boolean";
  const efforts = (raw: unknown): Effort[] | null =>
    Array.isArray(raw) && raw.every((effort) => EFFORTS.includes(effort as Effort)) ? validEfforts(raw) : null;
  for (const valueItem of value) {
    const raw = object(valueItem);
    if (!raw) return undefined;
    if (raw.field === "version" && textOrNull(raw.from) && textOrNull(raw.to)) {
      fields.push({ field: "version", from: raw.from, to: raw.to });
    } else if (raw.field === "contextLength" && contextOrNull(raw.from) && contextOrNull(raw.to)) {
      fields.push({ field: "contextLength", from: raw.from, to: raw.to });
    } else if (raw.field === "efforts") {
      const from = efforts(raw.from), to = efforts(raw.to);
      if (!from || !to) return undefined;
      fields.push({ field: "efforts", from, to });
    } else if (raw.field === "fast" && fastOrNull(raw.from) && fastOrNull(raw.to)) {
      fields.push({ field: "fast", from: raw.from, to: raw.to });
    } else if (raw.field === "learns" && typeof raw.from === "boolean" && typeof raw.to === "boolean") {
      fields.push({ field: "learns", from: raw.from, to: raw.to });
    } else {
      return undefined;
    }
  }
  return fields;
}

function parsePendingSuggestion(value: unknown): ModelUpdateSuggestion | undefined {
  const raw = object(value);
  if (!raw) return undefined;
  const provider = nonEmptyText(raw.provider), modelId = nonEmptyText(raw.modelId);
  const fingerprint = nonEmptyText(raw.fingerprint), discoveredAt = validDate(raw.discoveredAt);
  const providerKind = KINDS.find((kind) => kind === raw.providerKind);
  const facts = parseFacts(raw.facts);
  if (!provider || !modelId || !fingerprint || !discoveredAt || !providerKind || !facts) return undefined;
  const previousFingerprint = nonEmptyText(raw.previousFingerprint) ?? undefined;
  const changedFields = parseChangedFields(raw.changedFields);
  const requiresConsent = facts.learns;
  return {
    id: `model-update:${provider}:${modelId}:${fingerprint}`,
    provider,
    providerName: nonEmptyText(raw.providerName),
    providerKind,
    modelId,
    fingerprint,
    discoveredAt,
    facts,
    options: { reasoning: facts.efforts.length > 0, fast: facts.fast === true },
    autoSwitched: false,
    requiresConsent,
    consent: requiresConsent ? "learns-training" : null,
    actions: MODEL_UPDATE_ACTIONS,
    ...(previousFingerprint ? { previousFingerprint } : {}),
    ...(changedFields !== undefined ? { changedFields } : {}),
  };
}

function parsePending(value: unknown): ModelUpdateSuggestion[] {
  if (!Array.isArray(value)) return [];
  const pending: ModelUpdateSuggestion[] = [], positions = new Map<string, number>();
  for (const item of value) {
    const suggestion = parsePendingSuggestion(item);
    if (!suggestion) continue;
    const key = `${suggestion.provider}\u0000${suggestion.modelId}`, at = positions.get(key);
    if (at === undefined) {
      positions.set(key, pending.length);
      pending.push(suggestion);
    } else {
      pending[at] = suggestion;
    }
  }
  return pending;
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
    const look = object(parsed.look), at = validDate(look?.at);
    return {
      snapshot: parseSnapshot(parsed.snapshot), state: parseState(parsed.state), pending: parsePending(parsed.pending),
      ...(at && typeof look?.programs === "string" ? { look: { at, programs: look.programs } } : {}),
    };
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
    replaceFileSync(tmp, path);
    try {
      const dir = openSync(dirname(path), "r");
      try { fsyncSync(dir); } finally { closeSync(dir); }
    } catch { /* Some filesystems cannot flush a folder. */ }
  } catch (error) {
    try { rmSync(tmp, { force: true }); } catch { /* nothing to clean */ }
    throw error;
  }
}
