import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  apiChoice, ApiKeys, assertExecutionAllowed, canDetectProvider, catalogIdentity, catalogsFromApiKeys, catalogsFromDetectedModels, catalogsFromLocalModels, clearModelDecision, codexCatalog,
  compareWithDefaultModel, detectAvailableModels, diffModelCatalogs, dismissModel, dismissModels, findExecutable, forgetSeenModel,
  getSettings, ignoreModel, isIncognito, listModelSuggestionState, modelFingerprint, mergePendingModelSuggestions, MODEL_UPDATES_FILE, modelSwitches, modelUpdatePolicy,
  muteProvider, namedModelRows, ollamaElsewhere, pruneExpiredSnoozes, readLocalModels, readModelUpdatesFile, reconcilePendingModelSuggestions,
  reopenModelSuggestion, removePendingModelSuggestions, removePendingProviderSuggestions, snoozeModel,
  summarizeModelSuggestions, unmuteProvider, updateSettings, workspaceKey, writeModelUpdatesFile,
  type ModelDefaultComparison, type ModelSwitch, type ModelProviderInfo, type ModelSuggestionStateView, type ModelUpdateState,
  type ModelUpdateSuggestion, type ModelUpdateSummary, type ModelUpdatesStore, type ProviderCatalog, type SolumSettings,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError, refuse } from "./refuse.js";
import { asObject, InputError, optString, reqString } from "./validate.js";

/**
 * The daemon side of new model detection (#527, Slice 2; summary and batch dismiss in Slice 3; comparison against
 * the current default and the change reason in Slice 4; the decision list, expired-snooze cleanup and reopening one
 * model in Slice 5; durable pending suggestions in Slice FQ).
 *
 * A check reads free metadata only: which CLI programs are on PATH, OpenCode's compiled-in list, the list that Codex keeps in a
 * file of its own, the names in the help of Claude, the tags of the configured Ollama, and what a company lists for an API key of
 * the user. It runs when the app asks, and by `startModelLooks` once a day. No model request is sent, nothing is bought, and nothing is switched here — a check only records
 * what it saw in `model-updates.json` and returns the suggestions for what is new. Following Slice 1, the first check
 * only records the models that are already there. While Solum is incognito a check records nothing at all (the session is
 * asked again after the provider check, so a session that began meanwhile counts too): the answer still says what it
 * would suggest, and no snapshot, decision or pruned snooze is left behind. The user's decisions (ignore, dismiss,
 * snooze, mute) are stored in
 * the same file through the same workspace guard as other model changes. `GET /api/models/suggestions/summary` runs
 * the same check but never records it (a badge that polls cannot swallow a notice), and
 * `POST /api/models/suggestions/dismiss-all` dismisses the suggestions the caller lists in one atomic write.
 * `GET /api/models/suggestions/state` lists the decisions (with each snooze's end and whether it has passed) and
 * `POST /api/models/suggestions/unignore` takes one back so the next check announces the model again; a recorded
 * check also drops snoozes whose end has passed (#527, Slice 5).
 */

