import type { OneDb } from "../db/oneDb.js";
import { settingsUnder, staysHere, type ProfileInUse } from "../profiles/profileInUse.js";
import { getSettings } from "../settings/settings.js";
import type { ModelProviderInfo, TaskCategory } from "../types.js";
import { Harness } from "./harness.js";
import { AUTO_MODEL, generateAssistantReply, isDashboardRequest, LOCAL_MODEL, type AssistantReply, type AssistantRequest } from "./modelRouter.js";
import { hitLimit, LimitLog, limitText, type HitLimit } from "./limits.js";
import { askModel, canAsk, detectAvailableModels, ModelError, placeOf, type CallOptions, type Destination, type ModelAnswer, type ModelRequest } from "./providers.js";
import { SentLog, type SentPart, type SentUse } from "./sentLog.js";
import { budgetStatus, UsageLog, type ModelCall } from "./usage.js";
import { inEnglish, reasonOf, told, type SolumText } from "../texts.js";

export interface ChatRequest extends Omit<AssistantRequest, "system" | "effort"> {
  /** Ask only models that run on this computer. */
  onDevice?: boolean;
  /** For the log of what was sent. A message from a connected chat is one of a channel. */
  usedFor?: "chat" | "channel";
  /** See RoutedCall. */
  because?: string;
  /** What stands behind `contextSnippets` and `findings`, by name. */
  about?: SentPart[];
  /** The project profile of the chat. */
  profile?: ProfileInUse;
}

/** What a message asks for. Whether it must stay on this computer is the caller's choice, never a guess. */
export type ModelTask = Exclude<TaskCategory, "local_private">;
export const MODEL_TASKS: readonly ModelTask[] = ["chat", "quick_lookup", "analysis", "coding"];

export interface Routing {
  task: ModelTask;
  /** Why the model that answered was picked. */
  reason: string;
  /** Models that were passed over or could not answer, in the order considered. */
  skipped: { model: string; reason: string; /** When it was at a limit: what its program said about that. */ limit?: HitLimit }[];
}

