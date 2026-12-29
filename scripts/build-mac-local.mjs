#!/usr/bin/env node
// Local headless macOS .app + .dmg builder without Finder AppleScript (-1743).
// Stages the pinned Node runtime and daemon resources, builds Solum.app via Tauri,
// verifies bundled resources, and packages a compressed DMG directly with hdiutil.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, createReadStream, existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NODE_RELEASE } from './stage-node.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tauriDir = join(repo, 'apps', 'desktop', 'src-tauri');

export function macTargetForArch(arch = process.arch) {
  if (arch === 'arm64') return 'darwin-arm64';
  if (arch === 'x64') return 'darwin-x64';
  throw new Error(`Unsupported macOS architecture: ${arch}`);
}

export function dmgArchLabel(arch = process.arch) {
  if (arch === 'arm64') return 'aarch64';
  if (arch === 'x64') return 'x64';
  throw new Error(`Unsupported macOS architecture: ${arch}`);
}

export function nodeArchiveUrl(target) {
  if (!Object.hasOwn(NODE_RELEASE.targets, target)) {
    throw new Error(`Unknown Node target: ${target}`);
  }
  return `https://nodejs.org/dist/v${NODE_RELEASE.version}/node-v${NODE_RELEASE.version}-${target}.tar.gz`;
}

export function bundleOverlayConfig(stagedRelDir = '.staged-resources') {
  return {
    bundle: {
      resources: {
        [`${stagedRelDir}/runtime`]: 'runtime',
        [`${stagedRelDir}/daemon`]: 'daemon',
      },
    },
  };
}

export function resolveTauriCommand({ hasLocalBin = false, hasCargoTauri = false } = {}) {
  if (hasLocalBin) {
    return { bin: 'pnpm', args: ['--filter', '@solum/desktop', 'exec', 'tauri'] };
  }
  if (hasCargoTauri) {
    return { bin: 'cargo', args: ['tauri'] };
  }
  return { bin: 'pnpm', args: ['dlx', '@tauri-apps/cli@^2'] };
}

export function buildHdiutilArgs({ volumeName = 'Solum', stagingDir, dmgPath }) {
  if (!stagingDir || !dmgPath) {
    throw new Error('stagingDir and dmgPath are required');
  }
  return [
    'create',
    '-volname',
    volumeName,
    '-srcfolder',
    stagingDir,
    '-ov',
    '-format',
    'UDZO',
    dmgPath,
  ];
}

