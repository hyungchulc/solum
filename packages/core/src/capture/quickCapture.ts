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

// #tag at the start or after a space. Letters of any language, digits, _ - and / for nested tags.
const TAG = /(^|\s)#([\p{L}\p{N}_][\p{L}\p{N}_/-]*)/gu;

const cleanLine = (line: string) => line.replace(/[ \t]+/g, " ").trim();

function addTag(tags: string[], tag: string) {
  if (tag && !tags.some((known) => known.toLowerCase() === tag.toLowerCase())) tags.push(tag);
}

/** Splits the text into a title, a body and the tags written as #tag. */
export function parseQuickCaptureText(text: string): { title: string; body: string; tags: string[] } {
  const tags: string[] = [];
  const withoutTags = text.replace(/\r\n?/g, "\n").replace(TAG, (_match, before: string, tag: string) => {
    addTag(tags, tag.replace(/[/-]+$/, ""));
    return before;
  });
  const lines = withoutTags.split("\n").map(cleanLine);
  const first = lines.findIndex((line) => line !== "");
  if (first === -1) return { title: "", body: "", tags };
  const title = lines[first]!;
  const rest = lines.slice(first + 1).join("\n").trim();
  if (title.length > QUICK_CAPTURE_TITLE_LIMIT) {
    return { title: title.slice(0, QUICK_CAPTURE_TITLE_LIMIT).trim(), body: [title, rest].filter(Boolean).join("\n"), tags };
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
  if (due && (!/^\d{4}-\d{2}-\d{2}$/.test(due) || Number.isNaN(Date.parse(due)))) {
    throw new TypeError("The due date must be a day, such as 2026-12-31.");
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
