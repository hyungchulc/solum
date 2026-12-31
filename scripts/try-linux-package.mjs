#!/usr/bin/env node
// Tries an installed Solum on Linux as a person would: start, wait for its service, close the window, see that nothing
// is left running, start again. In between the solumd of the package writes a record and reads it, because the service
// of the app answers nobody but the app. Needs a screen (a virtual one is enough), a window manager and `wmctrl`.
// It is for a home folder that may be thrown away, and never for the one of a person.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, lstat, mkdtemp, readFile, readdir, readlink, realpath, rm } from 'node:fs/promises';
import { Agent, request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SERVICE = '/daemon/daemon/dist/server.js';
const STEP = { ready: 90_000, end: 30_000 };

export function parseArgs(argv) {
  const opts = { app: null, lib: null, home: null, kind: null, meanwhile: [] };
  for (let i = 0; i < argv.length; i++) {
    const name = /^--(app|lib|home|kind)$/.exec(argv[i])?.[1];
    if (name && argv[i + 1]) { opts[name] = name === 'kind' ? argv[++i] : resolve(argv[++i]); continue; }
    if (argv[i] !== '--' || i + 1 === argv.length) throw new Error(`Unknown argument or missing value: ${argv[i]}`);
    opts.meanwhile = argv.slice(i + 1);
    break;
  }
  if (!opts.app || !opts.lib || !opts.home || !opts.kind) throw new Error('Usage: node scripts/try-linux-package.mjs --app <program> --lib <folder with runtime and daemon> --home <empty folder> --kind <deb|appimage|rpm> [-- <command while it runs>]');
  return opts;
}

/** Every process below `pid`, with what it was started with. `began` tells one from another that gets its number later. */
export async function family(pid) {
  const all = new Map();
  for (const name of await readdir('/proc')) if (/^\d+$/.test(name)) try {
    const stat = await readFile(`/proc/${name}/stat`, 'utf8'), fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (fields[0] !== 'Z') all.set(Number(name), { pid: Number(name), parent: Number(fields[1]), began: fields[19], args: (await readFile(`/proc/${name}/cmdline`, 'utf8')).split('\0').slice(0, -1) });
  } catch { /* ended just now */ }
  const found = all.has(pid) ? [all.get(pid)] : [];
  for (const one of found) for (const other of all.values()) if (other.parent === one.pid) found.push(other);
  return found;
}
async function left(seen) {
  const now = await Promise.all([...seen.values()].map(async one => (await family(one.pid))[0]));
  return now.filter(one => one && seen.get(one.pid).began === one.began);
}

/** The ports of 127.0.0.1 on which this process listens. */
async function ports(pid) {
  const own = new Set(await Promise.all((await readdir(`/proc/${pid}/fd`)).map(fd => readlink(`/proc/${pid}/fd/${fd}`).catch(() => ''))));
  return (await readFile(`/proc/${pid}/net/tcp`, 'utf8')).split('\n').slice(1).map(line => line.trim().split(/\s+/))
    .filter(([, local, , state, , , , , , inode]) => state === '0A' && local?.startsWith('0100007F:') && own.has(`socket:[${inode}]`))
    .map(([, local]) => parseInt(local.split(':')[1], 16));
}
/** solumd answers this with 204 only when everything of it is ready, and without a secret of the app (docs/daemon-packaging.md). */
const proves = port => new Promise(answer => {
  // It refuses a connection that says beforehand that it will be closed.
  const agent = new Agent({ keepAlive: true }), done = ready => { agent.destroy(); answer(ready); };
  const asked = request({ host: '127.0.0.1', port, agent, path: '/api/managed-proof', headers: { 'X-Solum-Managed-Nonce': randomBytes(32).toString('hex') }, timeout: 3000 }, reply => {
    reply.resume(); done(reply.statusCode === 204 && typeof reply.headers['x-solum-managed-proof'] === 'string');
  });
  asked.on('timeout', () => asked.destroy()).on('error', () => done(false)).end();
});

async function until(what, limit, look) {
  for (const end = Date.now() + limit; ;) {
    const found = await look();
    if (found) return found;
    if (Date.now() > end) throw new Error(`Waited ${limit / 1000} seconds for this: ${what}.`);
    await sleep(100);
  }
}

/** One start of the app until everything of it has ended. `during` runs while its service is ready. */
async function useApp({ app, home, env, limits, say }, during) {
  const child = spawn(app, [], { cwd: home, env, stdio: ['ignore', 'inherit', 'inherit'] }), seen = new Map();
  let ended;
  child.once('error', error => { ended = `it did not start (${error.code})`; }).once('exit', (code, signal) => { ended = `it ended with ${signal ?? code}`; });
  const look = async () => { const now = await family(child.pid); for (const one of now) seen.set(one.pid, one); return now; };
  const service = async () => {
    const one = (await look()).find(({ args }) => args[1]?.endsWith(SERVICE));
    if (!one && ended) throw new Error(`The app is not running: ${ended}.`);
    for (const port of one ? await ports(one.pid).catch(() => []) : []) if (await proves(port)) return one;
  };
  try {
    const first = await until('the service of the app is ready', limits.ready, service);
    say(`ready: ${first.args[0]}`);
    if (during) {
      await during();
      if ((await service())?.pid !== first.pid) throw new Error('The service did not go on running.');
      say('the service goes on');
    }
    await until('the window closes and the app ends', limits.end, async () => {
      if (ended) return true;
      const pids = new Set((await look()).map(({ pid }) => String(pid)));
      // As the button of the window does. Not a signal: that would not be how a person ends it.
      for (const line of String(execFileSync('wmctrl', ['-lp'], { env, encoding: 'utf8' })).split('\n')) {
        const [window, , pid] = line.trim().split(/\s+/);
        if (pids.has(pid)) try { execFileSync('wmctrl', ['-i', '-c', window], { env }); } catch { /* it went just now */ }
      }
      await sleep(400);
      return ended;
    });
    if (ended !== 'it ended with 0') throw new Error(`The app did not end well: ${ended}.`);
    await until('no process of Solum is left', limits.end, async () => !(await left(seen)).length);
    say('closed, and no process is left');
  } finally {
    // Only what this start began.
    for (const { pid } of await left(seen)) try { process.kill(pid, 'SIGKILL'); } catch { /* ended */ }
  }
}

/** The solumd of the package alone, on the workspace that the app has left. */
async function useService({ lib, home, limits }, work) {
  const held = createServer().listen(0, '127.0.0.1');
  await once(held, 'listening');
  const { port } = held.address(), url = `http://127.0.0.1:${port}`;
  held.close(); await once(held, 'close');
  const child = spawn(join(lib, 'runtime/bin/node'), [join(lib, SERVICE)], { cwd: home, env: { HOME: home, PATH: '/usr/bin:/bin', SOLUM_PORT: String(port) }, stdio: ['ignore', 'inherit', 'inherit'] });
  const exit = once(child, 'exit');
  try {
    await until('solumd alone is ready', limits.ready, async () => {
      if (child.exitCode !== null) throw new Error(`solumd ended with ${child.exitCode}.`);
      return fetch(`${url}/health`, { signal: AbortSignal.timeout(3000) }).then(async reply => reply.ok && (await reply.json()).ok, () => false);
    });
    return await work(async (path, body) => {
      const reply = await fetch(url + path, { signal: AbortSignal.timeout(10_000), ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
      if (!reply.ok) throw new Error(`${path} answered ${reply.status}.`);
      return reply.json();
    });
  } finally {
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), limits.end);
    const [code] = await exit;
    clearTimeout(timer);
    if (code !== 0) throw new Error('solumd did not end well.');
  }
}

export async function tryPackage({ app, lib, home, kind, meanwhile, env = process.env, limits = STEP, say = console.log }) {
  // It would show the workspace of a person to a test, and the test would write in it.
  if ((await readdir(home)).length) throw new Error('Give an empty folder as home.');
  home = await realpath(home); lib = await realpath(lib);
  const session = await mkdtemp(join(tmpdir(), 'solum-run-'));
  await chmod(session, 0o700);
  const own = Object.fromEntries(Object.entries(env).filter(([name]) => !/^(XDG_(CONFIG|DATA|CACHE|STATE)_HOME|APPIMAGE|APPDIR|SOLUM_.*)$/.test(name)));
  const run = { app, lib, home, limits, say, env: { ...own, HOME: home, XDG_RUNTIME_DIR: session } };
  try {
    const core = pathToFileURL(join(lib, 'daemon/node_modules/@solum/core/dist/index.js')).href;
    const known = String(execFileSync(join(lib, 'runtime/bin/node'), ['--input-type=module', '-e', `import { installedPackage } from ${JSON.stringify(core)}; console.log(installedPackage(process.argv[1]))`, lib], { env: {}, encoding: 'utf8' })).trim();
    if (known !== kind) throw new Error(`The package calls itself ${known} and is a ${kind}.`);
    say(`it knows that it is a ${kind}`);
    await useApp(run);
    if (!(await lstat(join(home, '.solum/solum.db'))).size) throw new Error('The app made no workspace.');
    // Not the same words each time, and not only English ones.
    const title = `꾸러미 시험 ${randomUUID()}`;
    await useService(run, ask => ask('/api/records', { type: 'note', title, body: 'Made by the try of a package.' }));
    say('a record is written');
    await useApp(run, meanwhile.length ? async () => { execFileSync(meanwhile[0], meanwhile.slice(1), { stdio: 'inherit' }); } : undefined);
    const { records } = await useService(run, ask => ask('/api/records'));
    if (!records.some(record => record.title === title)) throw new Error('The record is gone.');
    say('the record is still there');
  } finally { await rm(session, { recursive: true, force: true }); }
}

if (process.argv[1] && await realpath(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await tryPackage(parseArgs(process.argv.slice(2))); console.log('The package works.'); }
  catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
}
