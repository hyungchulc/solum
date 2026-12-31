import type { OneDb } from "../db/oneDb.js";
import { outgoingCover, type HiddenCounts } from "../privacy/privateMode.js";
import { inPrivatePlace } from "../privacy/privatePlace.js";
import { rulesForTask } from "../profiles/projectRules.js";
import type { TaskAdmission } from "./taskAdmission.js";

/** A request as it leaves this computer, when something is taken out of it. This is what the user sees and agrees to. */
export interface SentText { system: string; prompt: string; hidden: HiddenCounts }

/** By the message that it came of, or by a project that it is part of now. */
export const isPrivateTask = (db: OneDb, run: Pick<TaskAdmission, "privateMode" | "recordId">): boolean => !!run.privateMode || rulesForTask(db, run.recordId).privateMode;

/** All that is asked for a Task. Whether it is private is asked again for each request. */
export const forTask = <T>(db: OneDb, run: Pick<TaskAdmission, "privateMode" | "recordId">, work: () => T): T => inPrivatePlace(() => isPrivateTask(db, run), work);

/** The same that `runRouted` makes of it. Nothing when it goes out as it is. */
export function sentText(db: OneDb, run: Pick<TaskAdmission, "privateMode" | "recordId">, system: string, prompt: string): SentText | undefined {
  return forTask(db, run, () => {
    const cover = outgoingCover(db);
    if (!cover) return undefined;
    const clean = cover.hideRequest(system, prompt), hidden = cover.counts;
    return Object.keys(hidden).length || isPrivateTask(db, run) ? { ...clean, hidden } : undefined;
  });
}
