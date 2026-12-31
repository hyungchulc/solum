import type { Language } from "../languages.js";
import { summaryOf } from "./transcript.js";

// The app imports this file, so nothing here may need Node.

/** What can stand above the to-dos in a summary, in each language of the app. Two languages have one word on the screen and another in a summary that Solum writes by itself. */
export const TODO_HEADINGS: Record<Language, readonly string[]> = {
  en: ["To do"], ko: ["할 일"], ja: ["やること"], "zh-Hans": ["待办"], "zh-Hant": ["待辦", "待辦事項"], es: ["Por hacer", "Pendientes"], "pt-BR": ["A fazer"], fr: ["À faire"], de: ["Zu erledigen"],
};
/** `key` stays the same for the same words, so that one to-do becomes one task. */
export interface MeetingTodo { key: string; text: string }

const MOST = 50, HEADINGS = new Set(Object.values(TODO_HEADINGS).flat().map((name) => name.toLowerCase()));
const plain = (text: string) => text.normalize("NFC").replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();
/** The words of a line that is a heading of its own: "### To do", "**To do**" or "To do:". Undefined for any other line. */
const heading = (line: string) => /^(?:#{1,6}\s+(.+)|\*\*([^*]+)\*\*\s*[:：]?|([^-*+\d\s][^:：]{0,40})[:：])$/.exec(line.normalize("NFC"))?.slice(1).find((part) => part !== undefined)?.replace(/[*:：]/g, "").trim().toLowerCase();

/** No secret and no proof, only a short name for some words (cyrb53). */
function keyOf(text: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (const letter of text.toLowerCase()) { const code = letter.codePointAt(0)!; a = Math.imul(a ^ code, 2654435761); b = Math.imul(b ^ code, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** What the summary of a meeting has under "To do", without what is ticked there already. Each once, in the order of the summary. */
export function todosOf(body: string): MeetingTodo[] {
  const found = new Map<string, MeetingTodo>();
  let here = false;
  for (const line of summaryOf(body).split("\n").map((row) => row.trim())) {
    const name = heading(line), item = /^(?:[-*+]|\d{1,3}[.)])\s+(?:\[([ xX])\]\s+)?(.+)$/.exec(line);
    if (name !== undefined) here = HEADINGS.has(name);
    else if (here && item && !/x/i.test(item[1] ?? "")) {
      const text = plain(item[2]!), key = keyOf(text);
      if (text && !found.has(key) && found.size < MOST) found.set(key, { key, text });
    }
  }
  return [...found.values()];
}
