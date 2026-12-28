import { answerLatestTurn, AssistantError, AssistantSettings, checkAnswerRequest } from "@solum/core";
import type { SolumContext } from "./app.js";
import { InputError, type Input } from "./validate.js";

export function assistantPrefs({ ctx }: { ctx: SolumContext }) {
  return { prefs: new AssistantSettings(ctx.db).get() };
}

export function saveAssistantPrefs({ ctx, body }: { ctx: SolumContext; body: Input }) {
  try {
    return { prefs: new AssistantSettings(ctx.db).update(body) };
  } catch (error) {
    if (error instanceof AssistantError) throw new InputError(error.message);
    throw error;
  }
}

export async function answerAssistant({ ctx, body, signal }: { ctx: SolumContext; body: Input; signal: AbortSignal }) {
  try {
    return await answerLatestTurn(ctx.db, checkAnswerRequest(body), { signal });
  } catch (error) {
    if (error instanceof AssistantError) throw new InputError(error.message);
    throw error;
  }
}
