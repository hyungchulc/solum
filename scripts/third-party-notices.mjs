#!/usr/bin/env node
// What Solum is made of, and the licence of every part (#953).
//
// The list is made during the build from the lock files, not kept by hand:
//   - fonts: the woff2 files in apps/desktop/src/assets/fonts, each with its OFL text
//   - Node.js: the pinned release in stage-node.mjs, with the LICENSE of that release
//   - web: the production dependencies of apps/desktop from pnpm-lock.yaml
//   - Rust: every registry crate in the two Cargo.lock files, with its licence from crates.io
//   - the local service (the daemon): its production dependencies from pnpm-lock.yaml
//   - the notices of code adapted into Solum (EvilCharts, Reprise, Unicode time zone names)
//
// A part with no known licence, or with a licence that does not go together with Solum's own
// (copyleft that would reach Solum's code), stops the build.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NODE_RELEASE } from './stage-node.mjs';

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const OUTPUT = 'apps/desktop/src/generated/third-party-notices.json';

/**
 * Licences that can ship inside Solum's proprietary app with their notice kept.
 * MPL-2.0 is file-level copyleft: it asks for the text of the files it covers, not for Solum's own code.
 * GPL, LGPL, AGPL and an unknown licence are refused.
 */
export const ALLOWED = Object.freeze(new Set([
  'MIT', 'MIT-0', 'ISC', '0BSD', 'Zlib', 'BSD-2-Clause', 'BSD-3-Clause',
  'Apache-2.0', 'Apache-2.0 WITH LLVM-exception',
  'Unlicense', 'CC0-1.0', 'Unicode-3.0', 'MPL-2.0', 'OFL-1.1',
]));

/** Which allowed licence to pick when a crate offers a choice with OR. */
const PREFERRED = ['MIT', 'MIT-0', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'Zlib', 'Unlicense', 'CC0-1.0', 'Apache-2.0', 'Apache-2.0 WITH LLVM-exception', 'Unicode-3.0', 'MPL-2.0', 'OFL-1.1'];

/** The bundled fonts. Every woff2 file in the font folder has to be one of these. */
export const FONTS = Object.freeze([
  { file: 'InterVariable.woff2', name: 'Inter', version: '4.0', licence: 'OFL-1.1', licenceFile: 'OFL-Inter.txt', text: 'OFL-Inter' },
  { file: 'PretendardVariable.woff2', name: 'Pretendard', version: '1.3.9', licence: 'OFL-1.1', licenceFile: 'OFL-Pretendard.txt', text: 'OFL-Pretendard' },
]);

/** Canonical licence texts kept in docs/third-party, used for Rust crates whose crate source is not here. */
const CANONICAL = Object.freeze({
  'MIT': 'docs/third-party/licenses/MIT.txt',
  'MIT-0': 'docs/third-party/licenses/MIT-0.txt',
  'ISC': 'docs/third-party/licenses/ISC.txt',
  '0BSD': 'docs/third-party/licenses/0BSD.txt',
  'Zlib': 'docs/third-party/licenses/Zlib.txt',
  'BSD-2-Clause': 'docs/third-party/licenses/BSD-2-Clause.txt',
  'BSD-3-Clause': 'docs/third-party/licenses/BSD-3-Clause.txt',
  'Apache-2.0': 'docs/third-party/licenses/Apache-2.0.txt',
  'Unlicense': 'docs/third-party/licenses/Unlicense.txt',
  'CC0-1.0': 'docs/third-party/licenses/CC0-1.0.txt',
  'Unicode-3.0': 'docs/third-party/unicode-3.0.txt',
  'MPL-2.0': 'docs/third-party/licenses/MPL-2.0.txt',
});

const SPDX_TOKEN = /^(?:\(|\)|AND$|OR$|WITH$|[A-Za-z0-9][A-Za-z0-9.+-]*)$/;

