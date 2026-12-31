// What only the packaged app can get wrong, and no test of the window or of Rust sees: a command that is called by another name than it has, a
// window that may not do what its page does, a permission that the signature does not have. Read from the sources, so it runs on every system.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url)), tauri = join(repo, 'apps/desktop/src-tauri'), web = join(repo, 'apps/desktop/src');
const read = path => readFileSync(join(repo, path), 'utf8');
const files = (folder, want) => readdirSync(folder, { recursive: true }).filter(name => want.test(name) && !/\.test\.tsx?$/.test(name)).sort().map(name => ({ name, text: readFileSync(join(folder, name), 'utf8') }));
const native = files(join(tauri, 'src'), /\.(rs|m)$/), pages = files(web, /\.tsx?$/);
const plain = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
/** The part between a bracket and the one that closes it. */
function inside(text, at) {
  const pairs = { '(': ')', '{': '}', '[': ']' }, open = [];
  for (let i = at; i < text.length; i++) {
    if (pairs[text[i]]) open.push(pairs[text[i]]);
    else if (text[i] === open.at(-1)) { open.pop(); if (!open.length) return text.slice(at + 1, i); }
  }
  throw Error('No end: ' + text.slice(at, at + 80));
}
function parts(text) {
  const found = []; let depth = 0, from = 0;
  for (let i = 0; i <= text.length; i++) {
    if (i === text.length || text[i] === ',' && !depth) { const part = text.slice(from, i).trim(); if (part) found.push(part); from = i + 1; }
    else if ('({[<'.includes(text[i])) depth++;
    else if (')}]'.includes(text[i]) || text[i] === '>' && !'=-'.includes(text[i - 1])) depth--;
  }
  return found;
}

const rust = native.filter(({ name }) => name.endsWith('.rs')).map(({ text }) => plain(text)).join('\n');
/** What a page has to give to each command, by the name that Tauri gives it there. */
const commands = new Map([...rust.matchAll(/#\[tauri::command\]\s*(?:#\[[^\]]*\]\s*)*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+(\w+)\s*\(/g)].map(match => [match[1],
  new Map(parts(inside(rust, match.index + match[0].length - 1)).flatMap(part => {
    const [, name, type] = /^(\w+)\s*:\s*([\s\S]+)$/.exec(part);
    return /AppHandle|WebviewWindow|tauri::State/.test(type) ? [] : [[name.replace(/_(\w)/g, (_, letter) => letter.toUpperCase()), /^Option\b/.test(type)]];
  }))]));
