import { useLocales } from "expo-localization";
import { formatDate, formatMoment, intlLocale, LOCALES, resolveLocale, translate, type MessageKey } from "../../../desktop/src/i18n";
import { useEffect, useState } from "react";

/** The texts of the desktop app, in the language of the phone. */
export function useTexts() {
  const locales = useLocales(), chosen = resolveLocale("system", locales.map(({ languageTag }) => languageTag)), [, again] = useState(0);
  const { messages, load } = LOCALES[chosen];
  useEffect(() => { if (!messages) void load?.().then((loaded) => { LOCALES[chosen].messages = loaded; again((times) => times + 1); }, () => { /* It stays in English. */ }); }, [chosen, messages, load]);
  const language = messages ? chosen : "en";
  return {
    t: (key: MessageKey, params?: Record<string, string | number>) => translate(language, key, params),
    /** A day as `YYYY-MM-DD`, which is the same day everywhere. */
    day: (day: string) => new Intl.DateTimeFormat(intlLocale(language), { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`)),
    time: (at: number | string) => new Intl.DateTimeFormat(intlLocale(language), { hour: "numeric", minute: "2-digit" }).format(new Date(at)),
    moment: (at: number) => (new Date(at).toDateString() === new Date().toDateString() ? new Intl.DateTimeFormat(intlLocale(language), { hour: "numeric", minute: "2-digit" }).format(new Date(at)) : formatMoment(language, new Date(at).toISOString())),
    date: (at: number) => formatDate(language, at),
  };
}
export type Texts = ReturnType<typeof useTexts>;
