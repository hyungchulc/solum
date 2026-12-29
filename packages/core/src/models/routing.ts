import type { OneDb } from "../db/oneDb.js";
import { isIncognito } from "../incognito/session.js";
import { getSettings } from "../settings/settings.js";
import type { ModelProviderInfo, TaskCategory } from "../types.js";
import { Harness } from "./harness.js";
import { AUTO_MODEL, generateAssistantReply, isDashboardRequest, LOCAL_MODEL, type AssistantReply, type AssistantRequest } from "./modelRouter.js";
import { hitLimit, LimitLog, limitText, type HitLimit } from "./limits.js";
import { askModel, canAsk, detectAvailableModels, ModelError, placeOf, type CallOptions, type ModelAnswer, type ModelRequest } from "./providers.js";
import { SentLog, type SentPart, type SentUse } from "./sentLog.js";
import { budgetStatus, UsageLog, type ModelCall } from "./usage.js";
import { inEnglish, reasonOf, told, type SolumText } from "../texts.js";

export interface ChatRequest extends Omit<AssistantRequest, "system" | "effort"> {
  /** Ask only models that run on this computer. */
  onDevice?: boolean;
  /** For the log of what was sent. A message from a connected chat is one of a channel. */
  usedFor?: "chat" | "channel";
  /** What stands behind `contextSnippets` and `findings`, by name. */
  about?: SentPart[];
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

/** The user's choice for the task and the user's list, as they are now. */
function listed(db: OneDb, task: ModelTask, onDevice: boolean, models: ModelProviderInfo[]) {
  const settings = getSettings(db).models;
  return {
    chosen: resolveModels([settings.taskOverrides[onDevice ? "local_private" : task]].filter(Boolean), models),
    order: resolveModels(settings.providerPriority, models),
  };
}

/** The models Auto may ask, best first. It never adds one that is not in the user's settings. */
function candidates(db: OneDb, task: ModelTask, onDevice: boolean, models: ModelProviderInfo[]): { id: string; reason: string }[] {
  const { chosen, order } = listed(db, task, onDevice, models);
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
function refusal(db: OneDb, id: string, task: ModelTask, onDevice: boolean, models: ModelProviderInfo[], now: Date): { reason: SolumText; limit?: HitLimit } | undefined {
  const { chosen, order } = listed(db, task, onDevice, models);
  if (!chosen.includes(id) && !order.includes(id)) return { reason: { key: "It is no longer in your list." } };
  if (onDevice && !isOnDevice(id, models)) return { reason: { key: "It does not run on this computer." } };
  if (!models.some((model) => model.id === id && model.available)) return { reason: { key: "It is not available." } };
  const budget = budgetStatus(db, now);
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
  /** Without the rules of the user, because the request can search the web and its words may leave this computer. */
  bare?: boolean;
  /** It belongs to an incognito chat. */
  incognito?: boolean;
  /** With the standing rules and the user's settings for that model. Nothing for a model that takes none. */
  run(modelId: string, standing: Pick<AssistantRequest, "system" | "effort">, send: Send): Promise<AssistantReply>;
}

/** Makes one call with the chosen model, or with Auto's pick, and records it. With Auto, a model that cannot answer is followed by the next. */
export async function runRouted(
  db: OneDb,
  { usedFor, about, modelId: wanted, onDevice, task, textLength, bare, incognito, run }: RoutedCall,
  { now = () => new Date() }: { now?: () => Date } = {},
): Promise<AssistantReply & { routing?: Routing }> {
  const usage = new UsageLog(db), log = new SentLog(db, now), limits = new LimitLog(db);
  const harness = new Harness(db);
  // One that begins incognito stays so in the logs, also when the session ends before it does. The other way round, the logs look themselves.
  const secret = incognito || isIncognito(db);

  const ask = async (modelId: string, reason: string) => {
    const at = now();
    const started = performance.now();
    const sent = new Map<string, string[] | undefined>(), unsent = new Set<string>();
    const send: Send = async (request, options = {}) => {
      const place = await placeOf(modelId);
      let entry = "";
      const answer = await askModel(modelId, request, { ...options, check: () => {
        options.check?.();
        const { system, prompt, web } = request;
        entry = log.begin({ usedFor, name: modelId, place, task, reason, parts: about, web, text: { system, prompt }, incognito: secret });
        sent.set(entry, undefined);
      } }).catch((error: unknown) => {
        if (error instanceof ModelError && error.unsent) unsent.add(entry);
        if (error instanceof ModelError && error.limits && !secret) limits.save(modelId, error.limits, { answered: false, now: now() });
        throw error;
      });
      sent.set(entry, answer.searched);
      if (!secret) limits.save(modelId, answer.limits ?? [], { answered: true, now: now() });
      return answer;
    };
    const record = (call: Pick<ModelCall, "status"> & Partial<ModelCall>) => {
      const { id: usageId } = usage.record({
        at: at.toISOString(), model: modelId, task, reason, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, usageSource: "unknown",
        durationMs: Math.round(performance.now() - started), ...call,
      }, secret || undefined);
      for (const [entry, searched] of sent) log.end(entry, unsent.has(entry) ? "unsent" : call.status, { usageId, searched });
    };
    const standing = canAsk(modelId) && !bare ? harness.compose(modelId, { task, onDevice }) : undefined;
    const rules = standing && { rules: standing.versions };
    try {
      const { reasoningEffort } = getSettings(db).models;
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
        record({ status: error.kind === "limit" || error.kind === "stopped" ? error.kind : "error", error: error.message, ...(error.kind === "limit" && { limit: hitLimit(error.limits) ?? {} }), ...rules });
      } else for (const entry of sent.keys()) log.end(entry, "error");
      throw error;
    }
  };

  if (wanted !== AUTO_MODEL) {
    if (onDevice && !isOnDevice(wanted, await detectAvailableModels())) {
      throw told(ModelError, "This message may only go to a model on this computer. Choose one of those.");
    }
    return ask(wanted, "Chosen by you.");
  }

  const models = await detectAvailableModels();
  const skipped: Routing["skipped"] = [];
  const reasons: SolumText[] = [];
  const skip = (model: string, reason: string | SolumText, limit?: HitLimit) => {
    skipped.push({ model, reason: typeof reason === "string" ? reason : inEnglish(reason), ...(limit && { limit }) });
    reasons.push({ key: "{name}: {reason}", params: { name: model, reason } });
  };
  for (const { id, reason } of candidates(db, task, onDevice === true, models)) {
    const refused = refusal(db, id, task, onDevice === true, models, now());
    if (refused) {
      skip(id, refused.reason, refused.limit);
      continue;
    }
    try {
      const reply = await ask(id, reason);
      return { ...reply, routing: { task, reason, skipped } };
    } catch (error) {
      if (!(error instanceof ModelError) || error.kind === "stopped" || error.kind === "timeout") throw error;
      if (error.kind === "limit" && !getSettings(db).models.autoFallbackOnRateLimit) throw error;
      skip(id, reasonOf(error), error.kind === "limit" ? hitLimit(error.limits) ?? {} : undefined);
    }
  }
  throw reasons.length ? told(ModelError, "No model in your Auto list could answer. {reasons}", { reasons })
    : told(ModelError, "Auto has no models to ask. Add some in Settings.");
}

/** Answers a chat message with the chosen model, or with Auto's pick, and records every call. */
export async function answerChat(
  db: OneDb,
  request: ChatRequest,
  { now, ...options }: CallOptions & { now?: () => Date } = {},
): Promise<AssistantReply & { routing?: Routing }> {
  if (isDashboardRequest(request.message)) return generateAssistantReply({ ...request, modelId: LOCAL_MODEL });
  const { usedFor = "chat", history = [], contextSnippets, findings, about = [
    ...(contextSnippets.length ? [{ kind: "memory" as const, count: contextSnippets.length }] : []), ...(findings ? [{ kind: "tool_answers" as const }] : []),
  ] } = request;
  return runRouted(db, {
    usedFor, about: [{ kind: "message" }, { kind: "earlier", count: history.length }, ...about],
    modelId: request.modelId,
    onDevice: request.onDevice,
    incognito: options.incognito,
    task: classifyTask(request.message),
    textLength: request.message.length + request.contextSnippets.join("").length + (request.findings?.length ?? 0) + (request.history ?? []).reduce((sum, { text }) => sum + text.length, 0),
    run: (modelId, standing, send) => generateAssistantReply({ ...request, ...standing, modelId }, (asked) => send(asked, options)),
  }, { now });
}
