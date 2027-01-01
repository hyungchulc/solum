import type { OneDb } from "../db/oneDb.js";
import { getSettings } from "../settings/settings.js";

/**
 * The one sentence of the main conversation about small human moments (#952). It is the same for every model, every
 * language and every day: no list of occasions, no fixed text and no rule in the code says when a line is written or
 * what it says. The facts of the moment come with the turn (see `momentFacts`), and the model decides.
 */
export const PERSONAL_TOUCHES_RULE = "Sometimes a person at the next desk would add a short line of their own, so when that is so you may end your answer with one short line of your own — at most one, only at the very end, never instead of the answer, never in the same words twice, in the language and tone of this conversation, and only when it is true and gentle (never a birthday you only guessed, nothing about health or grief unless the person began it, no praise for nothing, no joke after a failure); never in a text written for somebody else, in a file or in a notification, and not for a quick question; most of the time you say nothing.";

/** Personal touches are on from the start, off when the person turned them off or asked Solum to leave them out (#952). A quick question never gets one. */
export const personalTouchesOn = (db: Pick<OneDb, "sqlite">, task?: string): boolean => getSettings(db).general.personalTouches && task !== "quick_lookup";

/** The sentence above when it belongs in this request, otherwise nothing. */
export const personalTouchesRule = (db: Pick<OneDb, "sqlite">, task?: string): string | undefined => personalTouchesOn(db, task) ? PERSONAL_TOUCHES_RULE : undefined;
