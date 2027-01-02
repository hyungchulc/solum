import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildMacLocal, buildHdiutilArgs, bundleOverlayConfig, captureSigningPlan, dmgArchLabel, macTargetForArch, nodeArchiveUrl, parseArgs, resolveTauriCommand } from './build-mac-local.mjs';
import { verifyMachO } from './capture-signed-stage.mjs';

test('architecture and pinned archive', () => {
  assert.equal(macTargetForArch('arm64'), 'darwin-arm64'); assert.equal(macTargetForArch('x64'), 'darwin-x64');
  assert.equal(dmgArchLabel('arm64'), 'aarch64'); assert.equal(dmgArchLabel('x64'), 'x64');
  assert.throws(() => macTargetForArch('ia32')); assert.throws(() => dmgArchLabel('ia32'));
  assert.match(nodeArchiveUrl('darwin-arm64'), /^https:\/\/nodejs\.org\/dist\/v24\.\d+\.\d+\/node-v24\.\d+\.\d+-darwin-arm64\.tar\.gz$/);
  assert.throws(() => nodeArchiveUrl('linux-x64'));
});
test('overlay and headless hdiutil args do not overwrite', () => {
  assert.deepEqual(bundleOverlayConfig('.unique'), { bundle: { resources: { '.unique/runtime': 'runtime', '.unique/daemon': 'daemon', '.unique/licenses': 'licenses', '.unique/speech': 'speech', '.unique/capture': 'capture' } } });
  assert.deepEqual(buildHdiutilArgs({ stagingDir: '/tmp/stage', dmgPath: '/tmp/image.dmg' }), ['create', '-volname', 'Solum', '-srcfolder', '/tmp/stage', '-format', 'UDZO', '/tmp/image.dmg']);
  assert.throws(() => buildHdiutilArgs({ stagingDir: '', dmgPath: '/tmp/image.dmg' }));
});
test('requires an installed Tauri CLI; no implicit dlx', () => {
  assert.deepEqual(resolveTauriCommand({ localBin: '/local/tauri', hasCargoTauri: true }), { bin: '/local/tauri', args: [] });
  assert.deepEqual(resolveTauriCommand({ hasCargoTauri: true }), { bin: 'cargo', args: ['tauri'] });
  assert.throws(() => resolveTauriCommand(), /no automatic download/);
  assert.equal(parseArgs(['--output', '/tmp/out.dmg', '--node-archive', '/tmp/node.tar.gz', '--skip-build', '--tauri-cli-version', '2.99.0'], {}).tauriVersion, '2.99.0');
  assert.throws(() => parseArgs(['--output', '--skip-build'], {}));
  assert.throws(() => parseArgs(['--unknown'], {}));
});

function helperBytes(arch = 'arm64') {
  const bytes = Buffer.alloc(32);
  bytes.writeUInt32LE(0xfeedfacf, 0);
  bytes.writeUInt32LE(arch === 'arm64' ? 0x0100000c : 0x01000007, 4);
  bytes.writeUInt32LE(2, 12);
  return bytes;
}
test('the header of a helper must match the selected architecture and file type', () => {
  verifyMachO(helperBytes(), 'arm64');
  verifyMachO(helperBytes('x64'), 'x64');
  assert.throws(() => verifyMachO(helperBytes('x64'), 'arm64'), /selected architecture/);
  assert.throws(() => verifyMachO(Buffer.alloc(32), 'arm64'), /Mach-O/);
  assert.throws(() => verifyMachO(helperBytes().subarray(0, 20), 'arm64'), /Mach-O/);
  const library = helperBytes(); library.writeUInt32LE(6, 12);
  assert.throws(() => verifyMachO(library, 'arm64'), /Mach-O/);
});

