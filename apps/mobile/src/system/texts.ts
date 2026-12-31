import { getLocales, useLocales, type Locale as PhoneLocale } from "expo-localization";
import { formatDate, formatMoment, intlLocale, LOCALES, resolveLocale, translate, type MessageKey } from "../../../desktop/src/i18n";
import { useEffect, useState } from "react";

const choose = (locales: PhoneLocale[]) => resolveLocale("system", locales.map(({ languageTag }) => languageTag));

/** The texts of the desktop app, in the language of the phone. */
export function useTexts() {
  const chosen = choose(useLocales()), [, again] = useState(0);
  const { messages, load } = LOCALES[chosen];
  useEffect(() => { if (!messages) void load?.().then((loaded) => { LOCALES[chosen].messages = loaded; again((times) => times + 1); }, () => { /* It stays in English. */ }); }, [chosen, messages, load]);
  return textsIn(messages ? chosen : "en");
}

/** The same outside of a screen. */
export async function getTexts(): Promise<Texts> {
  const chosen = choose(getLocales()), place = LOCALES[chosen];
  try { place.messages ??= await place.load?.(); } catch { /* It stays in English. */ }
  return textsIn(place.messages ? chosen : "en");
}

function textsIn(language: keyof typeof LOCALES) {
  return {
    t: (key: MessageKey, params?: Record<string, string | number>) => translate(language, key, params),
    /** A day as `YYYY-MM-DD`, which is the same day everywhere. */
    day: (day: string) => new Intl.DateTimeFormat(intlLocale(language), { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`)),
    time: (at: number | string) => new Intl.DateTimeFormat(intlLocale(language), { hour: "numeric", minute: "2-digit" }).format(new Date(at)),
    moment: (at: number) => (new Date(at).toDateString() === new Date().toDateString() ? new Intl.DateTimeFormat(intlLocale(language), { hour: "numeric", minute: "2-digit" }).format(new Date(at)) : formatMoment(language, new Date(at).toISOString())),
    date: (at: number) => formatDate(language, at),
  };
}
export type Texts = ReturnType<typeof textsIn>;
