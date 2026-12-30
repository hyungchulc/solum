import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, createHash, createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, lstat, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { request, Agent } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { signal as send, stoppable, surroundings } from './testing/stoppable.mjs';

const entry = fileURLToPath(new URL('../packages/daemon/dist/server.js', import.meta.url));
const marker = 'SOLUM_MANAGED_READY ';
const nonce = () => randomBytes(32).toString('hex');
const httpToken = challenge => createHash('sha256').update('solum-managed-http-v1\0').update(challenge, 'ascii').digest('hex');
const tokenHeader = 'X-Solum-Managed-Token';
const nonceHeader = 'X-Solum-Managed-Nonce';
const proofHeader = 'x-solum-managed-proof';
const proofFor = (token, value) => createHmac('sha256', token).update('solum-managed-proof-v1\0').update(value, 'ascii').digest('hex');
function rawCall(port, path, options = {}, agent = false) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: options.method || 'GET', headers: options.headers, agent,
      signal: AbortSignal.timeout(3_000) }, res => {
      const socket = res.socket, chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const bytes = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, socket, json: async () => JSON.parse(bytes), arrayBuffer: async () => bytes });
      });
    });
    req.on('error', reject); req.end(options.body);
  });
}
const rawStatus = async (port, headers) => (await rawCall(port, '/health', { headers: ['Host', '127.0.0.1:' + port, ...headers] })).status;
async function authenticatedCall(port, token, path, options = {}, expectedProofToken = token) {
  const agent = new Agent({ keepAlive: true, maxSockets: 1, maxFreeSockets: 1 });
  try {
    const value = nonce();
    const proof = await rawCall(port, '/api/managed-proof', { headers: { [nonceHeader]: value } }, agent);
    assert.equal(proof.status, 204);
    assert.equal(proof.headers[proofHeader], proofFor(expectedProofToken, value));
    assert.equal((await proof.arrayBuffer()).length, 0);
    const result = await rawCall(port, path, { ...options, headers: { [tokenHeader]: token, ...options.headers } }, agent);
    assert.equal(result.socket, proof.socket, 'identical TCP socket');
    return result;
  } finally { agent.destroy(); }
}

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
  try { await action(workspace, home); } finally { await rm(root, { recursive: true, force: true, maxRetries: 10 }); }
}

