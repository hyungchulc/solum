import { expect, it } from "vitest";
import { LANGUAGES } from "../languages.js";
import { EXPORT_WORDS } from "./exportTexts.js";

const names = (text: string) => [...text.matchAll(/`([^`]+)`/g)].map(([, name]) => name);

it.each(LANGUAGES)("names every folder and file of an export in the README in %s", (language) => {
  const { readme } = EXPORT_WORDS[language], facts = { date: "2026-12-30", elsewhere: ["/fixture/memory"] };
  expect(names(readme(facts)).sort()).toEqual(names(EXPORT_WORDS.en.readme(facts)).sort());
  expect(readme(facts)).toContain("2026-12-30");
  expect(readme(facts)).toContain("/fixture/memory");
  expect(readme({ ...facts, elsewhere: [] })).not.toContain("/fixture/memory");
});
