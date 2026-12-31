import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { importTexts, languagesOf, main, missingTexts, readCatalog } from "./translations.mjs";

const script = fileURLToPath(new URL("./translations.mjs", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** A small repository with four texts, and a folder of translations beside it. */
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "solum-translations-")), root = join(dir, "repo"), from = join(dir, "out");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const locales = join(root, "apps/desktop/src/i18n/locales"), write = (path, text) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, text); };
  write(join(root, "packages/core/src/languages.ts"), 'export const LANGUAGES = ["en", "ko", "ja", "pt-BR", "de"] as const;\n');
  write(join(locales, "en.ts"), 'export const en = {\n  "Save": "Save",\n  // a group\n  "Remove {item}": "Remove {item}",  "No view \\"{name}\\".": "No view \\"{name}\\".",\n  "Settings": "Settings",\n} as const\nexport type MessageKey = keyof typeof en\n');
  return { root, from, catalog: (language) => join(locales, `${language}.ts`), bring: (language, file, texts) => write(join(from, language, file), typeof texts === "string" ? texts : JSON.stringify(texts)) };
}

test("writes the texts of a folder in the order of English, without those that English does not have", (t) => {
  const { root, from, catalog, bring } = fixture(t);
  bring("pt-BR", "01.json", { Settings: "Ajustes", 'No view "{name}".': 'Nenhuma visualização "{name}".', "From another change": "De outra mudança" });
  bring("pt-BR", "00.json", { "Remove {item}": "Remover {item}", Save: "Salvar" });
  bring("pt-BR", "GLOSSARY.md", "not a catalog");
  assert.deepEqual(importTexts(from, root), [{ language: "pt-BR", texts: 4, of: 4, unknown: 1, refused: [] }]);
  assert.equal(readFileSync(catalog("pt-BR"), "utf8"), `// Machine translated. No native speaker has read these texts yet.
import type { LoadedTexts } from '../index'

export const ptBR: LoadedTexts = {
  "Save": "Salvar",
  "Remove {item}": "Remover {item}",
  "No view \\"{name}\\".": "Nenhuma visualização \\"{name}\\".",
  "Settings": "Ajustes",
}
`);
});

test("keeps what a catalog has when the folder has nothing for it, and takes no text that would not work", (t) => {
  const { root, from, catalog, bring } = fixture(t);
  bring("de", "00.json", { Save: "Speichern", "Remove {item}": "{item} entfernen" });
  importTexts(from, root);
  rmSync(from, { recursive: true });
  bring("de", "00.json", { Save: "Sichern", "Remove {item}": "{ding} entfernen", Settings: " " });
  assert.deepEqual(importTexts(from, root)[0].refused, ["Remove {item}", "Settings"]);
  assert.deepEqual([...readCatalog(catalog("de"))], [["Save", "Sichern"], ["Remove {item}", "{item} entfernen"]]);
  assert.equal(main(["--import", from], root), 1);
});

test("lists what is missing, and is content when nothing is", (t) => {
  const { root, from, bring } = fixture(t);
  assert.deepEqual(missingTexts(root).map(({ language, missing }) => [language, missing.length]), [["pt-BR", 4], ["de", 4]]);
  assert.equal(main(["--check"], root), 1);
  const all = { Save: "a", "Remove {item}": "b {item}", 'No view "{name}".': "c {name}", Settings: "d" };
  bring("de", "00.json", all);
  bring("pt-BR", "00.json", { ...all, Settings: undefined });
  assert.equal(main(["--import", from], root), 0);
  assert.deepEqual(missingTexts(root), [{ language: "pt-BR", of: 4, missing: ["Settings"] }, { language: "de", of: 4, missing: [] }]);
  bring("pt-BR", "01.json", { Settings: "d" });
  main(["--import", from], root);
  assert.equal(main(["--check"], root), 0);
});

test("stops at a catalog or a file that it cannot read, before it writes anything", (t) => {
  const { root, from, catalog, bring } = fixture(t);
  bring("de", "00.json", "{");
  assert.throws(() => importTexts(from, root), /00\.json/);
  assert.throws(() => readFileSync(catalog("de")), /ENOENT/);
  writeFileSync(catalog("en"), "export const en = {\n  'Save': 'Save',\n}\n");
  assert.throws(() => missingTexts(root), /en\.ts:2/);
  writeFileSync(catalog("en"), 'export const en = {\n  "Save": "Save",  "Settings":\n    "Settings",\n}\n');
  assert.throws(() => missingTexts(root), /en\.ts:2/);
  assert.throws(() => main(["--import", join(root, "nothing")], root));
});

test("reads the real catalogs, and says how it is used", () => {
  assert.deepEqual(languagesOf(), ["zh-Hans", "zh-Hant", "es", "pt-BR", "fr", "de", "sv"]);
  const english = readCatalog(join(ROOT, "apps/desktop/src/i18n/locales/en.ts"));
  // Every key of Korean, which the type checker holds to be all of them, is found in English.
  assert.deepEqual([...readCatalog(join(ROOT, "apps/desktop/src/i18n/locales/ko.ts")).keys()].sort(), [...english.keys()].sort());
  const missing = missingTexts().some((one) => one.missing.length);
  assert.equal(spawnSync(process.execPath, [script, "--check"], { stdio: "ignore" }).status, missing ? 1 : 0);
  assert.equal(spawnSync(process.execPath, [script], { stdio: "ignore" }).status, 2);
});
