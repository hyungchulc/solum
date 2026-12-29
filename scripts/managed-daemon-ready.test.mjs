import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, lstat, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

const entry = fileURLToPath(new URL('../packages/daemon/dist/server.js', import.meta.url));
const marker = 'SOLUM_MANAGED_READY ';
const nonce = () => randomBytes(32).toString('hex');

async function reserve() {
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  return { port: listener.address().port, close: () => new Promise((resolve, reject) =>
    listener.close(error => error ? reject(error) : resolve())) };
}
async function freePort() {
  const held = await reserve();
  await held.close();
  return held.port;
}
async function withRoot(action) {
  const root = await mkdtemp(join(tmpdir(), 'solum-managed-'));
  const home = join(root, 'home'), workspace = join(root, 'workspace');
  await mkdir(home);
  try { await action(workspace, home); } finally { await rm(root, { recursive: true, force: true }); }
}

function launch(workspace, home, port, managed = true, stdin = 'pipe') {
  const child = spawn(process.execPath, [entry], {
    cwd: home,
    env: { PATH: '', HOME: home, USERPROFILE: home, SOLUM_WORKSPACE_DIR: workspace,
      SOLUM_PORT: String(port), OLLAMA_HOST: '127.0.0.1:1', SOLUM_CREDENTIALS: 'file',
      ...(managed ? { SOLUM_MANAGED_LAUNCH: '1' } : {}) },
    stdio: [stdin, 'pipe', 'pipe'],
  });
  const exit = once(child, 'close');
  let stdout = '', stderr = '';
  // Rejected launches may close their read end before our write completes.
  child.stdin?.on('error', () => {});
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const receipts = () => stdout.split('\n').filter(line => line.startsWith(marker))
    .map(line => JSON.parse(line.slice(marker.length)));
  return {
    child, exit, receipts, logs: () => stdout + stderr,
    async ready() {
      const end = Date.now() + 10_000;
      while (!stdout.includes('Solum daemon listening on http://127.0.0.1:' + port)) {
        if (child.exitCode !== null || child.signalCode !== null || Date.now() > end) {
          throw Error('Daemon not ready: ' + stdout + stderr);
        }
        await sleep(25);
      }
    },
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 9_000);
      try { return await exit; } finally { clearTimeout(timer); }
    },
  };
}

test('managed launch emits one challenge-bound receipt only after its workspace is ready', { timeout: 20_000 }, async () => withRoot(async (workspace, home) => {
  const port = await freePort(), value = nonce(), daemon = launch(workspace, home, port);
  try {
    // Fragmentation must not change framing. The child must await EOF.
    daemon.child.stdin.write(value.slice(0, 16));
    await sleep(50);
    daemon.child.stdin.write(value.slice(16) + '\n');
    await sleep(50);
    assert.equal(daemon.receipts().length, 0);
    await assert.rejects(lstat(workspace), { code: 'ENOENT' });
    daemon.child.stdin.end();
    await daemon.ready();
    const expected = createHash('sha256').update(value).digest('hex');
    assert.deepEqual(daemon.receipts(), [{ version: 1, digest: expected, pid: daemon.child.pid, port }]);
    assert.ok(!daemon.logs().includes(value), 'raw challenge must not appear in logs');
    const res = await fetch('http://127.0.0.1:' + port + '/health', { signal: AbortSignal.timeout(2_000) });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).ok, true);
    assert.deepEqual(await daemon.stop(), [0, null]);
    assert.equal(daemon.receipts().length, 1);
  } finally { await daemon.stop(); }
}));

test('malformed, non-ASCII and oversized challenge frames fail before touching the workspace', { timeout: 20_000 }, async () => withRoot(async (workspace, home) => {
  const highBit = Buffer.from('a'.repeat(64) + '\n');
  highBit[0] = 0xe1;
  for (const frame of ['short\n', nonce() + '\nextra', highBit]) {
    const daemon = launch(workspace, home, await freePort());
    try {
      daemon.child.stdin.end(frame);
      const [code] = await daemon.exit;
      assert.notEqual(code, 0);
      assert.equal(daemon.receipts().length, 0);
      assert.match(daemon.logs(), /challenge is missing, invalid, or timed out/);
      await assert.rejects(lstat(workspace), { code: 'ENOENT' });
    } finally { await daemon.stop(); }
  }
}));

test('managed launch without redirected stdin refuses before opening the workspace', { timeout: 10_000 }, async () => withRoot(async (workspace, home) => {
  const daemon = launch(workspace, home, await freePort(), true, 'ignore');
  try {
    const [code] = await daemon.exit;
    assert.notEqual(code, 0);
    assert.equal(daemon.receipts().length, 0);
    assert.match(daemon.logs(), /requires redirected stdin and stdout/);
    await assert.rejects(lstat(workspace), { code: 'ENOENT' });
  } finally { await daemon.stop(); }
}));

test('an unfinished frame times out without opening the workspace', { timeout: 15_000 }, async () => withRoot(async (workspace, home) => {
  const daemon = launch(workspace, home, await freePort());
  try {
    daemon.child.stdin.write(nonce() + '\n');
    // Even a complete line is not a complete frame until the launcher closes
    // its write end; the bounded timeout prevents a hung startup.
    const [code] = await daemon.exit;
    assert.notEqual(code, 0);
    assert.equal(daemon.receipts().length, 0);
    assert.match(daemon.logs(), /timed out/);
    await assert.rejects(lstat(workspace), { code: 'ENOENT' });
  } finally { await daemon.stop(); }
}));

test('valid managed challenge does not adopt an occupied port or create a workspace', { timeout: 15_000 }, async () => withRoot(async (workspace, home) => {
  const held = await reserve(), daemon = launch(workspace, home, held.port);
  try {
    daemon.child.stdin.end(nonce() + '\n');
    const [code] = await daemon.exit;
    assert.notEqual(code, 0);
    assert.equal(daemon.receipts().length, 0);
    assert.match(daemon.logs(), /EADDRINUSE/);
    await assert.rejects(lstat(workspace), { code: 'ENOENT' });
  } finally { await daemon.stop(); await held.close(); }
}));

test('ordinary CLI startup does not wait for or echo stdin', { timeout: 20_000 }, async () => withRoot(async (workspace, home) => {
  const daemon = launch(workspace, home, await freePort(), false);
  try {
    // Leave stdin open throughout startup; managed mode was not enabled.
    await daemon.ready();
    assert.equal(daemon.receipts().length, 0);
    assert.deepEqual(await daemon.stop(), [0, null]);
  } finally { await daemon.stop(); }
}));
