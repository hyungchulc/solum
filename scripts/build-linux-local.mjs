#!/usr/bin/env node
// Local build of Solum for Linux: a new folder with the app, its Node and its solumd, in the places where a
// package of Linux has them. It makes no installer, needs no Tauri CLI, downloads no Node and signs nothing.
import { execFileSync } from 'node:child_process';
import { chmod, copyFile, cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { NODE_RELEASE } from './stage-node.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = 'linux-x64', binary = 'solum-desktop';
const archiveName = `node-v${NODE_RELEASE.version}-${target}.tar.gz`;

export function parseArgs(argv, env = process.env) {
  const opts = { output: null, nodeArchive: env.SOLUM_NODE_ARCHIVE || null, skipBuild: false, jobs: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i], value = argv[i + 1]?.startsWith('--') ? undefined : argv[i + 1];
    if (arg === '--output' && value) { opts.output = resolve(value); i++; }
    else if (arg === '--node-archive' && value) { opts.nodeArchive = resolve(value); i++; }
    else if (arg === '--jobs' && /^[1-9]\d?$/.test(value ?? '')) { opts.jobs = value; i++; }
    else if (arg === '--skip-build') opts.skipBuild = true;
    else throw new Error(`Unknown argument or missing value: ${arg}`);
  }
  if (!opts.output) throw new Error('Usage: node scripts/build-linux-local.mjs --output <new-folder> --node-archive <official-archive.tar.gz> [--skip-build] [--jobs N]');
  return opts;
}

// The staging tools make folders for their owner alone. In a package everybody has to be able to read them.
async function readable(path) {
  await chmod(path, 0o755);
  for (const entry of await readdir(path, { withFileTypes: true })) if (entry.isDirectory()) await readable(join(path, entry.name));
}

/** `run` is a seam for the tests, which build nothing. */
export async function buildLinuxLocal({ argv = process.argv.slice(2), env = process.env, repoDir = repo, platform = process.platform, arch = process.arch, run = execFileSync } = {}) {
  if (platform !== 'linux' || arch !== 'x64') throw new Error('build:linux:local must be run on Linux on x64.');
  const opts = parseArgs(argv, env), tauriDir = join(await realpath(repoDir), 'apps', 'desktop', 'src-tauri');
  // The app looks for its files in ../lib/<name> beside its own folder.
  const { productName } = JSON.parse(await readFile(join(tauriDir, 'tauri.conf.json'), 'utf8'));
  if (await lstat(opts.output).catch(() => null)) throw new Error(`Output already exists: ${opts.output}`);
  const archive = opts.nodeArchive ?? join(tmpdir(), 'solum-node-cache', archiveName);
  // stage-node checks its size and its SHA-256.
  if (!(await lstat(archive).catch(() => null))?.isFile()) throw new Error(`Supply the pinned Node archive with --node-archive. https://nodejs.org/dist/v${NODE_RELEASE.version}/${archiveName}`);
  const inherit = { cwd: repoDir, stdio: 'inherit' };
  if (!opts.skipBuild) run('pnpm', ['--recursive', '--filter', '@solum/core', '--filter', '@solum/daemon', '--filter', '@solum/desktop', 'build'], inherit);
  // Without this feature the app would look for a development server.
  run('cargo', ['build', '--release', '--locked', '--features', 'tauri/custom-protocol', ...(opts.jobs ? ['--jobs', opts.jobs] : [])], { ...inherit, cwd: tauriDir, env });
  const parent = await realpath(dirname(opts.output)), staged = await mkdtemp(join(parent, '.solum-linux-'));
  try {
    const bin = join(staged, 'usr', 'bin'), lib = join(staged, 'usr', 'lib', productName);
    await mkdir(bin, { recursive: true });
    await mkdir(lib, { recursive: true });
    await copyFile(join(env.CARGO_TARGET_DIR || join(tauriDir, 'target'), 'release', binary), join(bin, binary));
    await chmod(join(bin, binary), 0o755);
    run(process.execPath, [join(repoDir, 'scripts', 'stage-node.mjs'), target, archive, join(lib, 'runtime')], inherit);
    run(process.execPath, [join(repoDir, 'scripts', 'stage-daemon.mjs'), join(lib, 'daemon')], inherit);
    await cp(join(repoDir, 'LICENSE'), join(lib, 'LICENSE'));
    await readable(staged);
    await rename(staged, opts.output);
  } finally { await rm(staged, { recursive: true, force: true }); }
  return { app: join(opts.output, 'usr', 'bin', binary) };
}

if (process.argv[1] && pathToFileURL(await realpath(process.argv[1])).href === import.meta.url) {
  try { console.log('Built ' + (await buildLinuxLocal()).app); }
  catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
}
