import type { OneDb } from "../db/oneDb.js";
import { getSettings } from "../settings/settings.js";
import type { ModelProviderInfo, TaskCategory } from "../types.js";
import { Harness } from "./harness.js";
import { AUTO_MODEL, generateAssistantReply, isDashboardRequest, LOCAL_MODEL, type AssistantReply, type AssistantRequest } from "./modelRouter.js";
import { canAsk, detectAvailableModels, ModelError, type CallOptions } from "./providers.js";
import { budgetStatus, UsageLog, type ModelCall } from "./usage.js";

/** How long Auto leaves a model alone after it said that its limit is used up. */
const LIMIT_PAUSE_MS = 15 * 60_000;

export interface ChatRequest extends Omit<AssistantRequest, "system" | "effort"> {
  /** Ask only models that run on this computer. */
  onDevice?: boolean;
}

/** What a message asks for. Whether it must stay on this computer is the caller's choice, never a guess. */
export type ModelTask = Exclude<TaskCategory, "local_private">;
export const MODEL_TASKS: readonly ModelTask[] = ["chat", "quick_lookup", "analysis", "coding"];

export interface Routing {
  task: ModelTask;
  /** Why the model that answered was picked. */
  reason: string;
  /** Models that were passed over or could not answer, in the order considered. */
  skipped: { model: string; reason: string }[];
}

/** A guess from the words of the message. It only decides the order of models the user has already allowed. */
export function classifyTask(message: string): ModelTask {
  if (/```|\b(code|coding|bugs?|debug|function|typescript|javascript|python|swift|rust|sql|regex|refactor|compile|stack trace)\b|코드|코딩|버그|함수|리팩터|컴파일/i.test(message)) {
    return "coding";
  }
  if (message.length > 600 || /\b(analy[sz]e|analysis|compare|comparison|evaluate|trade-?offs?|strategy|pros and cons)\b|분석|비교|평가|전략|장단점/i.test(message)) {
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

/** The models Auto may ask, best first. It never adds one that is not in the user's settings. */
function candidates(db: OneDb, task: ModelTask, onDevice: boolean, models: ModelProviderInfo[], usage: UsageLog, now: Date) {
  const settings = getSettings(db).models;
  const order = resolveModels(settings.providerPriority, models);
  const chosen = resolveModels([settings.taskOverrides[onDevice ? "local_private" : task]].filter(Boolean), models);
  const budget = budgetStatus(db, now);

  // Models on this computer are usually small, so harder work goes to the others first.
  const later = task === "coding" || task === "analysis" ? order.filter((id) => isOnDevice(id, models)) : [];
  const ranked = [...new Set([...chosen, ...order.filter((id) => !later.includes(id)), ...later])];

  const skipped: Routing["skipped"] = [];
  const usable = ranked.filter((id) => {
    const last = usage.lastOutcome(id);
    const reason = onDevice && !isOnDevice(id, models) ? "It does not run on this computer."
      : !models.some((model) => model.id === id && model.available) ? "It is not available."
      : budget.usedUp && !isOnDevice(id, models) ? `This month's budget of $${budget.limitUsd} is used up.`
      : budget.models.some((model) => model.model === id && model.usedUp) ? `Your limit of ${settings.tokenLimits[id]!.toLocaleString("en-US")} tokens a month for it is reached.`
      : settings.autoFallbackOnRateLimit && last?.status === "limit" && now.getTime() - Date.parse(last.at) < LIMIT_PAUSE_MS ? "Its limit was used up a moment ago."
      : undefined;
    if (reason) skipped.push({ model: id, reason });
    return !reason;
  });
  const why = (id: string) => chosen.includes(id) ? `Your choice for ${onDevice ? "messages that stay on this computer" : task.replace("_", " ")}.`
    : later.includes(id) ? "The others in your list come first for this kind of task." : `First available in your list for ${task.replace("_", " ")}.`;
  return { usable: usable.map((id) => ({ id, reason: why(id) })), skipped };
}

