import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { buildLinuxLocal, parseArgs } from './build-linux-local.mjs';

const onUnix = { skip: process.platform === 'win32' && 'Only Linux makes the package' };

function fixture(t, fail = '') {
  const root = mkdtempSync(join(tmpdir(), 'solum-linux-fixture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, content = 'x', mode = 0o600) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); chmodSync(path, mode); };
  const tauri = join(root, 'apps/desktop/src-tauri'), archive = join(root, 'node.tar.gz'), output = join(root, 'out'), commands = [];
  put(join(tauri, 'tauri.conf.json'), JSON.stringify({ productName: 'Solum' })); put(join(root, 'LICENSE')); put(archive);
  const run = (command, args) => {
    const name = args[0]?.split('/').at(-1);
    commands.push([command === process.execPath ? name : command, ...args.slice(command === process.execPath ? 1 : 0)]);
    if (name === fail) throw new Error('fixture failure');
    if (command === 'cargo') put(join(tauri, 'target/release/solum-desktop'), 'app');
    if (name === 'stage-node.mjs') { put(join(args.at(-1), 'bin/node'), 'node', 0o755); chmodSync(args.at(-1), 0o700); }
    if (name === 'stage-daemon.mjs') { put(join(args.at(-1), 'daemon/dist/server.js'), 'server'); chmodSync(args.at(-1), 0o700); }
    if (name === 'stage-licenses.mjs') { put(join(args.at(-1), 'OFL-Inter.txt'), 'Inter'); put(join(args.at(-1), 'OFL-Pretendard.txt'), 'Pretendard'); put(join(args.at(-1), 'third-party-notices.json'), '{}'); chmodSync(args.at(-1), 0o700); }
  };
  const build = (more = [], rest = {}) => buildLinuxLocal({ argv: ['--output', output, '--node-archive', archive, ...more], env: {}, repoDir: root, platform: 'linux', arch: 'x64', run, ...rest });
  return { root, output, archive, commands, build };
}

test('the app finds its Node and its solumd beside it, and everybody can read them', onUnix, async t => {
  const { output, commands, build } = fixture(t);
  assert.deepEqual(await build(), { app: join(output, 'usr/bin/solum-desktop') });
  const lib = join(output, 'usr/lib/Solum');
  assert.equal(readFileSync(join(lib, 'runtime/bin/node'), 'utf8'), 'node');
  assert.equal(readFileSync(join(lib, 'daemon/daemon/dist/server.js'), 'utf8'), 'server');
  for (const path of [output, lib, join(lib, 'runtime'), join(lib, 'daemon'), join(lib, 'licenses'), join(output, 'usr/bin/solum-desktop')]) assert.equal(statSync(path).mode & 0o777, 0o755, path);
  assert.deepEqual(commands.map(([command]) => command), ['pnpm', 'cargo', 'stage-node.mjs', 'stage-daemon.mjs', 'stage-licenses.mjs']);
  assert.deepEqual(commands[1].slice(1), ['build', '--release', '--locked', '--features', 'tauri/custom-protocol']);
});
test('leaves out the build of the packages when asked to, and never writes over something that is there', onUnix, async t => {
  const { root, output, commands, build } = fixture(t);
  await build(['--skip-build', '--jobs', '3']);
  assert.deepEqual(commands[0].slice(-2), ['--jobs', '3']);
  await assert.rejects(build(), /already exists/);
  assert.equal(readdirSync(root).filter(name => name.startsWith('.solum-linux-')).length, 0);
  assert.equal(existsSync(output), true);
});
test('a failure leaves no half of a folder', onUnix, async t => {
  const { root, output, build } = fixture(t, 'stage-daemon.mjs');
  await assert.rejects(build(), /fixture failure/);
  assert.equal(existsSync(output), false);
  assert.equal(readdirSync(root).filter(name => name.startsWith('.solum-linux-')).length, 0);
});
test('only on Linux on x64, with known arguments and an archive', onUnix, async t => {
  const { root, build } = fixture(t);
  await assert.rejects(build([], { platform: 'darwin' }), /Linux/);
  await assert.rejects(build([], { arch: 'arm64' }), /x64/);
  await assert.rejects(build(['--node-archive', join(root, 'missing')]), /pinned Node archive/);
  for (const argv of [[], ['--output'], ['--output', '--skip-build'], ['--output', '/tmp/x', '--unknown'], ['--output', '/tmp/x', '--jobs', 'many']]) assert.throws(() => parseArgs(argv, {}));
});