interface ModelCall {
  ctx: SolumContext;
  params: string[];
  body: Record<string, unknown>;
  signal: AbortSignal;
  /** The request has the `X-Solum-Request: 1` header of the user's app. */
  asked: boolean;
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

/** Capture the exact workspace before waiting in the queue; never resolve a late call against its replacement. */
function scopeOf({ ctx, signal, workspaceSeen }: Pick<ModelCall, "ctx" | "signal" | "workspaceSeen">, requireKey = false) {
  const db = ctx.db, dir = ctx.workspaceDir, key = ctx.workspaceKey;
  const check = () => {
    signal.throwIfAborted();
    ctx.closing?.signal.throwIfAborted();
    if (ctx.recoveryOnly || ctx.db !== db || ctx.workspaceDir !== dir || ctx.workspaceKey !== key ||
        workspaceKey(db) !== key || ((requireKey || workspaceSeen !== undefined) && workspaceSeen !== key)) {
      throw refuse(409, "Solum has another workspace open now, or a backup was restored in this one. Nothing was done. Refresh to see it.");
    }
  };
  check();
  return check;
}
const requireScope = (call: ModelCall) => scopeOf(call, true);

/** The programs that an account of an AI is used through. */
const PROGRAMS = ["claude", "codex", "opencode"];
/**
 * What stands for the installed programs now: which file each one is, and which models Codex has written down for itself. An update
 * of one changes it. Nothing is started and nobody is asked for this, so it can be looked at often.
 */
async function programsNow(): Promise<string> {
  const files = await Promise.all(PROGRAMS.map(async (name) => {
    const path = await findExecutable(name);
    return path ? (await catalogIdentity(path))?.key ?? path : "";
  }));
  const codex = files[PROGRAMS.indexOf("codex")] ? await codexCatalog() : [];
  return createHash("sha256").update(JSON.stringify([files, codex.map(({ model }) => model).sort()])).digest("hex");
}

/** The user's own keys. A workspace that never had one is only read here, and gets no table for that. */
const keysOf = (ctx: SolumContext) => ctx.db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'model_api_keys'").get() ? new ApiKeys(ctx.db).list() : [];
/** A list that is this new is not asked for again. */
const FRESH_MS = 60_000;
/**
 * Asks the companies of the user's own API keys which models they have, each with its key. That is no question to a model and costs
 * nothing. One that does not answer keeps the list that it gave last. Returns the names of those.
 */
async function askCompanies(ctx: SolumContext, signal: AbortSignal): Promise<string[]> {
  const due = catalogsFromApiKeys(keysOf(ctx).filter(({ checkedAt }) => !(Math.abs(Date.now() - Date.parse(checkedAt ?? "")) < FRESH_MS)));
  if (!due.length) return [];
  const keys = new ApiKeys(ctx.db), within = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  const failed = await Promise.all(due.map(({ provider, name }) => keys.check(provider, within).then(() => "", () => name!)));
  signal.throwIfAborted();
  return failed.filter(Boolean);
}

/**
 * Free metadata only: CLI presence, OpenCode's list, what Codex has written down and what the help of Claude names, what the companies
 * have listed for the user's API keys, plus the Ollama catalog. No model request is sent.
 */
async function readCatalogs(ctx: SolumContext, policy: ReturnType<typeof modelUpdatePolicy>, signal: AbortSignal): Promise<ProviderCatalog[]> {
  const local = policy.localOnly === true || policy.offline === true;
  // An Ollama at another computer is an outside provider: local-only and offline never ask it.
  const askOllama = !(local && ollamaElsewhere() !== undefined);
  const [providers, ollama] = await Promise.all([
    canDetectProvider("cli", policy) ? detectAvailableModels({ includeOllama: false }) : Promise.resolve([] as ModelProviderInfo[]),
    askOllama ? readLocalModels({ signal }) : Promise.resolve(null),
  ]);
  const named = await namedModelRows(providers);
  signal.throwIfAborted();
  return [
    ...catalogsFromDetectedModels([...providers, ...named]),
    ...(canDetectProvider("api", policy) ? catalogsFromApiKeys(keysOf(ctx)) : []),
    ...(ollama ? catalogsFromLocalModels(ollama) : []),
  ];
}

export interface ComparedModelSuggestion extends ModelUpdateSuggestion {
  /**
   * Verified-fact comparison with the model `defaultModelOf` picks now (#527, Slice 4), computed from the catalogs
   * read in this check only. `comparison` is null with an `unavailable` reason when it cannot be verified (not a
   * manual default, default not listed, or the suggestion is the default model itself).
   */
  comparison: ModelDefaultComparison;
}

export interface ModelSuggestionsAnswer {
  suggestions: ComparedModelSuggestion[];
  /** True when this check only recorded the models that were already there. */
  baseline: boolean;
  checkedAt: string;
  /** False when Settings → Models ("Tell me about new models") switched detection off. */
  enabled: boolean;
  /** True when this call recorded the snapshot; a read-only call without the workspace key records nothing. */
  stored: boolean;
  mutedProviders: string[];
  /** Companies that did not answer now. What they listed last counts. */
  unanswered?: string[];
}

/** One check against the stored snapshot. Reads only: callers decide whether the check is recorded. `ask`: the companies of the API keys are asked first. */
async function checkModelUpdates(ctx: SolumContext, signal: AbortSignal, checkScope: () => void, ask = false) {
  checkScope();
  const now = new Date(), store = readModelUpdatesFile(storePath(ctx));
  const policy = modelUpdatePolicy(getSettings(ctx.db));
  if (policy.enabled === false) return { now, store, diff: null, catalogs: [] as ProviderCatalog[], unanswered: [] };
  const unanswered = ask && canDetectProvider("api", policy) ? await askCompanies(ctx, signal) : [];
  checkScope();
  const catalogs = await readCatalogs(ctx, policy, signal);
  checkScope();
  // A result checked under an older opt-in/local-only policy must not be returned or recorded.
  const current = modelUpdatePolicy(getSettings(ctx.db));
  if (policy.enabled !== current.enabled || policy.localOnly !== current.localOnly || policy.offline !== current.offline) {
    throw refuse(409, "Model discovery settings changed. Nothing was recorded. Check again.");
  }
  const diff = diffModelCatalogs({ catalogs, snapshot: store.snapshot, state: store.state, now, policy });
  return { now, store, diff, catalogs, unanswered };
}

/**
 * Checks the configured providers against the last snapshot and returns waiting suggestions: the newly announced
 * ones plus the still-undecided `pending` ones stored in `model-updates.json` that are present in the eligible current
 * catalogs (#527, Slice FQ). Only a client of this workspace records what it saw: a call without the workspace key
 * gets suggestions but cannot persist or silence a notice for it. A pending suggestion stays actionable across
 * re-open, unmount and daemon restart until ignore, dismiss, dismiss-all or snooze removes it; a newer provider +
 * model version replaces the old pending entry. A pending entry whose provider/model is temporarily unavailable or
 * excluded by offline/local-only policy is kept on disk but hidden from active suggestions and summary counts until
 * it is eligible again.
 *
 * Each suggestion carries additive comparison metadata (#527, Slice 4): `comparison` with the current manual
 * default model, and — when the model was recorded before with other verified facts — `previousFingerprint` and
 * `changedFields` (#527, Slice 4). Nothing is switched, and no default, role or Auto route changes.
 */
export async function modelSuggestions(call: ModelCall): Promise<ModelSuggestionsAnswer> {
  const { ctx, signal, workspaceSeen } = call, check = scopeOf(call);
  // Model discovery leaves no snapshot, decision or pruned snooze in Incognito. Check the session again after the
  // asynchronous metadata read, as well as the captured workspace and current discovery policy.
  const quiet = isIncognito(ctx.db), incognitoVersion = ctx.incognito.version;
  return serialized(ctx, async () => {
    // Before the check, so that an update in the middle of it is looked at again.
    const programs = await programsNow();
    // Only the app and Solum itself make it go out to a company, and never in Incognito.
    const { now, store, diff, catalogs, unanswered } = await checkModelUpdates(ctx, signal, check, call.asked && !quiet && !isIncognito(ctx.db));
    check();
    if (!diff) {
      return { suggestions: [], baseline: false, checkedAt: now.toISOString(), enabled: false, stored: false, mutedProviders: store.state.mutedProviders };
    }
    const models = getSettings(ctx.db).models;
    // Asked again after the read, together with the policy itself: a session that began while the check waited in the
    // queue or read the providers is a session, and a detection that was switched off meanwhile records nothing either.
    // Leaving also advances the Incognito version; a read spanning the entire session cannot silently record afterward.
    const recordable = !quiet && ctx.incognito.version === incognitoVersion && !isIncognito(ctx.db) && modelUpdatePolicy(getSettings(ctx.db)).enabled !== false;
    const stored = recordable && !ctx.recoveryOnly && workspaceKey(ctx.db) === ctx.workspaceKey && workspaceSeen === ctx.workspaceKey;
    // An expired snooze is announced again by this check; its left-over decision leaves in the same write (#527, Slice 5).
    const { state } = stored ? pruneExpiredSnoozes(store.state, now) : { state: store.state };
    const merged = mergePendingModelSuggestions(store.pending, diff.suggestions, state, now);
    const reconciled = reconcilePendingModelSuggestions(merged, catalogs, state, now);
    const suggestions: ComparedModelSuggestion[] = reconciled.suggestions.map((suggestion) => ({
      ...suggestion, comparison: compareWithDefaultModel(suggestion, models, catalogs),
    }));
    if (stored) {
      writeModelUpdatesFile(storePath(ctx), { snapshot: diff.snapshot, state, pending: reconciled.pending, look: { at: now.toISOString(), programs } });
    }
    return {
      suggestions, baseline: diff.baseline, checkedAt: now.toISOString(), enabled: true, stored,
      mutedProviders: store.state.mutedProviders,
      ...(unanswered.length && { unanswered }),
    };
  });
}

export interface ModelSuggestionSummaryAnswer extends ModelUpdateSummary {
  /** True when this check only recorded the models that were already there. */
  baseline: boolean;
  checkedAt: string;
  /** False when Settings → Models ("Tell me about new models") switched detection off. */
  enabled: boolean;
  mutedProviders: string[];
}

/**
 * A light count for a badge or a dashboard: how many new-model suggestions wait, by provider, and how many need the
 * #302 terms consent first. It runs the same read-only check as `GET /api/models/suggestions` but never records it,
 * so a badge that keeps asking cannot swallow a notice: the next `GET /api/models/suggestions` of this workspace
 * still announces what is new. It also counts the persisted `pending` suggestions that are present in the eligible
 * current catalogs (#527, Slice FQ) without changing them. No setting, default, role or Auto route is changed here either.
 */
export async function modelSuggestionSummary(call: Pick<ModelCall, "ctx" | "signal" | "workspaceSeen">): Promise<ModelSuggestionSummaryAnswer> {
  const { ctx, signal } = call, check = scopeOf(call);
  return serialized(ctx, async () => {
    const { now, store, diff, catalogs } = await checkModelUpdates(ctx, signal, check);
    check();
    const merged = diff ? mergePendingModelSuggestions(store.pending, diff.suggestions, store.state, now) : [];
    const waiting = diff ? reconcilePendingModelSuggestions(merged, catalogs, store.state, now).suggestions : [];
    return {
      ...summarizeModelSuggestions(waiting), baseline: diff?.baseline ?? false,
      checkedAt: now.toISOString(), enabled: diff !== null, mutedProviders: [...store.state.mutedProviders],
    };
  });
}

/** Applies one decision in this workspace and writes the store atomically. */
function changeState(call: ModelCall, apply: (store: ModelUpdatesStore, now: Date) => ModelUpdatesStore): Promise<{ state: ModelUpdateState }> {
  const check = requireScope(call);
  return serialized(call.ctx, () => {
    check();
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
  const decision = decisionOf(call.body);
  return changeState(call, (store, now) => ({
    ...store,
    state: ignoreModel(store.state, { ...decision, now }),
    pending: removePendingModelSuggestions(store.pending, [decision]),
  }));
}

/** Dismissed notices stay quiet for the same version/capability too. */
export function dismissSuggestion(call: ModelCall) {
  const decision = decisionOf(call.body);
  return changeState(call, (store, now) => ({
    ...store,
    state: dismissModel(store.state, { ...decision, now }),
    pending: removePendingModelSuggestions(store.pending, [decision]),
  }));
}

/** The most suggestions one dismiss-all call may name: a list the user reviewed, not a dump of everything. */
export const MAX_DISMISS_ALL = 200;

/**
 * "Dismiss all": dismisses the suggestions the caller names — `suggestions` is a list of
 * `{ provider, modelId, fingerprint }` exactly as the suggestions carried them. Only those versions are dismissed, so
 * a model that appeared after the user looked is not silenced unseen. The workspace guard is that of the single
 * decision routes, and all decisions go into the store in one atomic write.
 */
export function dismissAllSuggestions(call: ModelCall) {
  const list = call.body.suggestions;
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_DISMISS_ALL) {
    throw new InputError(`suggestions must be a non-empty list of at most ${MAX_DISMISS_ALL} suggestions.`);
  }
  const items = list.map((entry) => decisionOf(asObject(entry, "suggestion")));
  const check = requireScope(call);
  return serialized(call.ctx, () => {
    check();
    const path = storePath(call.ctx), store = readModelUpdatesFile(path), now = new Date();
    const state = dismissModels(store.state, items.map((item) => ({ ...item, now })));
    const pending = removePendingModelSuggestions(store.pending, items);
    writeModelUpdatesFile(path, { ...store, state, pending });
    return { dismissed: new Set(items.map((item) => `${item.provider}\u0000${item.modelId}`)).size, state };
  });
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
    return {
      ...store, state,
      snapshot: forgetSeenModel(store.snapshot, provider, modelId),
      pending: removePendingModelSuggestions(store.pending, [{ provider, modelId, fingerprint }]),
    };
  });
}