export interface RoutedCall {
  /** A model id, or AUTO_MODEL. */
  modelId: string;
  /** Ask only models that run on this computer. */
  onDevice?: boolean;
  task: ModelTask;
  /** How much text goes in, to estimate the usage of a model that reports none. */
  textLength: number;
  /** With the standing rules and the user's settings for that model. Nothing for a model that takes none. */
  run(modelId: string, standing: Pick<AssistantRequest, "system" | "effort">): Promise<AssistantReply>;
}

/** Makes one call with the chosen model, or with Auto's pick, and records it. With Auto, a model that cannot answer is followed by the next. */
export async function runRouted(
  db: OneDb,
  { modelId: wanted, onDevice, task, textLength, run }: RoutedCall,
  { now = () => new Date() }: { now?: () => Date } = {},
): Promise<AssistantReply & { routing?: Routing }> {
  const usage = new UsageLog(db);
  const harness = new Harness(db);

  const ask = async (modelId: string, reason: string) => {
    const at = now();
    const started = performance.now();
    const record = (call: Pick<ModelCall, "status"> & Partial<ModelCall>) => usage.record({
      at: at.toISOString(), model: modelId, task, reason, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, usageSource: "unknown",
      durationMs: Math.round(performance.now() - started), ...call,
    });
    const standing = canAsk(modelId) ? harness.compose(modelId, { task, onDevice }) : undefined;
    const rules = standing && { rules: standing.versions };
    try {
      const { reasoningEffort } = getSettings(db).models;
      const reply = await run(modelId, standing
        ? { system: standing.prompt, ...(reasoningEffort !== "auto" && { effort: reasoningEffort }) } : {});
      if (reply.modelUsed !== LOCAL_MODEL) {
        record({ status: "ok", ...rules, ...(reply.usage ? { ...reply.usage, usageSource: "measured" } : {
          inputTokens: Math.ceil(textLength / 4), outputTokens: Math.ceil(reply.reply.length / 4), usageSource: "estimated",
        }) });
      }
      // Solum answers some messages itself, such as one that asks for a dashboard. The model got nothing then, so it had no rules either.
      return reply.modelUsed === LOCAL_MODEL ? reply : { ...reply, ...rules };
    } catch (error) {
      if (error instanceof ModelError) {
        record({ status: error.kind === "limit" || error.kind === "stopped" ? error.kind : "error", error: error.message, ...rules });
      }
      throw error;
    }
  };

  if (wanted !== AUTO_MODEL) {
    if (onDevice && !isOnDevice(wanted, await detectAvailableModels())) {
      throw new ModelError("This message may only go to a model on this computer. Choose one of those.");
    }
    return ask(wanted, "Chosen by you.");
  }

  const { usable, skipped } = candidates(db, task, onDevice === true, await detectAvailableModels(), usage, now());
  for (const { id, reason } of usable) {
    try {
      const reply = await ask(id, reason);
      return { ...reply, routing: { task, reason, skipped } };
    } catch (error) {
      if (!(error instanceof ModelError) || error.kind === "stopped" || error.kind === "timeout") throw error;
      if (error.kind === "limit" && !getSettings(db).models.autoFallbackOnRateLimit) throw error;
      skipped.push({ model: id, reason: error.message });
    }
  }
  const details = skipped.map(({ model, reason }) => `${model}: ${reason}`).join(" ");
  throw new ModelError(details ? `No model in your Auto list could answer. ${details}` : "Auto has no models to ask. Add some in Settings.");
}

/** Answers a chat message with the chosen model, or with Auto's pick, and records every call. */
export async function answerChat(
  db: OneDb,
  request: ChatRequest,
  { now, ...options }: CallOptions & { now?: () => Date } = {},
): Promise<AssistantReply & { routing?: Routing }> {
  if (isDashboardRequest(request.message)) return generateAssistantReply({ ...request, modelId: LOCAL_MODEL }, options);
  return runRouted(db, {
    modelId: request.modelId,
    onDevice: request.onDevice,
    task: classifyTask(request.message),
    textLength: request.message.length + request.contextSnippets.join("").length + (request.history ?? []).reduce((sum, { text }) => sum + text.length, 0),
    run: (modelId, standing) => generateAssistantReply({ ...request, ...standing, modelId }, options),
  }, { now });
}
