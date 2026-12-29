import type { OneDb } from "../db/oneDb.js";
import { evaluateIngestFilter } from "../security/ingestFilter.js";
import { getSettings, settingsToExclusionRules } from "../settings/settings.js";

/** With a space, or in the middle of a word. The line of a transcript begins with who said it, which then stands in between. */
const joined = (one: string, next: string) => [next, next.replace(/^[^:]{1,80}: /, "")].flatMap((text) => [`${one} ${text}`, one + text]);

function finder(db: OneDb) {
  const rules = settingsToExclusionRules(getSettings(db));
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
