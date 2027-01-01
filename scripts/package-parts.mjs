// What a package of Solum has in it on every system: the app, the pinned Node, solumd, and the licences.
// The builds for the single systems (build-mac-local.mjs, build-linux-package.mjs, build-linux-local.mjs) put it together with this.
import { createHash } from 'node:crypto';
import { constants, existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readFile, readdir, readlink, realpath, rm } from 'node:fs/promises';
import { homedir, hostname, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { NODE_RELEASE } from './stage-node.mjs';

export const exactVersion = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
/** The folders beside the app that every system has. A Mac has more. */
export const PARTS = Object.freeze(['runtime', 'daemon', 'licenses']);

/** The original licence texts of the bundled fonts, which the finished package has to hold whole. */
export const LICENCE_MARKERS = Object.freeze([
  ['licenses/OFL-Inter.txt', /Copyright \(c\) 2016 The Inter Project Authors/, /SIL OPEN FONT LICENSE Version 1\.1/],
  ['licenses/OFL-Pretendard.txt', /Copyright \(c\) 2021, Kil Hyung-jin/, /SIL OPEN FONT LICENSE Version 1\.1/],
]);

// Windows gets its Node as a zip, with the program under another name.
export const nodeArchiveName = target => `node-v${NODE_RELEASE.version}-${target}.${target.startsWith('win-') ? 'zip' : 'tar.gz'}`;
export const nodeArchiveUrl = target => `https://nodejs.org/dist/v${NODE_RELEASE.version}/${nodeArchiveName(target)}`;
export const nodeProgram = target => `runtime/bin/${target.startsWith('win-') ? 'node.exe' : 'node'}`;

/** What tells Tauri's bundler to put the staged folders beside the app. The names are the ones that managed_daemon.rs looks for. */
export function partsOverlay(stagedRelDir, parts = PARTS) {
  return { bundle: { resources: Object.fromEntries(parts.map(name => [`${stagedRelDir}/${name}`, name])) } };
}

export function resolveTauriCommand({ localBin, hasCargoTauri = false } = {}) {
  if (localBin) return { bin: localBin, args: [] };
  if (hasCargoTauri) return { bin: 'cargo', args: ['tauri'] };
  throw new Error('Install the exact Tauri CLI version locally before building (no automatic download).');
}
export function verifyCli(command, version, run, cwd) {
  if (!version || !exactVersion.test(version)) throw new Error('Set --tauri-cli-version to the exact installed CLI version (for example X.Y.Z).');
  const output = String(run(command.bin, [...command.args, '--version'], { cwd, encoding: 'utf8' })).trim();
  const found = /^(?:tauri-cli|tauri)\s+(\S+)$/.exec(output)?.[1];
  if (found !== version) throw new Error(`Tauri CLI version mismatch: expected ${version}.`);
}
export function installedTauri(desktop, version, run) {
  const localBin = join(desktop, 'node_modules', '.bin', 'tauri');
  let hasCargoTauri = false;
  if (!existsSync(localBin)) try { run('cargo', ['tauri', '--version'], { cwd: desktop, stdio: 'ignore' }); hasCargoTauri = true; } catch { /* no installed CLI */ }
  const command = resolveTauriCommand({ localBin: existsSync(localBin) ? localBin : undefined, hasCargoTauri });
  verifyCli(command, version, run, desktop);
  return command;
}

export const infoOf = async path => lstat(path, { bigint: true }).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
export const same = (a, b) => a && b && a.dev === b.dev && a.ino === b.ino;
export const unchanged = (a, b) => same(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
export async function canonicalDir(path) {
  const info = await infoOf(path);
  if (!info?.isDirectory() || await realpath(path) !== path) throw new Error(`Expected a canonical directory: ${path}`);
  return info;
}
export async function regularHash(path, withIdentity = false) {
  const before = await infoOf(path);
  if (!before?.isFile() || await realpath(path) !== path) throw new Error(`Expected a canonical regular file: ${path}`);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = await file.stat({ bigint: true });
    if (!opened.isFile() || !unchanged(before, opened)) throw new Error(`File changed: ${path}`);
    const hash = createHash('sha256');
    for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk);
    if (!unchanged(opened, await file.stat({ bigint: true })) || !unchanged(opened, await infoOf(path))) throw new Error(`File changed: ${path}`);
    return { sha256: hash.digest('hex'), size: Number(opened.size), executable: (opened.mode & 0o111n) !== 0n, ...(withIdentity && { identity: opened }) };
  } finally { await file.close(); }
}
export async function removeOwned(path, identity) {
  if (identity && same(identity, await infoOf(path))) await rm(path, { recursive: identity.isDirectory(), force: true });
}