/** Takes an ignore/dismiss/snooze back for one model. A snoozed model is asked about again on the next check. */
export function clearSuggestion(call: ModelCall) {
  const provider = reqString(call.body, "provider").trim(), modelId = reqString(call.body, "modelId").trim();
  if (provider.length > 200 || modelId.length > 200) throw new InputError("provider and modelId must each name one provider and one model.");
  return changeState(call, (store) => ({ ...store, state: clearModelDecision(store.state, provider, modelId) }));
}

const UI_ACTOR = "desktop_ui";

/** The user's own change of a suggestion decision is recorded in the audit log as `user_direct`, with fixed wording. */
function authorizeSuggestionChange(ctx: SolumContext, target: string) {
  assertExecutionAllowed(
    { action: "settings_change", target, provenance: "user_direct", actor: UI_ACTOR },
    (decision) => ctx.db.recordAudit({ ...decision, actor: UI_ACTOR }),
  );
}

/**
 * `GET /api/models/suggestions/state`: what the user ignored, dismissed or snoozed, with the end of each snooze and
 * whether it has passed, plus the muted providers and the counts (#527, Slice 5). It reads only the stored decisions:
 * no provider is checked, nothing is written, and an expired snooze stays listed with `expired: true` until the next
 * recorded check prunes it and asks about the model again. A plain read needs no `X-Solum-Request` header and no
 * workspace key.
 */