// The package is made on a Mac alone. What it is made of here has links and modes that Windows does not have.
const onUnix = { skip: process.platform === 'win32' && 'Only a Mac makes the package' };
function fixture(t, variant = '') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'solum-release-fixture-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tauri = join(root, 'apps/desktop/src-tauri'), desktop = dirname(tauri), app = join(tauri, 'target/release/bundle/macos/Solum.app'), resources = join(app, 'Contents/Resources');
  const output = join(root, 'result.dmg'), archive = join(root, 'archive'), cli = join(desktop, 'node_modules/.bin/tauri'), commands = [];
  const put = (path, content = 'x', mode = 0o600) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content, { mode }); chmodSync(path, mode); };
  put(join(tauri, 'tauri.conf.json'), JSON.stringify({ version: '0.1.0' })); put(archive); put(cli);
  const legacy = join(tauri, '.staged-resources/keep'); put(legacy, 'prior staging');
  const overlay = join(tauri, 'tauri.local-bundle.generated.json'); put(overlay, 'prior overlay');
  const sentinel = join(root, 'sentinel'); put(sentinel, 'untouched');
  const run = (bin, args, options) => {
    commands.push([bin, ...args]);
    if (bin === "pnpm") return;
    if (bin === cli && args[0] === '--version') return variant === 'cli-version' ? 'tauri-cli 2.98.0\n' : 'tauri-cli 2.99.0\n';
    if (bin === process.execPath && args[0].endsWith('stage-node.mjs')) {
      if (variant === 'stage-error') throw Error('fake invalid archive');
      if (variant === 'stage-replaced') { const original = dirname(args[3]); renameSync(original, join(root, 'saved-owned-stage')); put(join(original, 'other-owner'), 'not ours'); throw Error('fake staging replacement'); }
      const staged = args[3]; put(join(staged, 'bin/node'), 'synthetic runtime', 0o755); put(join(staged, 'runtime.json'), '{}'); put(join(staged, 'LICENSE'), 'synthetic license'); return;
    }
    if (bin === process.execPath && args[0].endsWith('stage-daemon.mjs')) { put(join(args[1], 'daemon/dist/server.js'), 'synthetic daemon'); put(join(args[1], 'LICENSE'), 'license'); return; }
    if (bin === process.execPath && args[0].endsWith('stage-licenses.mjs')) {
      put(join(args[1], 'OFL-Inter.txt'), 'Copyright (c) 2016 The Inter Project Authors\nSIL OPEN FONT LICENSE Version 1.1\n');
      put(join(args[1], 'OFL-Pretendard.txt'), 'Copyright (c) 2021, Kil Hyung-jin\nSIL OPEN FONT LICENSE Version 1.1\n');
      put(join(args[1], 'third-party-notices.json'), JSON.stringify({ texts: { a: 'SIL OPEN FONT LICENSE Version 1.1', b: 'SIL OPEN FONT LICENSE Version 1.1' }, groups: [{ id: 'fonts', components: [{ name: 'Inter', text: 'a' }, { name: 'Pretendard', text: 'b' }] }, { id: 'node' }, { id: 'web' }, { id: 'rust' }, { id: 'daemon' }] }));
      return;
    }
    if (bin === 'swift' && args[0] === 'build') {
      const scratch = args[args.indexOf('--scratch-path') + 1], out = join(scratch, 'release'), product = args[args.indexOf('--product') + 1];
      const name = { 'solum-local-speech-file': 'speech', 'solum-native-capture': 'capture' }[product];
      assert.ok(args[args.indexOf('--package-path') + 1].endsWith(`native/macos-${name}`));
      assert.ok(args.includes('--disable-automatic-resolution'));
      assert.ok(args.includes('arm64-apple-macosx14.0'));
      if (variant === `${name}-build`) throw Error('fake Swift failure');
      if (args.includes('--show-bin-path')) return (variant === `${name}-escape` ? root : out) + '\n';
      if (variant === `${name}-missing`) { mkdirSync(out); return; }
      put(join(out, product), helperBytes(variant === `${name}-arch` ? 'x64' : 'arm64'), 0o700);
      return;
    }
    if (bin === '/usr/bin/clang') {
      assert.ok(args.at(-1).endsWith('/verify-signature'));
      put(args.at(-1),helperBytes(),0o700);return;
    }
    if (bin === '/usr/bin/codesign') {
      assert.ok(!args.includes('--deep')||args.includes('--verify'));
      if(args.includes('--sign')) {
        assert.equal(args[args.indexOf('--sign')+1],'A'.repeat(40));
        assert.ok(args.includes('runtime,library'));assert.ok(args.at(-1).includes('solum-dmg-stage-'));
        if(args.includes('dev.solum.app.capture-runtime'))assert.ok(readFileSync(args[args.indexOf('--entitlements')+1],'utf8').includes('allow-jit'));
      }
      if(variant==='capture-sign-failure')throw Error('fake codesign refusal');
      return;
    }
    if(bin.endsWith('/verify-signature')) {
      if(variant==='capture-static-refusal')throw Error('fake hardened verification refusal');
      assert.match(args[1],/ABCDE12345/);return;
    }
    if (bin === cli && args[0] === 'build') {
      const config = JSON.parse(readFileSync(args.at(-1), 'utf8'));
      if(config.bundle.macOS) {
        assert.equal(config.bundle.macOS.signingIdentity,'-');
        assert.ok(!options.env.APPLE_SIGNING_IDENTITY);
      }
      mkdirSync(resources, { recursive: true });
      for (const [source, dest] of Object.entries(config.bundle.resources)) cpSync(join(tauri, source), join(resources, dest), { recursive: true });
      if (variant === 'speech-bundle') chmodSync(join(resources, 'speech/bin/solum-local-speech-file'), 0o600);
      if (variant === 'capture-bundle') rmSync(join(resources, 'capture/bin/solum-native-meeting'));
      if (variant === 'bad-bytes') put(join(resources, 'daemon/daemon/dist/server.js'), 'wrong');
      if (variant === 'bad-link') { rmSync(join(resources, 'runtime/bin/node')); symlinkSync(sentinel, join(resources, 'runtime/bin/node')); }
      if (variant === 'bad-mode') chmodSync(join(resources, 'runtime/bin/node'), 0o600);
      if (variant === 'extra-file') put(join(resources, 'daemon/extra'), 'not staged');
      return;
    }
    if (bin === 'ditto') { cpSync(args[0], args[1], { recursive: true }); if (variant === 'bad-copy') put(join(args[1], 'Contents/Resources/daemon/daemon/dist/server.js'), 'wrong'); return; }
    if (bin === 'hdiutil' && args[0] === 'create') {
      assert.ok(!args.includes('-ov')); assert.notEqual(args.at(-1), output);
      put(args.at(-1), variant === 'image-failure' ? 'partial' : 'synthetic image');
      if (variant === 'image-failure') throw Error('fake hdiutil failure');
      if (variant === 'output-race') put(output, 'other writer');
      return;
    }
    if (bin === 'hdiutil' && args[0] === 'verify') { if (variant === 'verify-failure') throw Error('fake verify failure'); return; }
    throw Error('Unexpected command in fake build: ' + bin);
  };
  const build = (skipBuild = true, env = {}, extra = []) => buildMacLocal({ argv: [...extra,...(skipBuild ? ['--skip-build'] : []), '--node-archive', archive, '--output', output, '--tauri-cli-version', '2.99.0'], env, repoDir: root, platform: 'darwin', arch: 'arm64', run });
  const preserved = () => {
    assert.equal(readFileSync(legacy, 'utf8'), 'prior staging'); assert.equal(readFileSync(overlay, 'utf8'), 'prior overlay');
    assert.equal(readFileSync(sentinel, 'utf8'), 'untouched'); assert.equal(statSync(sentinel).mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(tauri).filter(name => name.startsWith('.solum-local-')), []);
    assert.deepEqual(readdirSync(root).filter(name => name.startsWith('.solum-dmg-')), []);
  };
  return { root, tauri, output, build, preserved, commands, put };
}

