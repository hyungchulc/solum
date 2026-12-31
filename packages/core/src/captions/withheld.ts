import type { OneDb } from "../db/oneDb.js";
import { evaluateIngestFilter } from "../security/ingestFilter.js";
import { ModelError } from "../models/providers.js";
import { getSettings, settingsToExclusionRules } from "../settings/settings.js";
import { told } from "../texts.js";
import type { CaptionContext } from "./captions.js";

/** Stands where a line was that the user keeps back. It says that there was one, and not what. */
export const KEPT_BACK = "(kept back by the user)";

/** With a space, or in the middle of a word. The line of a transcript begins with when and by whom it was said, which then stands in between. */
const joined = (one: string, next: string) => [next, next.replace(/^(?:- )?(?:\[[\d:]+\] )?(?:[^:]{1,80}: )?/, "")].flatMap((text) => [`${one} ${text}`, one + text]);

const rulesOf = (db: OneDb) => settingsToExclusionRules(getSettings(db));

function finder(db: OneDb, rules = rulesOf(db)) {
  return (text: string) => !evaluateIngestFilter({ kind: "notification", title: "", body: text }, rules).allowed;
}

/** All that somebody wrote in it, without what the JSON around it adds: a word such as "text" is nobody's secret there. */
const textsOf = (value: unknown): string => value && typeof value === "object"
  ? (Array.isArray(value) ? value : Object.entries(value).flat()).map(textsOf).join("\n") : String(value ?? "");

/** Whether anything in it, such as the input for a tool, has a word that the user excludes now. */
export const hasExcludedWords = (db: OneDb, value: unknown) => finder(db)(textsOf(value));

/**
 * The lines with a word that the user has excluded, such as "verification code", and the ones right after them: speech is cut
 * anywhere, so the code itself can be in the next line, and so can the second half of the word. `before` are the lines right before
 * the first, two of them for a word that is cut in half, and `after` is the one that is known to follow. Both are only looked at. This finds the words of the user's list in what the engine has understood and nothing else: not a
 * secret that nobody announced, not a word that was misheard, and nothing that was sent before the rest of it was said.
 */
export const withheldLines = (db: OneDb, lines: readonly string[], before: readonly string[] = [], after = ""): number[] => heldLines(finder(db), lines, before, after);

function heldLines(excluded: (text: string) => boolean, lines: readonly string[], before: readonly string[] = [], after = ""): number[] {
  const all = [...before, ...lines, after], first = before.length, alone = all.map(excluded), withheld = new Set<number>();
  all.forEach((line, index) => {
    if (alone[index]) withheld.add(index).add(index + 1);
    else if (index && !alone[index - 1] && joined(all[index - 1]!, line).some(excluded)) withheld.add(index - 1).add(index).add(index + 1);
  });
  return [...withheld].map((index) => index - first).filter((index) => index >= 0 && index < lines.length).sort((a, b) => a - b);
}

const FENCE = /^\s*(?:```|~~~)/, HEADING = /^(#{1,6})\s/;
/**
 * The lines of a note or a page that stay here: as in speech, one with an excluded word and the next one that has something in it. A
 * heading stands for all that is under it.
 */
function heldText(excluded: (text: string) => boolean, lines: readonly string[]): Set<number> {
  const full = lines.flatMap((line, index) => (line.trim() ? [index] : [])), held = new Set(heldLines(excluded, full.map((index) => lines[index]!)).map((index) => full[index]!));
  let code = false, under = 0;
  for (const [index, line] of lines.entries()) {
    if (FENCE.test(line)) code = !code;
    const level = code ? 0 : HEADING.exec(line)?.[1]!.length ?? 0;
    if (level && (!under || level <= under)) under = excluded(line) ? level : 0;
    if (under) held.add(index);
  }
  return held;
}

/** All strings in it. The names of its fields are nobody's words. */
const stringsIn = (value: unknown): string[] => typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(stringsIn) : [];

/**
 * What the user excludes at this moment, for somebody who looks at many texts in a row. `has` is about all strings in a value, and
 * the others say which lines stay here.
 */
export function excludedNow(db: OneDb) {
  const rules = rulesOf(db), excluded = finder(db, rules);
  return {
    rules, has: (...values: unknown[]) => excluded(stringsIn(values).join("\n")),
    /** The same for a long text, also where its lines cut a word in half. */
    in: (text: string) => excluded(text) || /\n/.test(text) && (excluded(text.replace(/\s*\n\s*/g, "")) || excluded(text.replace(/\s*\n\s*/g, " "))),
    said: (lines: readonly string[], before?: readonly string[], after?: string) => heldLines(excluded, lines, before, after),
    written: (lines: readonly string[]) => heldText(excluded, lines),
  };
}

/**
 * The lines that may be sent by the words that are excluded now, and what has to be asked right before anything goes out: a lookup,
 * a tool or the user can take minutes, and the user can exclude other words meanwhile. `along` is what goes with the lines, as it
 * came. It must have no excluded word either, also when nothing has changed.
 */
export function sendable(db: OneDb, { lines, before, after }: { lines: readonly string[] } & CaptionContext) {
  const then = JSON.stringify(rulesOf(db)), withheld = withheldLines(db, lines, before, after);
  const check = (along: readonly unknown[] = []) => {
    const rules = rulesOf(db), same = JSON.stringify(rules) === then, excluded = finder(db, rules);
    if ((same || withheldLines(db, lines, before, after).join() === withheld.join()) && !along.some((value) => excluded(textsOf(value)))) return;
    throw same ? told(ModelError, "What was said has words that you have excluded, so nothing was sent.", undefined, "stopped")
      : told(ModelError, "The words that you exclude have changed meanwhile, so nothing more was sent. Ask again.", undefined, "stopped");
  };
  return { withheld, kept: lines.filter((_, index) => !withheld.includes(index)), check };
}