export function modelSuggestionState({ ctx }: Pick<ModelCall, "ctx">): ModelSuggestionStateView {
  return listModelSuggestionState(readModelUpdatesFile(storePath(ctx)).state, new Date());
}

/**
 * `POST /api/models/suggestions/unignore`: "show again" for one model (#527, Slice 5). Clears the ignore, dismiss or
 * snooze decision for `{ provider, modelId }` and drops the model's seen record, so the next check announces it again
 * — with the comparison metadata it can verify. Needs the header `X-Solum-Request: 1` (403 without it, before
 * anything is read), a valid provider and modelId (400) and this workspace's key (409). The change is the user's own
 * and is audited as a `user_direct` `settings_change`; a model with no decision changes nothing and leaves no audit
 * entry (`reopened: false`). A muted provider stays muted, so its models stay quiet until it is unmuted.
 */
export function unignoreSuggestion(call: ModelCall) {
  if (!call.asked) throw new HttpError(403, "Reopening a new-model suggestion needs the header X-Solum-Request: 1.");
  const provider = reqString(call.body, "provider").trim(), modelId = reqString(call.body, "modelId").trim();
  if (provider.length > 200 || modelId.length > 200) throw new InputError("provider and modelId must each name one provider and one model.");
  const check = requireScope(call);
  return serialized(call.ctx, () => {
    check();
    const path = storePath(call.ctx), store = readModelUpdatesFile(path);
    const reopened = reopenModelSuggestion(store.state, store.snapshot, provider, modelId);
    if (!reopened.reopened) return { reopened: false, state: store.state };
    authorizeSuggestionChange(call.ctx, `show the new-model suggestion for ${provider}/${modelId} again`);
    writeModelUpdatesFile(path, { ...store, snapshot: reopened.snapshot, state: reopened.state });
    return { reopened: true, state: reopened.state };
  });
}

