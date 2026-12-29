// A/B tests for the marketing site. This is the one place to define experiments.
//
// The Pages middleware (functions/_middleware.ts) reads this file, picks a
// variant for each visitor and swaps the text of every element marked with
// data-ab="<slot>" in the built HTML. To test another copy block, add
// data-ab="<slot>" to that element in the Astro source and give the slot a
// value under each variant below. The static HTML always holds the control
// copy, so crawlers, link previews and visitors without JavaScript see control.
//
// A slot value is a string, or a list of phrases for text that is laid out as
// unbreakable phrases (the hero lead). Omit a slot to keep the control text.

export type AbLocale = "en" | "ko";
export type SlotValue = string | string[];

export interface AbVariant {
  id: string;
  weight: number;
  copy: Record<AbLocale, Record<string, SlotValue>>;
}

export interface AbExperiment {
  id: string;
  enabled: boolean;
  variants: AbVariant[];
}

export const AB_COOKIE = "solum_ab";
export const AB_COOKIE_MAX_AGE = 60 * 60 * 24 * 180;
export const AB_QUERY_PARAM = "v";

export const HERO_EXPERIMENT: AbExperiment = {
  id: "hero",
  enabled: true,
  variants: [
    {
      // Control: the copy already in the page.
      id: "a",
      weight: 1,
      copy: { en: {}, ko: {} },
    },
    {
      id: "b",
      weight: 1,
      copy: {
        en: {
          "hero.titleA": "Don't introduce yourself.",
          "hero.titleB": "It already met you.",
        },
        ko: {
          "hero.titleA": "또 소개하지 마세요.",
          "hero.titleB": "거긴 이미 당신이에요.",
        },
      },
    },
  ],
};

export const EXPERIMENTS: AbExperiment[] = [HERO_EXPERIMENT];

export function variantIds(exp: AbExperiment): string[] {
  return exp.variants.map((v) => v.id);
}

export function controlId(exp: AbExperiment): string {
  return exp.variants[0]?.id ?? "a";
}
