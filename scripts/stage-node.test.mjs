import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';
import { NODE_RELEASE, stageNodeRelease } from './stage-node.mjs';

const script = fileURLToPath(new URL('./stage-node.mjs', import.meta.url));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
// Only the packages for a Mac and for Linux take their Node from here, with the tar of the system and with modes.
const onUnix={skip:process.platform==='win32'&&'Only the packages for a Mac and for Linux need it'};
async function fixture(root, {license = true} = {}) {
  const version = '0.0.0', target = 'darwin-arm64', prefix = `node-v${version}-${target}`;
  const source = join(root, prefix);
  await mkdir(join(source, 'bin'), { recursive: true });
  await writeFile(join(source, 'bin', 'node'), 'synthetic not executable code');
  if (license) await writeFile(join(source, 'LICENSE'), 'synthetic license');
  await mkdir(join(source,'include/node'),{recursive:true});
  for(const name of ['node_api.h','node_api_types.h','js_native_api.h','js_native_api_types.h']) await writeFile(join(source,'include/node',name),'fixture '+name);
  await writeFile(join(source, 'unneeded'), 'not bundled');
  const archive = join(root, 'fixture.tar.gz');
  const tar = spawnSync('/usr/bin/tar', ['-czf', archive, '-C', root, prefix]);
  assert.equal(tar.status, 0, String(tar.stderr));
  const bytes = await readFile(archive);
  return { archive, spec: {version, target, bytes:bytes.length, sha256:hash(bytes)} };
}
async function within(fn) {
  const root = await mkdtemp(join(tmpdir(),'solum-stage-node-test-'));
  try { await fn(root); } finally { await rm(root,{recursive:true,force:true}); }
}
test('verified archive stages only the runtime, license and provenance',onUnix,()=>within(async root=>{
  const {archive,spec}=await fixture(root), output=join(root,'new runtime');
  await stageNodeRelease(archive, output, spec);
  assert.deepEqual((await readdir(output)).sort(),['LICENSE','bin','runtime.json']);
  assert.deepEqual(await readdir(join(output,'bin')),['node']);
  assert.equal(await readFile(join(output,'bin','node'),'utf8'),'synthetic not executable code');
  assert.equal(await readFile(join(output,'LICENSE'),'utf8'),'synthetic license');
  assert.equal((await lstat(join(output,'bin','node'))).mode & 0o777,0o755);
  assert.equal(JSON.parse(await readFile(join(output,'runtime.json'),'utf8')).sha256,spec.sha256);
}));
test('refuses changed bytes, wrong target length and linked archive without output',onUnix,()=>within(async root=>{
  const {archive,spec}=await fixture(root), output=join(root,'new runtime');
  const bytes=await readFile(archive); bytes[0]^=1; await writeFile(archive,bytes);
  await assert.rejects(stageNodeRelease(archive,output,spec),/SHA-256/);
  await assert.rejects(stageNodeRelease(archive,output,{...spec,bytes:spec.bytes+1}),/size/);
  await symlink(archive,join(root,'link'));
  await assert.rejects(stageNodeRelease(join(root,'link'),output,spec));
  await assert.rejects(lstat(output),/ENOENT/);
}));
test('never overwrites an existing output; removes partial output if a required member is missing',onUnix,()=>within(async root=>{
  const {archive,spec}=await fixture(root,{license:false});
  const existing=join(root,'existing'), output=join(root,'new runtime');
  await mkdir(existing);await writeFile(join(existing,'keep'),'keep');
  await assert.rejects(stageNodeRelease(archive,existing,spec),/already exists/);
  assert.equal(await readFile(join(existing,'keep'),'utf8'),'keep');
  await assert.rejects(stageNodeRelease(archive,output,spec),/LICENSE/);
  await assert.rejects(lstat(output),/ENOENT/);
}));
test('CLI only accepts the pinned release targets',onUnix,()=>within(async root=>{
  const {archive}=await fixture(root),output=join(root,'new runtime');
  for(const target of ['linux-arm64','../bad','darwin-arm64','linux-x64']){
    const result=spawnSync(process.execPath,[script,target,archive,output],{encoding:'utf8'});
    assert.notEqual(result.status,0); await assert.rejects(lstat(output),/ENOENT/);
  }
  const link=join(root,'stage-node.mjs'); await symlink(script,link);
  const linked=spawnSync(process.execPath,[link,'darwin-arm64',archive,output],{encoding:'utf8'});
  assert.notEqual(linked.status,0); assert.match(linked.stderr,/size/);
  assert.deepEqual(Object.keys(NODE_RELEASE.targets).sort(),['darwin-arm64','darwin-x64','linux-x64','win-x64']);
}));

