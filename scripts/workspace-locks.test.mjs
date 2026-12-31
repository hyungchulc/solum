import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const read=(path)=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const importers=(lock)=>{
  const start=lock.indexOf('importers:');
  const end=lock.indexOf('\npackages:',start);
  assert.ok(start>=0&&end>start);
  return Array.from(lock.slice(start,end).matchAll(/^  ([^ :]+):$/gm),m=>m[1]);
};
const policy=(path)=>{
  const text=read(path);
  assert.match(text,/^minimumReleaseAge: 1440$/m);
  assert.match(text,/^allowBuilds:\n  esbuild: true\nonlyBuiltDependencies:\n  - esbuild\s*$/m);
  assert.doesNotMatch(text,/minimumReleaseAgeExclude|dangerouslyAllowAllBuilds|ignoreScripts: true/);
  return text;
};
test('desktop, website and phone app have independent lock importers and equally strict dependency policies',()=>{
  assert.deepEqual(importers(read('pnpm-lock.yaml')),['.','apps/desktop','packages/core','packages/daemon']);
  assert.deepEqual(importers(read('apps/website/pnpm-lock.yaml')),['.']);
  assert.deepEqual(importers(read('apps/mobile/pnpm-lock.yaml')),['.']);
  assert.match(policy('pnpm-workspace.yaml'),/^packages:\n  - "packages\/\*"\n  - "apps\/desktop"/m);
  assert.match(policy('apps/website/pnpm-workspace.yaml'),/^packages: \[\]$/m);
  assert.match(policy('apps/mobile/pnpm-workspace.yaml'),/^packages: \[\]$/m);
  for(const app of ['website','mobile']){
    const {dependencies,devDependencies}=JSON.parse(read(`apps/${app}/package.json`));
    for(const value of Object.values({...dependencies,...devDependencies})) assert.doesNotMatch(value,/^(workspace:|link:|file:)/);
  }
});
test('website frozen install/build/typecheck/test remain part of required CI',()=>{
  const ci=read('.github/workflows/ci.yml');
  const website=ci.slice(ci.indexOf('\n  website:'),ci.indexOf('\n  phone:'));
  assert.match(website,/working-directory: apps\/website/);
  for(const step of ['install --frozen-lockfile','build','typecheck','test']){
    assert.ok(website.includes('- run: pnpm '+step),step);
  }
  assert.match(ci,/needs: \[changes, linux, website, phone, rust, macos, windows\]/);
  assert.match(ci,/WEBSITE: \$\{\{ needs.website.result \}\}/);
  assert.match(ci,/for r in "\$CHANGES" "\$LINUX" "\$WEBSITE" "\$PHONE" "\$RUST" "\$WINDOWS"/);
});
test('the phone app is checked in required CI, and made only on request',()=>{
  const ci=read('.github/workflows/ci.yml'),phone=ci.slice(ci.indexOf('\n  phone:'),ci.indexOf('\n  rust:'));
  for(const step of ['typecheck','test','bundle']) assert.ok(phone.includes('- run: pnpm '+step+'\n        working-directory: apps/mobile'),step);
  assert.match(ci,/PHONE: \$\{\{ needs.phone.result \}\}/);
  assert.match(read('.github/workflows/phone.yml'),/^on:\n  workflow_dispatch:\n\npermissions:\n  contents: read$/m);
});
