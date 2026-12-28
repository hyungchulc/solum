import type { OneDb } from "../db/oneDb.js";

// The desktop app imports this file too, so nothing here may need Node at run time. Translation lives in translate.js.

/**
 * Live translated captions (#14), Stage 1. An overlay inside the Solum window shows captions from the microphone, where the
 * platform's speech recognition is there, or from an added caption file. Finished lines can be translated by the model the
 * user chose, through its official CLI. Always-on-top over other apps, system audio and a global shortcut are not here yet.
 */

export const CAPTION_POSITIONS = ["top", "center", "bottom"] as const;
export type CaptionPosition = (typeof CAPTION_POSITIONS)[number];
export const CAPTION_COLORS = ["white", "yellow", "black"] as const;
export type CaptionColor = (typeof CAPTION_COLORS)[number];
/** Languages captions can be translated into, by English name, which is what the model is told. */
export const CAPTION_LANGUAGES = {
  none: "", en: "English", ko: "Korean", ja: "Japanese", zh: "Chinese", es: "Spanish", fr: "French", de: "German", sv: "Swedish",
} as const;
export type CaptionLanguage = keyof typeof CAPTION_LANGUAGES;
export const CAPTION_LANGUAGE_CODES = Object.keys(CAPTION_LANGUAGES) as CaptionLanguage[];

export interface CaptionPrefs {
  /** In-app shortcut that shows or hides captions, such as "Mod+Shift+L". Empty means none. */
  shortcut: string;
  position: CaptionPosition;
  /** How far the captions were moved from their position, in pixels. */
  offsetX: number;
  offsetY: number;
  fontSize: number;
  color: CaptionColor;
  /** 0 to 100. */
  backgroundOpacity: number;
  lineCount: number;
  /** Language the microphone is listened to in, as a BCP 47 tag such as "en-US". Empty follows the app language. */
  spokenLanguage: string;
  translateTo: CaptionLanguage;
}

export const DEFAULT_CAPTION_PREFS: CaptionPrefs = {
  shortcut: "Mod+Shift+L",
  position: "bottom",
  offsetX: 0,
  offsetY: 0,
  fontSize: 24,
  color: "white",
  backgroundOpacity: 70,
  lineCount: 2,
  spokenLanguage: "",
  translateTo: "none",
};

export const CAPTION_RANGES = {
  offsetX: [-4000, 4000], offsetY: [-4000, 4000], fontSize: [14, 64], backgroundOpacity: [0, 100], lineCount: [1, 6],
} as const;

const PREFS_KEY = "captions.prefs";
const MODIFIERS = ["Mod", "Cmd", "Ctrl", "Alt", "Shift"];

/** A shortcut needs a modifier other than Shift, so that typing never toggles captions. */
export function validCaptionShortcut(value: string): boolean {
  if (value === "") return true;
  const parts = value.split("+");
  const key = parts.pop() ?? "";
  if (!parts.length || !parts.every((part) => MODIFIERS.includes(part))) return false;
  if (!parts.some((part) => part !== "Shift")) return false;
  return /^(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Space)$/.test(key);
}

export class CaptionError extends Error {}

/** Checks a change of caption preferences and returns the values to store, or throws. */
export function validateCaptionPrefs(raw: unknown): Partial<CaptionPrefs> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new CaptionError("Caption preferences must be an object.");
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!Object.hasOwn(DEFAULT_CAPTION_PREFS, key)) throw new CaptionError(`Unknown caption preference: ${key}.`);
    const fallback = DEFAULT_CAPTION_PREFS[key as keyof CaptionPrefs];
    if (typeof value !== typeof fallback) throw new CaptionError(`${key} must be a ${typeof fallback}.`);
    if (typeof value === "number") {
      const [min, max] = CAPTION_RANGES[key as keyof typeof CAPTION_RANGES];
      if (!Number.isInteger(value) || value < min || value > max) throw new CaptionError(`${key} must be a whole number from ${min} to ${max}.`);
    }
    if (typeof value === "string") {
      if (key === "shortcut" && !validCaptionShortcut(value)) throw new CaptionError("shortcut must be a key with Ctrl, Cmd or Alt, such as Mod+Shift+L, or empty.");
      if (key === "position" && !CAPTION_POSITIONS.includes(value as CaptionPosition)) throw new CaptionError(`position must be one of: ${CAPTION_POSITIONS.join(", ")}.`);
      if (key === "color" && !CAPTION_COLORS.includes(value as CaptionColor)) throw new CaptionError(`color must be one of: ${CAPTION_COLORS.join(", ")}.`);
      if (key === "translateTo" && !CAPTION_LANGUAGE_CODES.includes(value as CaptionLanguage)) throw new CaptionError(`translateTo must be one of: ${CAPTION_LANGUAGE_CODES.join(", ")}.`);
      if (key === "spokenLanguage" && value !== "" && !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(value)) throw new CaptionError("spokenLanguage must be a language tag such as en-US, or empty.");
    }
    patch[key] = value;
  }
  return patch as Partial<CaptionPrefs>;
}