function launch(workspace, home, port, managed = true, stdin = 'pipe') {
  const child = spawn(process.execPath, [...stoppable.args, entry], {
    cwd: home,
    env: { ...surroundings, PATH: '', HOME: home, USERPROFILE: home, SOLUM_WORKSPACE_DIR: workspace,
      SOLUM_PORT: String(port), OLLAMA_HOST: '127.0.0.1:1', SOLUM_CREDENTIALS: 'file',
      ...(managed ? { SOLUM_MANAGED_LAUNCH: '1' } : {}) },
    stdio: [stdin, 'pipe', 'pipe', ...stoppable.stdio],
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
      if (child.exitCode === null && child.signalCode === null) send(child, 'SIGTERM');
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
    const base = 'http://127.0.0.1:' + port, token = httpToken(value);
    const auth = (path, options = {}) => authenticatedCall(port, token, path, options);
    const call = (path, options = {}) => fetch(base + path, { signal: AbortSignal.timeout(2_000), ...options, headers: { Connection: 'close', ...options.headers } });
    // Public readiness digest and private raw challenge are different from the scoped HTTP credential.
    for (const wrong of [undefined, expected, value, nonce(), token.toUpperCase()]) {
      const response = await call('/health', { headers: wrong === undefined ? {} : { [tokenHeader]: wrong } });
      assert.equal(response.status, 401);
      assert.deepEqual(await response.json(), { error: 'Managed daemon authentication required.' });
    }
    assert.equal((await call('/health', { headers: { [tokenHeader]: token } })).status, 401, 'token without proof refused');
    assert.equal(await rawStatus(port, ['Host', 'fixture.invalid']), 403, 'duplicate raw Host refused');
    assert.equal((await rawCall(port, '/health', { headers: { Host: 'fixture.invalid@127.0.0.1:' + port } })).status, 403);
    assert.equal((await rawCall(port, '/health', { headers: { Host: '127.0.0.1:1' } })).status, 403);
    assert.equal(await rawStatus(port, ['Origin', base, 'Origin', 'https://fixture.invalid']), 403);
    for (const [path, options] of [
      ['/api/managed-proof', {}], ['/api/managed-proof', { headers: { [nonceHeader]: 'bad' } }],
      ['/api/managed-proof?extra=1', { headers: { [nonceHeader]: nonce() } }],
      ['/api/managed-proof', { method: 'POST', headers: { [nonceHeader]: nonce() }, body: 'fixture' }],
      ['/api/managed-proof', { headers: { [nonceHeader]: nonce(), Origin: base } }],
      ['/api/managed-proof', { headers: { [nonceHeader]: nonce(), [tokenHeader]: token } }],
      ['/api/managed-proof', { headers: ['Host', '127.0.0.1:' + port, nonceHeader, nonce(), nonceHeader, nonce()] }],
    ]) assert.equal((await rawCall(port, path, options)).status, 401);
    const proofOnly = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      const proofNonce = nonce();
      const proof = await rawCall(port, '/api/managed-proof', { headers: { [nonceHeader]: proofNonce } }, proofOnly);
      assert.equal(proof.status, 204);
      assert.equal(proof.headers[proofHeader], proofFor(token, proofNonce));
      assert.notEqual(proof.headers[proofHeader], proofFor(token, nonce()));
      assert.equal((await rawCall(port, '/health', { headers: { [tokenHeader]: token } })).status, 401, 'proof on another TCP connection cannot authorize');
      assert.equal((await rawCall(port, '/api/managed-proof', { headers: { [nonceHeader]: nonce() } }, proofOnly)).status, 401, 'cannot mint a second proof on same connection');
    } finally { proofOnly.destroy(); }
    assert.equal((await authenticatedCall(port, nonce(), '/health', {}, token)).status, 401, 'wrong token after valid proof');
    const duplicateAgent = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      assert.equal((await rawCall(port, '/api/managed-proof', { headers: { [nonceHeader]: nonce() } }, duplicateAgent)).status, 204);
      assert.equal((await rawCall(port, '/health', { headers: ['Host', '127.0.0.1:' + port, tokenHeader, token, tokenHeader, token] }, duplicateAgent)).status, 401);
    } finally { duplicateAgent.destroy(); }
    // Every route, method and media path is gated before parsing a body or dispatching to a handler.
    for (const [path, method] of [['/api/bootstrap','GET'], ['/mcp','POST'], ['/api/records','POST'], ['/api/attachments/fixture/audio','GET'], ['/api/attachments/fixture/image','GET'], ['/health','OPTIONS'], ['/never-exists','GET']]) {
      const response = await call(path, { method, ...(method === 'POST' && { body: 'not JSON' }) });
      assert.equal(response.status, 401, path);
    }
    assert.equal((await auth('/health', { headers: { Origin: 'https://fixture.invalid' } })).status, 403);
    assert.equal((await auth('/health', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
    assert.equal((await call('/health?token=' + token)).status, 401, 'URL cannot be used as credential');
    const res = await auth('/health');
    assert.equal(res.status, 200);
    assert.equal((await res.json()).ok, true);
    assert.equal((await auth('/api/bootstrap')).status, 200);
    // Real local synthetic WAV attachment; both regular and failed/range-bearing media requests require the header.
    const wav = Buffer.alloc(44); wav.write('RIFF', 0); wav.writeUInt32LE(36, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36);
    const upload = await auth('/api/upload', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'fixture.wav', mimeType: 'audio/wav', contentBase64: wav.toString('base64') }) });
    assert.equal(upload.status, 200); const { attachment } = await upload.json();
    const mediaPath = '/api/attachments/' + attachment.id + '/audio';
    assert.equal((await call(mediaPath, { headers: { Range: 'bytes=0-7' } })).status, 401);
    const media = await auth(mediaPath);
    assert.equal(media.status, 200); assert.deepEqual(Buffer.from(await media.arrayBuffer()), wav);
    assert.ok(!daemon.logs().includes(value) && !daemon.logs().includes(token), 'raw and derived credentials must not appear in logs');
    assert.deepEqual(await daemon.stop(), [0, null]);
    assert.equal(daemon.receipts().length, 1);
  } catch (error) { console.error(daemon.logs().split(value).join('[challenge]').split(httpToken(value)).join('[token]')); throw error; } finally { await daemon.stop(); }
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
  const port = await freePort(), daemon = launch(workspace, home, port, false);
  try {
    // Leave stdin open throughout startup; managed mode was not enabled.
    await daemon.ready();
    assert.equal(daemon.receipts().length, 0);
    const manual = await fetch('http://127.0.0.1:' + port + '/health', { signal: AbortSignal.timeout(2_000) });
    assert.equal(manual.status, 200, 'manual mode retains existing local HTTP workflow');
    assert.deepEqual(await daemon.stop(), [0, null]);
  } finally { await daemon.stop(); }
}));


test('a previous managed capability is not accepted by a later launch on the same port', { timeout: 25_000 }, async () => withRoot(async (workspace, home) => {
  const port = await freePort(), oldChallenge = nonce(), nextChallenge = nonce(), first = launch(workspace, home, port);
  try { first.child.stdin.end(oldChallenge + '\n'); await first.ready(); assert.deepEqual(await first.stop(), [0, null]); }
  finally { await first.stop(); }
  const second = launch(workspace, home, port);
  try {
    second.child.stdin.end(nextChallenge + '\n'); await second.ready();
    const get = token => authenticatedCall(port, token, '/health', {}, httpToken(nextChallenge));
    assert.equal((await get(httpToken(oldChallenge))).status, 401);
    assert.equal((await get(httpToken(nextChallenge))).status, 200);
    assert.deepEqual(await second.stop(), [0, null]);
  } finally { await second.stop(); }
}));

test('an unverified replacement listener receives only a nonce, never a credential or body', { timeout: 5000 }, async () => {
  const { createServer: createHttpServer } = await import('node:http');
  const token = httpToken(nonce()), seen = [];
  const fake = createHttpServer((req, res) => {
    seen.push({ path: req.url, token: req.headers[tokenHeader.toLowerCase()], nonce: req.headers[nonceHeader.toLowerCase()] });
    req.resume();
    // Invented but correctly shaped proof for a different token.
    res.writeHead(204, { [proofHeader]: proofFor(httpToken(nonce()), req.headers[nonceHeader.toLowerCase()]) }).end();
  });
  fake.listen(0, '127.0.0.1'); await once(fake, 'listening');
  try {
    await assert.rejects(authenticatedCall(fake.address().port, token, '/api/records', { method: 'POST', body: 'synthetic private body' }));
    assert.equal(seen.length, 1);
    assert.equal(seen[0].path, '/api/managed-proof');
    assert.equal(seen[0].token, undefined);
    assert.match(seen[0].nonce, /^[0-9a-f]{64}$/);
  } finally { fake.closeAllConnections(); await new Promise(resolve => fake.close(resolve)); }
});
