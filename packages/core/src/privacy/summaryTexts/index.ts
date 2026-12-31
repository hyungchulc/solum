import type { Language } from "../../languages.js";
import type { PrivacyTextKey } from "../privacySummary.js";
import { de } from "./de.js";
import { es } from "./es.js";
import { fr } from "./fr.js";
import { ptBR } from "./pt-BR.js";
import { sv } from "./sv.js";
import { zhHans } from "./zh-Hans.js";
import { zhHant } from "./zh-Hant.js";

/** Machine translated, and no native speaker has read them yet. A sentence that is missing is shown in English. */
export type SummaryTexts = Partial<Record<PrivacyTextKey, string>>;

export const MORE_SUMMARY_TEXTS: Record<Exclude<Language, "en" | "ko" | "ja">, SummaryTexts> = {
  "zh-Hans": zhHans, "zh-Hant": zhHant, es, "pt-BR": ptBR, fr, de, sv,
};
