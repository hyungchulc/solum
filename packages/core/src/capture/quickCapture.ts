import { told } from "../texts.js";

// Quick capture: one piece of text becomes a note or a task in One DB.
// The desktop app imports this file too, so nothing here may need Node at run time.

export type QuickCaptureType = "note" | "task";

export interface QuickCaptureInput {
  text: string;
  type: QuickCaptureType;
  /** Extra tags typed in the tags field, separated by commas or spaces. */
  tags?: string;
  /** A day from a date field, as YYYY-MM-DD. */
  dueDate?: string;
}

export interface QuickCaptureRecord {
  type: QuickCaptureType;
  title: string;
  body: string;
  status: "inbox";
  tags: string[];
  dueAt?: string;
  provenance: "user_direct";
}

/** Longest title kept from the first line. A longer first line becomes the body, and the title is its start. */
export const QUICK_CAPTURE_TITLE_LIMIT = 200;

// #tag at the start or after a space: letters of any language, digits, _ - and / for nested tags. "#3" is a number and not a tag.
const NAME = "#(?=[\\p{N}_/-]*\\p{L})([\\p{L}\\p{N}\\p{M}_][\\p{L}\\p{N}\\p{M}_/-]*)(?!\\S)";
const TAG = new RegExp(`(?<!\\S)${NAME}`, "gu");
/** Tags after the last word of a line. One inside a sentence is a word of it, so it stays there too. */
const LAST_TAGS = new RegExp(`(?:(?:^|\\s+)${NAME})+\\s*$`, "u");

function addTag(tags: string[], tag: string) {
  if (tag && !tags.some((known) => known.toLowerCase() === tag.toLowerCase())) tags.push(tag);
}

/** Splits the text into a title, a body and the tags written as #tag. */
export function parseQuickCaptureText(text: string): { title: string; body: string; tags: string[] } {
  const tags: string[] = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n").map((line) => {
    for (const [, tag] of line.matchAll(TAG)) addTag(tags, tag!.replace(/[/-]+$/, ""));
    // Two spaces at the end of a line are a line break in Markdown, so only what a tag leaves behind goes.
    return LAST_TAGS.test(line) ? line.replace(LAST_TAGS, "") : line;
  });
  const first = lines.findIndex((line) => line.trim());
  if (first === -1) return { title: "", body: "", tags };
  const title = lines[first]!.replace(/\s+/g, " ").trim();
  // The rest keeps its spaces, which mean something in a list or in code.
  const rest = lines.slice(first + 1).join("\n").replace(/^(?:[ \t]*\n)+/, "").trimEnd();
  const letters = [...title];
  if (letters.length > QUICK_CAPTURE_TITLE_LIMIT) {
    return { title: letters.slice(0, QUICK_CAPTURE_TITLE_LIMIT).join("").trim(), body: [title, rest].filter(Boolean).join("\n"), tags };
  }
  return { title, body: rest, tags };
}

/** Tags from the tags field: commas, spaces and a leading # are all fine. */
export function parseTagField(field: string): string[] {
  const tags: string[] = [];
  for (const tag of field.split(/[,\s]+/)) addTag(tags, tag.replace(/^#+/, "").trim());
  return tags;
}

/** The record that quick capture saves, or null when there is nothing to save. */
export function buildQuickCaptureRecord(input: QuickCaptureInput): QuickCaptureRecord | null {
  if (input.type !== "note" && input.type !== "task") throw new TypeError("Quick capture saves a note or a task.");
  const parsed = parseQuickCaptureText(input.text);
  // A first line that held only tags leaves the title to the tags.
  const title = parsed.title || parsed.tags.map((tag) => `#${tag}`).join(" ");
  if (!title) return null;
  const tags = [...parsed.tags];
  for (const tag of parseTagField(input.tags ?? "")) addTag(tags, tag);
  const due = input.dueDate?.trim();
  if (due && !(/^\d{4}-\d{2}-\d{2}$/.test(due) && new Date(Date.parse(due) || 0).toISOString().startsWith(due))) {
    throw told(TypeError, "The due date must be a day, such as 2026-12-31.");
  }
  return {
    type: input.type,
    title,
    body: parsed.title ? parsed.body : "",
    status: "inbox",
    tags,
    ...(due && { dueAt: due }),
    provenance: "user_direct",
  };
}
