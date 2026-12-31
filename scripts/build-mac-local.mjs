#!/usr/bin/env node
// Local headless macOS .app + .dmg builder without Finder AppleScript.
import { execFileSync } from 'node:child_process';
import { constants, realpathSync } from 'node:fs';
import { link, mkdir, mkdtemp, open, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NODE_RELEASE } from './stage-node.mjs';
import { captureStageConfig, stageCapture, signCaptureCopy } from './capture-signed-stage.mjs';
import {
  assertManifest, buildProjects, canonicalDir, exactVersion, infoOf, installedTauri, nodeArchiveUrl as archiveUrl, PARTS,
  partsManifest, partsOverlay, regularHash, same, selectedArchive, stageParts, unchanged, verifyCli, withStage,
} from './package-parts.mjs';
export { resolveTauriCommand } from './package-parts.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const macParts = [...PARTS, 'speech'];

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
  if (!target.startsWith('darwin-') || !Object.hasOwn(NODE_RELEASE.targets, target)) throw new Error(`Unknown Node target: ${target}`);
  return archiveUrl(target);
}
export function bundleOverlayConfig(stagedRelDir) {
  return partsOverlay(stagedRelDir, macParts);
}
/**
 * Pure preflight for the explicitly signed, dormant capture bundle. It deliberately does
 * not search Keychain, sign, build, stage or launch anything. Rust checks the
 * certificate requirements independently; this plan cannot grant capture.
 * No identity display name or runtime-selected path is accepted.
 */
export function captureSigningPlan(env = process.env) {
  const release = env.SOLUM_CAPTURE_SIGNING_TEAM_ID;
  const local = env.SOLUM_CAPTURE_LOCAL_DEVELOPMENT_TEAM_ID;
  if (release === undefined && local === undefined) return null;
  if ((release !== undefined && local !== undefined) ||
      (release ?? local ?? '').length !== 10 ||
      !/^[A-Z0-9]{10}$/.test(release ?? local ?? ''))
    throw new Error('Select exactly one valid compile-time capture signing profile.');
  return {
    profile: release !== undefined ? 'developer-id' : 'local-development',
    helperProduct: 'solum-native-capture',
    packageSource: 'native/macos-capture',
    // Nested binaries before the enclosing app; not resource-only copying.
    code: [
      { path: 'Contents/Resources/runtime/bin/node', identifier: 'dev.solum.app.capture-runtime' },
      { path: 'Contents/Helpers/solum-native-capture', identifier: 'dev.solum.app.capture-helper' },
      { path: 'Contents/Frameworks/solum-capture-attestation.node', identifier: 'dev.solum.app.capture-attestation' },
      { path: '.', identifier: 'dev.solum.app' },
    ],
    state: 'package-only-capture-dormant',
  };
}
export function buildHdiutilArgs({ volumeName = 'Solum', stagingDir, dmgPath }) {
  if (!stagingDir || !dmgPath) throw new Error('stagingDir and dmgPath are required');
  return ['create', '-volname', volumeName, '-srcfolder', stagingDir, '-format', 'UDZO', dmgPath];
}
export function parseArgs(argv, env = process.env) {
  const opts = { output: null, nodeArchive: env.SOLUM_NODE_ARCHIVE || null, tauriVersion: env.SOLUM_TAURI_CLI_VERSION || null, skipBuild: false, captureIdentity: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--output' && argv[i + 1] && !argv[i + 1].startsWith('--')) opts.output = resolve(argv[++i]);
    else if (arg === '--node-archive' && argv[i + 1] && !argv[i + 1].startsWith('--')) opts.nodeArchive = resolve(argv[++i]);
    else if (arg === '--tauri-cli-version' && argv[i + 1] && !argv[i + 1].startsWith('--')) opts.tauriVersion = argv[++i];
    else if (arg === '--capture-identity' && argv[i + 1] && !argv[i + 1].startsWith('--')) opts.captureIdentity = argv[++i];
    else if (arg === '--skip-build') opts.skipBuild = true;
    else throw new Error(`Unknown argument or missing value: ${arg}`);
  }
  return opts;
}

const speechProduct = 'solum-local-speech-file';
const speechMaxBytes = 64 * 1024 * 1024;