export async function selectedArchive(target, explicitArchive) {
  const archive = explicitArchive ? resolve(explicitArchive) : join(tmpdir(), 'solum-node-cache', nodeArchiveName(target));
  if (!(await infoOf(archive))?.isFile()) throw new Error(`Supply the pinned Node archive with --node-archive (or place it in the cache). ${nodeArchiveUrl(target)}`);
  // stage-node validates the pinned size and SHA-256 of one no-follow snapshot.
  return archive;
}
/** The website is not bundled. Keep the initial build limited to the desktop and daemon graph; pnpm's workspace lock verification is unchanged. */
export function buildProjects(repoDir, run) {
  run('pnpm', [
    '--recursive', '--filter', '@solum/core', '--filter', '@solum/daemon', '--filter', '@solum/desktop', 'build',
  ], { cwd: repoDir, stdio: 'inherit' });
}
export function stageParts({ repoDir, target, archive, into, run }) {
  const options = { cwd: repoDir, stdio: 'inherit' };
  run(process.execPath, [join(repoDir, 'scripts', 'stage-node.mjs'), target, archive, join(into, 'runtime')], options);
  run(process.execPath, [join(repoDir, 'scripts', 'stage-daemon.mjs'), join(into, 'daemon')], options);
  run(process.execPath, [join(repoDir, 'scripts', 'stage-licenses.mjs'), join(into, 'licenses')], options);
}

/** Looks into a package folder for both font texts and the third-party notice list, whole (#953). */
export async function checkLicenceFiles(root) {
  for (const [name, ...markers] of LICENCE_MARKERS) {
    const info = await infoOf(join(root, name));
    if (!info?.isFile() || !info.size) throw new Error(`Required licence file is missing: ${name}`);
    const text = await readFile(join(root, name), 'utf8');
    for (const marker of markers) if (!marker.test(text)) throw new Error(`Licence file is not the original text: ${name}`);
  }
  const noticesPath = join(root, 'licenses/third-party-notices.json');
  if (!(await infoOf(noticesPath))?.isFile()) throw new Error('Required licence file is missing: licenses/third-party-notices.json');
  const notices = JSON.parse(await readFile(noticesPath, 'utf8'));
  for (const id of ['fonts', 'node', 'web', 'rust', 'daemon']) if (!notices.groups?.some(group => group.id === id)) throw new Error(`The third-party notices have no ${id} group.`);
  const fonts = notices.groups.find(group => group.id === 'fonts').components;
  for (const name of ['Inter', 'Pretendard']) {
    const font = fonts.find(component => component.name === name);
    const text = font && notices.texts?.[font.text];
    if (!text || !/SIL OPEN FONT LICENSE Version 1\.1/.test(text)) throw new Error(`The third-party notices lack the licence text of ${name}.`);
  }
}

/** Every staged file and directory with its bytes, not only a few names. */
export async function partsManifest(root, target, parts = PARTS) {
  const entries = new Map();
  async function walk(path, name) {
    await canonicalDir(path);
    entries.set(name, { directory: true });
    for (const entry of (await readdir(path)).sort()) {
      const child = join(path, entry), childName = `${name}/${entry}`, info = await infoOf(child);
      if (info?.isDirectory()) await walk(child, childName);
      else entries.set(childName, await regularHash(child));
    }
  }
  for (const name of parts) await walk(join(root, name), name);
  const executable = entries.get(nodeProgram(target));
  if (!executable?.size || !executable.executable || !entries.get('runtime/LICENSE')?.size || !entries.get('runtime/runtime.json')?.size || !entries.get('daemon/daemon/dist/server.js')?.size) throw new Error('Required staged runtime or daemon resources are missing or invalid.');
  if (parts.includes('licenses')) await checkLicenceFiles(root);
  return entries;
}
export function assertManifest(expected, actual) {
  if (expected.size !== actual.size) throw new Error('Bundled resource manifest does not match staging.');
  for (const [name, value] of expected) if (JSON.stringify(value) !== JSON.stringify(actual.get(name))) throw new Error(`Bundled resource does not match staging: ${name}`);
}

/**
 * One build at a time in this checkout, with a staging folder and an overlay for Tauri that are its own. `own` names one
 * more thing to take away afterwards. Only what this build made goes: the newest first, the lock last.
 */
