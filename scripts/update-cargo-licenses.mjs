#!/usr/bin/env node
// Refreshes docs/third-party/cargo-licenses.json from crates.io for the exact versions in the Cargo.lock files (#953).
// This is the one step of the notice list that needs a network connection, and it is run by a person when the
// locked crates change, never during a build. The build itself only reads the file and the lock files.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCargoLock, REPO } from './third-party-notices.mjs';

const LOCK_FILES = ['apps/desktop/src-tauri/Cargo.lock', 'native/managed-launch/Cargo.lock'];
const OUTPUT = 'docs/third-party/cargo-licenses.json';
const USER_AGENT = 'solum-licence-metadata/1.0 (https://github.com/hyungchulc/solum)';

async function licenceOf(name, version) {
  const url = `https://crates.io/api/v1/crates/${encodeURIComponent(name)}/${encodeURIComponent(version)}`;
  let lastError;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
      if (response.status === 404) throw new Error(`${name}@${version} is not on crates.io`);
      if (response.status === 429 || response.status >= 500) { await new Promise(r => setTimeout(r, 1500 * (attempt + 1))); continue; }
      if (!response.ok) throw new Error(`crates.io answered HTTP ${response.status}`);
      const data = await response.json();
      return typeof data.version?.license === 'string' && data.version.license.trim() ? data.version.license.trim() : null;
    } catch (error) {
      lastError = error;
      if (String(error.message).includes('not on crates.io')) break;
      await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
  throw lastError ?? new Error(`Could not read the licence of ${name}@${version}`);
}

export async function updateCargoLicences({ repoDir = REPO } = {}) {
  const packages = new Map();
  for (const path of LOCK_FILES) {
    for (const crate of parseCargoLock(readFileSync(join(repoDir, path), 'utf8'))) packages.set(`${crate.name}@${crate.version}`, crate);
  }
  const entries = [...packages.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const licenses = {};
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < entries.length) {
      const [key, crate] = entries[next++];
      const licence = await licenceOf(crate.name, crate.version);
      if (licence) licenses[key] = licence;
    }
  }));
  const output = { source: 'https://crates.io/api/v1/crates/{name}/{version} (license field of each locked version)', fetched: new Date().toISOString().slice(0, 10), licenses };
  writeFileSync(join(repoDir, OUTPUT), JSON.stringify(output, null, 2) + '\n');
  return { packages: entries.length, licensed: Object.keys(licenses).length };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  try { console.log(JSON.stringify(await updateCargoLicences(), null, 2)); }
  catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
}
