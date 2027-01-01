import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { signal as send, stoppable, surroundings } from './testing/stoppable.mjs';

const script = fileURLToPath(new URL('./stage-daemon.mjs', import.meta.url));
const repo = resolve(dirname(script), '..');
const stage = (output, cwd) => spawnSync(process.execPath, [script, output], { cwd, encoding: 'utf8', timeout: 15_000 });

async function files(dir, prefix = '') {
  const out = [];
  for (const name of await readdir(dir)) {
    const relative = join(prefix, name), path = join(dir, name), info = await lstat(path);
    assert.equal(info.isSymbolicLink(), false, relative);
    if (info.isDirectory()) out.push(...await files(path, relative));
    else { assert.ok(info.isFile()); out.push(relative); }
  }
  return out;
}

async function freePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

async function withDaemon(resource, workspace, isolatedHome, action, PATH = '') {
  const port = await freePort();
  const child = spawn(process.execPath, [...stoppable.args, join(resource, 'daemon', 'dist', 'server.js')],
    { cwd: isolatedHome, env: { ...surroundings, PATH, HOME: isolatedHome, USERPROFILE: isolatedHome,
        SOLUM_WORKSPACE_DIR: workspace, SOLUM_PORT: String(port), OLLAMA_HOST: '127.0.0.1:1' }, stdio: ['ignore','pipe','pipe',...stoppable.stdio] });
  let log = '';
  child.stdout.on('data', chunk => { log += chunk; });
  child.stderr.on('data', chunk => { log += chunk; });
  const exit = once(child, 'exit');
  const url = 'http://127.0.0.1:'+port;
  try {
    const deadline = Date.now() + 10_000;
    // Wait for THIS child to report the bound port, not another listener.
    while (!log.includes('Solum daemon listening on '+url)) {
      if (child.exitCode !== null || Date.now() > deadline) throw Error('Staged daemon did not start: '+log);
      await sleep(30);
    }
    const health = await (await fetch(url+'/health', { signal:AbortSignal.timeout(2000) })).json();
    assert.equal(health.workspaceDir, workspace);
    assert.equal(health.ok, true);
    await action(url);
  } finally {
    if (child.exitCode === null && child.signalCode === null) send(child, 'SIGTERM');
    const timer = globalThis.setTimeout(() => child.kill('SIGKILL'), 5000);
    try {
      const [code, signal] = await exit;
      assert.equal(signal, null, log);
      assert.equal(code, 0, log);
    } finally { clearTimeout(timer); }
  }
}

test('staged daemon relocates, runs without pnpm or developer dependencies, and persists a synthetic record', {timeout:30_000}, async () => {
  const root = await mkdtemp(join(tmpdir(),'solum-stage-test-'));
  try {
    const output = join(root,'new resource');
    const result = stage(output, root);
    assert.equal(result.status, 0, result.stderr);
    const tree = await files(output);
    assert.ok(tree.includes(join('daemon','dist','server.js')));
    assert.ok(tree.includes(join('node_modules','@solum','core','dist','index.js')));
    assert.ok(tree.includes('LICENSE'));
    assert.ok(tree.includes(join('node_modules','@solum','core','plugins','memory-plugin-markdown','index.mjs')));
    for (const plugin of ['memory-plugin','memory-plugin-mem0']) {
      const dir=join('node_modules','@solum','core','plugins',plugin);
      assert.deepEqual(tree.filter(file=>file.startsWith(dir+sep)).sort(),['index.mjs','solum-memory.json'].map(file=>join(dir,file)));
    }
    assert.ok(tree.every(name => !/\.test\w*\.js$|\.fixtures\.js$|testVault|benchmarks|\.map$|\.ts$/.test(name)), tree.filter(name => /test|fixture|bench/i.test(name)).join(', '));
    assert.equal(await readFile(join(root,'new resource','LICENSE'),'utf8'), await readFile(join(repo,'LICENSE'),'utf8'));
    const relocated = join(root,'relocated resource');
    await rename(output, relocated);
    const workspace = join(root,'synthetic workspace'), home=join(root,'isolated home');
    await mkdir(home);
    let id;
    await withDaemon(relocated, workspace, home, async url=>{
      const res=await fetch(url+'/api/records',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'note',title:'Staged synthetic note',body:'Only disposable content'})});
      assert.ok(res.ok, await res.clone().text());
      id=(await res.json()).record.id;
    });
    await withDaemon(relocated, workspace, home, async url=>{
      const {records}=await (await fetch(url+'/api/records')).json();
      assert.equal(records.find(r=>r.id===id)?.body,'Only disposable content');
    });
    // PowerShell, which solumd asks about the drive, keeps something of its own there.
    assert.deepEqual(await readdir(home), process.platform === 'win32' ? ['AppData'] : []);
  } finally { await rm(root,{recursive:true,force:true, maxRetries: 10}); }
});

