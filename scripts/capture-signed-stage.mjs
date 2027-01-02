// The optional team signature of the app and of the programs in it. Starts none of them.
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function captureSigningRequirement(id, team, profile) {
  if (!['dev.solum.app','dev.solum.app.capture-runtime','dev.solum.app.capture-helper','dev.solum.app.meeting-helper','dev.solum.app.local-speech'].includes(id) ||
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
export function verifyMachO(bytes, arch) {
  const cpu={arm64:0x0100000c,x64:0x01000007}[arch];
  if (!cpu || bytes.length<32 || bytes.readUInt32LE(0)!==0xfeedfacf ||
      bytes.readUInt32LE(4)!==cpu || bytes.readUInt32LE(12)!==2)
    throw Error('Not a thin Mach-O executable for the selected architecture.');
}
export async function stageCaptureVerifier({repoDir,stagedDir,arch,run,env}) {
  const scratch=join(stagedDir,'verify-build'), triple=arch==='arm64'?'arm64-apple-macosx14.0':'x86_64-apple-macosx14.0';
  await mkdir(scratch,{mode:0o700});
  // Independent static verifier checks the actual embedded CodeDirectory flags
  // and entitlements, not just the CLI's successful signing exit code.
  const verifier=join(scratch,'verify-signature');
  run('/usr/bin/clang',['-target',triple,'-std=c11','-Wall','-Wextra','-Werror',
    join(repoDir,'native/macos-capture-attestation/verify-signature.c'),'-framework','Security','-framework','CoreFoundation','-o',verifier],
    {cwd:repoDir,env,stdio:'inherit'});
  verifyMachO(await canonicalFile(verifier),arch);
  return {scratch,verifier};
}
/** With the hardened runtime, macOS refuses the microphone, Notes, Mail, Contacts and the rest without a question when these are not in the signature. */
const appEntitlements=fileURLToPath(new URL('../apps/desktop/src-tauri/Entitlements.plist',import.meta.url));
export async function signCaptureCopy({app,stage,plan,run}) {
  const env={PATH:'/usr/bin:/bin',LANG:'C'};
  const sign=(path,id,entitlements)=>run('/usr/bin/codesign',['--force','--sign',plan.identity,'--identifier',id,
    '--options','runtime,library','--timestamp=none',...(entitlements?['--entitlements',entitlements]:[]),path],{env,stdio:'inherit'});
  const check=(path,id,node=false)=>{
    const req=captureSigningRequirement(id,plan.team,plan.profile)+' and certificate leaf = H"'+plan.identity+'"';
    // codesign interprets a bare requirement as a filename. SecRequirement takes the expression itself.
    run('/usr/bin/codesign',['--verify','--strict','-R','='+req,path],{env,stdio:'inherit'});
    run(stage.verifier,[path,req,node?'node':'ordinary'],{env,stdio:'inherit'});
  };
  const entitlements=join(stage.scratch,'node-jit.plist');
  await writeFile(entitlements,'<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>\n',{flag:'wx',mode:0o600});
  const nested=plan.code.slice(0,-1), outer=plan.code.at(-1);
  // Only known nested code, no --deep signing. Explicit library validation
  // and allow-jit only for Node; never disable-library-validation. Only the
  // app itself has the entitlements of its own file.
  for(const code of nested) {
    const path=join(app,code.path);await canonicalFile(path,256*1024*1024);
    sign(path,code.identifier,code===nested[0]?entitlements:undefined);
    check(path,code.identifier,code===nested[0]);
  }
  sign(app,outer.identifier,appEntitlements);
  for(const code of nested) check(join(app,code.path),code.identifier,code===nested[0]);
  check(app,outer.identifier);
  run('/usr/bin/codesign',['--verify','--deep','--strict',app],{env,stdio:'inherit'});
}