test('capture signing plan is exact, local/production mutually exclusive and requires explicit pin', () => {
  const local = { SOLUM_CAPTURE_LOCAL_DEVELOPMENT_TEAM_ID: 'ABCDE12345' };
  const release = { SOLUM_CAPTURE_SIGNING_TEAM_ID: 'ABCDE12345' };
  assert.equal(captureSigningPlan({}), null);
  assert.equal(captureSigningPlan(local).profile, 'local-development');
  assert.equal(captureSigningPlan(release).profile, 'developer-id');
  assert.deepEqual(captureSigningPlan(local).code, [
    { path: 'Contents/Resources/runtime/bin/node', identifier: 'dev.solum.app.capture-runtime' },
    { path: 'Contents/Resources/capture/bin/solum-native-screen', identifier: 'dev.solum.app.capture-helper' },
    { path: 'Contents/Resources/capture/bin/solum-native-meeting', identifier: 'dev.solum.app.meeting-helper' },
    { path: 'Contents/Resources/speech/bin/solum-local-speech-file', identifier: 'dev.solum.app.local-speech' },
    { path: '.', identifier: 'dev.solum.app' },
  ]);
  assert.equal(JSON.stringify(captureSigningPlan(local)).includes('ABCDE12345'), false);
  assert.throws(() => captureSigningPlan({ ...local, ...release }), /exactly one/);
  for (const value of ['', 'adhoc', 'AAAAA1234"', 'AAAAA1234\n', 'aaaaa12345'])
    assert.throws(() => captureSigningPlan({ SOLUM_CAPTURE_LOCAL_DEVELOPMENT_TEAM_ID: value }), /exactly one/);
});
test('capture signing profiles are never used without the exact certificate', onUnix, async t => {
  const f = fixture(t);
  for (const env of [
    { SOLUM_CAPTURE_LOCAL_DEVELOPMENT_TEAM_ID: 'ABCDE12345' },
    { SOLUM_CAPTURE_SIGNING_TEAM_ID: 'ABCDE12345' },
  ]) {
    await assert.rejects(f.build(true, env), /exact certificate SHA-1/);
    assert.deepEqual(f.commands, []);
    assert.equal(existsSync(f.output), false);
    f.preserved();
  }
});

