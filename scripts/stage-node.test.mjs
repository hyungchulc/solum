import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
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
  assert.deepEqual(Object.keys(NODE_RELEASE.targets).sort(),['darwin-arm64','darwin-x64','linux-x64']);
}));

test('capture headers are opt-in exact members of the same authenticated snapshot',onUnix,()=>within(async root=>{
  const {archive,spec}=await fixture(root),output=join(root,'signed runtime');
  await stageNodeRelease(archive,output,spec,true);
  assert.deepEqual((await readdir(join(output,'capture-headers'))).sort(),['js_native_api.h','js_native_api_types.h','node_api.h','node_api_types.h']);
  assert.equal(await readFile(join(output,'capture-headers','node_api.h'),'utf8'),'fixture node_api.h');
}));
