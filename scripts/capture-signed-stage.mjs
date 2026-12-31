// Explicit package-only capture signing. Never load the addon or start capture.
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, writeFile, rename, readdir } from 'node:fs/promises';
import { join, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

export function captureSigningRequirement(id, team, profile) {
  if (!['dev.solum.app','dev.solum.app.capture-runtime','dev.solum.app.capture-helper','dev.solum.app.capture-attestation','dev.solum.app.local-speech'].includes(id) ||
      !/^[A-Z0-9]{10}$/.test(team) || !['developer-id','local-development'].includes(profile)) throw Error('Invalid capture signing requirement.');
  const cert = profile === 'developer-id' ?
    'certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' :
    'certificate 1[field.1.2.840.113635.100.6.2.1] exists and certificate leaf[field.1.2.840.113635.100.6.1.2] exists and certificate leaf[field.1.2.840.113635.100.6.1.12] exists and !(certificate leaf[field.1.2.840.113635.100.6.1.13] exists)';
  return `anchor apple generic and identifier "${id}" and certificate leaf[subject.OU] = "${team}" and ${cert}`;
}
export function captureStageConfig(plan, env, opts) {
  if (!plan) {
    if (opts.captureIdentity !== null) throw Error('Capture identity requires an explicit capture signing profile.');
    return null;
  }
  if (!/^[a-fA-F0-9]{40}$/.test(opts.captureIdentity ?? '') || opts.skipBuild)
    throw Error('Signed capture staging requires --capture-identity with an exact certificate SHA-1 and a fresh build (no --skip-build).');
  // Only these compile-time pins reach the helper/host. Signing identity is
  // explicit and never selected from an ambient display name or fallback.
  return { ...plan, team: env.SOLUM_CAPTURE_SIGNING_TEAM_ID ?? env.SOLUM_CAPTURE_LOCAL_DEVELOPMENT_TEAM_ID,
    identity: opts.captureIdentity.toUpperCase() };
}
async function canonicalFile(path, max = 64*1024*1024) {
  const st = await lstat(path);
  if (!st.isFile() || st.nlink!==1 || st.size<1 || st.size>max || await realpath(path)!==path)
    throw Error('Invalid canonical capture staging file.');
  const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {
    const same = a => a.dev===st.dev && a.ino===st.ino && a.size===st.size && a.mtimeMs===st.mtimeMs && a.ctimeMs===st.ctimeMs;
    if(!same(await fd.stat())) throw Error('Changed capture staging file.');
    const bytes=await fd.readFile();
    if (!same(await fd.stat()) || !same(await lstat(path))) throw Error('Changed capture staging file.');
    return bytes;
  } finally { await fd.close(); }
}
export function verifyCaptureMachO(bytes, arch, kind) {
  const cpu={arm64:0x0100000c,x64:0x01000007}[arch];
  if (!cpu || bytes.length<32 || bytes.readUInt32LE(0)!==0xfeedfacf ||
      bytes.readUInt32LE(4)!==cpu || bytes.readUInt32LE(12)!==kind)
    throw Error('Wrong capture Mach-O architecture or file type.');
}
export async function stageCapture({repoDir,stagedDir,arch,run,plan,env}) {
  const scratch=join(stagedDir,'capture-build');
  await mkdir(scratch,{mode:0o700});
  const headers=join(scratch,'headers');
  // These headers were extracted from the SAME pinned archive snapshot as the
  // runtime. Move outside the bundle manifest; never ship compiler headers.
  await rename(join(stagedDir,'runtime','capture-headers'),headers);
  for(const name of ['node_api.h','node_api_types.h','js_native_api.h','js_native_api_types.h'])
    await canonicalFile(join(headers,name),1024*1024);
  const triple=arch==='arm64'?'arm64-apple-macosx14.0':'x86_64-apple-macosx14.0';
  const swift=['build','--package-path',join(repoDir,plan.packageSource),'--scratch-path',join(scratch,'swift'),
    '--configuration','release','--triple',triple,'--jobs','1','--disable-automatic-resolution','--product',plan.helperProduct];
  run('/usr/bin/swift',swift,{cwd:repoDir,env,stdio:'inherit'});
  const bin=String(run('/usr/bin/swift',[...swift,'--show-bin-path'],{cwd:repoDir,env,encoding:'utf8'})).trim();
  if(!isAbsolute(bin)||/[\r\n]/.test(bin))throw Error('Invalid capture helper product path.');
  const rel=relative(join(scratch,'swift'),await realpath(bin));
  if(!rel||rel==='..'||rel.startsWith('../')||isAbsolute(rel))throw Error('Capture helper escaped owned build.');
  const helper=join(await realpath(bin),plan.helperProduct), helperBytes=await canonicalFile(helper);
  verifyCaptureMachO(helperBytes,arch,2);
  const pin=join(repoDir,'native/macos-capture/Sources/CaptureBuildPin'),
    native=join(repoDir,'native/macos-capture-attestation'), addon=join(scratch,'solum-capture-attestation.node');
  const define=plan.profile==='developer-id'?'SOLUM_CAPTURE_RELEASE_TEAM':'SOLUM_CAPTURE_LOCAL_TEAM';
  run('/usr/bin/clang',['-target',triple,'-std=c11','-D_DARWIN_C_SOURCE','-DNAPI_VERSION=8','-Wall','-Wextra','-Werror',
    `-D${define}="${plan.team}"`,'-I'+headers,'-I'+join(pin,'include'),'-bundle','-undefined','dynamic_lookup',
    join(native,'attestation.c'),join(pin,'CaptureBuildPin.c'),'-framework','Security','-framework','CoreFoundation','-lbsm','-o',addon],
    {cwd:repoDir,env,stdio:'inherit'});
  const addonBytes=await canonicalFile(addon);verifyCaptureMachO(addonBytes,arch,8);
  // Independent static verifier checks the actual embedded CodeDirectory flags
  // and entitlements, not just the CLI's successful signing exit code.
  const verifier=join(scratch,'verify-signature');
  run('/usr/bin/clang',['-target',triple,'-std=c11','-Wall','-Wextra','-Werror',
    join(native,'verify-signature.c'),'-framework','Security','-framework','CoreFoundation','-o',verifier],
    {cwd:repoDir,env,stdio:'inherit'});
  verifyCaptureMachO(await canonicalFile(verifier),arch,2);
  return {scratch,helperBytes,addonBytes,verifier};
}
/** With the hardened runtime, macOS refuses the microphone, Notes, Mail, Contacts and the rest without a question when these are not in the signature. */
const appEntitlements=fileURLToPath(new URL('../apps/desktop/src-tauri/Entitlements.plist',import.meta.url));
export async function signCaptureCopy({app,stage,plan,run}) {
  const env={PATH:'/usr/bin:/bin',LANG:'C'};
  const sign=(path,id,entitlements)=>run('/usr/bin/codesign',['--force','--sign',plan.identity,'--identifier',id,
    '--options','runtime,library','--timestamp=none',...(entitlements?['--entitlements',entitlements]:[]),path],{env,stdio:'inherit'});
  const check=(path,id,node=false)=>{
    const req=captureSigningRequirement(id,plan.team,plan.profile)+' and certificate leaf = H"'+plan.identity+'"';
    run('/usr/bin/codesign',['--verify','--strict','-R',req,path],{env,stdio:'inherit'});
    run(stage.verifier,[path,req,node?'node':'ordinary'],{env,stdio:'inherit'});
  };
  for(const name of ['Helpers','Frameworks']) {
    const dir=join(app,'Contents',name);
    try { await mkdir(dir,{mode:0o755}); }
    catch(e) {
      if(e.code!=='EEXIST'||!(await lstat(dir)).isDirectory()||await realpath(dir)!==dir||(await readdir(dir)).length)
        throw Error('Unexpected preexisting nested code directory.');
    }
  }
  await writeFile(join(app,plan.code[1].path),stage.helperBytes,{flag:'wx',mode:0o755});
  await writeFile(join(app,plan.code[2].path),stage.addonBytes,{flag:'wx',mode:0o755});
  const entitlements=join(stage.scratch,'node-jit.plist');
  await writeFile(entitlements,'<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>\n',{flag:'wx',mode:0o600});
  const speech={path:'Contents/Resources/speech/bin/solum-local-speech-file',identifier:'dev.solum.app.local-speech'};
  const nested=[...plan.code.slice(0,3),speech];
  // Only known nested code, no --deep signing. Explicit library validation
  // and allow-jit only for Node; never disable-library-validation. Only the
  // app itself has the entitlements of its own file.
  for(const code of nested) {
    const path=join(app,code.path);await canonicalFile(path,256*1024*1024);
    sign(path,code.identifier,code===nested[0]?entitlements:undefined);
    check(path,code.identifier,code===nested[0]);
  }
  sign(app,plan.code[3].identifier,appEntitlements);
  for(const code of nested) check(join(app,code.path),code.identifier,code===nested[0]);
  check(app,plan.code[3].identifier);
  run('/usr/bin/codesign',['--verify','--deep','--strict',app],{env,stdio:'inherit'});
}
