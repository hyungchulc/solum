// The desktop app imports this file too, so nothing here may need Node at run time.

import type { Language } from "../languages.js";

/** What speech can be in, and what captions can be translated to. The app names them in its own language. */
export const CAPTION_LANGUAGES = ["en-US", "ko-KR", "ja-JP", "zh-CN", "zh-TW", "es-ES", "fr-FR", "de-DE", "sv-SE", "pt-BR", "it-IT", "ru-RU", "vi-VN", "th-TH", "id-ID", "hi-IN", "ar-SA"] as const;
export type CaptionLanguage = typeof CAPTION_LANGUAGES[number];
/** What is spoken, by the language of the app, as long as nobody has said. */
export const SPOKEN = {
  en: "en-US", ko: "ko-KR", ja: "ja-JP", "zh-Hans": "zh-CN", "zh-Hant": "zh-TW", es: "es-ES", "pt-BR": "pt-BR", fr: "fr-FR", de: "de-DE", sv: "sv-SE",
} as const satisfies Record<Language, CaptionLanguage>;

/** In the place of one of these, for what is heard on a computer that can find out by itself which one is spoken. */
export const ANY_LANGUAGE = "auto";

/** Of one request. What is said in a minute fits in it many times. */
export const CAPTION_LIMITS = { lines: 20, characters: 4000 };

/** What was said around the lines of a request. It is only looked at for the words that the user has excluded, and no model gets it. */
export interface CaptionContext {
  /** The lines right before the first one, at most two that are not `apart`. */
  before?: readonly string[];
  /** The line right after the last one, when it is known. */
  after?: string;
  /** Which lines are only looked at too, such as what was said beside an excluded app. 0 is the first of the lines, and -1 the last of `before`. */
  apart?: readonly number[];
}
export const CONTEXT_LINES = 2;

/** Something that an answer in a meeting may rest on. */
export type TurnSource = { number: number; /** The answer names it. */ cited: boolean; title: string; at?: string } & (
  | { kind: "record"; id: string } | { kind: "memory"; path: string } | { kind: "page"; url: string });

/** The models that can search the web here, as the app offers them. solumd decides again. */
export const WEB_MODELS: readonly string[] = ["claude", "codex"];