/** The model of a suggestion, when its provider lists it now just as it was shown. */
async function listedNow(ctx: SolumContext, { provider: of, modelId, fingerprint }: ReturnType<typeof decisionOf>, signal: AbortSignal) {
  const catalogs = await readCatalogs(ctx, modelUpdatePolicy(getSettings(ctx.db)), signal);
  const listed = catalogs.find(({ provider }) => provider === of)?.models.find(({ id }) => id.trim() === modelId);
  if (!listed || modelFingerprint(of, listed) !== fingerprint) throw refuse(409, "This model is not offered as it was shown any more. Nothing was changed. Check again.");
  return listed;
}

/** Solum asks only those models of an API key that the user has chosen, and a press on "Use it" or "Try in this chat" chooses one. */
function chooseOfKey(ctx: SolumContext, modelId: string) {
  const api = apiChoice(modelId), keys = new ApiKeys(ctx.db), key = api && keys.list().find(({ slot }) => slot === api.slot);
  if (key && !key.chosen.includes(api.model)) keys.choose(api.slot, [...key.chosen, api.model]);
}

/**
 * `POST /api/models/suggestions/try`: "Try in this chat". The app puts the model into the draft of Home then, as if the user had
 * picked it there. No setting changes, and the suggestion goes on waiting, because trying is no decision.
 */
