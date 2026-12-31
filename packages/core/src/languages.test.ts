import { describe, expect, it } from "vitest";
import { LANGUAGES, languageFor } from "./languages.js";

describe("languageFor", () => {
  it.each([
    ["en-GB", "en"], ["KO-kr", "ko"], ["ja-JP", "ja"], ["de-AT", "de"], ["fr-CA", "fr"], ["sv-FI", "sv"], ["es", "es"], ["es-MX", "es"], ["es-419", "es"],
    ["pt", "pt-BR"], ["pt-PT", "pt-BR"], ["pt-BR", "pt-BR"],
    ["zh", "zh-Hans"], ["zh-CN", "zh-Hans"], ["zh-SG", "zh-Hans"], ["zh-Hans-HK", "zh-Hans"],
    ["zh-TW", "zh-Hant"], ["zh-HK", "zh-Hant"], ["zh-MO", "zh-Hant"], ["zh-Hant-CN", "zh-Hant"],
  ])("%s is %s", (tag, language) => {
    expect(languageFor(tag)).toBe(language);
  });
  it("finds each language by its own tag", () => {
    for (const language of LANGUAGES) expect(languageFor(language)).toBe(language);
  });
  it.each(["nb-NO", "it", "", "*", "not a tag"])("knows nothing for %j", (tag) => {
    expect(languageFor(tag)).toBeUndefined();
  });
});