export function parseArgs(argv) {
  const opts = {
    output: null,
    nodeArchive: process.env.SOLUM_NODE_ARCHIVE || null,
    skipBuild: false,
    version: '0.1.0',
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--output' && argv[i + 1]) {
      opts.output = resolve(argv[++i]);
    } else if (arg === '--node-archive' && argv[i + 1]) {
      opts.nodeArchive = resolve(argv[++i]);
    } else if (arg === '--skip-build') {
      opts.skipBuild = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

async function sha256File(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

async function ensureNodeArchive(target, explicitArchive) {
  if (explicitArchive) {
    if (!existsSync(explicitArchive)) {
      throw new Error(`Node archive not found: ${explicitArchive}`);
    }
    return explicitArchive;
  }
  const cacheDir = join(tmpdir(), 'solum-node-cache');
  await mkdir(cacheDir, { recursive: true });
  const archivePath = join(cacheDir, `node-v${NODE_RELEASE.version}-${target}.tar.gz`);
  if (existsSync(archivePath)) {
    return archivePath;
  }
  const url = nodeArchiveUrl(target);
  const partPath = `${archivePath}.part-${process.pid}`;
  console.log(`Downloading pinned Node ${NODE_RELEASE.version} (${target}) from ${url}...`);
  execFileSync('curl', ['-fsSL', '-o', partPath, url], { stdio: 'inherit' });
  await rename(partPath, archivePath);
  return archivePath;
}

async function main() {
  if (process.platform !== 'darwin') {
    throw new Error('release:mac:local must be run on macOS (darwin).');
  }
  const opts = parseArgs(process.argv.slice(2));
  const target = macTargetForArch(process.arch);
  const archLabel = dmgArchLabel(process.arch);
  const defaultDmg = join(
    tauriDir,
    'target',
    'release',
    'bundle',
    'dmg',
    `Solum_${opts.version}_${archLabel}.dmg`,
  );
  const dmgPath = opts.output ?? defaultDmg;

  if (!opts.skipBuild) {
    execFileSync('pnpm', ['build'], { cwd: repo, stdio: 'inherit' });
  }

  const archivePath = await ensureNodeArchive(target, opts.nodeArchive);
  const stagedDir = join(tauriDir, '.staged-resources');
  const overlayPath = join(tauriDir, 'tauri.local-bundle.generated.json');
  const dmgStageDir = await mkdtemp(join(tmpdir(), 'solum-dmg-stage-'));

  try {
    await rm(stagedDir, { recursive: true, force: true });
    await mkdir(stagedDir, { recursive: true });

    execFileSync(
      process.execPath,
      [join(repo, 'scripts', 'stage-node.mjs'), target, archivePath, join(stagedDir, 'runtime')],
      { cwd: repo, stdio: 'inherit' },
    );
    execFileSync(
      process.execPath,
      [join(repo, 'scripts', 'stage-daemon.mjs'), join(stagedDir, 'daemon')],
      { cwd: repo, stdio: 'inherit' },
    );

    await writeFile(overlayPath, JSON.stringify(bundleOverlayConfig('.staged-resources'), null, 2) + '\n');

    // Build only the .app bundle via Tauri so Finder AppleScript (-1743) is never invoked.
    const hasLocalBin = existsSync(join(repo, 'apps', 'desktop', 'node_modules', '.bin', 'tauri'));
    let hasCargoTauri = false;
    try {
      execFileSync('cargo', ['tauri', '--version'], { stdio: 'ignore' });
      hasCargoTauri = true;
    } catch {
      hasCargoTauri = false;
    }
    const tauriCmd = resolveTauriCommand({ hasLocalBin, hasCargoTauri });
    execFileSync(
      tauriCmd.bin,
      [...tauriCmd.args, 'build', '--bundles', 'app', '--config', overlayPath],
      { cwd: join(repo, 'apps', 'desktop'), stdio: 'inherit' },
    );

    const appPath = join(tauriDir, 'target', 'release', 'bundle', 'macos', 'Solum.app');
    const bundledNode = join(appPath, 'Contents', 'Resources', 'runtime', 'bin', 'node');
    const bundledServer = join(appPath, 'Contents', 'Resources', 'daemon', 'daemon', 'dist', 'server.js');
    if (!existsSync(bundledNode)) {
      throw new Error(`Bundled Node runtime missing at ${bundledNode}`);
    }
    if (!existsSync(bundledServer)) {
      throw new Error(`Bundled daemon entry missing at ${bundledServer}`);
    }
    chmodSync(bundledNode, 0o755);

    // Stage DMG contents with ditto to preserve bundle metadata and symlinks.
    execFileSync('ditto', [appPath, join(dmgStageDir, 'Solum.app')], { stdio: 'inherit' });
    await symlink('/Applications', join(dmgStageDir, 'Applications'));
    await mkdir(dirname(dmgPath), { recursive: true });
    execFileSync('hdiutil', buildHdiutilArgs({ volumeName: 'Solum', stagingDir: dmgStageDir, dmgPath }), {
      stdio: 'inherit',
    });

    const info = await stat(dmgPath);
    const digest = await sha256File(dmgPath);
    console.log(JSON.stringify({ appPath, dmgPath, sizeBytes: info.size, sha256: digest }, null, 2));
  } finally {
    await rm(stagedDir, { recursive: true, force: true });
    await rm(overlayPath, { force: true });
    await rm(dmgStageDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
