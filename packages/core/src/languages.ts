/** The languages of the app, by their BCP 47 tag. Each one has a file of texts in apps/desktop/src/i18n/locales. */
export const LANGUAGES = ["en", "ko", "ja", "zh-Hans", "zh-Hant", "es", "pt-BR", "fr", "de", "sv"] as const;
export type Language = typeof LANGUAGES[number];

const written = (tag: string) => {
  // The engine of the app on a phone does not know `Intl.Locale`. Of the languages here, only Chinese has two scripts.
  if (typeof Intl.Locale !== "function") {
    const [language = "", ...more] = tag.toLowerCase().split(/[-_]/);
    return language === "zh" ? `zh-${more.includes("hant") || !more.includes("hans") && more.some((part) => ["tw", "hk", "mo"].includes(part)) ? "Hant" : "Hans"}` : language;
  }
  const { language, script } = new Intl.Locale(tag).maximize();
  return `${language}-${script}`;
};

/**
 * The language of a list for a tag such as `de-AT`. The script counts and the region does not: zh-TW is written like zh-Hant,
 * and pt-PT gets the Portuguese that there is.
 */
export function languageFor(tag: string): Language | undefined;
export function languageFor(tag: string, supported: readonly string[]): string | undefined;
export function languageFor(tag: string, supported: readonly string[] = LANGUAGES): string | undefined {
  try {
    const wanted = written(tag);
    return supported.find((language) => written(language) === wanted);
  } catch {
    // Not a tag, such as `C` or `*`.
    return undefined;
  }
}

/** Korean and Japanese show in what somebody writes. Whoever writes with other letters has the language of the app, or English when that is one of those two and the letters are Latin ones. */
export const languageOfMessage = (message: string, app: Language): Language =>
  /\p{Script=Hangul}/u.test(message) ? "ko" : /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(message) ? "ja"
    : (app === "ko" || app === "ja") && /\p{Script=Latin}/u.test(message) && !/\p{Script=Han}/u.test(message) ? "en" : app;
