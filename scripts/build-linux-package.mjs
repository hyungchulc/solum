#!/usr/bin/env node
// Unsigned .deb, AppImage and .rpm of Solum for Linux, by Tauri's own bundler, with the app, its Node and its solumd.
// Nothing is published or signed here. Each finished file is opened again and compared with what went in.
import { execFileSync } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  assertManifest, assertNoTraces, builderMarks, buildProjects, canonicalDir, exactVersion, infoOf, installedTauri, nodeProgram,
  partsManifest, partsOverlay, regularHash, selectedArchive, stageParts, verifyCli, withStage, withoutBuilderPaths,
} from './package-parts.mjs';
import { NODE_RELEASE } from './stage-node.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = 'linux-x64', binary = 'solum-desktop';
const MAX_ARCHIVE = 1024 * 1024 * 1024;
/** Each kind with its folder and its ending in Tauri's output, and how to open it again. */
const KINDS = {
  deb: { ending: '.deb', open: (file, into, run) => { run('dpkg-deb', ['-R', file, into]); return into; } },
  appimage: {
    ending: '.AppImage',
    // The program at the front of the file unpacks it, without FUSE.
    open: (file, into, run) => { run(file, ['--appimage-extract'], { cwd: into, stdio: 'ignore' }); return join(into, 'squashfs-root'); },
  },
  rpm: {
    ending: '.rpm',
    open: (file, into, run) => { run('cpio', ['-idm', '--quiet'], { cwd: into, input: run('rpm2cpio', [file], { maxBuffer: MAX_ARCHIVE }) }); return into; },
  },
};
/** The file in the package by which Solum knows how it was installed. `packages/core/src/updates/packageKind.ts` reads it. */
const KIND_FILE = 'package-kind';
/** Beside what Tauri names by itself (WebKitGTK, GTK and the library of the tray icon): the program with which solumd reaches the keyring. */
const NEEDS = { deb: ['libsecret-tools'], rpm: ['/usr/bin/secret-tool'] };
const DEB_NEEDS = ['libwebkit2gtk-4.1-0', 'libgtk-3-0', 'libayatana-appindicator3-1', ...NEEDS.deb];

export function parseArgs(argv, env = process.env) {
  const opts = { output: null, nodeArchive: env.SOLUM_NODE_ARCHIVE || null, tauriVersion: env.SOLUM_TAURI_CLI_VERSION || null, kinds: ['deb', 'appimage'], skipBuild: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i], value = argv[i + 1]?.startsWith('--') ? undefined : argv[i + 1];
    if (arg === '--output' && value) { opts.output = resolve(value); i++; }
    else if (arg === '--node-archive' && value) { opts.nodeArchive = resolve(value); i++; }
    else if (arg === '--tauri-cli-version' && value) { opts.tauriVersion = value; i++; }
    else if (arg === '--kinds' && value) { opts.kinds = [...new Set(value.split(','))]; i++; }
    else if (arg === '--skip-build') opts.skipBuild = true;
    else throw new Error(`Unknown argument or missing value: ${arg}`);
  }
  if (!opts.output) throw new Error('Usage: node scripts/build-linux-package.mjs --output <new-folder> --tauri-cli-version X.Y.Z --node-archive <official-archive.tar.gz> [--kinds deb,appimage,rpm] [--skip-build]');
  if (!opts.kinds.every(kind => Object.hasOwn(KINDS, kind))) throw new Error(`Known kinds of package: ${Object.keys(KINDS).join(', ')}.`);
  return opts;
}

/** The kinds are built together, but each gets a file of its own that names it. `kindFile` gives its absolute path. */
export function linuxOverlay(stagedRelDir, productName, kinds, kindFile) {
  const config = partsOverlay(stagedRelDir);
  config.bundle.linux = Object.fromEntries(kinds.map(kind => [kind, {
    files: { [`/usr/lib/${productName}/${KIND_FILE}`]: kindFile(kind) },
    ...(NEEDS[kind] && { depends: NEEDS[kind] }),
  }]));
  return config;
}

/** Everybody has to be able to read it, and nobody but root to change it. Links stay links. */
async function assertReadable(root) {
  for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
    if (entry.isSymbolicLink()) continue;
    const path = join(entry.parentPath, entry.name), { mode } = await stat(path), wanted = entry.isDirectory() ? 0o555 : 0o444;
    if ((mode & wanted) !== wanted || mode & 0o022) throw new Error(`Wrong rights in the package: ${path.slice(root.length + 1)}`);
  }
}

