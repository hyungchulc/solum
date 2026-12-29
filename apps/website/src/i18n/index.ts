import { en, type Dict } from "./en";
import { ko } from "./ko";

export type Locale = "en" | "ko";
export const locales: Locale[] = ["en", "ko"];

export function dict(locale: Locale): Dict {
  return locale === "ko" ? ko : en;
}

/** Path of a page in a locale. `path` starts and ends with "/", e.g. "/privacy/". */
export function localePath(locale: Locale, path = "/"): string {
  return locale === "ko" ? `/ko${path}` : path;
}

export type { Dict };