test('fake success: verifies staged resources, stages image privately, publishes without overwrite', onUnix, async t => {
  const f = fixture(t), receipt = await f.build();
  assert.equal(readFileSync(f.output, 'utf8'), 'synthetic image'); assert.equal(receipt.dmgPath, f.output); assert.equal(receipt.sizeBytes, 15); assert.match(receipt.sha256, /^[a-f0-9]{64}$/);
  assert.ok(f.commands.some(([bin, op]) => bin === 'hdiutil' && op === 'verify'));
  // The helpers that record the screen and a call are in every build, also in one without a team signature. macOS mixes up two processes of one file.
  const capture = join(f.tauri, 'target/release/bundle/macos/Solum.app/Contents/Resources/capture/bin');
  assert.deepEqual(readdirSync(capture).sort(), ['solum-native-meeting', 'solum-native-screen']);
  for (const file of readdirSync(capture)) { const { mode, nlink } = statSync(join(capture, file)); assert.deepEqual([mode & 0o777, nlink], [0o755, 1]); }
  f.preserved();
});
test('initial local app build selects only bundled desktop/core/daemon projects', onUnix, async t => {
  const f = fixture(t);
  await f.build(false);
  assert.deepEqual(f.commands.filter(([bin]) => bin === "pnpm"), [
    ["pnpm", "--recursive", "--filter", "@solum/core", "--filter", "@solum/daemon", "--filter", "@solum/desktop", "build"],
  ]);
  assert.equal(f.commands.some(command => command.includes("@solum/website")), false);
  f.preserved();
});
for (const [variant, pattern] of [ ['speech-build', /fake Swift failure/], ['speech-escape', /escaped private staging/], ['speech-missing', /canonical executable/], ['speech-arch', /selected architecture/], ['speech-bundle', /speech helper is missing or invalid/], ['capture-build', /fake Swift failure/], ['capture-escape', /escaped private staging/], ['capture-missing', /canonical executable capture/], ['capture-arch', /selected architecture/], ['capture-bundle', /capture helper is missing or invalid/], ['stage-error', /fake invalid archive/], ['cli-version', /version mismatch/], ['bad-bytes', /does not match/], ['bad-link', /canonical regular/], ['bad-mode', /missing or invalid/], ['extra-file', /manifest does not match/], ['bad-copy', /does not match/], ['image-failure', /fake hdiutil failure/], ['verify-failure', /fake verify failure/], ['output-race', /EEXIST/] ]) {
  test(`fake failure: ${variant} preserves existing work and never publishes a partial image`, onUnix, async t => {
    const f = fixture(t, variant); await assert.rejects(f.build(), pattern);
    if (variant === 'output-race') assert.equal(readFileSync(f.output, 'utf8'), 'other writer'); else assert.equal(existsSync(f.output), false);
    f.preserved();
  });
}
test('existing output (including dangling link) and pre-existing build lock refuse before commands', onUnix, async t => {
  const f = fixture(t); f.put(f.output, 'existing'); await assert.rejects(f.build(), /already exists/); assert.equal(readFileSync(f.output, 'utf8'), 'existing');
  rmSync(f.output); symlinkSync(join(f.root, 'missing'), f.output); await assert.rejects(f.build(), /already exists/); rmSync(f.output);
  const lock = join(f.tauri, '.solum-local-build.lock'); f.put(join(lock, 'owner'), 'prior owner'); await assert.rejects(f.build(), /stale lock/);
  assert.equal(readFileSync(join(lock, 'owner'), 'utf8'), 'prior owner'); assert.equal(f.commands.length, 0);
});
test('cleanup does not remove a replaced staging directory', onUnix, async t => {
  const f = fixture(t, 'stage-replaced'); await assert.rejects(f.build(), /fake staging replacement/);
  const paths = readdirSync(f.tauri).filter(name => name.startsWith('.solum-local-stage-'));
  assert.equal(paths.length, 1); assert.equal(readFileSync(join(f.tauri, paths[0], 'other-owner'), 'utf8'), 'not ours');
  assert.equal(existsSync(join(f.tauri, '.solum-local-build.lock')), false); assert.equal(existsSync(f.output), false);
});
test('entry guard follows an invocation alias instead of silently succeeding', onUnix, t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'solum-entry-alias-'))); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const alias = join(dir, 'alias.mjs'); symlinkSync(fileURLToPath(new URL('./build-mac-local.mjs', import.meta.url)), alias);
  const result = spawnSync(process.execPath, [alias, '--unknown'], { encoding: 'utf8' });
  assert.equal(result.status, 1); assert.match(result.stderr, /Unknown argument|must be run on macOS/);
});

