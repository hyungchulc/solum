import { summaryItems, type MeetingItem, type SummaryItem } from "./notes.js";
import type { Language } from "../languages.js";
import { withinSummary } from "./transcript.js";

// The app imports this file, so nothing here may need Node.

/** `key` stays the same for the same words, so that one to-do becomes one task. Who, when and where are not a part of it. */
export interface MeetingTodo extends MeetingItem { key: string; /** Of the heading that it stands under. */ language: Language }

const MOST = 50;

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
  for (const { part, line: _, done, ...item } of summaryItems(body)) {
    const key = keyOf(item.text);
    if (part === "todos" && !done && !found.has(key) && found.size < MOST) found.set(key, { key, ...item });
  }
  return [...found.values()];
}

/** To-dos and questions that nobody has dealt with: not ticked, and for a to-do, without a task. `made` has the keys of the tasks. */
export const leftOpen = (body: string, made: ReadonlySet<unknown>, /** Those that are ticked too. */ ticked = false): SummaryItem[] =>
  summaryItems(body).filter(({ part, done, text }) => (ticked || !done) && (part === "questions" || part === "todos" && !made.has(keyOf(text))));

/** The text of the record with these items of its summary ticked, or not any more. One without a box gets one. */
export function tickItems(body: string, lines: readonly number[], done: boolean): string {
  return withinSummary(body, (summary) => summary.split("\n").map((row, line) => (lines.includes(line)
    ? row.replace(/^(\s*(?:[-*+]|\d{1,3}[.)])\s+)(?:\[[ xX]\]\s+)?/, `$1[${done ? "x" : " "}] `) : row)).join("\n"));
}
