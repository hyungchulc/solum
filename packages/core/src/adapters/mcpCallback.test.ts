import { expect, it } from "vitest";
import { LANGUAGES } from "../languages.js";
import { waitForCallback } from "./mcpCallback.js";

const pageFor = async (language: Parameters<typeof waitForCallback>[1], asks?: string) => {
  const callback = await waitForCallback("state", language);
  try {
    return await (await fetch(callback.redirect.replace("/callback", "/other"), { headers: asks === undefined ? {} : { "Accept-Language": asks } })).text();
  } finally {
    callback.close(new Error("closed"));
  }
};

it("shows its page in the language of the app", async () => {
  const pages = await Promise.all(LANGUAGES.map((language) => pageFor(language, "ko")));
  expect(pages.map((page) => /lang="([^"]+)"/.exec(page)?.[1])).toEqual([...LANGUAGES]);
  expect(new Set(pages.map((page) => /<p>(.+)<\/p>/.exec(page)?.[1])).size).toBe(LANGUAGES.length);
});

it.each([
  ["de-AT,de;q=0.9,en;q=0.8", "de"], ["zh-TW,zh;q=0.9", "zh-Hant"], ["zh-CN", "zh-Hans"], ["pt-PT", "pt-BR"], ["ko", "ko"], ["sv-SE,sv", "sv"], ["it-IT,it", "en"], ["*", "en"], [undefined, "en"],
])("goes by the browser when the app follows the system: %s is %s", async (asks, language) => {
  expect(await pageFor("system", asks)).toContain(`lang="${language}"`);
});