export async function trySuggestion(call: ModelCall): Promise<{ modelId: string }> {
  if (!call.asked) throw new HttpError(403, "Trying a new model needs the header X-Solum-Request: 1.");
  const { ctx, body, signal } = call, decision = decisionOf(body), check = requireScope(call);
  return serialized(ctx, async () => {
    check();
    await listedNow(ctx, decision, signal);
    check();
    authorizeSuggestionChange(ctx, `try ${decision.modelId} in the chat`);
    chooseOfKey(ctx, decision.modelId);
    return { modelId: decision.modelId };
  });
}

/**
 * `POST /api/models/suggestions/use`: "Use it". Puts the new model where the body says, which is what the user has seen: `from`
 * stands in these places now and `to` comes there. The places are worked out again from the settings of this moment, and the model
 * has to be in what its provider lists now, as it was when it was shown. Anything else is refused and nothing changes. No other
 * choice, no order of Auto and no other setting is touched. Terms of a model that learns are asked about by the app before this,
 * as for every other choice of a model, and Solum asks no such model without that yes.
 */
export async function useSuggestion(call: ModelCall): Promise<{ settings: SolumSettings }> {
  if (!call.asked) throw new HttpError(403, "Using a new model needs the header X-Solum-Request: 1.");
  const { ctx, body, signal } = call, decision = decisionOf(body), from = reqString(body, "from").trim(), to = reqString(body, "to").trim(), places = body.places;
  if (!Array.isArray(places) || !places.length || !places.every((place) => typeof place === "string")) throw new InputError("places must be a non-empty list of names.");
  const check = requireScope(call);
  return serialized(ctx, async () => {
    check();
    const listed = await listedNow(ctx, decision, signal);
    check();
    const { models } = getSettings(ctx.db), shown = JSON.stringify([from, to, [...places].sort()]);
    const now = modelSwitches(models, { modelId: decision.modelId, fast: listed.fast === true }).find((one: ModelSwitch) => JSON.stringify([one.from, one.to, [...one.places].sort()]) === shown);
    if (!now) throw refuse(409, "Your choice of models has changed since this was shown. Nothing was changed. Check again.");
    authorizeSuggestionChange(ctx, `use ${to} instead of ${from}`);
    chooseOfKey(ctx, decision.modelId);
    const roles = Object.fromEntries(now.places.filter((place) => place !== "default").map((place) => [place, to]));
    const settings = updateSettings(ctx.db, { models: { ...(now.places.includes("default") && { defaultProvider: to }), ...(Object.keys(roles).length && { taskOverrides: roles }) } });
    // The user has decided, so it is no news any more.
    const path = storePath(ctx), store = readModelUpdatesFile(path);
    writeModelUpdatesFile(path, { ...store, pending: removePendingModelSuggestions(store.pending, [decision]) });
    ctx.chatQueue.settle();
    await ctx.followSettings();
    return { settings };
  });
}