/** Opens one finished package in a folder of its own and looks whether it holds what was staged, and nothing of this computer. */
export async function checkLinuxPackage({ file, kind, expected, productName, marks, run }) {
  const work = await realpath(await mkdtemp(join(tmpdir(), 'solum-package-check-')));
  try {
    const root = await realpath(await KINDS[kind].open(file, work, run)), lib = join(root, 'usr', 'lib', productName), node = nodeProgram(target);
    await canonicalDir(lib);
    const found = await partsManifest(lib, target);
    // The tool that makes an AppImage may write into programs where they look for their libraries. So this one has to
    // show that it still runs, as in the other kinds too, and everything else has to be the same to the byte.
    if (kind === 'appimage') found.set(node, expected.get(node));
    assertManifest(expected, found);
    const version = String(run(join(lib, node), ['--version'], { encoding: 'utf8', env: {} })).trim();
    if (version !== `v${NODE_RELEASE.version}`) throw new Error(`The Node in the ${kind} does not start as v${NODE_RELEASE.version}.`);
    if (await readFile(join(lib, KIND_FILE), 'utf8') !== `${kind}\n`) throw new Error(`The ${kind} does not say what kind of package it is.`);
    if (!(await regularHash(join(root, 'usr', 'bin', binary))).executable) throw new Error(`The app in the ${kind} is no program.`);
    if (kind === 'deb') {
      const control = await readFile(join(root, 'DEBIAN', 'control'), 'utf8');
      const depends = (/^Depends: (.*)$/m.exec(control)?.[1] ?? '').split(',').map(name => name.trim().split(' ')[0]);
      const missing = DEB_NEEDS.filter(name => !depends.includes(name));
      if (missing.length) throw new Error(`The deb does not ask for: ${missing.join(', ')}.`);
      // A script would run as root, and could touch what belongs to the person.
      const scripts = (await readdir(join(root, 'DEBIAN'))).filter(name => !['control', 'md5sums'].includes(name));
      if (scripts.length) throw new Error(`The deb has scripts of its own: ${scripts.join(', ')}.`);
    }
    // An AppImage unpacks with other rights than it has when it runs.
    if (kind !== 'appimage') await assertReadable(join(root, 'usr'));
    await assertNoTraces(root, marks, name => name === `usr/bin/${binary}` || name.startsWith('DEBIAN/') || name.endsWith('.desktop')
      || (name.startsWith(`usr/lib/${productName}/`) && !name.endsWith(`/${node}`)));
  } finally { await rm(work, { recursive: true, force: true }); }
}

/** `run` is a seam for the tests, which build nothing. */
export async function buildLinuxPackage({ argv = process.argv.slice(2), env = process.env, repoDir = repo, platform = process.platform, arch = process.arch, run = execFileSync } = {}) {
  if (platform !== 'linux' || arch !== 'x64') throw new Error('build:linux:package must be run on Linux on x64.');
  const opts = parseArgs(argv, env), root = await realpath(repoDir), tauriDir = join(root, 'apps', 'desktop', 'src-tauri'), desktop = dirname(tauriDir);
  const { productName, version } = JSON.parse(await readFile(join(tauriDir, 'tauri.conf.json'), 'utf8'));
  if (!exactVersion.test(version ?? '')) throw new Error('Tauri bundle version is not an exact version.');
  if (await infoOf(opts.output)) throw new Error(`Output already exists: ${opts.output}`);
  return withStage(tauriDir, async ({ own, stage, overlay }) => {
    const tauri = installedTauri(desktop, opts.tauriVersion, run), archive = await selectedArchive(target, opts.nodeArchive);
    if (!opts.skipBuild) buildProjects(root, run);
    const { dir: stagedDir, name: stagedName } = await stage();
    stageParts({ repoDir: root, target, archive, into: stagedDir, run });
    const expected = await partsManifest(stagedDir, target), kindFile = kind => join(stagedDir, 'kinds', kind);
    await mkdir(join(stagedDir, 'kinds'));
    for (const kind of opts.kinds) await writeFile(kindFile(kind), `${kind}\n`, { mode: 0o644 });
    const config = await overlay(stagedDir, linuxOverlay(stagedName, productName, opts.kinds, kindFile));
    verifyCli(tauri, opts.tauriVersion, run, desktop);
    const began = Date.now();
    run(tauri.bin, [...tauri.args, 'build', '--bundles', opts.kinds.join(','), '--config', config], {
      cwd: desktop, stdio: 'inherit',
      // The tools for the AppImage are AppImages too. Without FUSE they have to unpack themselves, and they shall not cut anything out of Node.
      env: { ...withoutBuilderPaths(env, root), APPIMAGE_EXTRACT_AND_RUN: '1', NO_STRIP: '1' },
    });
    // The web page is packed inside the program, where nobody can look for words.
    await assertNoTraces(join(desktop, 'dist'), builderMarks(env, root), () => true);
    const parent = await realpath(dirname(opts.output)), finished = await mkdtemp(join(parent, '.solum-packages-')), packages = [];
    own(finished, await infoOf(finished));
    for (const kind of opts.kinds) {
      const folder = join(env.CARGO_TARGET_DIR || join(tauriDir, 'target'), 'release', 'bundle', kind), made = [];
      for (const name of await readdir(folder)) {
        // One of an earlier version may still be there. A second is room for file systems that count in whole ones.
        if (name.endsWith(KINDS[kind].ending) && (await stat(join(folder, name))).mtimeMs >= began - 1000) made.push(name);
      }
      if (made.length !== 1) throw new Error(`Expected one new ${kind} and found ${made.length}.`);
      const file = join(finished, made[0]);
      await copyFile(join(folder, made[0]), file);
      await chmod(file, kind === 'appimage' ? 0o755 : 0o644);
      await checkLinuxPackage({ file, kind, expected, productName, marks: builderMarks(env, root), run });
      const { sha256, size } = await regularHash(await realpath(file));
      packages.push({ name: made[0], platform: target, package: kind, sha256, size });
    }
    await chmod(finished, 0o755);
    // A new name for the whole folder, so that there is never half of it. An empty one that came in between is nothing to lose.
    await rename(finished, opts.output);
    return { version, packages };
  });
}

if (process.argv[1] && pathToFileURL(await realpath(process.argv[1])).href === import.meta.url) {
  try { console.log(JSON.stringify(await buildLinuxPackage(), null, 2)); }
  catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
}
