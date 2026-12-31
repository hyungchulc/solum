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

// In each language: that it reads what the user chooses, that it changes something only where the user switches that on, and the "one permission for both" of full access.
const SAID = {
  en: [/reads the (calendars|lists) that you choose/, /changes an? \w+ only where you switch that on/, /one permission for both/], ko: [/선택한 (캘린더|목록)의 .*읽어/, /켜 둔 (캘린더|목록)에서만 바꿉니다/, /권한 하나만/],
  ja: [/選択した(カレンダー|リスト)の.*読み取り/, /変更するのは、変更をオンにした(カレンダー|リスト)だけ/, /両方をまとめて許可/], 'zh-Hans': [/读取你选择的(日历|列表)/, /只有在你开启更改的(日历|列表)中/, /只有一个权限/], 'zh-Hant': [/讀取你選擇的(行事曆|列表)/, /只有在你開啟更改的(行事曆|列表)中/, /只有一個權限/],
  es: [/lee (los calendarios|las listas) que elijas/, /Solo cambia un \w+ donde tú lo actives/, /único permiso/], 'pt-BR': [/lê (os calendários|as listas) que você escolher/, /só altera um \w+ onde você ativar/, /única permissão/], fr: [/lit les (calendriers|listes) que vous choisissez/, /ne modifie un [\wé]+ que là où vous l’activez/, /une seule autorisation/],
  de: [/liest die (Kalender|Listen), die du auswählst/, /ändert eine? \w+ nur dort, wo du das einschaltest/, /nur eine Berechtigung/], sv: [/läser de (kalendrar|listor) du väljer/, /ändrar en \S+ bara där du slår på det/, /enda behörighet/],
};

test('every language says that Solum reads the chosen calendars and lists, and changes something only where that is switched on', () => {
  assert.deepEqual(Object.keys(SAID).sort(), [...languages].sort());
  for (const language of languages) {
    const texts = strings(language), [reads, changes, both] = SAID[language];
    for (const about of ['Calendars', 'Reminders']) for (const full of ['', 'FullAccess']) {
      const text = texts.get(`NS${about}${full}UsageDescription`);
      assert.match(text, reads, language);
      assert.match(text, changes, language);
      if (full) assert.match(text, both, language); else assert.doesNotMatch(text, both, language);
    }
    // Two different things, so no text of the one is about the other.
    assert.notEqual(texts.get('NSCalendarsUsageDescription'), texts.get('NSRemindersUsageDescription'), language);
  }
});

test('the package of a Mac has these files where macOS looks for them, and no other package has them', () => {
  const { bundle } = JSON.parse(read(join(tauri, 'tauri.conf.json')));
  assert.deepEqual(bundle.macOS.files, Object.fromEntries(languages.map(language => [`Resources/${language}.lproj/InfoPlist.strings`, `./languages/${language}.lproj/InfoPlist.strings`])));
  assert.equal(bundle.resources, undefined);
});
