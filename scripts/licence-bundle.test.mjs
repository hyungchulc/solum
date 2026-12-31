import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { stageLicences } from './stage-licenses.mjs';
import { checkLicenceFiles, nodeProgram, partsManifest } from './package-parts.mjs';
import { REPO } from './third-party-notices.mjs';

const put = (path, content, mode = 0o644) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); chmodSync(path, mode); };
const sourceText = file => readFileSync(join(REPO, 'apps/desktop/src/assets/fonts', file), 'utf8');

/** A finished package of each system, with the folders that every system shares (runtime, daemon, licenses). */
function packageOf(target) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'solum-licence-package-')));
  const folders = {
    'darwin-arm64': join(root, 'Solum.app/Contents/Resources'),
    'win-x64': join(root, 'Solum/resources'),
    'linux-x64': join(root, 'usr/lib/Solum'),
  };
  const resources = folders[target];
  put(join(resources, nodeProgram(target)), 'node program', 0o755);
  put(join(resources, 'runtime/LICENSE'), 'Node license');
  put(join(resources, 'runtime/runtime.json'), '{}');
  put(join(resources, 'daemon/daemon/dist/server.js'), 'solumd');
  return { root, resources };
}

test('a finished package on Mac, Windows and Linux holds both original font licence texts and the notice list', async t => {
  for (const target of ['darwin-arm64', 'win-x64', 'linux-x64']) {
    await t.test(target, async t => {
      const { root, resources } = packageOf(target);
      t.after(() => rmSync(root, { recursive: true, force: true }));
      await stageLicences(join(resources, 'licenses'));
      await checkLicenceFiles(resources);
      if (process.platform !== 'win32') {
        const entries = await partsManifest(resources, target);
        for (const name of ['licenses/OFL-Inter.txt', 'licenses/OFL-Pretendard.txt', 'licenses/third-party-notices.json']) {
          assert.ok(entries.get(name)?.size > 0, `${target} package lacks ${name}`);
        }
      }
      assert.equal(readFileSync(join(resources, 'licenses/OFL-Inter.txt'), 'utf8'), sourceText('OFL-Inter.txt'));
      assert.equal(readFileSync(join(resources, 'licenses/OFL-Pretendard.txt'), 'utf8'), sourceText('OFL-Pretendard.txt'));
      assert.match(readFileSync(join(resources, 'licenses/OFL-Inter.txt'), 'utf8'), /The Inter Project Authors/);
      assert.match(readFileSync(join(resources, 'licenses/OFL-Pretendard.txt'), 'utf8'), /Kil Hyung-jin/);
      const notices = JSON.parse(readFileSync(join(resources, 'licenses/third-party-notices.json'), 'utf8'));
      const fonts = notices.groups.find(group => group.id === 'fonts').components;
      for (const [name, file] of [['Inter', 'OFL-Inter.txt'], ['Pretendard', 'OFL-Pretendard.txt']]) {
        assert.equal(notices.texts[fonts.find(font => font.name === name).text], sourceText(file));
      }
    });
  }
});

test('a package whose font licence text is missing or changed is refused', async t => {
  const { root, resources } = packageOf('linux-x64');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  await stageLicences(join(resources, 'licenses'));
  writeFileSync(join(resources, 'licenses/OFL-Inter.txt'), 'not the licence');
  await assert.rejects(() => checkLicenceFiles(resources), /not the original text|missing/);
  rmSync(join(resources, 'licenses/OFL-Inter.txt'));
  await assert.rejects(() => checkLicenceFiles(resources), /Required licence file is missing|licenses\/OFL-Inter\.txt/);
});

test('staging licence notices writes a new folder only, with the texts taken from the source', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'solum-stage-licences-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const output = join(root, 'licenses');
  await stageLicences(output);
  assert.equal(readFileSync(join(output, 'OFL-Inter.txt'), 'utf8'), sourceText('OFL-Inter.txt'));
  assert.equal(readFileSync(join(output, 'OFL-Pretendard.txt'), 'utf8'), sourceText('OFL-Pretendard.txt'));
  assert.ok(existsSync(join(output, 'third-party-notices.json')));
  await assert.rejects(() => stageLicences(output), /already exists/);
});