// SwiftPM's dependency-free helper is built inside the owned staging root.
// A thin 64-bit executable for the selected architecture is required; no
// ambient executable lookup, prebuilt download or alternate architecture.
export function verifySpeechMachO(bytes, arch) {
  const cpu = { arm64: 0x0100000c, x64: 0x01000007 }[arch];
  if (!cpu || bytes.length < 32 || bytes.readUInt32LE(0) !== 0xfeedfacf ||
      bytes.readUInt32LE(4) !== cpu || bytes.readUInt32LE(12) !== 2)
    throw new Error('Speech helper is not a thin Mach-O executable for the selected architecture.');
}
async function stageSpeech({ repoDir, stagedDir, arch, run }) {
  const scratch = join(stagedDir, 'speech-build');
  await mkdir(scratch, { mode: 0o700 });
  const args = ['build', '--package-path', join(repoDir, 'native/macos-speech'),
    '--scratch-path', scratch, '--configuration', 'release', '--triple',
    arch === 'arm64' ? 'arm64-apple-macosx14.0' : 'x86_64-apple-macosx14.0',
    '--jobs', '1', '--disable-automatic-resolution', '--product', speechProduct];
  run('swift', args, { cwd: repoDir, stdio: 'inherit' });
  const outputDir = String(run('swift', [...args, '--show-bin-path'], { cwd: repoDir, encoding: 'utf8' })).trim();
  if (!isAbsolute(outputDir) || /[\r\n]/.test(outputDir)) throw new Error('Invalid SwiftPM output directory.');
  const canonical = await realpath(outputDir), rel = relative(await realpath(scratch), canonical);
  if (!rel || rel === '..' || rel.startsWith('../') || isAbsolute(rel)) throw new Error('SwiftPM output escaped private staging.');
  const source = join(canonical, speechProduct);
  const before = await infoOf(source);
  if (!before?.isFile() || before.size < 32n || before.size > BigInt(speechMaxBytes) ||
      !(before.mode & 0o111n) || await realpath(source) !== source) throw new Error('Build did not produce a canonical executable speech helper.');
  const fd = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW);
  let bytes;
  try {
    if (!unchanged(before, await fd.stat({ bigint: true }))) throw new Error('Speech helper changed before staging.');
    bytes = await fd.readFile();
    if (!unchanged(before, await fd.stat({ bigint: true })) || !unchanged(before, await infoOf(source))) throw new Error('Speech helper changed during staging.');
  } finally { await fd.close(); }
  verifySpeechMachO(bytes, arch);
  const dest = join(stagedDir, 'speech', 'bin');
  await mkdir(dest, { recursive: true, mode: 0o755 });
  await writeFile(join(dest, speechProduct), bytes, { flag: 'wx', mode: 0o755 });
}

/** The parts of every system, and the speech helper. */
async function resourceManifest(root) {
  const entries = await partsManifest(root, 'darwin', macParts), speech = entries.get(`speech/bin/${speechProduct}`);
  if (!speech?.size || !speech.executable) throw new Error('Required staged speech helper is missing or invalid.');
  return entries;
}

