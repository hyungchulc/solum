import type { OneDb } from "../db/oneDb.js";
import { evaluateIngestFilter } from "../security/ingestFilter.js";
import { getSettings, settingsToExclusionRules } from "../settings/settings.js";

/**
 * The lines with a word that the user has excluded, such as "verification code", and the ones right after them: speech is cut
 * anywhere, so the code itself can be in the next line, and so can the second half of the word. `before` is the line before the
 * first, and is only looked at. This finds the words of the user's list in what the engine has understood and nothing else: not a
 * secret that nobody announced, not a word that was misheard, and nothing that was sent before the rest of it was said.
 */
export function withheldLines(db: OneDb, lines: readonly string[], before = ""): number[] {
  const rules = settingsToExclusionRules(getSettings(db));
  const excluded = (text: string) => !evaluateIngestFilter({ kind: "notification", title: "", body: text }, rules).allowed;
  const all = [before, ...lines], alone = all.map(excluded), withheld = new Set<number>();
  all.forEach((line, index) => {
    if (alone[index]) withheld.add(index).add(index + 1);
    else if (index && !alone[index - 1] && [" ", ""].some((gap) => excluded(all[index - 1]! + gap + line))) withheld.add(index - 1).add(index).add(index + 1);
  });
  return [...withheld].filter((index) => index > 0 && index <= lines.length).map((index) => index - 1).sort((a, b) => a - b);
}
