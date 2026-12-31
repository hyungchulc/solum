/** The languages of the app, by their BCP 47 tag. Each one has a file of texts in apps/desktop/src/i18n/locales. */
export const LANGUAGES = ["en", "ko", "ja", "zh-Hans", "zh-Hant", "es", "pt-BR", "fr", "de", "sv"] as const;
export type Language = typeof LANGUAGES[number];

const written = (tag: string) => {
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