/** The command seam is for synthetic tests; production uses the real local tools. */
export async function buildMacLocal({ argv = process.argv.slice(2), env = process.env, repoDir = repo, platform = process.platform, arch = process.arch, run = execFileSync } = {}) {
  if (platform !== 'darwin') throw new Error('release:mac:local must be run on macOS (darwin).');
  const opts = parseArgs(argv, env), target = macTargetForArch(arch), archLabel = dmgArchLabel(arch);
  const capture = captureStageConfig(captureSigningPlan(env),env,opts);
  // Tauri itself must not choose a personal signing identity or notarize.
  // Explicit manual nested signing occurs only on the private DMG copy.
  const buildEnv = {...env};
  if(capture) for(const key of Object.keys(buildEnv)) if(key.startsWith('APPLE_')||key==='CSC_LINK'||key==='CSC_KEY_PASSWORD') delete buildEnv[key];
  const tauriDir = join(await realpath(repoDir), 'apps', 'desktop', 'src-tauri'), desktop = dirname(tauriDir);
  await canonicalDir(tauriDir);
  const config = JSON.parse(await readFile(join(tauriDir, 'tauri.conf.json'), 'utf8'));
  if (!exactVersion.test(config.version ?? '')) throw new Error('Tauri bundle version is not an exact version.');
  const requested = opts.output ?? join(tauriDir, 'target', 'release', 'bundle', 'dmg', `Solum_${config.version}_${archLabel}.dmg`);
  // Refuse existing output, even a dangling link. Do not make the parent until needed.
  if (await infoOf(requested)) throw new Error(`Output already exists: ${requested}`);
  if (!opts.tauriVersion || !exactVersion.test(opts.tauriVersion)) throw new Error('Set --tauri-cli-version to the exact installed CLI version.');
  return withStage(tauriDir, async ({ own, stage, overlay }) => {
    const tauriCmd = installedTauri(desktop, opts.tauriVersion, run);
    const archivePath = await selectedArchive(target, opts.nodeArchive);
    if (!opts.skipBuild) buildProjects(repoDir, run);
    const { dir: stagedDir, name: stagedName } = await stage();
    stageParts({ repoDir, target, archive: archivePath, into: stagedDir, run, nodeOptions: capture ? ['--capture-headers'] : [] });
    await stageSpeech({ repoDir, stagedDir, arch, run });
    const captureStage = capture ? await stageCapture({repoDir:await realpath(repoDir),stagedDir,arch,run,plan:capture,env:buildEnv}) : null;
    const expected = await resourceManifest(stagedDir);
    const overlayConfig=bundleOverlayConfig(stagedName);
    if(capture) overlayConfig.bundle.macOS={signingIdentity:'-'};
    const overlayPath = await overlay(stagedDir, overlayConfig);
    // Tauri build only .app, not Finder DMG scripting. No mutable dlx fallback.
    verifyCli(tauriCmd, opts.tauriVersion, run, desktop);
    run(tauriCmd.bin, [...tauriCmd.args, 'build', '--bundles', 'app', '--config', overlayPath], { cwd: desktop, env:buildEnv, stdio: 'inherit' });
    const appPath = join(tauriDir, 'target', 'release', 'bundle', 'macos', 'Solum.app');
    await canonicalDir(appPath);
    assertManifest(expected, await resourceManifest(join(appPath, 'Contents', 'Resources')));
    // Never modify the original built bundle after verification. An explicit
    // capture profile signs only the private DMG staging copy.
    const tempRoot = await realpath(tmpdir());
    const dmgStageDir = await mkdtemp(join(tempRoot, 'solum-dmg-stage-')); own(dmgStageDir, await infoOf(dmgStageDir));
    const stagedApp = join(dmgStageDir, 'Solum.app');
    run('ditto', [appPath, stagedApp], { stdio: 'inherit' });
    await canonicalDir(stagedApp);
    assertManifest(expected, await resourceManifest(join(stagedApp, 'Contents', 'Resources')));
    if(capture) {
      await signCaptureCopy({app:stagedApp,stage:captureStage,plan:capture,run});
      // Signing intentionally changes exactly Node and the speech executable;
      // all other resource bytes must survive the signing operation untouched.
      const signed = await resourceManifest(join(stagedApp,'Contents','Resources'));
      for(const key of ['runtime/bin/node',`speech/bin/${speechProduct}`]) expected.set(key,signed.get(key));
      assertManifest(expected,signed);
    }
    await symlink('/Applications', join(dmgStageDir, 'Applications'));
    await mkdir(dirname(requested), { recursive: true });
    const parent = await realpath(dirname(requested)), parentId = await canonicalDir(parent), dmgPath = join(parent, basename(requested));
    if (await infoOf(dmgPath)) throw new Error(`Output already exists: ${requested}`);
    const temporaryDir = await mkdtemp(join(parent, '.solum-dmg-')); own(temporaryDir, await infoOf(temporaryDir));
    const temporary = join(temporaryDir, 'image.dmg');
    run('hdiutil', buildHdiutilArgs({ volumeName: 'Solum', stagingDir: dmgStageDir, dmgPath: temporary }), { stdio: 'inherit' });
    // Confirm the completed image before any public name is created.
    await regularHash(temporary);
    run('hdiutil', ['verify', temporary], { stdio: 'inherit' });
    const { identity: tempInfo, ...verified } = await regularHash(temporary, true);
    if (!verified.size || !tempInfo?.isFile() || tempInfo.nlink !== 1n) throw new Error('hdiutil did not produce a new nonempty regular image.');
    const image = await open(temporary, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      if (!unchanged(tempInfo, await image.stat({ bigint: true }))) throw new Error('Image changed before publication.');
      await image.sync();
    } finally { await image.close(); }
    if (!same(parentId, await canonicalDir(parent)) || await realpath(dirname(requested)) !== parent) throw new Error('Output directory changed during the build.');
    // A hard link publishes the complete image atomically on the same filesystem
    // and fails with EEXIST rather than replacing any name. No rename fallback.
    if (!unchanged(tempInfo, await infoOf(temporary))) throw new Error('Image changed before publication.');
    await link(temporary, dmgPath);
    if (!same(tempInfo, await infoOf(dmgPath))) throw new Error('Published image identity changed.');
    const parentHandle = await open(parent, constants.O_RDONLY);
    try { await parentHandle.sync(); } finally { await parentHandle.close(); }
    return { appPath, ...(capture&&{appPathIsUnsignedBuild:true,capturePackage:'signed-dormant'}), dmgPath, sizeBytes: verified.size, sha256: verified.sha256 };
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildMacLocal().then(receipt => console.log(JSON.stringify(receipt, null, 2))).catch(error => {
    console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1;
  });
}