/** A guess from the words of the message. It only decides the order of models the user has already allowed. */
export function classifyTask(message: string): ModelTask {
  if (/```|\b(code|coding|bugs?|debug|function|typescript|javascript|python|swift|rust|sql|regex|refactor|compile|stack trace)\b|코드|코딩|버그|함수|리팩터|컴파일|(?<![A-Za-zァ-ヶー証])コード|コーディング|バグ|関数|リファクタ|コンパイル/i.test(message)) {
    return "coding";
  }
  if (message.length > 600 || /\b(analy[sz]e|analysis|compare|comparison|evaluate|trade-?offs?|strategy|pros and cons)\b|분석|비교|평가|전략|장단점|分析|比較|評価|戦略|長所と短所/i.test(message)) {
    return "analysis";
  }
  return message.length <= 60 ? "quick_lookup" : "chat";
}

const isOnDevice = (id: string, models: ModelProviderInfo[]) => ["local", "builtin"].includes(models.find((model) => model.id === id)?.kind ?? "");

/** Turns the names in the settings into model ids. "ollama" stands for every Ollama model that runs on this computer. */
export const resolveModels = (names: string[], models: ModelProviderInfo[]) => [...new Set(names.flatMap((name) => {
  const local = models.filter((model) => model.kind === "local" && model.command === name).map((model) => model.id);
  return local.length ? local : [name];
}))];

/** Of the models in Ollama that run on this computer, the ones that the user has named first. Not Solum Local, which only quotes notes, and none that the profile leaves out. */
export async function modelsHere(db: OneDb, profile?: ProfileInUse): Promise<string[]> {
  const models = await detectAvailableModels(), { models: { taskOverrides, providerPriority }, memory: { embeddingModel } } = settingsUnder(db, profile), only = profile?.values.allowedProviders, own = only && resolveModels(only, models);
  const here = models.filter(({ kind, available, model }) => kind === "local" && available && ![embeddingModel, `${embeddingModel}:latest`].includes(model ?? "")).map(({ id }) => id).filter((id) => !own || own.includes(id));
  return [...new Set([...resolveModels([taskOverrides.local_private, ...(only ?? providerPriority)], models).filter((id) => here.includes(id)), ...here])];
}

/** Who gets a message for which the user picked this model, or none. */
export function chosenNow(db: OneDb, picked?: string, profile?: ProfileInUse): string {
  const { routingMode, defaultProvider } = settingsUnder(db, profile).models;
  return picked || (routingMode === "auto" ? AUTO_MODEL : defaultProvider);
}

/**
 * The user's choice for the task and the user's list, as they are now. A project profile can choose others and another order, but
 * only among what the settings let Auto ask for such a message, and only what is on its own list.
 */
function listed(db: OneDb, task: ModelTask, onDevice: boolean, models: ModelProviderInfo[], profile?: ProfileInUse) {
  const kind = onDevice ? "local_private" : task, open = getSettings(db).models, { taskOverrides, providerPriority } = settingsUnder(db, profile).models;
  const only = profile?.values.allowedProviders, own = only && resolveModels(only, models), all = resolveModels([open.taskOverrides[kind], ...open.providerPriority].filter(Boolean), models);
  const may = (names: string[]) => resolveModels(names.filter(Boolean), models).filter((id) => all.includes(id) && (!own || own.includes(id)));
  return { chosen: may([taskOverrides[kind]]), order: may(only ?? providerPriority) };
}

/**
 * Whether the settings ask no service by themselves: at the start, and after the user took that back. The list of Auto has names then,
 * too, but the user has not said that any of them may be asked, so a profile does not go by it either.
 */
export function asksOnlyHere(db: OneDb, models: ModelProviderInfo[]): boolean {
  const { routingMode, defaultProvider } = getSettings(db).models;
  return routingMode !== "auto" && (defaultProvider === LOCAL_MODEL || isOnDevice(defaultProvider, models));
}

/**
 * Whether the settings let Solum ask this model without the user picking it for a message: on the list of Auto, for a kind of message,
 * or as the default. One that runs here needs none of that. A profile can prefer such a model, and no other.
 */
export function isOpen(db: OneDb, id: string, models: ModelProviderInfo[]): boolean {
  const { providerPriority, taskOverrides, defaultProvider } = getSettings(db).models;
  if (id === LOCAL_MODEL || isOnDevice(id, models)) return true;
  return !asksOnlyHere(db, models) && (id === AUTO_MODEL || resolveModels([defaultProvider, ...providerPriority, ...Object.values(taskOverrides)].filter(Boolean), models).includes(id));
}

/** Refuses a model that the profile leaves out. Solum Local asks nobody, so it always may. */
export function assertAllowed(profile: ProfileInUse | undefined, id: string, models: ModelProviderInfo[]): void {
  const only = profile?.values.allowedProviders;
  if (!only || id === AUTO_MODEL || id === LOCAL_MODEL || resolveModels(only, models).includes(id)) return;
  throw told(ModelError, "The profile \"{name}\" does not use {model}. Choose another model or another profile.", { name: profile!.name, model: models.find((model) => model.id === id)?.name ?? id });
}

/** The models Auto may ask, best first. It never adds one that is not in the user's settings. */
function candidates(db: OneDb, task: ModelTask, onDevice: boolean, models: ModelProviderInfo[], profile?: ProfileInUse): { id: string; reason: string }[] {
  const { chosen, order } = listed(db, task, onDevice, models, profile);
  // Models on this computer are usually small, so harder work goes to the others first.
  const later = task === "coding" || task === "analysis" ? order.filter((id) => isOnDevice(id, models)) : [];
  const ranked = [...new Set([...chosen, ...order.filter((id) => !later.includes(id)), ...later])];
  const why = (id: string) => chosen.includes(id) ? onDevice ? "Your choice for messages that stay on this computer." : `Your choice for ${task.replace("_", " ")}.`
    : later.includes(id) ? "The others in your list come first for this kind of task." : `First available in your list for ${task.replace("_", " ")}.`;
  return ranked.map((id) => ({ id, reason: why(id) }));
}

/**
 * Why Auto must not ask a model now. Checked right before each attempt: while the model before it was at work, another request
 * can have used up the budget, and the user can have changed the settings.
 */
function refusal(db: OneDb, id: string, task: ModelTask, onDevice: boolean, models: ModelProviderInfo[], now: Date, profile?: ProfileInUse): { reason: SolumText; limit?: HitLimit } | undefined {
  const { chosen, order } = listed(db, task, onDevice, models, profile);
  if (!chosen.includes(id) && !order.includes(id)) return { reason: { key: "It is no longer in your list." } };
  if (onDevice && !isOnDevice(id, models)) return { reason: { key: "It does not run on this computer." } };
  if (!models.some((model) => model.id === id && model.available)) return { reason: { key: "It is not available." } };
  const budget = budgetStatus(db, now, settingsUnder(db, profile).models);
  if (budget.usedUp && !isOnDevice(id, models)) return { reason: { key: "This month's budget of ${limit} is used up.", params: { limit: budget.limitUsd } } };
  const limit = budget.models.find(({ model }) => model === id);
  if (limit?.usedUp) {
    return { reason: { key: "Your limit for Auto of {limit} tokens a month for it is reached.", params: { limit: limit.limitTokens.toLocaleString("en-US") } } };
  }
  const last = new UsageLog(db).lastOutcome(id);
  // Only as long as the program itself said. Without a time, asking it is the only way to know. An answer in between ends it, too.
  if (getSettings(db).models.autoFallbackOnRateLimit && last?.status === "limit" && last.limit?.resetsAt && last.limit.resetsAt > now.toISOString()) {
    return { reason: limitText(last.limit), limit: last.limit };
  }
}

/** Who gets a message, and how far it may go. Kept with one that waits, since it is written for exactly these. */
export interface Reach {
  /** In the order in which they are asked. */
  to: Destination[];
  /** Whether Auto goes on to the next one after a used-up limit. */
  fallback: boolean;
  /** In dollars, and for each model in tokens. 0 is no limit. */
  budget: number;
  limits: number[];
}

/** As far as it depends on settings alone. */
export function bounds(db: OneDb, to: Destination[], modelId: string, profile?: ProfileInUse): Omit<Reach, "to"> {
  const { autoFallbackOnRateLimit, monthlyBudgetUsd, tokenLimits } = settingsUnder(db, profile).models;
  return { fallback: modelId === AUTO_MODEL && autoFallbackOnRateLimit, budget: monthlyBudgetUsd, limits: to.map(({ model }) => tokenLimits[model] ?? 0) };
}

/** Who would get this message for a service now. */
export async function reachOf(db: OneDb, modelId: string, message: string, now = new Date(), profile?: ProfileInUse): Promise<Reach> {
  let ids = [modelId];
  if (modelId === AUTO_MODEL) {
    const models = await detectAvailableModels(), task = classifyTask(message);
    ids = candidates(db, task, false, models, profile).map(({ id }) => id).filter((id) => !refusal(db, id, task, false, models, now, profile));
  }
  const to = await Promise.all(ids.map(async (model) => ({ model, place: await placeOf(model) })));
  return { to, ...bounds(db, to, modelId, profile) };
}

export const sameDestination = (one: Destination, other: Destination) => one.model === other.model && JSON.stringify(one.place) === JSON.stringify(other.place);

/** Whether it goes no further than it was written for: to some of the same, in the same order, and with no more to spend. */
export function staysWithin(now: Reach, written: Reach): boolean {
  let from = 0;
  const at = now.to.map((to) => {
    const found = written.to.findIndex((other, index) => index >= from && sameDestination(to, other));
    from = found < 0 ? Infinity : found + 1;
    return found;
  });
  const more = (one: number, other: number) => other > 0 && (one === 0 || one > other);
  return !at.includes(-1) && (written.fallback || !now.fallback) && !more(now.budget, written.budget) && !at.some((found, index) => more(now.limits[index]!, written.limits[found]!));
}

/** Sends the request to the model of this attempt. It is written down right before that, and nothing goes to a model in another way. */
export type Send = (request: ModelRequest, options?: CallOptions) => Promise<ModelAnswer>;

export interface RoutedCall {
  /** For the log of what was sent. */
  usedFor: SentUse;
  about: SentPart[];
  /** A model id, or AUTO_MODEL. */
  modelId: string;
  /** Ask only models that run on this computer. */
  onDevice?: boolean;
  task: ModelTask;
  /** How much text goes in, to estimate the usage of a model that reports none. */
  textLength: number;
  /** Why this model is asked, when the user did not pick it for this moment. Auto has reasons of its own. */
  because?: string;
  /** Without the rules of the user, because the request can search the web and its words may leave this computer. */
  bare?: boolean;
  /** The project profile that it goes under. When it is not the same any more, nothing is sent. */
  profile?: ProfileInUse;
  /** With the standing rules and the user's settings for that model. Nothing for a model that takes none. */
  run(modelId: string, standing: Pick<AssistantRequest, "system" | "effort">, send: Send): Promise<AssistantReply>;
}

/** Makes one call with the chosen model, or with Auto's pick, and records it. With Auto, a model that cannot answer is followed by the next. */
export async function runRouted(
  db: OneDb,
  { usedFor, about, modelId: wanted, onDevice: keep, task, textLength, because, bare, profile, run }: RoutedCall,
  { now = () => new Date() }: { now?: () => Date } = {},
): Promise<AssistantReply & { routing?: Routing }> {
  const usage = new UsageLog(db), log = new SentLog(db, now), limits = new LimitLog(db);
  const harness = new Harness(db), onDevice = keep || staysHere(profile);

  const ask = async (modelId: string, reason: string, localOnly = onDevice === true) => {
    const standing = canAsk(modelId) && !bare ? harness.compose(modelId, { task, onDevice, profile }) : undefined;
    const parts = standing?.ofProfile ? [...about, { kind: "profile_rules" as const, names: [profile!.name] }] : about;
    const at = now();
    const started = performance.now();
    const sent = new Map<string, string[] | undefined>(), unsent = new Set<string>();
    const send: Send = async (request, options = {}) => {
      // A local-only place is proven by askModel on its exact destination, before the final callback runs.
      const place = localOnly ? { at: "here" as const } : await placeOf(modelId);
      let entry = "";
      // One that may wait is sent again by Solum, so the command does not do that itself.
      const once = usedFor === "chat" && getSettings(db).models.whenOffline === "wait";
      const answer = await askModel(modelId, request, { ...options, once, localOnly, check: () => {
        profile?.check();
        options.check?.({ model: modelId, place });
        const { system, prompt, web } = request;
        entry = log.begin({ usedFor, name: modelId, place, task, reason, parts, web, keepText: settingsUnder(db, profile).privacy.keepSentText, text: { system, prompt } });
        sent.set(entry, undefined);
      } }).catch((error: unknown) => {
        if (error instanceof ModelError && error.unsent) unsent.add(entry);
        if (error instanceof ModelError && error.limits) limits.save(modelId, error.limits, { answered: false, now: now() });
        throw error;
      });
      sent.set(entry, answer.searched);
      limits.save(modelId, answer.limits ?? [], { answered: true, now: now() });
      return answer;
    };
    const record = (call: Pick<ModelCall, "status"> & Partial<ModelCall>) => {
      const { id: usageId } = usage.record({
        at: at.toISOString(), model: modelId, task, reason, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, usageSource: "unknown",
        durationMs: Math.round(performance.now() - started), ...call,
      });
      for (const [entry, searched] of sent) log.end(entry, unsent.has(entry) ? "unsent" : call.status, { usageId, searched });
    };
    const rules = standing && { rules: standing.versions };
    try {
      const { reasoningEffort } = settingsUnder(db, profile).models;
      const reply = await run(modelId, standing
        ? { system: standing.prompt, ...(reasoningEffort !== "auto" && { effort: reasoningEffort }) } : {}, send);
      if (reply.modelUsed !== LOCAL_MODEL) {
        record({ status: "ok", ...rules, ...(reply.usage ? { ...reply.usage, usageSource: "measured" } : {
          inputTokens: Math.ceil(textLength / 4), outputTokens: Math.ceil(reply.reply.length / 4), usageSource: "estimated",
        }) });
      }
      // Solum answers some messages itself, such as one that asks for a dashboard. The model got nothing then, so it had no rules either.
      return reply.modelUsed === LOCAL_MODEL ? reply : { ...reply, ...rules };
    } catch (error) {
      if (error instanceof ModelError) {
        // This is about the whole attempt, and an earlier request of it may have arrived.
        if ([...sent.keys()].some((entry) => !unsent.has(entry))) delete error.unsent;
        record({ status: error.kind === "limit" || error.kind === "stopped" ? error.kind : "error", error: error.message, ...(error.kind === "limit" && { limit: hitLimit(error.limits) ?? {} }), ...rules });
      } else for (const entry of sent.keys()) log.end(entry, "error");
      throw error;
    }
  };

  if (wanted !== AUTO_MODEL) {
    if (onDevice || profile) {
      const models = await detectAvailableModels();
      if (onDevice && !isOnDevice(wanted, models)) throw told(ModelError, "This message may only go to a model on this computer. Choose one of those.");
      assertAllowed(profile, wanted, models);
    }
    const reply = await ask(wanted, because ?? "Chosen by you.");
    return because ? { ...reply, routing: { task, reason: because, skipped: [] } } : reply;
  }

  const models = await detectAvailableModels();
  const skipped: Routing["skipped"] = [];
  const reasons: SolumText[] = [];
  // The message may go out again only when none of those that were asked can have it.
  let offline = false, unsent = true;
  const skip = (model: string, reason: string | SolumText, limit?: HitLimit) => {
    skipped.push({ model, reason: typeof reason === "string" ? reason : inEnglish(reason), ...(limit && { limit }) });
    reasons.push({ key: "{name}: {reason}", params: { name: model, reason } });
  };
  for (const { id, reason } of candidates(db, task, onDevice === true, models, profile)) {
    const refused = refusal(db, id, task, onDevice === true, models, now(), profile);
    if (refused) {
      skip(id, refused.reason, refused.limit);
      continue;
    }
    try {
      // Auto expanded a local candidate from the inventory; it must not silently become a remote model.
      const reply = await ask(id, reason, onDevice === true || isOnDevice(id, models));
      return { ...reply, routing: { task, reason, skipped } };
    } catch (error) {
      if (!(error instanceof ModelError) || error.kind === "stopped" || error.kind === "timeout") throw error;
      if (error.kind === "limit" && !getSettings(db).models.autoFallbackOnRateLimit) throw error;
      offline ||= error.kind === "offline";
      unsent &&= error.unsent === true;
      skip(id, reasonOf(error), error.kind === "limit" ? hitLimit(error.limits) ?? {} : undefined);
    }
  }
  throw reasons.length ? Object.assign(told(ModelError, "No model in your Auto list could answer. {reasons}", { reasons }, offline ? "offline" : "failed"), unsent && { unsent })
    : told(ModelError, "Auto has no models to ask. Add some in Settings.");
}

/** Answers a chat message with the chosen model, or with Auto's pick, and records every call. */
export async function answerChat(
  db: OneDb,
  request: ChatRequest,
  { now, ...options }: CallOptions & { now?: () => Date } = {},
): Promise<AssistantReply & { routing?: Routing }> {
  if (isDashboardRequest(request.message)) return generateAssistantReply({ ...request, modelId: LOCAL_MODEL });
  const { usedFor = "chat", profile, history = [], contextSnippets, findings, about = [
    ...(contextSnippets.length ? [{ kind: "memory" as const, count: contextSnippets.length }] : []), ...(findings ? [{ kind: "tool_answers" as const }] : []),
  ] } = request;
  return runRouted(db, {
    usedFor, about: [{ kind: "message" }, { kind: "earlier", count: history.length }, ...about],
    modelId: request.modelId,
    onDevice: request.onDevice, because: request.because, profile,
    task: classifyTask(request.message),
    textLength: request.message.length + request.contextSnippets.join("").length + (request.findings?.length ?? 0) + (request.history ?? []).reduce((sum, { text }) => sum + text.length, 0),
    run: (modelId, standing, send) => generateAssistantReply({ ...request, ...standing, modelId }, (asked) => send(asked, options)),
  }, { now });
}
