import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { buildLinuxPackage, linuxOverlay, parseArgs } from './build-linux-package.mjs';
import { assertNoTraces, builderMarks, nodeArchiveUrl, nodeProgram, withoutBuilderPaths } from './package-parts.mjs';
import { NODE_RELEASE } from './stage-node.mjs';

const noDpkg = { skip: existsSync('/usr/bin/dpkg-deb') ? false : 'needs dpkg-deb' };
/** HOME and the folders below it are POSIX paths; the build only runs on Linux (and a Mac for the shared parts). */
const onUnix = { skip: process.platform === 'win32' && 'Only Linux makes the package' };

/** Stands in for Tauri: it puts what the overlay says into a real .deb, and into two stand-ins that can be opened as the others are. */
function fixture(t, fault = '') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'solum-package-fixture-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, content = 'x', mode = 0o644) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); chmodSync(path, mode); };
  const desktop = join(root, 'apps/desktop'), tauri = join(desktop, 'src-tauri'), cli = join(desktop, 'node_modules/.bin/tauri'), archive = join(root, 'node.tar.gz'), output = join(root, 'out');
  const bundle = join(tauri, 'target/release/bundle'), commands = [], state = {};
  put(join(tauri, 'tauri.conf.json'), JSON.stringify({ productName: 'Solum', version: '0.1.0' })); put(cli); put(archive); put(join(desktop, 'dist/index.html'), fault === 'page' ? `${root}/apps/desktop/src/main.tsx` : 'page');
  put(join(bundle, 'deb/Solum_0.0.9_amd64.deb'), 'an old one'); utimesSync(join(bundle, 'deb/Solum_0.0.9_amd64.deb'), 1, 1);
  const tauriBuild = (args, env) => {
    const { bundle: { resources, linux } } = JSON.parse(readFileSync(args.at(-1), 'utf8'));
    state.env = env;
    for (const kind of args[args.indexOf('--bundles') + 1].split(',')) {
      const data = join(root, 'data', kind), lib = join(data, 'usr/lib/Solum');
      put(join(data, 'usr/bin/solum-desktop'), fault === 'path' ? `panicked at ${root}/src/lib.rs` : 'program', 0o755);
      put(join(data, 'usr/share/applications/Solum.desktop'), '[Desktop Entry]\nExec=solum-desktop\n');
      for (const [from, to] of Object.entries(resources)) cpSync(join(tauri, from), join(lib, to), { recursive: true });
      for (const [to, from] of Object.entries(linux[kind].files)) { assert.match(to, /^\/usr\//); cpSync(from, join(data, to)); }
      if (fault === 'bytes') put(join(lib, 'daemon/daemon/dist/server.js'), 'other');
      if (fault === 'more') put(join(lib, 'daemon/more.js'));
      if (fault === 'kind') put(join(lib, 'package-kind'), 'appimage\n');
      if (fault === 'rights') chmodSync(join(lib, 'daemon'), 0o700);
      if (kind === 'appimage') put(join(lib, 'runtime/bin/node'), fault === 'node' ? '#!/bin/sh\necho v1.0.0\n' : `#!/bin/sh\n# changed by the tool\necho v${NODE_RELEASE.version}\n`, 0o755);
      if (kind === 'deb') {
        put(join(data, 'DEBIAN/control'), `Package: solum\nVersion: 0.1.0\nArchitecture: amd64\nMaintainer: solum\nDepends: ${fault === 'depends' ? 'libgtk-3-0' : [...linux.deb.depends, 'libayatana-appindicator3-1', 'libwebkit2gtk-4.1-0', 'libgtk-3-0'].join(', ')}\nDescription: Solum\n`);
        if (fault === 'script') put(join(data, 'DEBIAN/postrm'), '#!/bin/sh\n', 0o755);
        execFileSync('dpkg-deb', ['--root-owner-group', '-b', data, join(bundle, 'deb/Solum_0.1.0_amd64.deb')], { stdio: 'ignore' });
        if (fault === 'two') cpSync(join(bundle, 'deb/Solum_0.1.0_amd64.deb'), join(bundle, 'deb/Another.deb'));
      } else if (kind === 'appimage') put(join(bundle, 'appimage/Solum_0.1.0_amd64.AppImage'), `#!/bin/sh\n[ "$1" = --appimage-extract ] && cp -R '${data}' squashfs-root\n`, 0o755);
      else put(join(bundle, 'rpm/Solum-0.1.0-1.x86_64.rpm'), data);
    }
  };
  const run = (bin, args, options = {}) => {
    commands.push([bin, ...args]);
    if (bin === cli && args[0] === '--version') return 'tauri-cli 2.99.0\n';
    if (bin === cli) return tauriBuild(args, options.env);
    if (bin === 'rpm2cpio') return readFileSync(args[0]);
    if (bin === 'cpio') return cpSync(String(options.input), options.cwd, { recursive: true });
    const script = bin === process.execPath && args[0].split('/').at(-1);
    if (script === 'stage-node.mjs') { put(join(args[3], 'bin/node'), `#!/bin/sh\necho v${NODE_RELEASE.version}\n`, 0o755); put(join(args[3], 'LICENSE')); put(join(args[3], 'runtime.json'), '{}'); return; }
    if (script === 'stage-daemon.mjs') { put(join(args[1], 'daemon/dist/server.js'), 'server'); return; }
    if (script === 'stage-licenses.mjs') {
      put(join(args[1], 'OFL-Inter.txt'), 'Copyright (c) 2016 The Inter Project Authors\nSIL OPEN FONT LICENSE Version 1.1\n');
      put(join(args[1], 'OFL-Pretendard.txt'), 'Copyright (c) 2021, Kil Hyung-jin\nSIL OPEN FONT LICENSE Version 1.1\n');
      put(join(args[1], 'third-party-notices.json'), JSON.stringify({ texts: { a: 'SIL OPEN FONT LICENSE Version 1.1', b: 'SIL OPEN FONT LICENSE Version 1.1' }, groups: [{ id: 'fonts', components: [{ name: 'Inter', text: 'a' }, { name: 'Pretendard', text: 'b' }] }, { id: 'node' }, { id: 'web' }, { id: 'rust' }, { id: 'daemon' }] }));
      return;
    }
    if (bin === 'pnpm') return;
    return execFileSync(bin, args, options);
  };
  const build = (more = [], rest = {}) => buildLinuxPackage({ argv: ['--output', output, '--node-archive', archive, '--tauri-cli-version', '2.99.0', ...more], env: { HOME: '/home/builder', PATH: process.env.PATH }, repoDir: root, platform: 'linux', arch: 'x64', run, ...rest });
  const clean = () => {
    assert.deepEqual(readdirSync(tauri).filter(name => name.startsWith('.solum-local-')), []);
    assert.deepEqual(readdirSync(root).filter(name => name.startsWith('.solum-packages-')), []);
  };
  return { root, tauri, output, commands, state, build, clean };
}

test('each kind has the app, Node and solumd in its place, and says what it is', noDpkg, async t => {
  const { root, output, commands, state, build, clean } = fixture(t), kinds = ['deb', 'appimage', 'rpm'];
  const { version, packages } = await build(['--kinds', kinds.join(',')]);
  assert.equal(version, '0.1.0');
  assert.deepEqual(packages.map(({ name, platform, package: kind }) => [name, platform, kind]), [
    ['Solum_0.1.0_amd64.deb', 'linux-x64', 'deb'], ['Solum_0.1.0_amd64.AppImage', 'linux-x64', 'appimage'], ['Solum-0.1.0-1.x86_64.rpm', 'linux-x64', 'rpm'],
  ]);
  for (const { name, sha256, size } of packages) { assert.match(sha256, /^[a-f0-9]{64}$/); assert.equal(statSync(join(output, name)).size, size); }
  assert.deepEqual(readdirSync(output).length, 3);
  assert.equal(statSync(join(output, 'Solum_0.1.0_amd64.AppImage')).mode & 0o777, 0o755);
  assert.deepEqual(commands.filter(([bin]) => bin.endsWith('tauri') || bin === 'pnpm').map(args => args.slice(1, 4)), [['--version'], ['--recursive', '--filter', '@solum/core'], ['--version'], ['build', '--bundles', 'deb,appimage,rpm']]);
  // As dpkg would install it.
  const installed = join(root, 'installed');
  execFileSync('dpkg-deb', ['-x', join(output, packages[0].name), installed]);
  for (const path of ['usr/bin/solum-desktop', 'usr/lib/Solum/runtime/bin/node', 'usr/lib/Solum/daemon/daemon/dist/server.js', 'usr/lib/Solum/licenses/OFL-Inter.txt', 'usr/lib/Solum/licenses/OFL-Pretendard.txt', 'usr/lib/Solum/licenses/third-party-notices.json']) assert.ok(existsSync(join(installed, path)), path);
  assert.equal(readFileSync(join(installed, 'usr/lib/Solum/package-kind'), 'utf8'), 'deb\n');
  // The tools of the AppImage need no FUSE and leave Node whole. Cargo writes no path of this computer.
  assert.equal(state.env.APPIMAGE_EXTRACT_AND_RUN, '1'); assert.equal(state.env.NO_STRIP, '1');
  assert.ok(state.env.CARGO_ENCODED_RUSTFLAGS.includes(`--remap-path-prefix=${root}=/solum`));
  clean();
  await assert.rejects(build(), /already exists/);
});
for (const [fault, says] of [
  ['bytes', /does not match staging: daemon\/daemon\/dist\/server\.js/], ['more', /manifest does not match/], ['kind', /does not say what kind/],
  ['rights', /Wrong rights in the package: lib\/Solum\/daemon/], ['depends', /does not ask for: libwebkit2gtk-4\.1-0, libayatana-appindicator3-1, libsecret-tools/],
  ['script', /scripts of its own: postrm/], ['path', /usr\/bin\/solum-desktop: the computer that built it/], ['page', /index\.html: the computer that built it/],
  ['two', /one new deb and found 2/], ['node', /Node in the appimage does not start/],
]) test(`gives nothing out when a package is wrong: ${fault}`, noDpkg, async t => {
  const { output, build, clean } = fixture(t, fault);
  await assert.rejects(build(), says);
  assert.equal(existsSync(output), false);
  clean();
});
test('only on Linux on x64, one at a time, with known arguments', async t => {
  const { tauri, build } = fixture(t);
  await assert.rejects(build([], { platform: 'darwin' }), /Linux/);
  await assert.rejects(build([], { arch: 'arm64' }), /x64/);
  await assert.rejects(build(['--tauri-cli-version', '2.98.0']), /version mismatch/);
  await assert.rejects(build(['--node-archive', '/nonexistent-fixture']), /pinned Node archive/);
  mkdirSync(join(tauri, '.solum-local-build.lock'));
  await assert.rejects(build(), /stale lock/);
  assert.ok(existsSync(join(tauri, '.solum-local-build.lock')));
  assert.deepEqual(parseArgs(['--output', '/tmp/x'], {}).kinds, ['deb', 'appimage']);
  for (const argv of [[], ['--output'], ['--output', '/tmp/x', '--kinds', 'snap'], ['--output', '/tmp/x', '--unknown']]) assert.throws(() => parseArgs(argv, {}));
});
test('the overlay gives every kind its own word', () => {
  const { bundle } = linuxOverlay('.stage', 'Solum', ['deb', 'appimage'], kind => `/stage/kinds/${kind}`);
  assert.deepEqual(bundle, { resources: { '.stage/runtime': 'runtime', '.stage/daemon': 'daemon', '.stage/licenses': 'licenses' }, linux: {
    deb: { files: { '/usr/lib/Solum/package-kind': '/stage/kinds/deb' }, depends: ['libsecret-tools'] },
    appimage: { files: { '/usr/lib/Solum/package-kind': '/stage/kinds/appimage' } },
  } });
});
test('the names of Node for each system', () => {
  assert.match(nodeArchiveUrl('linux-x64'), /-linux-x64\.tar\.gz$/); assert.match(nodeArchiveUrl('win-x64'), /-win-x64\.zip$/);
  assert.equal(nodeProgram('win-x64'), 'runtime/bin/node.exe'); assert.equal(nodeProgram('linux-x64'), 'runtime/bin/node');
});
test('flags for Rust that were there stay, and the narrower folder wins', onUnix, () => {
  const flags = env => withoutBuilderPaths(env, '/home/me/solum').CARGO_ENCODED_RUSTFLAGS.split('\x1f');
  assert.deepEqual(flags({ HOME: '/home/me', RUSTFLAGS: '-C  debuginfo=0' }), ['-C', 'debuginfo=0', '--remap-path-prefix=/home/me=/build', '--remap-path-prefix=/home/me/solum=/solum', '--remap-path-prefix=/home/me/.cargo=/cargo', '--remap-path-prefix=/home/me/.rustup=/rustup']);
  assert.equal(flags({ HOME: '/home/me', CARGO_ENCODED_RUSTFLAGS: '-Ctarget-cpu=x86-64', RUSTFLAGS: 'ignored' })[0], '-Ctarget-cpu=x86-64');
  assert.equal(withoutBuilderPaths({ RUSTFLAGS: '-x' }, '/r').RUSTFLAGS, undefined);
});
test('finds the computer that built it everywhere, and other home folders and keys in our own files', onUnix, async t => {
  const root = mkdtempSync(join(tmpdir(), 'solum-traces-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const marks = builderMarks({ HOME: '/home/홍길동', RUNNER_TEMP: '/work/_temp' }, '/srv/solum', 'fv-az123-4');
  assert.deepEqual(marks, ['/srv/solum', '/home/홍길동/.cargo', '/home/홍길동/.rustup', '/work/_temp', '.solum-local-stage-', '/home/홍길동/', 'fv-az123-4']);
  // Root and a short name of a computer would be found in every program.
  assert.deepEqual(builderMarks({ HOME: '/root' }, '/srv/solum', 'vm'), ['/srv/solum', '/root/.cargo', '/root/.rustup', '.solum-local-stage-']);
  const look = async (text, name = 'ours') => { writeFileSync(join(root, name), text); try { await assertNoTraces(root, marks, file => file === 'ours'); } finally { rmSync(join(root, name)); } };
  const key = `-----BEGIN PRIVATE KEY-----\n${'A'.repeat(64)}`;
  for (const text of ['GET /api/home/turns/1', '~/.solum', 'task-abcdefghijklmnopqrstuvwx', '-----BEGIN PRIVATE KEY-----"', '/home/', 'C:\\Users\\']) await look(text);
  for (const text of [`\0\0/home/홍길동/x`, 'host fv-az123-4', '/srv/solum/src']) for (const name of ['ours', 'node']) await assert.rejects(look(text, name), /computer that built it/);
  for (const text of ['at /home/somebody/x', '"/Users/some.body/x"', 'C:\\Users\\some\\x', 'C:\\\\Users\\\\some\\\\x']) { await assert.rejects(look(text), /ours: a home folder/); await look(text, 'node'); }
  for (const text of [`sk-${'a1'.repeat(12)}`, `ghp_${'A'.repeat(36)}`, key]) await assert.rejects(look(text), error => /ours: a key/.test(error.message) && !error.message.includes(text));
  symlinkSync('/srv/solum/target', join(root, 'link'));
  await assert.rejects(look('fine'), /link: the computer/);
});