test('capture headers are opt-in exact members of the same authenticated snapshot',onUnix,()=>within(async root=>{
  const {archive,spec}=await fixture(root),output=join(root,'signed runtime');
  await stageNodeRelease(archive,output,spec,true);
  assert.deepEqual((await readdir(join(output,'capture-headers'))).sort(),['js_native_api.h','js_native_api_types.h','node_api.h','node_api_types.h']);
  assert.equal(await readFile(join(output,'capture-headers','node_api.h'),'utf8'),'fixture node_api.h');
}));

/** A zip as the one for Windows: each file with its own head, then the list of all. */
function zip(files, {method = 8, size, note = ''} = {}) {
  const parts=[], list=[]; let at=0;
  for (const [name,text] of files) {
    const bytes=Buffer.from(text), data=method===8?deflateRawSync(bytes):bytes, head=Buffer.alloc(30), entry=Buffer.alloc(46), path=Buffer.from(name), extra=Buffer.from('more');
    for (const [to,offset] of [[head,0],[entry,2]]) {
      to.writeUInt16LE(method,8+offset); to.writeUInt32LE(crc32(bytes),14+offset); to.writeUInt32LE(data.length,18+offset);
      to.writeUInt32LE(size??bytes.length,22+offset); to.writeUInt16LE(path.length,26+offset); to.writeUInt16LE(extra.length,28+offset);
    }
    head.writeUInt32LE(0x04034b50,0); entry.writeUInt32LE(0x02014b50,0); entry.writeUInt32LE(at,42);
    parts.push(head,path,extra,data); list.push(entry,path,extra);
    at+=head.length+path.length+extra.length+data.length;
  }
  const names=Buffer.concat(list), end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50,0); end.writeUInt16LE(files.length,8); end.writeUInt16LE(files.length,10); end.writeUInt32LE(names.length,12); end.writeUInt32LE(at,16);
  return Buffer.concat([...parts,names,end,Buffer.from(note)]);
}
const windowsFiles=[['node-v0.0.0-win-x64/CHANGELOG.md','not bundled'],['node-v0.0.0-win-x64/node.exe','synthetic program '.repeat(50)],['node-v0.0.0-win-x64/LICENSE','synthetic license']];
const windowsSpec=bytes=>({version:'0.0.0',target:'win-x64',bytes:bytes.length,sha256:hash(bytes)});
test('takes the program and its license out of the zip for Windows',()=>within(async root=>{
  for (const method of [8,0]) {
    const bytes=zip(windowsFiles,{method}), archive=join(root,'node-'+method+'.zip'), output=join(root,'runtime-'+method);
    await writeFile(archive,bytes);
    await stageNodeRelease(archive,output,windowsSpec(bytes));
    assert.deepEqual((await readdir(output)).sort(),['LICENSE','bin','runtime.json']);
    assert.deepEqual(await readdir(join(output,'bin')),['node.exe']);
    assert.equal(await readFile(join(output,'bin','node.exe'),'utf8'),windowsFiles[1][1]);
    assert.equal(await readFile(join(output,'LICENSE'),'utf8'),'synthetic license');
    const {source,archive:name}=JSON.parse(await readFile(join(output,'runtime.json'),'utf8'));
    assert.deepEqual([source,name],['https://nodejs.org/dist/v0.0.0/node-v0.0.0-win-x64.zip','node-v0.0.0-win-x64.zip']);
    await assert.rejects(stageNodeRelease(archive,join(root,'headers'),windowsSpec(bytes),true),/headers/);
  }
}));
test('leaves nothing of a zip that is not as expected',()=>within(async root=>{
  const output=join(root,'new runtime'), archive=join(root,'node.zip');
  const cut=zip(windowsFiles); cut.writeUInt32LE(cut.length,cut.length-6);
  const elsewhere=zip(windowsFiles.map(([name,text])=>['../'+name,text]));
  for (const bytes of [zip(windowsFiles.slice(0,2)),zip(windowsFiles,{size:3}),zip(windowsFiles,{method:12}),zip(windowsFiles,{note:'x'}),zip([]),Buffer.from('no zip'),cut,elsewhere]) {
    await writeFile(archive,bytes);
    await assert.rejects(stageNodeRelease(archive,output,windowsSpec(bytes)),/Cannot extract/);
    await assert.rejects(lstat(output),/ENOENT/);
  }
}));