export async function withStage(tauriDir, work) {
  const lock = join(tauriDir, '.solum-local-build.lock');
  try { await mkdir(lock, { mode: 0o700 }); } // exclusive; another build or stale lock is never removed
  catch (error) { if (error.code === 'EEXIST') throw new Error(`Another local build or stale lock exists: ${lock}`); throw error; }
  const owned = [[lock, await infoOf(lock)]];
  const own = (path, identity) => { owned.unshift([path, identity]); };
  try {
    return await work({
      own,
      async stage() {
        const dir = await mkdtemp(join(tauriDir, '.solum-local-stage-'));
        own(dir, await infoOf(dir));
        return { dir, name: basename(dir) };
      },
      async overlay(stagedDir, config) {
        const path = `${stagedDir}.json`, file = await open(path, 'wx', 0o600);
        try {
          own(path, await file.stat({ bigint: true }));
          await file.writeFile(JSON.stringify(config, null, 2) + '\n');
        } finally { await file.close(); }
        return path;
      },
    });
  } finally {
    // Attempt each owned cleanup even if another removal fails.
    let cleanupError;
    for (const [path, identity] of owned) try { await removeOwned(path, identity); } catch (error) { cleanupError ??= error; }
    if (cleanupError) throw cleanupError;
  }
}

// The computer that builds. What names it has no place in a package (docs/release-checklist.md).
const cargoHome = env => env.CARGO_HOME || join(env.HOME || homedir(), '.cargo');
const rustupHome = env => env.RUSTUP_HOME || join(env.HOME || homedir(), '.rustup');
/** Rust writes the path of each source file into the program, for its error messages. This gives them names that say nothing. */
export function withoutBuilderPaths(env, repoDir) {
  const before = env.CARGO_ENCODED_RUSTFLAGS?.split('\x1f') ?? env.RUSTFLAGS?.split(' ') ?? [];
  // Of two that fit, rustc takes the last. So the widest one comes first.
  const names = [[env.HOME || homedir(), '/build'], [repoDir, '/solum'], [cargoHome(env), '/cargo'], [rustupHome(env), '/rustup']];
  const { RUSTFLAGS: _, ...rest } = env;
  return { ...rest, CARGO_ENCODED_RUSTFLAGS: [...before.filter(Boolean), ...names.map(([from, to]) => `--remap-path-prefix=${from}=${to}`)].join('\x1f') };
}
export function builderMarks(env, repoDir, host = hostname()) {
  const home = env.HOME || homedir(), marks = [repoDir, cargoHome(env), rustupHome(env), env.RUNNER_TEMP, '.solum-local-stage-'];
  // `root` is the name of nobody, and a short name of a computer is a word that stands anywhere.
  if (!['/', '/root'].includes(home)) marks.push(`${home}/`);
  if (host.length > 5 && !/^localhost/i.test(host)) marks.push(host);
  return [...new Set(marks.filter(Boolean))];
}
const TRACES = [
  ['a home folder', /(?<![\w.}-])\/(?:home|Users)\/[\w.-]+\/|\b[A-Z]:\\+Users\\+[\w.-]+\\/],
  ['a key', /(?<![\w-])(?:sk-[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})|-----BEGIN [A-Z ]*PRIVATE KEY-----\s*[A-Za-z0-9+/=]{40}/],
];
/**
 * Looks into every file below `root`, programs too. What names the computer that built it is wrong everywhere. Any
 * home folder and any key is wrong in what Solum itself put there (`ours`): the official Node has folders of its own makers in it.
 */
export async function assertNoTraces(root, marks, ours) {
  const wrong = [];
  async function walk(dir, prefix) {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name < b.name ? -1 : 1)) {
      const path = join(dir, entry.name), name = `${prefix}${entry.name}`;
      const text = entry.isSymbolicLink() ? await readlink(path) : entry.isFile() ? (await readFile(path)).toString('latin1') : '';
      const mark = marks.find(mark => [text, name].some(text => text.includes(Buffer.from(mark).toString('latin1')) || text.includes(mark)));
      // Not the mark itself: the output of a build is public too.
      if (mark) wrong.push(`${name}: the computer that built it (kind ${marks.indexOf(mark) + 1})`);
      else if (ours(name)) for (const [what, pattern] of TRACES) if (pattern.test(text)) wrong.push(`${name}: ${what}`);
      if (entry.isDirectory()) await walk(path, `${name}/`);
    }
  }
  await walk(root, '');
  if (wrong.length) throw new Error(`The package says something about where it was built:\n${wrong.join('\n')}`);
}
