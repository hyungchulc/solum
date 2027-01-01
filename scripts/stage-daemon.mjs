// Stage only the production JavaScript and package metadata for a later native bundle.
// This does not download Node, start a daemon, sign a bundle, or modify an existing directory.
import { realpathSync } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const regular = async path => {
  if (!(await lstat(path)).isFile()) throw Error('Expected a regular file: '+path);
};

// Refuse a linked dist root or linked subdirectory as well as linked files.
async function builtModule(root, relative) {
  let dir = join(root,'dist');
  if (!(await lstat(dir)).isDirectory()) throw Error('Expected a built directory');
  const parts = relative.split(/[/\\]/);
  for (const part of parts.slice(0,-1)) {
    dir = join(dir,part);
    if (!(await lstat(dir)).isDirectory()) throw Error('Expected a built directory');
  }
  await regular(join(dir,parts.at(-1)));
}

// Beside the code there are stand-in servers and programs, made-up texts and measurements. Only tests and people who develop Solum use them.
const developing = path => /\.(test\w*|spec|fixtures|d)\.ts$|^benchmarks\/|^reprise\/testVault\.ts$/.test(path.replaceAll('\\','/'));

// Derive the file list from the checked-out source rather than copying stale tsc
// output or its tests, source maps, declarations, caches and development links.
async function sourceModules(dir, prefix = '') {
  const modules = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(prefix, entry.name);
    if (entry.isSymbolicLink()) throw Error('Unexpected source symlink: '+path);
    if (entry.isDirectory()) modules.push(...await sourceModules(join(dir, entry.name), path));
    else if (entry.isFile() && entry.name.endsWith('.ts') && !developing(path)) modules.push(path.slice(0,-3)+'.js');
  }
  return modules.sort();
}

async function packagePlan(name, destination) {
  const root = join(repo,'packages',name), meta = await json(join(root,'package.json'));
  const dependencies=meta.dependencies ?? {};
  const expected = name==='daemon' ? {'@solum/core':'workspace:*'} : {};
  if (meta.name !== '@solum/'+name || meta.type !== 'module' ||
      Object.keys(dependencies).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([key,value])=>dependencies[key]!==value) ||
      Object.keys(meta.optionalDependencies ?? {}).length || Object.keys(meta.peerDependencies ?? {}).length ||
      meta.bundleDependencies || meta.bundledDependencies || meta.imports ||
      (name==='core' ? Object.keys(meta.exports ?? {}).length!==1 ||
        meta.exports?.['.']?.import!==meta.main || Object.keys(meta.exports?.['.'] ?? {}).some(key=>!['import','types'].includes(key)) : meta.exports))
    throw Error('Runtime dependency contract changed for '+name+'; update the staging plan.');
  const paths=await sourceModules(join(root,'src'));
  for (const path of paths) {
    try { await builtModule(root,path); }
    catch { throw Error('Missing or non-regular compiled module '+name+'/dist/'+path+'; run pnpm --filter @solum/daemon... build.'); }
  }
  // What is left out must be needed by nothing that goes in: the app would not start, or fail much later.
  for (const path of paths) {
    const text=await readFile(join(root,'dist',path),'utf8');
    for (const [,,named] of text.matchAll(/(\bfrom\s*|\bimport\s*\(?\s*)["'](\.[^"'\n]*\.js)["']/g))
      if (!paths.includes(join(dirname(path),named))) throw Error('Staged module '+name+'/dist/'+path+' needs '+named+', which is not staged.');
  }
  for (const entry of [meta.main, ...(name==='daemon'?Object.values(meta.bin ?? {}):[])]) {
    if (typeof entry!=='string' || !entry.startsWith('./dist/') || !paths.includes(entry.slice(7)))
      throw Error('Unexpected runtime entry point for '+name);
  }
  // solum-mcp lets nobody in without a key when it finds this mark (packages/daemon/src/mcpStdio.ts).
  const manifest={name:meta.name,version:meta.version,type:'module',main:meta.main,
    ...(name==='core'?{exports:{'.':{import:meta.main}}}:{bin:meta.bin,solumInstalled:true})};
  return { root, destination, paths, manifest };
}

/** The plugins that come with Solum, from the examples. The same names as in packages/core/src/includedPlugins.ts, which finds them there. */
export const PLUGINS = ['app-plugin-connector','app-plugin-importer','app-plugin-exporter','memory-plugin-markdown','memory-plugin','memory-plugin-mem0'];
async function pluginFiles(dir, prefix = '') {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(prefix, entry.name);
    if (entry.name.startsWith('.')) continue;
    if (entry.isDirectory()) files.push(...await pluginFiles(join(dir, entry.name), path));
    else if (entry.isFile()) files.push(path);
    else throw Error('Unexpected file in a plugin: '+path);
  }
  return files.sort();
}

async function stage(output) {
  const plans=await Promise.all([packagePlan('core',join('node_modules','@solum','core')),packagePlan('daemon','daemon')]);
  // A developer's server.json can hold credentials. Bundle only the memory adapter code and manifest.
  const plugins=await Promise.all(PLUGINS.map(async name=>{
    const dir=join(repo,'examples',name);
    if (!name.startsWith('memory-plugin')) return {name,files:await pluginFiles(dir)};
    const files=['index.mjs','solum-memory.json'];
    for (const path of files) await regular(join(dir,path));
    return {name,files};
  }));
  await regular(join(repo,'LICENSE'));
  // Exclusive creation: never clear/reuse an existing output, even an empty one.
  try { await mkdir(output,{mode:0o700}); }
  catch (error) { if(error.code==='EEXIST') throw Error('Output already exists: '+output); throw error; }
  try {
    await copyFile(join(repo,'LICENSE'),join(output,'LICENSE'));
    for (const plan of plans) {
      const target=join(output,plan.destination);
      await mkdir(join(target,'dist'),{recursive:true});
      await writeFile(join(target,'package.json'),JSON.stringify(plan.manifest,null,2)+'\n');
      for (const path of plan.paths) {
        const destination=join(target,'dist',path);
        await mkdir(dirname(destination),{recursive:true});
        await copyFile(join(plan.root,'dist',path),destination);
      }
    }
    for (const {name,files} of plugins) for (const path of files) {
      const destination=join(output,'node_modules','@solum','core','plugins',name,path);
      await mkdir(dirname(destination),{recursive:true});
      await copyFile(join(repo,'examples',name,path),destination);
    }
  } catch (error) {
    // Only the directory created by this invocation is ours to remove.
    await rm(output,{recursive:true,force:true});
    throw error;
  }
}

// Not when a test only reads the list. The path that was given can lead over a link.
if (process.argv[1] && realpathSync(process.argv[1])===fileURLToPath(import.meta.url)) try {
  if (process.argv.length!==3) throw Error('Usage: node scripts/stage-daemon.mjs <new-output-directory>');
  const output=resolve(process.argv[2]);
  await stage(output);
  console.log('Staged daemon resources at '+output);
} catch(error) {
  console.error(error instanceof Error?error.message:String(error));
  process.exitCode=1;
}