const registered = new Set(inside(rust, rust.indexOf('generate_handler![') + 'generate_handler!'.length).replace(/#\[[^\]]*\]/g, '').split(',').map(path => path.trim().split('::').at(-1)).filter(Boolean));

test('every command of the pages is there, is registered, and gets what it takes', () => {
  assert.deepEqual([...registered].sort(), [...commands.keys()].sort());
  const used = new Set(), wrong = [];
  for (const { name: file, text: whole } of pages) {
    const text = plain(whole);
    // `invoke` and the small functions around it, with the name of the command first. A name in another place is only looked up.
    for (const match of text.matchAll(/(\w+)(?:<[^()]*>)?\(\s*'([a-z]+(?:_[a-z]+)+)'/g)) {
      const [, by, name] = match, takes = commands.get(name);
      if (!/^(invoke|call|native|nativeCall|desktopAction|startAgain|run|ask)$/i.test(by) || !takes && !/^(invoke|call)$/.test(by)) continue;
      if (!takes) { wrong.push(`${file}: ${name} is no command`); continue; }
      used.add(name);
      const given = parts(inside(text, text.indexOf('(', match.index)))[1];
      if (by !== 'invoke' && by !== 'call' || given && !given.startsWith('{')) continue;
      const keys = given ? parts(inside(given, 0)).map(part => /^(\w+|\.\.\.)/.exec(part)?.[1]) : [];
      if (keys.includes('...')) continue;
      for (const key of keys) if (!takes.has(key)) wrong.push(`${file}: ${name} takes no ${key}`);
      for (const [key, optional] of takes) if (!optional && !keys.includes(key)) wrong.push(`${file}: ${name} gets no ${key}`);
    }
    for (const [, name] of text.matchAll(/'([a-z]+(?:_[a-z]+)+)'/g)) if (commands.has(name)) used.add(name);
  }
  assert.deepEqual(wrong, []);
  // Nearly all of them. Few would mean that this no longer sees how a page calls one.
  assert.ok(used.size > commands.size - 5, String([...commands.keys()].filter(name => !used.has(name))));
});

test('files can be dropped into the main window', () => {
  const main = JSON.parse(read('apps/desktop/src-tauri/tauri.conf.json')).app.windows.find(({ label }) => label === 'main');
  // Otherwise Tauri takes every drop for itself, and the page never hears of it.
  assert.equal(main.dragDropEnabled, false);
});

test('a page that has to go on while its window is hidden is not put to sleep', () => {
  // macOS stops the timers of a hidden page after some minutes. The main window, closed to the menu bar, looks for notices, tells the system of
  // what is due, and hears the shortcuts of Quick Ask and of the captions. The others listen before they are shown.
  const main = JSON.parse(read('apps/desktop/src-tauri/tauri.conf.json')).app.windows.find(({ label }) => label === 'main');
  assert.equal(main.backgroundThrottling, 'disabled');
  const asleep = native.flatMap(({ name, text }) => [...text.matchAll(/WebviewWindowBuilder::new\([\s\S]*?\.build\(\)/g)]
    .filter(([made]) => /\.visible\(false\)/.test(made) && !/\.background_throttling\(/.test(made)).map(() => name));
  // Made new each time, and shown at once.
  assert.deepEqual(asleep, ['native_timeline.rs']);
});

test('the main window leaves full screen before it is hidden', () => {
  // Hidden in full screen, it would leave its screen behind, black and empty.
  assert.match(rust, /put_away\(window\)/);
  assert.match(native.find(({ name }) => name === 'desktop_actions.m').text, /solum_hide_window[\s\S]*NSWindowStyleMaskFullScreen[\s\S]*NSWindowDidExitFullScreenNotification[\s\S]*toggleFullScreen/);
});

const keys = plist => [...plist.matchAll(/<key>([^<]+)<\/key>/g)].map(([, key]) => key);
/** What macOS asks for each kind of data: a text for its question, and with the hardened runtime of a signed app an entitlement. Without either it says no and asks nobody. */
const NEEDS = [
  { api: /\bgetUserMedia\b/, in: pages, texts: ['NSMicrophoneUsageDescription'], entitlement: 'com.apple.security.device.audio-input' },
  { api: /\bSFSpeechRecognizer\b/, in: native, texts: ['NSSpeechRecognitionUsageDescription'] },
  { api: /\bCNContactStore\b/, in: native, texts: ['NSContactsUsageDescription'], entitlement: 'com.apple.security.personal-information.addressbook' },
  { api: /\bEKEventStore\b/, in: native, texts: ['NSCalendarsUsageDescription', 'NSCalendarsFullAccessUsageDescription', 'NSRemindersUsageDescription', 'NSRemindersFullAccessUsageDescription'], entitlement: 'com.apple.security.personal-information.calendars' },
  { api: /\bCLLocationManager\b/, in: native, texts: ['NSLocationUsageDescription', 'NSLocationWhenInUseUsageDescription'], entitlement: 'com.apple.security.personal-information.location' },
  { api: /\bPHPhotoLibrary\b/, in: native, texts: ['NSPhotoLibraryUsageDescription'], entitlement: 'com.apple.security.personal-information.photos-library' },
  // solumd starts osascript, and macOS holds the app to it.
  { api: /"\/usr\/bin\/osascript"/, in: files(join(repo, 'packages/core/src'), /\.ts$/), texts: ['NSAppleEventsUsageDescription'], entitlement: 'com.apple.security.automation.apple-events' },
];
test('macOS asks for everything that the app uses, also when the app is signed', () => {
  const texts = keys(read('apps/desktop/src-tauri/Info.plist')), plist = read('apps/desktop/src-tauri/Entitlements.plist');
  for (const { api, in: sources, texts: needed } of NEEDS) {
    assert.ok(sources.some(({ text }) => api.test(plain(text))), api + ' is not used any more');
    for (const text of needed) assert.ok(texts.includes(text), text);
  }
  const needed = NEEDS.flatMap(({ entitlement = [] }) => entitlement).sort();
  // Not one more: such as the one for a debugger would open the app to every program.
  assert.deepEqual(keys(plist).sort(), needed);
  assert.equal(plist.match(/<true\/>/g).length, needed.length);
  // The builder that signs refuses an app with any others, and so does the app before it captures.
  const policy = read('native/macos-capture-attestation/code-profile-policy.h');
  assert.deepEqual([...inside(policy, policy.indexOf('{', policy.indexOf('solum_app_entitlements[]'))).matchAll(/"([^"]+)"/g)].map(([, key]) => key).sort(), needed);
});
test('the rules for a signature hold for the app, its Node and its small programs', { skip: process.platform === 'win32' }, t => {
  const folder = mkdtempSync(join(tmpdir(), 'solum-signature-rules-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  execFileSync('cc', ['-std=c11', '-Wall', '-Wextra', '-Werror', '-o', join(folder, 'rules'), join(repo, 'native/macos-capture-attestation/code-profile-policy-test.c')]);
  assert.match(execFileSync(join(folder, 'rules'), { encoding: 'utf8' }), /checks passed/);
});
