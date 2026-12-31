import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, rm, symlink, lstat, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { signal as send, stoppable, surroundings } from './testing/stoppable.mjs';

const entry = fileURLToPath(new URL('../packages/daemon/dist/server.js', import.meta.url));
const core = await import('../packages/core/dist/index.js');

async function reserve() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const {port} = server.address();
  return {port, close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))};
}
async function port() { const listener = await reserve(); await listener.close(); return listener.port; }
function start(workspace, home, port) {
  const child = spawn(process.execPath, [...stoppable.args, entry], {
    cwd: home, env: { ...surroundings, PATH:'', HOME:home, USERPROFILE:home, SOLUM_WORKSPACE_DIR:workspace, SOLUM_PORT:String(port), OLLAMA_HOST:'127.0.0.1:1'},
    stdio:['ignore','pipe','pipe',...stoppable.stdio],
  });
  const exit = once(child, 'exit');
  let log = '';
  child.stdout.on('data', part => {log += part}); child.stderr.on('data', part => {log += part});
  return {
    child, exit, url: 'http://127.0.0.1:'+port, log: () => log,
    async ready() {
      const deadline = Date.now()+8000;
      while (!log.includes('Solum daemon listening on http://127.0.0.1:'+port)) {
        if (child.exitCode !== null || child.signalCode !== null || Date.now()>deadline) throw Error('Daemon not ready: '+log);
        await sleep(30);
      }
      const result = await fetch('http://127.0.0.1:'+port+'/health',{signal:AbortSignal.timeout(2000)});
      assert.equal(result.status,200);
      assert.equal((await result.json()).ok,true);
    },
    async stop(signal='SIGTERM') {
      if (child.exitCode===null && child.signalCode===null) send(child, signal);
      const timer=setTimeout(()=>child.kill('SIGKILL'),5000);
      try{return await exit}finally{clearTimeout(timer)}
    }
  };
}
async function withRoot(action){
  const root=await mkdtemp(join(tmpdir(),'solum-ownership-'));
  const home=join(root,'home');await mkdir(home);
  try{await action(root,home)}finally{await rm(root,{recursive:true,force:true, maxRetries: 10})}
}

test('an occupied port fails before even creating the workspace', {timeout:20_000}, async()=>withRoot(async(root,home)=>{
  const held=await reserve(), workspace=join(root,'uncreated');
  try{
    const contender=start(workspace,home,held.port);
    const [code]=await contender.exit;
    assert.notEqual(code,0);assert.match(contender.log(),/EADDRINUSE/);
    await assert.rejects(lstat(workspace),{code:'ENOENT'});
  }finally{await held.close()}
}));

test('exclusive daemon ownership survives path aliases and is released on death', {timeout:30_000}, async()=>withRoot(async(root,home)=>{
  const workspace=join(root,'workspace');await mkdir(workspace);
  const alias=join(root,'alias');await symlink(workspace,alias,process.platform==='win32'?'junction':'dir');
  const primary=start(workspace,home,await port());
  try{
    await primary.ready();
    const contender=start(alias,home,await port());
    const [code]=await contender.exit;
    assert.notEqual(code,0);assert.match(contender.log(),/Another daemon owns this workspace/);
    assert.equal(primary.child.exitCode,null);
    const killed=await primary.stop('SIGKILL');
    if(process.platform!=='win32')assert.deepEqual(killed,[null,'SIGKILL']);
    else assert.notEqual(killed[0],0);
    const next=start(alias,home,await port());
    try {await next.ready();assert.deepEqual(await next.stop(),[0,null]);}finally{await next.stop()}
  }finally{await primary.stop()}
}));

test('occupied port does not consume a pending backup restore', {timeout:30_000}, async()=>withRoot(async(root,home)=>{
  const workspace=join(root,'workspace'), backups=join(root,'backups');
  const db=new core.OneDb({workspaceDir:workspace});
  const old=db.createRecord({type:'note',title:'Before backup',provenance:'user_direct'});
  const backup=await core.createBackup(db,backups);
  const newer=db.createRecord({type:'note',title:'After backup',provenance:'user_direct'});
  await core.prepareRestore(db,backups,backup.name);db.close();
  const before=await readdir(workspace);
  const held=await reserve();
  try{
    const contender=start(workspace,home,held.port);
    const [code]=await contender.exit;assert.notEqual(code,0);assert.match(contender.log(),/EADDRINUSE/);
    assert.deepEqual(await readdir(workspace),before);
    const verify=new core.OneDb({workspaceDir:workspace});
    try{assert.ok(verify.getRecord(newer.id));assert.ok(verify.getRecord(old.id))}finally{verify.close()}
  }finally{await held.close()}
  const primary=start(workspace,home,await port());
  try {await primary.ready();assert.deepEqual(await primary.stop(),[0,null]);}finally{await primary.stop()}
  const restored=new core.OneDb({workspaceDir:workspace});
  try{assert.ok(restored.getRecord(old.id));assert.equal(restored.getRecord(newer.id),null)}finally{restored.close()}
}));


test('simultaneous startup on distinct ports admits one owner', {timeout:30_000}, async()=>withRoot(async(root,home)=>{
  const workspace=join(root,'workspace');
  const [heldOne,heldTwo]=await Promise.all([reserve(),reserve()]);
  const [onePort,twoPort]=[heldOne.port,heldTwo.port];await Promise.all([heldOne.close(),heldTwo.close()]);
  const one=start(workspace,home,onePort),two=start(workspace,home,twoPort);
  try{
    const outcomes=await Promise.allSettled([one.ready(),two.ready()]);
    assert.equal(outcomes.filter(result=>result.status==='fulfilled').length,1,one.log()+' | '+two.log());
    const loser=outcomes[0].status==='rejected'?one:two;
    assert.match(loser.log(),/Another daemon owns this workspace/);
    assert.notEqual((await loser.exit)[0],0);
  }finally{await Promise.all([one.stop(),two.stop()])}
}));


test('a plugin timer cannot hold the daemon open after SIGTERM, including on restart', {timeout:30_000}, async()=>withRoot(async(root,home)=>{
  const workspace=join(root,'workspace'),plugin=join(root,'plugin');
  await mkdir(plugin);
  await writeFile(join(plugin,'solum-memory.json'),JSON.stringify({id:'timer-fixture',name:'Timer fixture',main:'index.mjs'}));
  const code=await readFile(new URL('../examples/memory-plugin/index.mjs',import.meta.url),'utf8');
  await writeFile(join(plugin,'index.mjs'),code+String.fromCharCode(10)+'setInterval(() => {}, 1000);'+String.fromCharCode(10));
  const first=start(workspace,home,await port());
  try {
    await first.ready();
    const added=await fetch(first.url+'/api/memory/plugins',{method:'POST',headers:{'Content-Type':'application/json','X-Solum-Request':'1'},body:JSON.stringify({dirPath:plugin})});
    assert.ok(added.ok,await added.clone().text());
    assert.deepEqual(await first.stop(),[0,null]);
  }finally{await first.stop()}
  const second=start(workspace,home,await port());
  try {
    await second.ready();
    const {plugins}=await (await fetch(second.url+'/api/memory/plugins')).json();
    assert.ok(plugins.some(item=>item.kind==='custom:timer-fixture'));
    assert.deepEqual(await second.stop(),[0,null]);
  }finally{await second.stop()}
}));
