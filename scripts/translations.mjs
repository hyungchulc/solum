#!/usr/bin/env node
// The catalogs of the languages that are loaded when they are chosen (#477): all but English, Korean and Japanese.
//
//   node scripts/translations.mjs --import <folder>   writes them from <folder>/<language>/00.json, 01.json, …
//   node scripts/translations.mjs --check             lists the texts that are missing, before a release
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BUNDLED = ["en", "ko", "ja"];
const FIRST_LINE = "// Machine translated. No native speaker has read these texts yet.";
const TEXT = /\s*("(?:[^"\\]|\\.)*"): ("(?:[^"\\]|\\.)*"),/y;

const catalogPath = (root, language) => join(root, "apps/desktop/src/i18n/locales", `${language}.ts`);
/** `pt-BR` is exported as `ptBR`. */
const nameOf = (language) => language.replace(/-(\w)/g, (_, letter) => letter.toUpperCase());

/** The languages of the app that are not a part of the bundle. */
export function languagesOf(root = ROOT) {
  const list = /LANGUAGES = (\[[^\]]*\])/.exec(readFileSync(join(root, "packages/core/src/languages.ts"), "utf8"));
  if (!list) throw new Error("languages.ts has no list of LANGUAGES.");
  return JSON.parse(list[1]).filter((language) => !BUNDLED.includes(language));
}

/** The texts of a catalog by their key. A line that begins like a text and is not a whole one stops this, so that none gets lost. */
export function readCatalog(path) {
  const texts = new Map();
  for (const [at, line] of readFileSync(path, "utf8").split("\n").entries()) {
    let end = 0;
    TEXT.lastIndex = 0;
    for (let text; (text = TEXT.exec(line)); end = TEXT.lastIndex) texts.set(JSON.parse(text[1]), JSON.parse(text[2]));
    if (end ? !/^\s*(\/\/.*)?$/.test(line.slice(end)) : /^\s*["'`]/.test(line)) throw new Error(`${path}:${at + 1} has a text that is not in one line and in double quotes.`);
  }
  return texts;
}

const written = (language, texts) => `${FIRST_LINE}
import type { LoadedTexts } from '../index'

export const ${nameOf(language)}: LoadedTexts = {
${[...texts].map(([key, text]) => `  ${JSON.stringify(key)}: ${JSON.stringify(text)},\n`).join("")}}
`;

const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name).sort().join();
const usable = (text, english) => typeof text === "string" && text.trim() !== "" && placeholders(text) === placeholders(english);

/**
 * Writes the catalogs from a folder with one folder for each language. A text that English does not have (yet) is left out, and one
 * that a catalog has already stays when the folder has no other one for it.
 */
export function importTexts(folder, root = ROOT) {
  const english = readCatalog(catalogPath(root, "en"));
  return languagesOf(root).flatMap((language) => {
    const from = join(folder, language);
    if (!existsSync(from)) return [];
    const path = catalogPath(root, language), brought = new Map();
    for (const file of readdirSync(from).filter((name) => /^\d+\.json$/.test(name)).sort()) {
      let texts;
      try {
        texts = JSON.parse(readFileSync(join(from, file), "utf8"));
      } catch (error) {
        throw new Error(`${join(from, file)}: ${error.message}`);
      }
      for (const [key, text] of Object.entries(texts)) brought.set(key, text);
    }
    const before = existsSync(path) ? readCatalog(path) : new Map(), texts = new Map(), refused = [];
    for (const [key, original] of english) {
      if (brought.has(key) && !usable(brought.get(key), original)) refused.push(key);
      const text = [brought.get(key), before.get(key)].find((one) => usable(one, original));
      if (text !== undefined) texts.set(key, text);
    }
    writeFileSync(path, written(language, texts));
    return [{ language, texts: texts.size, of: english.size, unknown: [...brought.keys()].filter((key) => !english.has(key)).length, refused }];
  });
}

/** What each language does not have. The app shows it in English. */
export function missingTexts(root = ROOT) {
  const keys = [...readCatalog(catalogPath(root, "en")).keys()];
  return languagesOf(root).map((language) => {
    const path = catalogPath(root, language), texts = existsSync(path) ? readCatalog(path) : new Map();
    return { language, of: keys.length, missing: keys.filter((key) => !texts.has(key)) };
  });
}

export function main(args, root = ROOT) {
  if (args[0] === "--import" && args.length === 2) {
    const done = importTexts(args[1], root);
    if (!done.length) throw new Error(`${args[1]} has no folder for any of: ${languagesOf(root).join(", ")}.`);
    for (const { language, texts, of, unknown, refused } of done) {
      console.log(`${language}: ${texts} of ${of} texts written, ${unknown} left out because English does not have them.`);
      for (const key of refused) console.log(`  not taken, it is empty or has other placeholders: ${JSON.stringify(key)}`);
    }
    return done.some(({ refused }) => refused.length) ? 1 : 0;
  }
  if (args[0] === "--check" && args.length === 1) {
    const all = missingTexts(root);
    for (const { language, of, missing } of all) {
      for (const key of missing) console.log(`${language}: ${JSON.stringify(key)}`);
      console.log(`${language}: ${missing.length} of ${of} texts are missing.`);
    }
    return all.some(({ missing }) => missing.length) ? 1 : 0;
  }
  console.error("Usage: node scripts/translations.mjs --import <folder> | --check");
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
