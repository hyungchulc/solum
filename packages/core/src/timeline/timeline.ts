import type { OneDbRecord } from "../types.js";

// Pure timeline logic for the full-screen overlay. The desktop app imports this file, so nothing here may need Node.

export interface TimelineFrame {
  id: string;
  /** Milliseconds since the epoch. */
  at: number;
  app: string;
  bundleId?: string;
  title: string;
  text: string;
  bookmarked: boolean;
}

export interface TranscriptSegment {
  id: string;
  at: number;
  /** A short default duration is used when the record has no end. */
  end: number;
  app: string;
  speaker?: string;
  text: string;
}

export interface TimelineGap {
  kind: "gap";
  /** Index of the frame before the gap. */
  after: number;
  from: number;
  to: number;
  durationMs: number;
}

export type TimelineSlot = { kind: "frame"; index: number } | TimelineGap;

export interface Timeline {
  frames: TimelineFrame[];
  transcripts: TranscriptSegment[];
  /** Frames in time order, with a gap wherever recording paused. */
  items: TimelineSlot[];
}

/** A pause longer than this is shown as a gap instead of empty timeline. */
export const GAP_MIN_MS = 60_000;
const DEFAULT_SEGMENT_MS = 30_000;

const str = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

export function captureTime(record: OneDbRecord): number {
  for (const value of [record.properties.capturedAt, record.startAt, record.createdAt]) {
    const time = typeof value === "string" ? Date.parse(value) : NaN;
    if (Number.isFinite(time)) return time;
  }
  return NaN;
}

const TRANSCRIPT_TAGS = new Set(["transcript", "meeting", "audio"]);

/** Meeting and audio transcripts are captures too. They are told apart by what the recorder stored about them. */
export function isTranscriptRecord(record: OneDbRecord): boolean {
  const props = record.properties;
  const kind = str(props.kind)?.toLowerCase();
  if (kind === "meeting" || kind === "transcript" || kind === "audio") return true;
  if (props.transcriptOnly === true) return true;
  if (record.tags.some((tag) => TRANSCRIPT_TAGS.has(tag.toLowerCase()))) return true;
  const sourceId = str(props.sourceId);
  return !!sourceId && sourceId.startsWith("transcripts:");
}

export function appOf(record: OneDbRecord): string {
  return str(record.properties.appName) ?? str(record.properties.app) ?? "";
}

/** Splits capture records into screen frames and transcript segments, both oldest first. */
export function buildTimeline(records: readonly OneDbRecord[], options: { gapMinMs?: number } = {}): Timeline {
  const captures = records
    .filter((record) => record.type === "capture")
    .map((record) => ({ record, at: captureTime(record) }))
    .filter(({ at }) => Number.isFinite(at))
    .sort((a, b) => a.at - b.at || a.record.id.localeCompare(b.record.id));

  const frames: TimelineFrame[] = [];
  const transcripts: TranscriptSegment[] = [];
  for (const { record, at } of captures) {
    const app = appOf(record);
    const raw = record.properties.transcriptSegments;
    const text = str(record.properties.transcript) ?? (isTranscriptRecord(record) ? str(record.body) : undefined);
    const entries: unknown[] = Array.isArray(raw) && raw.length ? raw : text ? [{ text, startAt: record.startAt, endAt: record.endAt }] : [];
    entries.forEach((entry, index) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return;
      const value = entry as Record<string, unknown>;
      const instant = (iso: unknown, ms: unknown, fallback: number) => iso !== undefined
        ? typeof iso === "string" ? Date.parse(iso) : NaN
        : ms === undefined ? fallback : typeof ms === "number" && Number.isFinite(ms) && ms >= 0 ? (ms < 1e11 ? at + ms : ms) : NaN;
      const start = instant(value.startAt, value.startMs, at);
      const end = instant(value.endAt, value.endMs, start + DEFAULT_SEGMENT_MS);
      const words = str(value.text);
      if (words && Number.isFinite(start) && Number.isFinite(end) && end >= start)
        transcripts.push({ id: `${record.id}:transcript:${index}`, at: start, end, app, speaker: str(value.speaker), text: words });
    });
    if (isTranscriptRecord(record)) continue;
    frames.push({ id: record.id, at, app, title: str(record.properties.windowTitle) ?? record.title,
      text: record.body, bookmarked: !!record.bookmarkedAt, bundleId: str(record.properties.bundleId) });
  }
  transcripts.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  return { frames, transcripts, items: timelineItems(frames, options.gapMinMs) };
}

