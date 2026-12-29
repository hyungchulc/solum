import { join } from "node:path";
import {
  canDetectProvider, catalogsFromDetectedModels, catalogsFromLocalModels, clearModelDecision, detectAvailableModels,
  diffModelCatalogs, dismissModel, forgetSeenModel, getSettings, ignoreModel, MODEL_UPDATES_FILE, modelUpdatePolicy,
  muteProvider, ollamaElsewhere, readLocalModels, readModelUpdatesFile, snoozeModel, unmuteProvider, workspaceKey,
  writeModelUpdatesFile, type ModelProviderInfo, type ModelUpdatesStore, type ModelUpdateState, type ProviderCatalog,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { refuse } from "./refuse.js";
import { InputError, optString, reqString } from "./validate.js";

/**
 * The daemon side of new model detection (#527, Slice 2).
 *
 * A check reads free metadata only: which CLI programs are on PATH, OpenCode's compiled-in list, and the tags of the
 * configured Ollama. No model request is sent, nothing is bought, and nothing is switched here — a check only records
 * what it saw in `model-updates.json` and returns the suggestions for what is new. Following Slice 1, the first check
 * only records the models that are already there. The user's decisions (ignore, dismiss, snooze, mute) are stored in
 * the same file through the same workspace guard as other model changes.
 */

interface ModelCall {
  ctx: SolumContext;
  params: string[];
  body: Record<string, unknown>;
  signal: AbortSignal;
  workspaceSeen?: string;
}

const storePath = (ctx: SolumContext) => join(ctx.workspaceDir, MODEL_UPDATES_FILE);

/** One check or decision at a time for each workspace, so two calls cannot both announce the same model. */
const queues = new WeakMap<SolumContext, Promise<unknown>>();
function serialized<T>(ctx: SolumContext, run: () => Promise<T> | T): Promise<T> {
  const previous = queues.get(ctx) ?? Promise.resolve();
  const next = previous.then(run, run);
  queues.set(ctx, next.then(() => undefined, () => undefined));
  return next;
}

function requireScope(call: ModelCall) {
  if (call.ctx.recoveryOnly || call.workspaceSeen !== call.ctx.workspaceKey || workspaceKey(call.ctx.db) !== call.ctx.workspaceKey) {
    throw refuse(409, "Solum has another workspace open now, or a backup was restored in this one. Nothing was done. Refresh to see it.");
  }
  call.signal.throwIfAborted();
}

/** Free metadata only: CLI presence and OpenCode's list, plus the Ollama catalog. No model request is sent. */
async function readCatalogs(policy: ReturnType<typeof modelUpdatePolicy>, signal: AbortSignal): Promise<ProviderCatalog[]> {
  const local = policy.localOnly === true || policy.offline === true;
  // An Ollama at another computer is an outside provider: local-only and offline never ask it.
  const askOllama = !(local && ollamaElsewhere() !== undefined);
  const [providers, ollama] = await Promise.all([
    canDetectProvider("cli", policy) ? detectAvailableModels({ includeOllama: false }) : Promise.resolve([] as ModelProviderInfo[]),
    askOllama ? readLocalModels({ signal }) : Promise.resolve(null),
  ]);
  signal.throwIfAborted();
  return [
    ...catalogsFromDetectedModels(providers),
    ...(ollama ? catalogsFromLocalModels(ollama) : []),
  ];
}

export interface ModelSuggestionsAnswer {
  suggestions: ReturnType<typeof diffModelCatalogs>["suggestions"];
  /** True when this check only recorded the models that were already there. */
  baseline: boolean;
  checkedAt: string;
  /** False when Settings → Models ("Tell me about new models") switched detection off. */
  enabled: boolean;
  /** True when this call recorded the snapshot; a read-only call without the workspace key records nothing. */
  stored: boolean;
  mutedProviders: string[];
}

/**
 * Checks the configured providers against the last snapshot and returns what is new. The returned snapshot holds the
 * announced models, so an unchanged catalog yields none on the next call. Only a client of this workspace records
 * what it saw: a call without the workspace key gets suggestions but cannot silence a notice for it.
 */
export async function modelSuggestions(call: ModelCall): Promise<ModelSuggestionsAnswer> {
  const { ctx, signal, workspaceSeen } = call;
  return serialized(ctx, async () => {
    const now = new Date(), path = storePath(ctx), store = readModelUpdatesFile(path);
    const policy = modelUpdatePolicy(getSettings(ctx.db));
    if (policy.enabled === false) {
      return { suggestions: [], baseline: false, checkedAt: now.toISOString(), enabled: false, stored: false, mutedProviders: store.state.mutedProviders };
    }
    const catalogs = await readCatalogs(policy, signal);
    const diff = diffModelCatalogs({ catalogs, snapshot: store.snapshot, state: store.state, now, policy });
    const stored = !ctx.recoveryOnly && workspaceKey(ctx.db) === ctx.workspaceKey && workspaceSeen === ctx.workspaceKey;
    if (stored) writeModelUpdatesFile(path, { snapshot: diff.snapshot, state: store.state });
    return {
      suggestions: diff.suggestions, baseline: diff.baseline, checkedAt: now.toISOString(), enabled: true, stored,
      mutedProviders: store.state.mutedProviders,
    };
  });
}

/** Applies one decision in this workspace and writes the store atomically. */
function changeState(call: ModelCall, apply: (store: ModelUpdatesStore, now: Date) => ModelUpdatesStore): Promise<{ state: ModelUpdateState }> {
  requireScope(call);
  return serialized(call.ctx, () => {
    const path = storePath(call.ctx), store = readModelUpdatesFile(path);
    const next = apply(store, new Date());
    writeModelUpdatesFile(path, next);
    return { state: next.state };
  });
}

function decisionOf(body: Record<string, unknown>) {
  const provider = reqString(body, "provider").trim(), modelId = reqString(body, "modelId").trim(), fingerprint = reqString(body, "fingerprint").trim();
  if (provider.length > 200 || modelId.length > 200) throw new InputError("provider and modelId must each name one provider and one model.");
  // The fingerprint is the 16 hex characters that `modelFingerprint` gives a suggestion.
  if (!/^[0-9a-f]{16}$/.test(fingerprint)) throw new InputError("fingerprint must be the one that the suggestion carried.");
  return { provider, modelId, fingerprint };
}

/** "Ignore this model": never ask about this provider + model + version/capability again. */
export function ignoreSuggestion(call: ModelCall) {
  const { provider, modelId, fingerprint } = decisionOf(call.body);
  return changeState(call, (store, now) => ({ ...store, state: ignoreModel(store.state, { provider, modelId, fingerprint, now }) }));
}

/** Dismissed notices stay quiet for the same version/capability too. */
export function dismissSuggestion(call: ModelCall) {
  const { provider, modelId, fingerprint } = decisionOf(call.body);
  return changeState(call, (store, now) => ({ ...store, state: dismissModel(store.state, { provider, modelId, fingerprint, now }) }));
}

/**
 * Asks again after a while (seven days when no end is given). The check already recorded the announced model in the
 * snapshot, so the snooze drops it there: the decision keeps it quiet while the snooze lasts, and the next check after
 * it ends announces it again.
 */
export function snoozeSuggestion(call: ModelCall) {
  const { provider, modelId, fingerprint } = decisionOf(call.body);
  const until = optString(call.body, "until");
  return changeState(call, (store, now) => {
    let state: ModelUpdateState;
    try {
      state = snoozeModel(store.state, { provider, modelId, fingerprint, now, ...(until === undefined ? {} : { until }) });
    } catch (error) {
      if (error instanceof RangeError) throw new InputError("until must be a time, such as 2027-01-06T00:00:00Z.");
      throw error;
    }
    return { state, snapshot: forgetSeenModel(store.snapshot, provider, modelId) };
  });
}

/** Takes an ignore/dismiss/snooze back for one model. A snoozed model is asked about again on the next check. */
export function clearSuggestion(call: ModelCall) {
  const provider = reqString(call.body, "provider").trim(), modelId = reqString(call.body, "modelId").trim();
  if (provider.length > 200 || modelId.length > 200) throw new InputError("provider and modelId must each name one provider and one model.");
  return changeState(call, (store) => ({ ...store, state: clearModelDecision(store.state, provider, modelId) }));
}

function providerOf(call: ModelCall): string {
  const provider = call.params[0]?.trim() ?? "";
  if (!provider || provider.length > 200) throw new InputError("A provider id is required.");
  return provider;
}

/** "Don't ask about this provider": what it lists is recorded silently. */
export function muteModelProvider(call: ModelCall) {
  const provider = providerOf(call);
  return changeState(call, (store) => ({ ...store, state: muteProvider(store.state, provider) }));
}

/** Asks about the provider again; models already recorded silently stay quiet. */
export function unmuteModelProvider(call: ModelCall) {
  const provider = providerOf(call);
  return changeState(call, (store) => ({ ...store, state: unmuteProvider(store.state, provider) }));
}
