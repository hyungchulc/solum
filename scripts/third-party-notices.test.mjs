import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { NODE_RELEASE } from './stage-node.mjs';
import {
  chooseLicence, generateNotices, OUTPUT, parseCargoLock, parsePnpmLock, productionPackages, renderNotices, REPO, splitPackage,
} from './third-party-notices.mjs';

const read = path => readFileSync(join(REPO, path), 'utf8');
const cleanVersion = version => version.split('(')[0];
const pair = component => `${component.name}@${component.version}`;

test('the notice list is made from the lock files and lists every bundled part', () => {
  const notices = generateNotices();
  assert.equal(notices.schema, 1);
  assert.deepEqual(notices.groups.map(group => group.id), ['fonts', 'node', 'web', 'rust', 'daemon']);

  // Every component has a name, a version, a licence, and a text that is kept whole.
  for (const group of notices.groups) {
    assert.ok(group.components.length > 0, `${group.id} is empty`);
    for (const component of group.components) {
      assert.ok(component.name && component.version && component.licence, JSON.stringify(component));
      assert.equal(typeof notices.texts[component.text], 'string', `${pair(component)} has no text`);
      assert.ok(notices.texts[component.text].trim().length > 0, `${pair(component)} has an empty text`);
      chooseLicence(component.licence, pair(component));
    }
  }

  // Both bundled fonts, every font file, with the original OFL texts byte for byte.
  const fontsDir = join(REPO, 'apps/desktop/src/assets/fonts');
  const fontFiles = readdirSync(fontsDir).filter(file => file.endsWith('.woff2')).sort();
  const fonts = notices.groups.find(group => group.id === 'fonts').components;
  assert.deepEqual(fonts.map(font => font.file).sort(), fontFiles);
  assert.deepEqual(fonts.map(font => font.name), ['Inter', 'Pretendard']);
  for (const [font, file] of [['Inter', 'OFL-Inter.txt'], ['Pretendard', 'OFL-Pretendard.txt']]) {
    const component = fonts.find(item => item.name === font);
    assert.equal(notices.texts[component.text], readFileSync(join(fontsDir, file), 'utf8'));
    assert.match(notices.texts[component.text], /SIL OPEN FONT LICENSE Version 1\.1/);
  }
  assert.match(notices.texts[fonts.find(font => font.name === 'Inter').text], /The Inter Project Authors/);
  assert.match(notices.texts[fonts.find(font => font.name === 'Pretendard').text], /Kil Hyung-jin/);

  // The pinned Node.js release, with the LICENSE of exactly that version.
  const node = notices.groups.find(group => group.id === 'node').components;
  assert.deepEqual(node.map(item => [item.name, item.version]), [['Node.js', NODE_RELEASE.version]]);
  assert.equal(notices.texts[node[0].text], read(`docs/third-party/node-${NODE_RELEASE.version}-LICENSE.txt`));
  assert.match(notices.texts[node[0].text], /^Node\.js is licensed for use as follows:/);

  // Every production npm library of the web part, and of the service, is in the list.
  const lock = parsePnpmLock(read('pnpm-lock.yaml'));
  const web = new Set(notices.groups.find(group => group.id === 'web').components.map(pair));
  for (const item of productionPackages(lock, ['apps/desktop'])) assert.ok(web.has(`${item.name}@${cleanVersion(item.version)}`), `${item.name}@${item.version} is missing from the web list`);
  assert.ok(web.has('EvilCharts (adapted)@unversioned'));
  const service = new Set(notices.groups.find(group => group.id === 'daemon').components.map(pair));
  for (const item of productionPackages(lock, ['packages/daemon', 'packages/core'])) assert.ok(service.has(`${item.name}@${cleanVersion(item.version)}`), `${item.name}@${item.version} is missing from the service list`);
  assert.ok(service.has('Unicode CLDR time zone names@CLDR 48.1'));

  // Every registry crate of the Rust code is in the list, with a licence the crate declares.
  const rust = new Set(notices.groups.find(group => group.id === 'rust').components.map(pair));
  for (const path of ['apps/desktop/src-tauri/Cargo.lock', 'native/managed-launch/Cargo.lock']) {
    const crates = parseCargoLock(read(path));
    assert.ok(crates.length > 0);
    for (const crate of crates) assert.ok(rust.has(`${crate.name}@${crate.version}`), `${crate.name}@${crate.version} is missing from the Rust list`);
  }
  assert.ok(rust.has('Reprise (adapted)@ac7fc332b4d5'));

  // The file in the app is this list, from the lock files of today, not edited by hand.
  assert.equal(readFileSync(join(REPO, OUTPUT), 'utf8'), renderNotices(notices));
});

