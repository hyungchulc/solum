import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildHdiutilArgs,
  bundleOverlayConfig,
  dmgArchLabel,
  macTargetForArch,
  nodeArchiveUrl,
  parseArgs,
  resolveTauriCommand,
} from './build-mac-local.mjs';

test('macTargetForArch and dmgArchLabel map supported macOS architectures', () => {
  assert.equal(macTargetForArch('arm64'), 'darwin-arm64');
  assert.equal(macTargetForArch('x64'), 'darwin-x64');
  assert.equal(dmgArchLabel('arm64'), 'aarch64');
  assert.equal(dmgArchLabel('x64'), 'x64');
  assert.throws(() => macTargetForArch('ia32'));
  assert.throws(() => dmgArchLabel('ia32'));
});

test('nodeArchiveUrl returns official pinned Node release tarball URL', () => {
  const url = nodeArchiveUrl('darwin-arm64');
  assert.match(url, /^https:\/\/nodejs\.org\/dist\/v24\.\d+\.\d+\/node-v24\.\d+\.\d+-darwin-arm64\.tar\.gz$/);
  assert.throws(() => nodeArchiveUrl('linux-x64'));
});

test('bundleOverlayConfig maps staged runtime and daemon into app Resources', () => {
  const cfg = bundleOverlayConfig('.staged-resources');
  assert.deepEqual(cfg, {
    bundle: {
      resources: {
        '.staged-resources/runtime': 'runtime',
        '.staged-resources/daemon': 'daemon',
      },
    },
  });
});

test('buildHdiutilArgs builds a headless UDZO hdiutil command without Finder AppleScript', () => {
  assert.deepEqual(
    buildHdiutilArgs({ volumeName: 'Solum', stagingDir: '/tmp/stage', dmgPath: '/tmp/Solum.dmg' }),
    ['create', '-volname', 'Solum', '-srcfolder', '/tmp/stage', '-ov', '-format', 'UDZO', '/tmp/Solum.dmg'],
  );
  assert.throws(() => buildHdiutilArgs({ stagingDir: '', dmgPath: '/tmp/Solum.dmg' }));
});

test('parseArgs handles output, node-archive, and skip-build flags', () => {
  const parsed = parseArgs(['--output', '/tmp/out.dmg', '--node-archive', '/tmp/node.tar.gz', '--skip-build']);
  assert.equal(parsed.output, '/tmp/out.dmg');
  assert.equal(parsed.nodeArchive, '/tmp/node.tar.gz');
  assert.equal(parsed.skipBuild, true);
  assert.throws(() => parseArgs(['--unknown']));
});

test('resolveTauriCommand prefers local bin, then cargo tauri, then pnpm dlx', () => {
  assert.deepEqual(resolveTauriCommand({ hasLocalBin: true, hasCargoTauri: true }), {
    bin: 'pnpm',
    args: ['--filter', '@solum/desktop', 'exec', 'tauri'],
  });
  assert.deepEqual(resolveTauriCommand({ hasLocalBin: false, hasCargoTauri: true }), {
    bin: 'cargo',
    args: ['tauri'],
  });
  assert.deepEqual(resolveTauriCommand({ hasLocalBin: false, hasCargoTauri: false }), {
    bin: 'pnpm',
    args: ['dlx', '@tauri-apps/cli@^2'],
  });
});