/** Frames with a gap marker wherever the time to the next frame is a pause in recording. */
export function timelineItems(frames: readonly TimelineFrame[], gapMinMs = GAP_MIN_MS): TimelineSlot[] {
  if (!Number.isFinite(gapMinMs) || gapMinMs <= 0) throw new TypeError("gapMinMs must be positive and finite.");
  const items: TimelineSlot[] = [];
  frames.forEach((frame, index) => {
    if (index > 0) {
      const previous = frames[index - 1]!;
      const durationMs = frame.at - previous.at;
      if (durationMs > gapMinMs) items.push({ kind: "gap", after: index - 1, from: previous.at, to: frame.at, durationMs });
    }
    items.push({ kind: "frame", index });
  });
  return items;
}

/** The frame nearest to a moment. Ties go to the earlier frame. */
export function nearestFrame(frames: readonly TimelineFrame[], time: number): number {
  if (!frames.length) return -1;
  let best = 0;
  for (let index = 1; index < frames.length; index++) {
    if (Math.abs(frames[index]!.at - time) < Math.abs(frames[best]!.at - time)) best = index;
  }
  return best;
}

/**
 * Moves by about the given seconds, to the frame nearest that moment. When the nearest frame is the current one,
 * for example across a long pause, it moves one frame in that direction so the control always does something.
 */
export function stepSeconds(frames: readonly TimelineFrame[], index: number, seconds: number): number {
  if (!frames.length) return -1;
  index = Math.max(0, Math.min(frames.length - 1, index));
  if (!Number.isFinite(seconds) || seconds === 0) return index;
  const next = nearestFrame(frames, frames[index]!.at + seconds * 1000);
  return seconds > 0 ? Math.min(frames.length - 1, Math.max(index + 1, next)) : Math.max(0, Math.min(index - 1, next));
}

/** Local calendar day of a moment, as YYYY-MM-DD. */
export function localDay(time: number): string {
  const date = new Date(time);
  const pad = (value: number) => String(value).padStart(2, "0");
  return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join("-");
}

export function recordedDays(frames: readonly TimelineFrame[]): string[] {
  return [...new Set(frames.map((frame) => localDay(frame.at)))];
}

/**
 * The first frame of a local day. When nothing was recorded that day, the frame nearest to its start,
 * so a jump never lands nowhere. Returns -1 when there are no frames.
 */
