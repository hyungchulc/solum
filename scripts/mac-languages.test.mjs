import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const tauri = join(root, 'apps/desktop/src-tauri');
const read = path => readFileSync(path, 'utf8');

const languages = JSON.parse(/LANGUAGES = (\[[^\]]+\])/.exec(read(join(root, 'packages/core/src/languages.ts')))[1]);
const unescaped = text => text.replace(/&(amp|lt|gt|quot|apos);/g, (_, name) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[name]);
const reasons = new Map([...read(join(tauri, 'Info.plist')).matchAll(/<key>(\w+UsageDescription)<\/key>\s*<string>([^<]*)<\/string>/g)].map(([, key, text]) => [key, unescaped(text)]));

/** Every line is a comment or `"key" = "text";`, so a missing quote or semicolon fails here and not on a Mac, which then shows English. */
function strings(language) {
  const found = new Map();
  for (const line of read(join(tauri, 'languages', `${language}.lproj`, 'InfoPlist.strings')).split('\n')) {
    if (!line || /^\/\*[^*]*\*\/$/.test(line)) continue;
    const row = /^"(\w+)" = "([^"\\]+)";$/.exec(line);
    assert.ok(row, `${language}: ${line}`);
    assert.ok(!found.has(row[1]), `${language}: ${row[1]} twice`);
    found.set(row[1], row[2]);
  }
  return found;
}

test('a Mac is told why Solum asks for a permission in every language of Solum', () => {
  assert.ok(reasons.size >= 11);
  assert.deepEqual(readdirSync(join(tauri, 'languages')).sort(), languages.map(language => `${language}.lproj`).sort());
  for (const language of languages) {
    const texts = strings(language);
    assert.deepEqual([...texts.keys()].sort(), [...reasons.keys()].sort(), language);
    for (const [key, text] of texts) {
      assert.equal(text, text.trim(), `${language}: ${key}`);
      if (language !== 'en') assert.notEqual(text, reasons.get(key), `${language}: ${key} is in English`);
    }
  }
  // English is there too: without it macOS would give somebody with English and French the French one.
  assert.deepEqual(strings('en'), reasons);
});

test('the package of a Mac has these files where macOS looks for them, and no other package has them', () => {
  const { bundle } = JSON.parse(read(join(tauri, 'tauri.conf.json')));
  assert.deepEqual(bundle.macOS.files, Object.fromEntries(languages.map(language => [`Resources/${language}.lproj/InfoPlist.strings`, `./languages/${language}.lproj/InfoPlist.strings`])));
  assert.equal(bundle.resources, undefined);
});