/** Between two checks that Solum makes by itself. */
const EVERY_MS = 86_400_000;

/**
 * One check that nobody asked for: once a day, and earlier when an AI program was updated or Codex has new models in its list. Off
 * with "Tell me about new models", in Incognito and while only models on this computer may be used. When it was made stands in the
 * same file, so a start of solumd alone is no reason for one. Tells whether there was one.
 */
export async function lookForModels(ctx: SolumContext, signal: AbortSignal, now = new Date()): Promise<boolean> {
  const policy = modelUpdatePolicy(getSettings(ctx.db));
  if (ctx.recoveryOnly || policy.enabled === false || policy.localOnly || isIncognito(ctx.db)) return false;
  const { look } = readModelUpdatesFile(storePath(ctx)), since = look ? now.getTime() - Date.parse(look.at) : Infinity;
  // A clock that was ahead must not keep it quiet for long.
  if (look && since >= 0 && since < EVERY_MS && look.programs === await programsNow()) return false;
  signal.throwIfAborted();
  await modelSuggestions({ ctx, signal, params: [], body: {}, asked: true, workspaceSeen: ctx.workspaceKey });
  return true;
}

/** Looks from time to time whether a check is due, for as long as solumd runs. Returns how to end that. */
export function startModelLooks(ctx: SolumContext, { firstMs = 5 * 60_000, everyMs = 60 * 60_000 } = {}): () => Promise<void> {
  const ended = new AbortController(), signal = ctx.closing ? AbortSignal.any([ctx.closing.signal, ended.signal]) : ended.signal;
  let timer: ReturnType<typeof setTimeout>, running: Promise<unknown> = Promise.resolve();
  const next = (ms: number) => {
    timer = setTimeout(() => {
      // A provider that is away or a setting that has changed meanwhile: the next time looks again.
      running = lookForModels(ctx, signal).catch(() => {}).finally(() => { if (!signal.aborted) next(everyMs); });
    }, ms);
    timer.unref();
  };
  next(firstMs);
  return async () => { ended.abort(); clearTimeout(timer); await running; };
}

function providerOf(call: ModelCall): string {
  const provider = call.params[0]?.trim() ?? "";
  if (!provider || provider.length > 200) throw new InputError("A provider id is required.");
  return provider;
}

/** "Don't ask about this provider": what it lists is recorded silently. */
export function muteModelProvider(call: ModelCall) {
  const provider = providerOf(call);
  return changeState(call, (store) => ({
    ...store,
    state: muteProvider(store.state, provider),
    pending: removePendingProviderSuggestions(store.pending, provider),
  }));
}

/** Asks about the provider again; models already recorded silently stay quiet. */
export function unmuteModelProvider(call: ModelCall) {
  const provider = providerOf(call);
  return changeState(call, (store) => ({ ...store, state: unmuteProvider(store.state, provider) }));
}
