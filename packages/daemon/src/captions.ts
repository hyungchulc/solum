import {
  CaptionError, CaptionSettings, MAX_TRANSLATE_CHARS, MAX_TRANSLATE_LINES, translateCaptions,
  CAPTION_LANGUAGE_CODES, type CaptionLanguage,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { InputError, type Input } from "./validate.js";

export function captionPrefs({ ctx }: { ctx: SolumContext }) {
  return { prefs: new CaptionSettings(ctx.db).get() };
}

export function saveCaptionPrefs({ ctx, body }: { ctx: SolumContext; body: Input }) {
  try {
    return { prefs: new CaptionSettings(ctx.db).update(body) };
  } catch (error) {
    if (error instanceof CaptionError) throw new InputError(error.message);
    throw error;
  }
}

export async function translateCaptionLines({ ctx, body, signal }: { ctx: SolumContext; body: Input; signal: AbortSignal }) {
  const lines = body.lines;
  if (!Array.isArray(lines) || lines.some((line) => typeof line !== "string")) throw new InputError("lines must be a list of strings.");
  if (lines.length > MAX_TRANSLATE_LINES || lines.join("").length > MAX_TRANSLATE_CHARS) throw new InputError("These captions are too long to translate at once.");
  const target = body.target;
  if (typeof target !== "string" || !CAPTION_LANGUAGE_CODES.includes(target as CaptionLanguage)) {
    throw new InputError(`target must be one of: ${CAPTION_LANGUAGE_CODES.join(", ")}.`);
  }
  try {
    return await translateCaptions(ctx.db, lines as string[], target as CaptionLanguage, { signal });
  } catch (error) {
    if (error instanceof CaptionError) throw new InputError(error.message);
    throw error;
  }
}
