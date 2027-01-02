import { describe, expect, it } from "vitest";
import { LANGUAGES, languageFor, languageOfMessage } from "./languages.js";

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

it.each([
  ["내일 3시에 우유 사기", "en", "ko"], ["Milk 사기", "ja", "ko"], ["明日の会議を追加", "ko", "ja"], ["Add milk", "ko", "en"], ["Add milk", "ja", "en"], ["Ajoute du lait", "fr", "fr"],
  // Without letters of its own, a message is in the language of the app.
  ["明日歯医者 15:00", "ja", "ja"], ["明日歯医者 at 3pm", "ja", "ja"], ["12/25 15:00", "ko", "ko"], ["明天开会", "zh-Hans", "zh-Hans"],
] as const)("answers %j in an app in %s with %s", (message, app, language) => expect(languageOfMessage(message, app)).toBe(language));
