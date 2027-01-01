// The desktop app imports this file too, so nothing here may need Node at run time.
import type { SolumSettings } from "../types.js";

/** The OpenAI embedding models a person can choose, and what each costs for a million tokens. Read on 2026-12-30. */
export const OPENAI_EMBEDDING_MODELS = {
  "text-embedding-3-small": { usdPerMillionTokens: 0.02 },
  "text-embedding-3-large": { usdPerMillionTokens: 0.13 },
} as const;
export type OpenAiEmbeddingModel = keyof typeof OPENAI_EMBEDDING_MODELS;
export const OPENAI_EMBEDDING_MODEL_IDS = Object.keys(OPENAI_EMBEDDING_MODELS) as OpenAiEmbeddingModel[];
/** The day the prices above were read from OpenAI's page. The estimate in the settings shows it. */
export const EMBEDDING_PRICE_DATE = "2026-12-30";

/** Why the search by meaning is not answering right now, in a word the app turns into the user's language. */
export type MeaningProblem = "off" | "not-agreed" | "no-key" | "key-failed" | "offline" | "budget" | "incognito" | "private" | "preparing" | "excluded" | "stopped" | "error";

/** The places whose text may go to OpenAI for the search by meaning. */
export const MEANING_SOURCES = ["pages", "records", "captures"] as const;
export type MeaningSource = typeof MEANING_SOURCES[number];
/** Chosen when OpenAI is turned on, until the user chooses otherwise: captures are not among them. */
export const DEFAULT_MEANING_SOURCES: readonly MeaningSource[] = ["pages", "records"];

/**
 * The words a person agrees to before any text goes out. They are shown in the user's language by the app, so the version
 * here only marks which wording and price list the yes was for. A new price or wording gets a new version.
 */
export const MEANING_CONSENT_VERSION = "2027-01-01";

/** The words the user agrees to, as one value saved in the settings: the model and the places, for this wording and price list. */
export function meaningConsent(model: string, sources: readonly string[]): string {
  const places = MEANING_SOURCES.filter((source) => sources.includes(source));
  return model ? `${MEANING_CONSENT_VERSION}:${model}:${places.join(",")}` : "";
}

export function meaningSources(settings: Pick<SolumSettings, "memory">): MeaningSource[] {
  return MEANING_SOURCES.filter((source) => settings.memory.openaiEmbeddingSources.includes(source));
}

/** Whether OpenAI may be asked at all: a model is chosen and the user agreed to exactly this (model, places, wording). */
export function meaningAgreed(settings: Pick<SolumSettings, "memory">): boolean {
  const { openaiEmbedding, openaiEmbeddingSources, openaiEmbeddingAgreed } = settings.memory;
  return !!openaiEmbedding && openaiEmbeddingAgreed !== "" && openaiEmbeddingAgreed === meaningConsent(openaiEmbedding, openaiEmbeddingSources);
}

/** Which choice Settings → Memory → Search by meaning shows: "off", "local" (Ollama) or "openai". */
export function meaningChoice(settings: Pick<SolumSettings, "memory">): "off" | "local" | "openai" {
  if (settings.memory.openaiEmbedding) return "openai";
  return settings.memory.embeddingModel ? "local" : "off";
}

/** About how many tokens a text takes for OpenAI's embedding models. For the estimate only: what was counted afterwards comes from the service. */
export function estimateTokens(text: string): number {
  let latin = 0, digits = 0, punct = 0, han = 0, kana = 0, hangul = 0, other = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code < 0x80) {
      if (/[A-Za-z]/.test(ch)) latin++;
      else if (/[0-9]/.test(ch)) digits++;
      else if (!/\s/.test(ch)) punct++;
    } else if ((code >= 0xac00 && code <= 0xd7a3) || (code >= 0x1100 && code <= 0x11ff) || (code >= 0x3130 && code <= 0x318f)) hangul++;
    else if ((code >= 0x3040 && code <= 0x30ff) || (code >= 0x31f0 && code <= 0x31ff)) kana++;
    else if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf) || (code >= 0xf900 && code <= 0xfaff)) han++;
    else other++;
  }
  return Math.ceil(latin / 3.8 + digits / 3 + punct * 0.9 + hangul * 0.9 + kana * 0.65 + han * 1.0 + other);
}

export const meaningPriceOf = (model: string): { usdPerMillionTokens: number; priceDate: string } | undefined => {
  const known = OPENAI_EMBEDDING_MODELS[model as OpenAiEmbeddingModel];
  return known ? { usdPerMillionTokens: known.usdPerMillionTokens, priceDate: EMBEDDING_PRICE_DATE } : undefined;
};