test('an agent that was added goes on working after the app has moved, and nobody gets in without a key', {timeout:60_000, skip:process.platform==='win32'}, async () => {
  const root = await mkdtemp(join(tmpdir(),'solum-stage-agent-'));
  try {
    const first = join(root,'Old place'), second = join(root,"New place, it's here");
    assert.equal(stage(first, root).status, 0);
    const workspace = join(root,'workspace'), home = join(root,'home'), bin = join(root,'bin'), settings = join(home,'.claude.json');
    await mkdir(home); await mkdir(bin);
    await writeFile(settings, '{}');
    // A stand-in that does with its file what `claude mcp add --scope user` is documented to do.
    await writeFile(join(bin,'claude'), `#!${process.execPath}
      const fs = require('node:fs'), args = process.argv.slice(2), at = args.indexOf('--');
      fs.writeFileSync(${JSON.stringify(settings)}, JSON.stringify({ mcpServers: { [args[4]]: { type: 'stdio', command: args[at + 1], args: args.slice(at + 2), env: {} } } }));`, { mode: 0o755 });
    await withDaemon(first, workspace, home, async url => {
      const post = async (path, body) => (await fetch(url+'/api/local-agents/entries/'+path, { method:'POST', headers:{'Content-Type':'application/json','X-Solum-Request':'1'}, body:JSON.stringify(body) })).json();
      const { preview } = await post('preview', { action:'add', cli:'claude' });
      const { result } = await post('apply', preview);
      assert.equal(result.ok, true, JSON.stringify(result));
    }, bin);
    const { command, args } = JSON.parse(await readFile(settings,'utf8')).mcpServers.solum;
    const hello = JSON.stringify({ jsonrpc:'2.0', id:1, method:'initialize', params:{ protocolVersion:'2025-06-18', capabilities:{}, clientInfo:{ name:'claude-code', version:'1' } } })+'\n';
    const ask = (program, words, env = {}) => spawnSync(program, words, { input:hello, encoding:'utf8', timeout:15_000, env:{ PATH:'', HOME:home, ...env } });
    // While Solum is closed.
    assert.equal(JSON.parse(ask(command, args).stdout).result.serverInfo.name, 'solum');
    // The same program without a key, or with a name of an agent that there is not.
    for (const words of [[], ['--agent'], ['--agent','00000000-0000-4000-8000-000000000000']]) {
      const { error } = JSON.parse(ask(process.execPath, [join(first,'daemon','dist','mcpStdio.js'), ...words], { SOLUM_WORKSPACE_DIR:workspace }).stdout);
      assert.equal(error.code, -32001); assert.match(error.message, /Agents on this computer/);
    }
    // An update, or the user, has put the app somewhere else.
    await rename(first, second);
    const lost = ask(command, args);
    assert.equal(lost.status, 1); assert.match(lost.stderr, /Open Solum once/); assert.equal(lost.stdout, '');
    await withDaemon(second, workspace, home, async () => {});
    assert.equal(JSON.parse(ask(command, args).stdout).result.serverInfo.name, 'solum');
  } finally { await rm(root,{recursive:true,force:true}); }
});