/** Parses an SPDX licence expression, also the older `A/B` spelling npm packages still use. */
export function parseLicence(expression) {
  if (typeof expression !== 'string' || !expression.trim()) return null;
  const tokens = expression.trim().replaceAll('/', ' OR ').match(/\(|\)|[^\s()]+/g);
  if (!tokens || tokens.some(token => !SPDX_TOKEN.test(token))) return null;
  let at = 0;
  const peek = () => tokens[at];
  function primary() {
    const name = tokens[at++];
    if (!name || name === '(' || name === ')' || ['AND', 'OR', 'WITH'].includes(name)) throw new Error('wrong licence');
    if (peek() === 'WITH') {
      at++;
      const exception = tokens[at++];
      if (!exception || exception === ')' || ['AND', 'OR', 'WITH'].includes(exception)) throw new Error('wrong licence');
      return `${name} WITH ${exception}`;
    }
    return name;
  }
  function atom() {
    if (peek() === '(') {
      at++;
      const inside = disjunction();
      if (tokens[at++] !== ')') throw new Error('wrong licence');
      return inside;
    }
    return primary();
  }
  function conjunction() {
    const parts = [atom()];
    while (peek() === 'AND') { at++; parts.push(atom()); }
    return parts.length === 1 ? parts[0] : { and: parts };
  }
  function disjunction() {
    const options = [conjunction()];
    while (peek() === 'OR') { at++; options.push(conjunction()); }
    return options.length === 1 ? options[0] : { or: options };
  }
  try {
    const tree = disjunction();
    return at === tokens.length ? tree : null;
  } catch { return null; }
}

function bestChoice(tree) {
  if (typeof tree === 'string') return ALLOWED.has(tree) ? [tree] : null;
  if (tree.and) {
    const chosen = [];
    for (const part of tree.and) {
      const one = bestChoice(part);
      if (!one) return null;
      chosen.push(...one);
    }
    return [...new Set(chosen)];
  }
  if (tree.or) {
    let best = null;
    for (const option of tree.or) {
      const one = bestChoice(option);
      if (!one) continue;
      const rank = one.map(id => { const i = PREFERRED.indexOf(id); return i < 0 ? PREFERRED.length : i; }).sort((a, b) => a - b);
      const compare = (a, b) => { for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i]; return a.length - b.length; };
      if (!best || compare(rank, best.rank) < 0) best = { chosen: one, rank };
    }
    return best?.chosen ?? null;
  }
  return null;
}

/**
 * Picks the licence(s) of an expression that can ship with Solum. A missing licence and one that
 * does not go together with Solum's own throw with the name of the part that carries it.
 */
export function chooseLicence(expression, label = 'A library') {
  if (typeof expression !== 'string' || !expression.trim()) throw new Error(`${label} has no known licence.`);
  const tree = parseLicence(expression);
  if (!tree) throw new Error(`${label}: “${expression}” is not a known licence.`);
  const chosen = bestChoice(tree);
  if (!chosen) throw new Error(`${label}: licence ${expression} does not go together with Solum's own licence.`);
  return chosen;
}

/** `name@version` from a pnpm snapshot key, also for scoped names and peer suffixes. */
export function splitPackage(key) {
  const at = key.startsWith('@') ? key.indexOf('@', 1) : key.indexOf('@');
  if (at < 1) throw new Error(`Wrong package key: ${key}`);
  return { name: key.slice(0, at), version: key.slice(at + 1) };
}
const cleanVersion = version => version.split('(')[0];

/** Reads the importers and snapshots of pnpm-lock.yaml v9. */
export function parsePnpmLock(text) {
  const lines = text.split(/\r?\n/);
  const unquote = value => {
    const s = value.trim();
    if (s.length > 1 && ((s[0] === "'" && s.at(-1) === "'") || (s[0] === '"' && s.at(-1) === '"'))) return s.slice(1, -1);
    return s;
  };
  const importers = {}, snapshots = {};
  let section = null, importer = null, kind = null, name = null, packageKey = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!line.startsWith(' ')) {
      section = line.replace(/:.*$/, '');
      importer = kind = name = packageKey = null;
      continue;
    }
    if (section === 'importers') {
      if (/^  \S/.test(line)) {
        importer = unquote(line.trim().replace(/:.*$/, ''));
        importers[importer] = { dependencies: {} };
        kind = name = null;
        continue;
      }
      if (/^    dependencies:/.test(line)) { kind = 'dependencies'; name = null; continue; }
      if (/^    (devDependencies|optionalDependencies):/.test(line)) { kind = null; name = null; continue; }
      if (kind === 'dependencies' && /^      \S/.test(line)) {
        const m = /^      (.+?):\s*(.*)$/.exec(line);
        if (m) {
          name = unquote(m[1]);
          if (m[2].includes('version')) importers[importer].dependencies[name] = unquote(/version:\s*(\S+)/.exec(m[2])[1]);
          continue;
        }
      }
      if (kind === 'dependencies' && name && /^        version:\s*\S/.test(line)) importers[importer].dependencies[name] = unquote(line.replace(/^        version:\s*/, ''));
      continue;
    }
    if (section === 'snapshots') {
      if (/^  \S/.test(line)) {
        const m = /^  (.+?):\s*(\{\})?\s*$/.exec(line);
        if (!m) throw new Error(`Cannot read a snapshot line: ${line}`);
        packageKey = unquote(m[1]);
        snapshots[packageKey] = { dependencies: {} };
        kind = null;
        continue;
      }
      if (/^    dependencies:/.test(line)) { kind = 'dependencies'; continue; }
      if (/^    \S/.test(line)) { kind = null; continue; }
      if (kind === 'dependencies' && /^      \S/.test(line)) {
        const m = /^      (.+?):\s*(.+)$/.exec(line);
        if (!m) throw new Error(`Cannot read a snapshot dependency: ${line}`);
        snapshots[packageKey].dependencies[unquote(m[1])] = unquote(m[2]);
      }
    }
  }
  return { importers, snapshots };
}