export function jumpToDay(frames: readonly TimelineFrame[], day: string): number {
  if (!frames.length || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return -1;
  const valid = Date.parse(day + "T00:00:00Z");
  if (!Number.isFinite(valid) || new Date(valid).toISOString().slice(0, 10) !== day) return -1;
  const first = frames.findIndex((frame) => localDay(frame.at) === day);
  if (first >= 0) return first;
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  const start = new Date(year, month - 1, date).getTime();
  if (!Number.isFinite(start)) return -1;
  return nearestFrame(frames, start);
}

/** Transcript segments that were spoken while a frame was on screen: from this frame until the next one. */
export function transcriptsForFrame(timeline: Pick<Timeline, "frames" | "transcripts">, index: number): TranscriptSegment[] {
  const frame = timeline.frames[index];
  if (!frame) return [];
  const next = timeline.frames[index + 1];
  // Speech belongs to the frame on screen until the next capture, capped across recording pauses.
  const end = Math.min(next?.at ?? Infinity, frame.at + DEFAULT_SEGMENT_MS);
  return timeline.transcripts.filter(segment => segment.at < end && (segment.end > frame.at || segment.at === frame.at));
}

export type AppIconKind = "browser" | "code" | "terminal" | "chat" | "mail" | "notes" | "meeting" | "design" | "app";
export interface AppIdentity { accentColor: string; monogram: string; iconKind: AppIconKind }
const knownApps: [RegExp, string, AppIconKind, string][] = [
  [/safari/i, "S", "browser", "#356781"], [/chrome/i, "C", "browser", "#557346"],
  [/\barc\b|company\.thebrowser/i, "A", "browser", "#795883"],
  [/visual studio code|vscode|com\.microsoft\.vscode|\bvs code\b/i, "VS", "code", "#376c91"],
  [/cursor/i, "Cu", "code", "#535b66"], [/slack/i, "S", "chat", "#805670"],
  [/zoom/i, "Z", "meeting", "#426da0"], [/figma/i, "F", "design", "#9a5143"],
  [/terminal|iterm|warp/i, "›_", "terminal", "#526a59"], [/notes|notion|obsidian/i, "N", "notes", "#806d36"],
  [/finder/i, "F", "app", "#426f87"], [/mail|outlook/i, "M", "mail", "#456e88"],
  [/teams|meet\b/i, "M", "meeting", "#686095"], [/firefox|browser/i, "B", "browser", "#9b5b3a"],
  [/discord|messages/i, "M", "chat", "#67678f"],
];
/** Muted, dark accents support white lettering; names never depend on process-random hashes. */
export function deriveAppIdentity(appName: string, bundleId?: string): AppIdentity {
  const known = (bundleId && knownApps.find(([pattern]) => pattern.test(bundleId)))
    || knownApps.find(([pattern]) => pattern.test(appName));
  if (known) return { monogram: known[1], iconKind: known[2], accentColor: known[3] };
  let hash = 0;
  for (const char of (bundleId || appName).trim().toLowerCase()) hash = (Math.imul(hash, 31) + char.codePointAt(0)!) >>> 0;
  const words = appName.trim().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const monogram = words.slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase() || "?";
  return { monogram, iconKind: "app", accentColor: `hsl(${hash % 360}, 28%, 34%)` };
}

type Modifier = "primary" | "meta" | "ctrl" | "alt" | "shift";
export interface ParsedShortcut { modifiers: Modifier[]; key: string; code: string }
const modifiers: Record<string, Modifier> = { commandorcontrol: "primary", cmdorctrl: "primary", command: "meta", cmd: "meta", super: "meta", control: "ctrl", ctrl: "ctrl", alt: "alt", option: "alt", shift: "shift" };
const namedKeys: Record<string, [string, string]> = {
  space: ["Space", "Space"], tab: ["Tab", "Tab"], backquote: ["Backquote", "Backquote"], enter: ["Enter", "Enter"], return: ["Enter", "Enter"],
  escape: ["Escape", "Escape"], esc: ["Escape", "Escape"], backspace: ["Backspace", "Backspace"], delete: ["Delete", "Delete"],
  insert: ["Insert", "Insert"], home: ["Home", "Home"], end: ["End", "End"], pageup: ["PageUp", "PageUp"], pagedown: ["PageDown", "PageDown"],
  up: ["Up", "ArrowUp"], down: ["Down", "ArrowDown"], left: ["Left", "ArrowLeft"], right: ["Right", "ArrowRight"],
  minus: ["Minus", "Minus"], equal: ["Equal", "Equal"], comma: ["Comma", "Comma"], period: ["Period", "Period"], slash: ["Slash", "Slash"],
  backslash: ["Backslash", "Backslash"], semicolon: ["Semicolon", "Semicolon"], quote: ["Quote", "Quote"], bracketleft: ["BracketLeft", "BracketLeft"], bracketright: ["BracketRight", "BracketRight"],
};
export function parseShortcut(spec: string): ParsedShortcut {
  const fail = () => { throw new TypeError("general.globalShortcut must be a valid accelerator with at least one modifier and one key (for example CommandOrControl+Shift+Space)."); };
  if (typeof spec !== "string" || !spec.trim()) return fail();
  const parts = spec.trim().split("+").map(part => part.trim().toLowerCase());
  const last = parts.pop()!, mods: Modifier[] = [];
  for (const part of parts) {
    const modifier = Object.hasOwn(modifiers, part) ? modifiers[part] : undefined;
    if (!modifier || mods.includes(modifier)) return fail();
    mods.push(modifier);
  }
  if (!mods.length || mods.includes("primary") && (mods.includes("ctrl") || mods.includes("meta"))) return fail();
  const key = /^[a-z]$/.test(last) ? [last.toUpperCase(), `Key${last.toUpperCase()}`]
    : /^[0-9]$/.test(last) ? [last, `Digit${last}`]
    : /^f([1-9]|1[0-2])$/.test(last) ? [last.toUpperCase(), last.toUpperCase()]
    : Object.hasOwn(namedKeys, last) ? namedKeys[last] : undefined;
  if (!key) return fail();
  return { modifiers: mods, key: key[0], code: key[1] };
}
export interface ShortcutKeyboardEvent { key: string; code?: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; repeat?: boolean; isComposing?: boolean }
export function matchesShortcut(event: ShortcutKeyboardEvent, spec: string, isMac: boolean): boolean {
  if (event.repeat || event.isComposing) return false;
  let parsed: ParsedShortcut;
  try { parsed = parseShortcut(spec); } catch { return false; }
  const mods = new Set(parsed.modifiers.map(mod => mod === "primary" ? isMac ? "meta" : "ctrl" : mod));
  if (event.metaKey !== mods.has("meta") || event.ctrlKey !== mods.has("ctrl") || event.altKey !== mods.has("alt") || event.shiftKey !== mods.has("shift")) return false;
  const aliases: Record<string, string> = { " ": "Space", "`": "Backquote", "~": "Backquote", "-": "Minus", "=": "Equal", ",": "Comma", ".": "Period", "/": "Slash", "\\": "Backslash", ";": "Semicolon", "'": "Quote", "[": "BracketLeft", "]": "BracketRight" };
  return event.code ? event.code === parsed.code : (aliases[event.key] ?? event.key).toLowerCase() === parsed.key.toLowerCase() || event.key === parsed.code;
}
export function formatShortcut(spec: string, isMac: boolean): string {
  const parsed = parseShortcut(spec), mods = new Set(parsed.modifiers.map(mod => mod === "primary" ? isMac ? "meta" : "ctrl" : mod));
  const labels: [Exclude<Modifier, "primary">, string][] = isMac ? [["ctrl", "⌃"], ["alt", "⌥"], ["shift", "⇧"], ["meta", "⌘"]] : [["ctrl", "Ctrl"], ["meta", "Super"], ["alt", "Alt"], ["shift", "Shift"]];
  // Familiar Mac order: Command, Control, Option, Shift.
  if (isMac) labels.unshift(labels.pop()!);
  return [...labels.filter(([mod]) => mods.has(mod)).map(([, label]) => label), parsed.key].join(isMac ? "" : "+");
}

export function isValidShortcut(shortcut: string): boolean {
  try { parseShortcut(shortcut); return true; } catch { return false; }
}

/** Use physical keys so Option and non-Latin keyboard layouts record the same accelerator. */
export function shortcutFromEvent(event: ShortcutKeyboardEvent, mac: boolean): string | null {
  if (event.repeat || event.isComposing || ["Meta", "Control", "Alt", "Shift", "AltGraph"].includes(event.key)) return null;
  const parts: string[] = [];
  if (event.metaKey) parts.push(mac ? "CommandOrControl" : "Super");
  if (event.ctrlKey) parts.push(mac ? "Control" : "CommandOrControl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  const code = event.code || event.key;
  const key = /^Key[A-Z]$/.test(code) ? code.slice(3) : /^Digit[0-9]$/.test(code) ? code.slice(5)
    : Object.values(namedKeys).find(([, physical]) => physical === code)?.[0] ?? code;
  const spec = [...parts, key].join("+");
  return isValidShortcut(spec) ? spec : null;
}

/** Bounded context around the selected frame, without mutating or reordering the archive. */
export function contextFrames(frames: readonly TimelineFrame[], index: number, radius = 3) {
  return { left: frames.slice(Math.max(0, index - radius), index), current: frames[index], right: frames.slice(index + 1, index + 1 + radius) };
}
