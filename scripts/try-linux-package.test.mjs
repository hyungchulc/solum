import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { family, parseArgs, tryPackage } from './try-linux-package.mjs';

const linux = { skip: process.platform === 'linux' ? false : 'reads /proc', timeout: 90_000 };
const limits = { ready: 30_000, end: 20_000 };

// In place of the window, which nobody can build in a test: it starts the real solumd in the same way, with a challenge
// and a pipe that stays open, and ends it when its "window" is closed.
const APP = fault => `#!${process.execPath}
const { spawn } = require('node:child_process'), { createServer } = require('node:net'), { writeFileSync, appendFileSync, rmSync } = require('node:fs'), { join } = require('node:path');
const lib = join(__dirname, '../lib/Solum'), windows = process.env.FAKE_WINDOWS, fault = ${JSON.stringify(fault)};
appendFileSync(windows + '.starts', 'x');
const starts = require('node:fs').readFileSync(windows + '.starts', 'utf8').length;
if (fault === 'crash') process.exit(3);
if (fault === 'left behind') spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', lib], { detached: true, stdio: 'ignore' }).unref();
const lease = createServer().listen(0, '127.0.0.1', () => { const { port } = lease.address(); lease.close(() => {
  const child = fault === 'no service' ? undefined : spawn(join(lib, 'runtime/bin/node'), [join(lib, 'daemon/daemon/dist/server.js')], {
    cwd: lib, stdio: ['pipe', 'pipe', 'ignore'],
    env: { HOME: process.env.HOME, PATH: '/usr/bin:/bin', SOLUM_PORT: String(port), SOLUM_HOST: '127.0.0.1', SOLUM_WORKSPACE_DIR: join(process.env.HOME, '.solum'), SOLUM_MANAGED_LAUNCH: '1', SOLUM_MANAGED_LIFELINE: '1' },
  });
  child?.stdout.resume(); child?.stdin.write('ab'.repeat(32) + '\\n');
  writeFileSync(windows, String(process.pid)); setInterval(() => {}, 1000);
  process.on('SIGUSR2', () => {
    if (fault === 'stays open') return;
    rmSync(windows, { force: true });
    if (fault === 'forgets') rmSync(join(process.env.HOME, '.solum'), { recursive: true });
    if (!child) process.exit(0);
    child.once('exit', () => process.exit(0)); child.kill('SIGTERM');
  });
}); });
`;
const WMCTRL = `#!/bin/sh
if [ "$1" = -lp ]; then echo "0x01 0 1 host Another window"; [ -f "$FAKE_WINDOWS" ] && echo "0x02 0 $(cat "$FAKE_WINDOWS") host Solum"; exit 0; fi
[ "$3" = 0x02 ] && kill -USR2 "$(cat "$FAKE_WINDOWS")"
`;

function fixture(t, fault = '') {
  // A name with a space and with Korean letters, as a person may have it.
  const root = mkdtempSync(join(tmpdir(), 'solum try 시험 '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const lib = join(root, 'usr/lib/Solum'), app = join(root, 'usr/bin/solum-desktop'), home = join(root, '홍 길동'), bin = join(root, 'bin');
  for (const folder of [join(root, 'usr/bin'), join(lib, 'runtime/bin'), home, bin]) mkdirSync(folder, { recursive: true });
  const staged = spawnSync(process.execPath, [fileURLToPath(new URL('./stage-daemon.mjs', import.meta.url)), join(lib, 'daemon')], { encoding: 'utf8' });
  assert.equal(staged.status, 0, staged.stderr);
  symlinkSync(process.execPath, join(lib, 'runtime/bin/node'));
  writeFileSync(join(lib, 'package-kind'), 'deb\n');
  for (const [path, text] of [[app, APP(fault)], [join(bin, 'wmctrl'), WMCTRL]]) { writeFileSync(path, text); chmodSync(path, 0o755); }
  const said = [], windows = join(root, 'windows');
  const go = (more = {}) => tryPackage({ app, lib, home, kind: 'deb', meanwhile: [], limits, say: line => said.push(line),
    env: { PATH: `${bin}:/usr/bin:/bin`, FAKE_WINDOWS: windows, XDG_DATA_HOME: '/nonexistent-fixture' }, ...more });
  return { root, home, windows, said, go };
}

test('starts, writes a record, updates while it runs, and finds the record again, in a home with a space and Korean letters', linux, async t => {
  const { root, home, windows, said, go } = fixture(t);
  await go({ meanwhile: ['/usr/bin/touch', join(root, 'updated')] });
  assert.ok(existsSync(join(root, 'updated')));
  assert.ok(existsSync(join(home, '.solum/solum.db')));
  assert.equal(readFileSync(`${windows}.starts`, 'utf8'), 'xx');
  assert.equal(said.filter(line => line === 'closed, and no process is left').length, 2);
  assert.deepEqual(said.slice(-1), ['the record is still there']);
  // Another try would write into a workspace that is in use.
  await assert.rejects(go(), /empty folder/);
});
for (const [fault, says] of [
  ['crash', /not running: it ended with 3/], ['no service', /service of the app is ready/], ['stays open', /window closes/],
  ['left behind', /no process of Solum is left/], ['forgets', /ENOENT|no workspace/],
]) test(`says so when the app is wrong: ${fault}`, linux, async t => {
  const { root, go } = fixture(t, fault);
  await assert.rejects(go({ limits: { ready: fault === 'no service' ? 2_000 : 30_000, end: 7_000 } }), says);
  // Whatever happened, nothing of this try goes on running. What was sent SIGKILL is still in /proc for a moment
  // until its parent reaps it, so look for a bounded while, and fail if any of it is still there after that.
  let still = [];
  for (const end = Date.now() + 2_000; ;) {
    still = readdirSync('/proc').filter(name => /^\d+$/.test(name)).filter(pid => { try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(root); } catch { return false; } });
    if (!still.length || Date.now() >= end) break;
    await new Promise(done => setTimeout(done, 25));
  }
  assert.deepEqual(still, []);
});
test('does not take one kind of package for another', linux, async t => {
  const { windows, go } = fixture(t);
  await assert.rejects(go({ kind: 'appimage' }), /calls itself deb and is a appimage/);
  assert.equal(existsSync(`${windows}.starts`), false);
});
test('sees the processes below one, and not others', linux, async () => {
  const child = spawn('/bin/sh', ['-c', 'sleep 20 & wait'], { stdio: 'ignore' });
  try {
    let found = [];
    for (let i = 0; i < 50 && found.length < 2; i++) { found = await family(child.pid); await new Promise(done => setTimeout(done, 20)); }
    assert.deepEqual(found.map(({ args }) => args[0]), ['/bin/sh', 'sleep']);
    for (const { pid } of found) process.kill(pid, 'SIGKILL');
  } finally { child.kill('SIGKILL'); }
});
test('needs to know what to try', () => {
  const all = ['--app', '/a', '--lib', '/l', '--home', '/h', '--kind', 'deb'];
  assert.deepEqual(parseArgs([...all, '--', 'sudo', 'dpkg', '-i', 'x.deb']).meanwhile, ['sudo', 'dpkg', '-i', 'x.deb']);
  for (const argv of [[], all.slice(2), [...all, '--'], [...all, '--more', 'x'], ['--app']]) assert.throws(() => parseArgs(argv));
});