/** Every production dependency reachable from the named importers, with the snapshot key that holds it. */
export function productionPackages(lock, importers) {
  const found = new Map(), queue = [];
  const add = (name, version) => {
    if (version.startsWith('link:') || version.startsWith('workspace:')) return;
    const key = `${name}@${version}`;
    const snapshot = lock.snapshots[key];
    if (!snapshot) throw new Error(`The lock file has no snapshot for ${key}.`);
    if (found.has(key)) return;
    found.set(key, { key, ...splitPackage(key) });
    queue.push(key);
  };
  for (const importer of importers) {
    const entry = lock.importers[importer];
    if (!entry) throw new Error(`The lock file has no importer ${importer}.`);
    for (const [name, version] of Object.entries(entry.dependencies)) add(name, version);
  }
  while (queue.length) {
    const { dependencies } = lock.snapshots[queue.shift()];
    for (const [name, version] of Object.entries(dependencies)) add(name, version);
  }
  return [...found.values()];
}

/** Reads name, version, licence expression and licence text of one installed npm package. */
export function npmLicence(packageDir, label) {
  if (!existsSync(join(packageDir, 'package.json'))) throw new Error(`${label} is not installed; run pnpm install first.`);
  const meta = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  let declared = typeof meta.license === 'string' ? meta.license
    : Array.isArray(meta.license) ? meta.license.map(item => item.type).filter(Boolean).join(' OR ')
      : typeof meta.license === 'object' && meta.license ? meta.license.type : undefined;
  if (!declared) {
    // The package may still carry a licence text; without a declared licence it is unknown.
    throw new Error(`${label} has no known licence (no license in package.json).`);
  }
  const chosen = chooseLicence(declared, label);
  const files = existsSync(packageDir) ? readdirSync(packageDir).filter(file => /^(licen[cs]e|copying|notice)(\..*)?$/i.test(file)).sort((a, b) => {
    const rank = file => /^licen[cs]e(\.(md|txt|markdown))?$/i.test(file) ? 0 : /^licen[cs]e/i.test(file) ? 1 : 2;
    return rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0);
  }) : [];
  let text = '';
  for (const file of files) {
    try {
      const content = readFileSync(join(packageDir, file), 'utf8').trim();
      if (content) { text = content; break; }
    } catch { /* a directory named like a licence file is not one */ }
  }
  return { licence: declared.trim(), chosen, text };
}

/** Reads the registry packages of a Cargo.lock (v3/v4). */
export function parseCargoLock(text) {
  const packages = [];
  for (const block of text.split('[[package]]').slice(1)) {
    const name = /^name = "([^"]+)"/m.exec(block)?.[1];
    const version = /^version = "([^"]+)"/m.exec(block)?.[1];
    const source = /^source = "([^"]+)"/m.exec(block)?.[1];
    if (name && version && source && source.startsWith('registry+')) packages.push({ name, version, source });
  }
  return packages;
}

function canonicalText(repoDir, id) {
  if (id === 'Apache-2.0 WITH LLVM-exception') {
    return [canonicalText(repoDir, 'Apache-2.0'), readFileSync(join(repoDir, 'docs/third-party/licenses/LLVM-exception.txt'), 'utf8').trim()].join('\n\n');
  }
  const path = CANONICAL[id];
  if (!path) throw new Error(`No licence text is kept for ${id}.`);
  const file = join(repoDir, path);
  if (!existsSync(file)) throw new Error(`The licence text of ${id} is missing: ${path}`);
  return readFileSync(file, 'utf8').trim();
}

