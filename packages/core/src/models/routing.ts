import type { OneDb } from "../db/oneDb.js";
import { getSetting, type ModelTask } from "../settings/settings.js";
import type { ModelProviderInfo } from "../types.js";
import { AUTO_MODEL, generateAssistantReply, isDashboardRequest, LOCAL_MODEL, type AssistantReply, type AssistantRequest } from "./modelRouter.js";
import { detectAvailableModels, ModelError, type CallOptions } from "./providers.js";
import { UsageLog, type ModelCall } from "./usage.js";

/** How long Auto leaves a model alone after it said that its limit is used up. */
const LIMIT_PAUSE_MS = 15 * 60_000;

export interface ChatRequest extends AssistantRequest {
  /** Ask only models that run on this computer. */
  onDevice?: boolean;
}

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
  return message.length <= 60 ? "quick" : "chat";
}

const isOnDevice = (id: string, models: ModelProviderInfo[]) => ["local", "builtin"].includes(models.find((model) => model.id === id)?.kind ?? "");

/** The models Auto may ask, best first. It never adds one that the user did not list. */
function candidates(db: OneDb, task: ModelTask, onDevice: boolean, models: ModelProviderInfo[], usage: UsageLog, now: Date) {
  const order = getSetting(db, "models.auto.order");
  const chosen = getSetting(db, "models.auto.byTask")[task];
  const budgets = getSetting(db, "models.monthlyBudgetUsd");
  const spent = new Map(usage.totals(new Date(now.getFullYear(), now.getMonth(), 1)).map((total) => [total.model, total.costUsd ?? 0]));

  // Models on this computer are usually small, so harder work goes to the others first.
  const later = task === "coding" || task === "analysis" ? order.filter((id) => isOnDevice(id, models)) : [];
  const ranked = [...new Set([...(chosen ? [chosen] : []), ...order.filter((id) => !later.includes(id)), ...later])];

  const skipped: Routing["skipped"] = [];
  const usable = ranked.filter((id) => {
    const last = usage.lastOutcome(id);
    const reason = onDevice && !isOnDevice(id, models) ? "It does not run on this computer."
      : !models.some((model) => model.id === id && model.available) ? "It is not available."
      : id in budgets && (spent.get(id) ?? 0) >= budgets[id]! ? `This month's budget of $${budgets[id]} is used up.`
      : last?.status === "limit" && now.getTime() - Date.parse(last.at) < LIMIT_PAUSE_MS ? "Its limit was used up a moment ago."
      : undefined;
    if (reason) skipped.push({ model: id, reason });
    return !reason;
  });
  const why = (id: string) => id === chosen ? `Your choice for ${task}.`
    : later.includes(id) ? "The others in your list come first for this kind of task." : `First available in your list for ${task}.`;
  return { usable: usable.map((id) => ({ id, reason: why(id) })), skipped };
}

/** Answers a chat message with the chosen model, or with Auto's pick, and records every call. */
export async function answerChat(
  db: OneDb,
  request: ChatRequest,
  { now = () => new Date(), ...options }: CallOptions & { now?: () => Date } = {},
): Promise<AssistantReply & { routing?: Routing }> {
  if (isDashboardRequest(request.message)) return generateAssistantReply({ ...request, modelId: LOCAL_MODEL }, options);
  const usage = new UsageLog(db);
  const task = classifyTask(request.message);

  const ask = async (modelId: string, reason: string) => {
    const at = now();
    const started = performance.now();
    const record = (call: Pick<ModelCall, "status"> & Partial<ModelCall>) => usage.record({
      at: at.toISOString(), model: modelId, task, reason, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, measured: true,
      durationMs: Math.round(performance.now() - started), ...call,
    });
    try {
      const reply = await generateAssistantReply({ ...request, modelId }, options);
      if (reply.modelUsed !== LOCAL_MODEL) {
        const text = request.message.length + request.contextSnippets.join("").length;
        record({ status: "ok", ...(reply.usage ?? {
          inputTokens: Math.ceil(text / 4), outputTokens: Math.ceil(reply.reply.length / 4), measured: false,
        }) });
      }
      return reply;
    } catch (error) {
      if (error instanceof ModelError && error.kind !== "stopped") {
        record({ status: error.kind === "limit" ? "limit" : "error", error: error.message });
      }
      throw error;
    }
  };

  if (request.modelId !== AUTO_MODEL) {
    if (request.onDevice && !isOnDevice(request.modelId, await detectAvailableModels())) {
      throw new ModelError("This message may only go to a model on this computer. Choose one of those.");
    }
    return ask(request.modelId, "Chosen by you.");
  }

  const { usable, skipped } = candidates(db, task, request.onDevice === true, await detectAvailableModels(), usage, now());
  for (const { id, reason } of usable) {
    try {
      const reply = await ask(id, reason);
      return { ...reply, routing: { task, reason, skipped } };
    } catch (error) {
      if (!(error instanceof ModelError) || error.kind === "stopped" || error.kind === "timeout") throw error;
      skipped.push({ model: id, reason: error.message });
    }
  }
  const details = skipped.map(({ model, reason }) => `${model}: ${reason}`).join(" ");
  throw new ModelError(details ? `No model in your Auto list could answer. ${details}` : "Auto has no models yet. Add some in Settings.");
}