const signedEnv={SOLUM_CAPTURE_LOCAL_DEVELOPMENT_TEAM_ID:'ABCDE12345',APPLE_SIGNING_IDENTITY:'not selected'};
const signedArgs=['--capture-identity','A'.repeat(40)];
test('explicit signed package fake: exact nested roles, outer last, verified before image',onUnix, async t=>{
  const f=fixture(t), receipt=await f.build(false,signedEnv,signedArgs);
  assert.equal(receipt.capturePackage,'team-signed');
  assert.equal(receipt.appPathIsUnsignedBuild,true);
  const signatures=f.commands.filter(c=>c[0]==='/usr/bin/codesign'&&c.includes('--sign'));
  assert.deepEqual(signatures.map(c=>c[c.indexOf('--identifier')+1]),[
    'dev.solum.app.capture-runtime','dev.solum.app.capture-helper','dev.solum.app.meeting-helper','dev.solum.app.local-speech','dev.solum.app']);
  // Without them the signed app gets no microphone, no Notes and no Contacts, and macOS asks nobody. The helpers get none.
  const entitlements=signatures.map(c=>c.includes('--entitlements')&&c[c.indexOf('--entitlements')+1]);
  assert.deepEqual(entitlements.slice(1,-1),[false,false,false]);
  assert.equal(entitlements.at(-1),fileURLToPath(new URL('../apps/desktop/src-tauri/Entitlements.plist',import.meta.url)));
  assert.ok(f.commands.indexOf(signatures.at(-1))<f.commands.findIndex(c=>c[0]==='hdiutil'));
  const checks=f.commands.filter(c=>c[0]==='/usr/bin/codesign'&&c.includes('-R'));
  const verifications=f.commands.filter(c=>c[0].endsWith('/verify-signature'));
  assert.equal(checks.length,9);
  assert.equal(verifications.length,9);
  for(const [i,check] of checks.entries()) {
    const [,target,requirement]=verifications[i];
    assert.match(requirement,/^anchor apple generic and identifier "dev\.solum\.app/);
    assert.ok(requirement.endsWith(' and certificate leaf = H"'+signedArgs[1]+'"'));
    assert.deepEqual(check.slice(1),['--verify','--strict','-R','='+requirement,target]);
  }
  f.preserved();
});
for(const variant of ['capture-sign-failure','capture-static-refusal'])test('signed package refusal '+variant,onUnix, async t=>{
  const f=fixture(t,variant);await assert.rejects(f.build(false,signedEnv,signedArgs));
  assert.equal(existsSync(f.output),false);assert.ok(!f.commands.some(c=>c[0]==='hdiutil'));f.preserved();
});
test('explicit certificate required, no skip-build or identity-only selection',onUnix, async t=>{
  const f=fixture(t);
  await assert.rejects(f.build(true,signedEnv,signedArgs),/fresh build/);
  await assert.rejects(f.build(false,{},signedArgs),/explicit capture signing profile/);
  await assert.rejects(f.build(false,signedEnv,['--capture-identity','-']),/exact certificate SHA-1/);
  assert.deepEqual(f.commands,[]);
});
