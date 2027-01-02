import type { OneDb } from "../db/oneDb.js";
import { getSettings } from "../settings/settings.js";
import type { Effort } from "../types.js";
import { accountIn, programIn } from "./accountIds.js";

/**
 * The model of a program that begins to answer soonest. It is measured with a question about a marked part and its picture, and not
 * taken from the name: the light model of Claude thinks for about ten seconds before its first word at every level, and the middle
 * one begins after about two at its low level, and draws better (#954).
 */
const SOONEST: Readonly<Record<string, string>> = { claude: "sonnet" };

export interface ScreenChoice {
  modelId: string;
  pinnedName?: string;
  effort?: Effort;
}

/**
 * Who answers a question that somebody asks in front of the screen. They wait there, so unless they want the same as in the chat, it
 * is the soonest model of the chosen program, and it thinks as little as it can. `levels` are those of an exactly chosen model.
 */
export function screenChoice(db: OneDb, chosen: string, effort?: Effort, levels: readonly Effort[] = []): ScreenChoice {
  const { screenAnswers, tierModels } = getSettings(db).models, program = programIn(chosen);
  if (screenAnswers === "chat") return { modelId: chosen, ...(effort && { effort }) };
  if (!Object.hasOwn(SOONEST, program)) return { modelId: chosen, ...((!chosen.includes("/") || levels.includes("low")) && { effort: "low" }) };
  const account = accountIn(chosen);
  return { modelId: account ? `${account.program}@${account.account}` : program, pinnedName: tierModels[program]?.standard ?? SOONEST[program], effort: "low" };
}
