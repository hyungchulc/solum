/** The languages of the app, by their BCP 47 tag. Each one has a file of texts in apps/desktop/src/i18n/locales. */
export const LANGUAGES = ["en", "ko", "ja"] as const;
export type Language = typeof LANGUAGES[number];