test('refuses existing output without changing it', async ()=>{
  const root=await mkdtemp(join(tmpdir(),'solum-stage-existing-'));
  try {
    await writeFile(join(root,'keep.txt'),'keep');
    const result=stage(root,root);
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/already exists/i);
    assert.deepEqual(await readdir(root),['keep.txt']);
    assert.equal(await readFile(join(root,'keep.txt'),'utf8'),'keep');
  } finally { await rm(root,{recursive:true,force:true, maxRetries: 10}); }
});

test('missing compiled module fails before creating the output directory', async ()=>{
  const root=await mkdtemp(join(tmpdir(),'solum-stage-unbuilt-'));
  try {
    // A minimal private fixture for the planner, never disturb the real build.
    const scripts=join(root,'scripts'); await mkdir(scripts);
    await writeFile(join(scripts,'stage-daemon.mjs'),await readFile(script));
    for (const name of ['core','daemon']) {
      const pkg=join(root,'packages',name);
      await mkdir(join(pkg,'src'),{recursive:true});
      await writeFile(join(pkg,'package.json'),await readFile(join(repo,'packages',name,'package.json')));
      await writeFile(join(pkg,'src','index.ts'),'export {};');
    }
    const output=join(root,'out');
    const result=spawnSync(process.execPath,[join(scripts,'stage-daemon.mjs'),output],{cwd:root,encoding:'utf8'});
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/Missing or non-regular compiled module/);
    await assert.rejects(lstat(output),{code:'ENOENT'});
  } finally { await rm(root,{recursive:true,force:true, maxRetries: 10}); }
});

test('the plugins that come with Solum work in a staged app that has moved, and nothing is written beside them', {timeout:60_000}, async () => {
  const root=await mkdtemp(join(tmpdir(),'solum-stage-plugins-'));
  try {
    const { PLUGINS } = await import('./stage-daemon.mjs'), { INCLUDED_PLUGINS } = await import('../packages/core/dist/includedPlugins.js');
    assert.deepEqual([...PLUGINS].sort(), [...INCLUDED_PLUGINS.app,...INCLUDED_PLUGINS.memory].sort());
    const first=join(root,'Old place'), second=join(root,'New place'), workspace=join(root,'workspace'), home=join(root,'home'), notes=join(root,'My notes');
    assert.equal(stage(first,root).status,0);
    const beside=join('node_modules','@solum','core','plugins'), before=await Promise.all((await files(join(first,beside))).map(async name=>[name,await readFile(join(first,beside,name),'utf8')]));
    await mkdir(home); await mkdir(notes); await writeFile(join(notes,'trip.md'),'# Trip\n\nTo Jeju.\n');
    const source=`solum:memory-plugin-markdown#${notes}`;
    let imported;
    await withDaemon(first,workspace,home,async url=>{
      const { workspaceKey }=await (await fetch(url+'/api/bootstrap')).json();
      const call=async (method,path,body)=>{ const res=await fetch(url+'/api/'+path,{method,headers:{'Content-Type':'application/json','X-Solum-Request':'1','X-Solum-Workspace':workspaceKey},...(body&&{body:JSON.stringify(body)})}); assert.ok(res.ok,await res.clone().text()); return res.json(); };
      const { included }=await call('GET','app-plugins');
      assert.deepEqual(included.map(({id})=>id),['wikipedia','csv-tasks','csv-table']);
      const { preview }=await call('POST','app-plugins/preview',{dir:included[1].dir});
      assert.equal((await call('POST','app-plugins',preview)).plugin.included,true);
      imported=(await call('POST','app-plugins/csv-tasks/importers/tasks',{name:'a.csv',contentBase64:Buffer.from('title\nTea\n').toString('base64')})).preview.counts;
      const current=async ()=>(await call('GET','bootstrap')).memoryStatuses.find(status=>status.connected).instance;
      const look=(await call('POST','memory/plugins/look',{dirPath:source})).plugin;
      assert.equal((await call('POST','memory/plugins',{dirPath:source,digest:look.digest})).kind,'custom:markdown-folder');
      const sqlite='solum:memory-plugin', store=(await call('POST','memory/plugins/look',{dirPath:sqlite})).plugin;
      assert.equal((await call('POST','memory/plugins',{dirPath:sqlite,digest:store.digest,replace:await current()})).kind,'custom:one-file');
      await call('POST','memory/switch',{replace:await current(),kind:'custom:one-file'});
      await call('POST','memory/switch',{replace:await current(),kind:'custom:markdown-folder'});
    });
    assert.equal(imported.new,1);
    await rename(first,second);
    await withDaemon(second,workspace,home,async url=>{
      const { plugins }=await (await fetch(url+'/api/app-plugins')).json(), { memoryStatuses, activeMemorySystem }=await (await fetch(url+'/api/bootstrap')).json();
      assert.deepEqual(plugins.map(({id,enabled,included})=>[id,enabled,included]),[['csv-tasks',true,true]]);
      assert.equal(activeMemorySystem,'custom:markdown-folder');
      const installed=memoryStatuses.find(({kind})=>kind==='custom:one-file');
      assert.equal(installed.pluginDir,'solum:memory-plugin');
      assert.equal(installed.connected,false);
      assert.equal(memoryStatuses.find(({kind})=>kind===activeMemorySystem).fileCount,1);
    });
    assert.deepEqual(await Promise.all((await files(join(second,beside))).map(async name=>[name,await readFile(join(second,beside,name),'utf8')])),before);
  } finally { await rm(root,{recursive:true,force:true, maxRetries: 10}); }
});