export class CaptionSettings {
  constructor(private readonly db: OneDb) {}

  get(): CaptionPrefs {
    const stored = this.db.getSetting<Record<string, unknown>>(PREFS_KEY) ?? {};
    const prefs = { ...DEFAULT_CAPTION_PREFS };
    for (const [key, value] of Object.entries(stored)) {
      try {
        Object.assign(prefs, validateCaptionPrefs({ [key]: value }));
      } catch {
        // A damaged value keeps its default.
      }
    }
    return prefs;
  }

  update(raw: unknown): CaptionPrefs {
    const next = { ...this.get(), ...validateCaptionPrefs(raw) };
    this.db.setSetting(PREFS_KEY, next);
    return next;
  }
}

export interface CaptionCue {
  /** Milliseconds from the start, when the caption has a time. */
  startMs?: number;
  endMs?: number;
  text: string;
}

const TIME = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/;

function timeMs(value: string): number | undefined {
  const match = TIME.exec(value.trim());
  if (!match) return undefined;
  const [, hours, minutes, seconds, fraction] = match;
  return ((Number(hours ?? 0) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000 + Number(fraction!.padEnd(3, "0"));
}

const cleanText = (lines: string[]) => lines
  .map((line) => line.replace(/<[^>]*>/g, "").replace(/\{\\[^}]*\}/g, "").trim())
  .filter(Boolean)
  .join(" ")
  .replace(/\s+/g, " ");

/**
 * Reads captions from SubRip (.srt), WebVTT (.vtt) or plain text. Plain text gives one caption for each non-empty line.
 * A speaker written as "Name: text" at the start of a cue stays in the text.
 */
export function parseCaptions(input: string): CaptionCue[] {
  const text = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const blocks = text.split(/\n\s*\n/);
  const cues: CaptionCue[] = [];
  let timed = false;
  for (const block of blocks) {
    const lines = block.split("\n").map((line) => line.trim()).filter((line) => line !== "");
    const arrow = lines.findIndex((line) => line.includes("-->"));
    if (arrow === -1) continue;
    timed = true;
    const [from, rest = ""] = lines[arrow]!.split("-->");
    const startMs = timeMs(from ?? "");
    const endMs = timeMs(rest.trim().split(/\s+/)[0] ?? "");
    const body = cleanText(lines.slice(arrow + 1));
    if (!body) continue;
    cues.push({ ...(startMs !== undefined && { startMs }), ...(endMs !== undefined && { endMs }), text: body });
  }
  if (timed) return cues.sort((a, b) => (a.startMs ?? 0) - (b.startMs ?? 0));
  return text.split("\n")
    .filter((line) => !/^\s*(WEBVTT|NOTE\b|STYLE\b|REGION\b)/.test(line))
    .map((line) => cleanText([line]))
    .filter(Boolean)
    .map((line) => ({ text: line }));
}

/** The caption that belongs to a moment, for captions played by time. */
export function cueAt(cues: CaptionCue[], ms: number): number {
  let found = -1;
  for (let index = 0; index < cues.length; index++) {
    const cue = cues[index]!;
    if (cue.startMs === undefined || cue.startMs > ms) break;
    const end = cue.endMs ?? cues[index + 1]?.startMs ?? Infinity;
    if (ms < end) found = index;
  }
  return found;
}