const byName = (a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : a.version > b.version ? 1 : 0;

/**
 * Builds the notice list. Everything is read from the repository and the installed packages, so the
 * same lock files always give the same list.
 */
export function generateNotices({ repoDir = REPO } = {}) {
  const texts = {};
  const put = (id, text) => { if (!text) throw new Error(`The licence text ${id} is empty.`); texts[id] = text; return id; };

  // Fonts: every bundled font file has an entry and its original OFL text is kept whole.
  const fontsDir = join(repoDir, 'apps/desktop/src/assets/fonts');
  if (!existsSync(fontsDir)) throw new Error('The bundled font folder is missing.');
  const fontFiles = readdirSync(fontsDir).filter(file => file.endsWith('.woff2')).sort();
  const knownFonts = new Set(FONTS.map(font => font.file));
  for (const file of fontFiles) if (!knownFonts.has(file)) throw new Error(`The bundled font ${file} has no licence entry.`);
  for (const font of FONTS) {
    if (!fontFiles.includes(font.file)) throw new Error(`The bundled font ${font.file} is missing.`);
    const licenceFile = join(fontsDir, font.licenceFile);
    if (!existsSync(licenceFile)) throw new Error(`The licence text of ${font.name} is missing: ${font.licenceFile}`);
    const text = readFileSync(licenceFile, 'utf8');
    if (!/SIL OPEN FONT LICENSE Version 1\.1/.test(text)) throw new Error(`The licence text of ${font.name} is not the SIL Open Font License 1.1.`);
    put(font.text, text);
  }
  const fontComponents = FONTS.map(font => ({ name: font.name, version: font.version, licence: font.licence, text: font.text, file: font.file }));

  // Node.js: the pinned release, with the LICENSE of exactly that release.
  const nodeLicencePath = `docs/third-party/node-${NODE_RELEASE.version}-LICENSE.txt`;
  if (!existsSync(join(repoDir, nodeLicencePath))) throw new Error(`The licence text of Node.js ${NODE_RELEASE.version} is missing: ${nodeLicencePath}`);
  const nodeText = put(`node:${NODE_RELEASE.version}`, readFileSync(join(repoDir, nodeLicencePath), 'utf8'));
  const nodeComponents = [{ name: 'Node.js', version: NODE_RELEASE.version, licence: 'MIT', text: nodeText }];

  // The lock files of the JavaScript parts.
  const lockFile = join(repoDir, 'pnpm-lock.yaml');
  if (!existsSync(lockFile)) throw new Error('pnpm-lock.yaml is missing.');
  const lock = parsePnpmLock(readFileSync(lockFile, 'utf8'));

  /** One npm production dependency, with its own licence text from node_modules or the canonical text. */
  const pnpmDir = join(repoDir, 'node_modules/.pnpm');
  const storeDirs = existsSync(pnpmDir) ? readdirSync(pnpmDir) : [];
  const npmComponent = package_ => {
    const label = `${package_.name}@${cleanVersion(package_.version)}`;
    const encoded = package_.name.replace('/', '+');
    const base = `${encoded}@${cleanVersion(package_.version)}`;
    const dirs = storeDirs.filter(dir => dir === base || dir.startsWith(`${base}_`)).sort();
    let found;
    for (const dir of dirs) {
      const candidate = join(pnpmDir, dir, 'node_modules', package_.name);
      if (existsSync(join(candidate, 'package.json'))) { found = candidate; break; }
    }
    if (!found) throw new Error(`${label} is not installed; run pnpm install first.`);
    const { licence, chosen, text } = npmLicence(found, label);
    const textId = put(`npm:${package_.name}@${cleanVersion(package_.version)}`, text || chosen.map(id => canonicalText(repoDir, id)).join('\n\n'));
    return { name: package_.name, version: cleanVersion(package_.version), licence, text: textId };
  };

  const webComponents = productionPackages(lock, ['apps/desktop']).map(npmComponent);

  // Code adapted from other projects into the web part.
  const evilChartsPath = join(repoDir, 'apps/desktop/public/licenses/EvilCharts.LICENSE');
  if (!existsSync(evilChartsPath)) throw new Error('The licence of EvilCharts is missing.');
  const evilCharts = put('EvilCharts', readFileSync(evilChartsPath, 'utf8'));
  webComponents.push({ name: 'EvilCharts (adapted)', version: 'unversioned', licence: 'MIT', text: evilCharts });
  webComponents.sort(byName);

  // Rust: every registry crate of the desktop app and the managed launcher.
  const cargoMetaPath = join(repoDir, 'docs/third-party/cargo-licenses.json');
  if (!existsSync(cargoMetaPath)) throw new Error('docs/third-party/cargo-licenses.json is missing.');
  const cargoLicences = JSON.parse(readFileSync(cargoMetaPath, 'utf8')).licenses ?? {};
  const cargoLockPaths = ['apps/desktop/src-tauri/Cargo.lock', 'native/managed-launch/Cargo.lock'];
  const cargoPackages = new Map();
  for (const path of cargoLockPaths) {
    const file = join(repoDir, path);
    if (!existsSync(file)) throw new Error(`${path} is missing.`);
    for (const crate of parseCargoLock(readFileSync(file, 'utf8'))) cargoPackages.set(`${crate.name}@${crate.version}`, crate);
  }
  const canonicalIds = {};
  const canonical = id => (canonicalIds[id] ??= put(id, canonicalText(repoDir, id)));
  const rustComponents = [];
  for (const crate of [...cargoPackages.values()].sort(byName)) {
    const key = `${crate.name}@${crate.version}`;
    const expression = cargoLicences[key];
    if (typeof expression !== 'string' || !expression.trim()) throw new Error(`${key} has no known licence (not in docs/third-party/cargo-licenses.json; run node scripts/update-cargo-licenses.mjs).`);
    const chosen = chooseLicence(expression, key);
    const textId = chosen.length === 1 ? canonical(chosen[0]) : put(`plus:${chosen.join('+')}`, chosen.map(canonicalTextId => canonicalText(repoDir, canonicalTextId)).join('\n\n'));
    rustComponents.push({ name: crate.name, version: crate.version, licence: expression.trim(), text: textId });
  }
  // Reprogrammed native code whose licence is kept with the sources.
  const reprisePath = join(repoDir, 'docs/third-party/reprise-MIT.txt');
  if (!existsSync(reprisePath)) throw new Error('The licence of Reprise is missing.');
  rustComponents.push({ name: 'Reprise (adapted)', version: 'ac7fc332b4d5', licence: 'MIT', text: put('Reprise', readFileSync(reprisePath, 'utf8')) });
  rustComponents.sort(byName);

  // The local service: its own npm production dependencies, and the Unicode data its time zone names come from.
  const servicePackages = productionPackages(lock, ['packages/daemon', 'packages/core']);
  const daemonComponents = servicePackages.map(npmComponent);
  daemonComponents.push({ name: 'Unicode CLDR time zone names', version: 'CLDR 48.1', licence: 'Unicode-3.0', text: canonical('Unicode-3.0') });
  daemonComponents.sort(byName);

  const sortedTexts = Object.fromEntries(Object.entries(texts).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  return {
    schema: 1,
    generatedFrom: [
      'pnpm-lock.yaml (production dependencies of apps/desktop, packages/core, packages/daemon)',
      'apps/desktop/src-tauri/Cargo.lock',
      'native/managed-launch/Cargo.lock',
      'apps/desktop/src/assets/fonts',
      'docs/third-party/cargo-licenses.json',
    ],
    texts: sortedTexts,
    groups: [
      { id: 'fonts', components: fontComponents },
      { id: 'node', components: nodeComponents },
      { id: 'web', components: webComponents },
      { id: 'rust', components: rustComponents },
      { id: 'daemon', components: daemonComponents },
    ],
  };
}

export const renderNotices = notices => JSON.stringify(notices, null, 2) + '\n';

function main(argv) {
  const write = argv.includes('--write');
  const check = argv.includes('--check');
  if (!write && !check) {
    console.error('Usage: node scripts/third-party-notices.mjs --write | --check');
    return 2;
  }
  const rendered = renderNotices(generateNotices());
  const path = join(REPO, OUTPUT);
  if (write) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, rendered);
    console.log(`Wrote ${OUTPUT}`);
    return 0;
  }
  if (!existsSync(path) || readFileSync(path, 'utf8') !== rendered) {
    console.error(`${OUTPUT} is not what the lock files give now. Run node scripts/third-party-notices.mjs --write.`);
    return 1;
  }
  console.log(`${OUTPUT} is made from the lock files.`);
  return 0;
}

if (process.argv[1] && process.argv[1] === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
}