test('a made-up library without a licence stops the build, and one under GPL stops it too', t => {
  const root = mkdtempSync(join(tmpdir(), 'solum-notices-fixture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, content) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); };
  cpSync(join(REPO, 'apps/desktop/src/assets/fonts'), join(root, 'apps/desktop/src/assets/fonts'), { recursive: true });
  cpSync(join(REPO, 'docs/third-party'), join(root, 'docs/third-party'), { recursive: true });
  cpSync(join(REPO, 'apps/desktop/public/licenses'), join(root, 'apps/desktop/public/licenses'), { recursive: true });
  put(join(root, 'apps/desktop/src-tauri/Cargo.lock'), 'version = 4\n');
  put(join(root, 'native/managed-launch/Cargo.lock'), 'version = 4\n');
  put(join(root, 'pnpm-lock.yaml'), [
    "lockfileVersion: '9.0'", '', 'importers:', '', '  apps/desktop:', '    dependencies:', '      made-up-lib:', '        specifier: 1.0.0', '        version: 1.0.0',
    '', '  packages/core:', '    dependencies: {}', '', '  packages/daemon:', '    dependencies: {}', '', 'packages:', '', 'snapshots:', '', "  'made-up-lib@1.0.0': {}", '',
  ].join('\n'));
  const packageDir = join(root, 'node_modules/.pnpm/made-up-lib@1.0.0/node_modules/made-up-lib/package.json');
  const licence = license => put(packageDir, JSON.stringify({ name: 'made-up-lib', version: '1.0.0', ...(license && { license }) }));

  licence(undefined);
  assert.throws(() => generateNotices({ repoDir: root }), /made-up-lib@1\.0\.0 has no known licence/);

  licence('GPL-3.0-only');
  assert.throws(() => generateNotices({ repoDir: root }), /made-up-lib@1\.0\.0: licence GPL-3\.0-only does not go together with Solum's own licence/);

  licence('MIT');
  const notices = generateNotices({ repoDir: root });
  assert.deepEqual(notices.groups.find(group => group.id === 'web').components.map(item => item.name), ['EvilCharts (adapted)', 'made-up-lib']);
});

test('picks a licence that can ship with Solum, and refuses one that cannot', () => {
  assert.deepEqual(chooseLicence('MIT OR Apache-2.0'), ['MIT']);
  assert.deepEqual(chooseLicence('Apache-2.0 OR MIT'), ['MIT']);
  assert.deepEqual(chooseLicence('MIT/Apache-2.0'), ['MIT']);
  assert.deepEqual(chooseLicence('MIT OR Apache-2.0 OR LGPL-2.1-or-later'), ['MIT']);
  assert.deepEqual(chooseLicence('(MIT OR Apache-2.0) AND Unicode-3.0'), ['MIT', 'Unicode-3.0']);
  assert.deepEqual(chooseLicence('MIT AND ISC AND BSD-3-Clause'), ['MIT', 'ISC', 'BSD-3-Clause']);
  assert.deepEqual(chooseLicence('Apache-2.0 WITH LLVM-exception'), ['Apache-2.0 WITH LLVM-exception']);
  assert.deepEqual(chooseLicence('MPL-2.0'), ['MPL-2.0']);
  for (const refused of ['GPL-3.0-only', 'LGPL-2.1-only', 'AGPL-3.0-only', 'SSPL-1.0']) {
    assert.throws(() => chooseLicence(refused), /does not go together with Solum's own licence/, refused);
  }
  assert.throws(() => chooseLicence(''), /has no known licence/);
  assert.throws(() => chooseLicence('not a licence!'), /is not a known licence/);
});

test('reads pnpm snapshots for scoped names and peer suffixes', () => {
  assert.deepEqual(splitPackage('@tauri-apps/api@2.13.0'), { name: '@tauri-apps/api', version: '2.13.0' });
  assert.deepEqual(splitPackage('recharts@3.11.3(react@19.3.1)'), { name: 'recharts', version: '3.11.3(react@19.3.1)' });
  const lock = parsePnpmLock(read('pnpm-lock.yaml'));
  assert.ok(productionPackages(lock, ['apps/desktop']).some(item => item.name === 'react' && cleanVersion(item.version) === '19.3.1'));
});
