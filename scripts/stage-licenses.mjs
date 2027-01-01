#!/usr/bin/env node
// Stages the licence notices that go beside the installed app on every system (#953):
// the two original font licence texts, whole, and the third-party list made from the lock files.
// Creates a new folder only and never writes over one that exists.
import { realpathSync } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FONTS, generateNotices, renderNotices } from './third-party-notices.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const LICENCE_FILES = ['OFL-Inter.txt', 'OFL-Pretendard.txt'];

export async function stageLicences(output, { repoDir = repo } = {}) {
  const notices = renderNotices(generateNotices({ repoDir }));
  try { await mkdir(output, { mode: 0o700 }); }
  catch (error) { if (error.code === 'EEXIST') throw Error('Output already exists: ' + output); throw error; }
  try {
    for (const font of FONTS) {
      const source = join(repoDir, 'apps/desktop/src/assets/fonts', font.licenceFile);
      const text = await readFile(source, 'utf8');
      if (!/SIL OPEN FONT LICENSE Version 1\.1/.test(text)) throw Error(`The licence text of ${font.name} is not the SIL Open Font License 1.1.`);
      await copyFile(source, join(output, font.licenceFile));
    }
    await writeFile(join(output, 'third-party-notices.json'), notices);
    for (const name of [...LICENCE_FILES, 'third-party-notices.json']) {
      if (!(await lstat(join(output, name))).isFile()) throw Error('Missing staged licence file: ' + name);
    }
  } catch (error) {
    await rm(output, { recursive: true, force: true });
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  try {
    if (process.argv.length !== 3) throw Error('Usage: node scripts/stage-licenses.mjs <new-output-directory>');
    const output = resolve(process.argv[2]);
    await stageLicences(output);
    console.log('Staged licence notices at ' + output);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
