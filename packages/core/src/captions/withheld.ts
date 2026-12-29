import type { OneDb } from "../db/oneDb.js";
import { evaluateIngestFilter } from "../security/ingestFilter.js";
import { ModelError } from "../models/providers.js";
import { getSettings, settingsToExclusionRules } from "../settings/settings.js";
import { told } from "../texts.js";
import type { CaptionContext } from "./captions.js";

/** With a space, or in the middle of a word. The line of a transcript begins with who said it, which then stands in between. */
const joined = (one: string, next: string) => [next, next.replace(/^[^:]{1,80}: /, "")].flatMap((text) => [`${one} ${text}`, one + text]);

const rulesOf = (db: OneDb) => settingsToExclusionRules(getSettings(db));

function finder(db: OneDb, rules = rulesOf(db)) {
  return (text: string) => !evaluateIngestFilter({ kind: "notification", title: "", body: text }, rules).allowed;
}

export const hasExcludedWords = (db: OneDb, text: string) => finder(db)(text);

/**
 * The lines with a word that the user has excluded, such as "verification code", and the ones right after them: speech is cut
 * anywhere, so the code itself can be in the next line, and so can the second half of the word. `before` are the lines right before
 * the first, two of them for a word that is cut in half, and `after` is the one that is known to follow. Both are only looked at. This finds the words of the user's list in what the engine has understood and nothing else: not a
 * secret that nobody announced, not a word that was misheard, and nothing that was sent before the rest of it was said.
 */
export function withheldLines(db: OneDb, lines: readonly string[], before: readonly string[] = [], after = ""): number[] {
  const excluded = finder(db);
  const all = [...before, ...lines, after], first = before.length, alone = all.map(excluded), withheld = new Set<number>();
  all.forEach((line, index) => {
    if (alone[index]) withheld.add(index).add(index + 1);
    else if (index && !alone[index - 1] && joined(all[index - 1]!, line).some(excluded)) withheld.add(index - 1).add(index).add(index + 1);
  });
  return [...withheld].map((index) => index - first).filter((index) => index >= 0 && index < lines.length).sort((a, b) => a - b);
}

/**
 * The lines that may be sent by the words that are excluded now, and what has to be asked right before anything goes out: a lookup,
 * a tool or the user can take minutes, and the user can exclude other words meanwhile. `along` is what goes with the lines.
 */
export function sendable(db: OneDb, { lines, before, after }: { lines: readonly string[] } & CaptionContext) {
  const then = JSON.stringify(rulesOf(db)), withheld = withheldLines(db, lines, before, after);
  const check = (along: readonly string[] = []) => {
    const rules = rulesOf(db);
    if (JSON.stringify(rules) === then) return;
    if (withheldLines(db, lines, before, after).join() === withheld.join() && !along.some(finder(db, rules))) return;
    throw told(ModelError, "The words that you exclude have changed meanwhile, so nothing more was sent. Ask again.", undefined, "stopped");
  };
  return { withheld, kept: lines.filter((_, index) => !withheld.includes(index)), check };
}