test('a module that goes in may need none that only tests use', async ()=>{
  const root=await mkdtemp(join(tmpdir(),'solum-stage-left-out-'));
  try {
    const scripts=join(root,'scripts'); await mkdir(scripts);
    await writeFile(join(scripts,'stage-daemon.mjs'),await readFile(script)); await writeFile(join(root,'LICENSE'),'synthetic');
    await cp(join(repo,'examples'),join(root,'examples'),{recursive:true});
    for (const name of ['core','daemon']) {
      const pkg=join(root,'packages',name), meta=JSON.parse(await readFile(join(repo,'packages',name,'package.json'),'utf8'));
      for (const dir of ['src','dist']) await mkdir(join(pkg,dir),{recursive:true});
      await writeFile(join(pkg,'package.json'),JSON.stringify(meta));
      for (const file of ['index', ...Object.values(meta.bin ?? {}).map(path=>path.slice(7,-3))]) for (const [dir,end] of [['src','.ts'],['dist','.js']]) {
        await mkdir(dirname(join(pkg,dir,file)),{recursive:true}); await writeFile(join(pkg,dir,file+end),'export {};\n');
      }
      for (const [dir,end] of [['src','.ts'],['dist','.js']]) await writeFile(join(pkg,dir,'slack.testServer'+end),'export const a = 1;\n');
    }
    const run=output=>spawnSync(process.execPath,[join(scripts,'stage-daemon.mjs'),join(root,output)],{cwd:root,encoding:'utf8'});
    const good=run('good'); assert.equal(good.status,0,good.stderr);
    assert.deepEqual((await files(join(root,'good'))).filter(name=>/testServer/.test(name)),[]);
    await writeFile(join(root,'packages','core','dist','index.js'),'export { a } from "./slack.testServer.js";\n');
    const bad=run('bad'); assert.notEqual(bad.status,0);
    assert.match(bad.stderr,/core\/dist\/index\.js needs \.\/slack\.testServer\.js/);
    await assert.rejects(lstat(join(root,'bad')),{code:'ENOENT'});
  } finally { await rm(root,{recursive:true,force:true}); }
});
