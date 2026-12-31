// Package a pinned, previously downloaded official Node archive for macOS, Linux or Windows. No download,
// developer runtime copy, installer, or app startup is performed here.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, realpathSync } from 'node:fs';
import { chmod, lstat, mkdir, open, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';

export const NODE_RELEASE = Object.freeze({
  version: '24.24.0',
  // https://nodejs.org/dist/v24.24.0/SHASUMS256.txt, signed 2026-12-09.
  signer: '5BE8A3F6C8A5C01D106C0AD820B1A390B168D356',
  targets: Object.freeze({
    'darwin-arm64': Object.freeze({bytes: 53_188_409, sha256: 'a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14'}),
    'darwin-x64': Object.freeze({bytes: 54_598_457, sha256: '584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272'}),
    'linux-x64': Object.freeze({bytes: 58_536_341, sha256: 'dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937'}),
    'win-x64': Object.freeze({bytes: 37_858_374, sha256: '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'}),
  }),
});

const MAX_ARCHIVE = 128 * 1024 * 1024;
const MAX_MEMBER = 256 * 1024 * 1024;

/** Extract exactly one known member to a newly created regular file, not the archive's paths. */
async function member(archive, name, path, mode) {
  const file = await open(path, 'wx', mode);
  try {
    // The checked immutable in-memory snapshot is what tar receives. Do not pass
    // the original filename to tar, and do not inherit TAR_OPTIONS or PATH.
    const result = spawnSync('/usr/bin/tar', ['-xOzf', '-', '--', name], {
      input: archive, stdio: ['pipe', file.fd, 'pipe'], env: {PATH:'/usr/bin:/bin', LANG:'C'},
      timeout: 120_000, maxBuffer: 1024 * 1024,
    });
    if (result.error || result.status !== 0 || !(await file.stat()).size) {
      throw Error('Cannot extract '+name+': '+(result.error?.message || String(result.stderr)));
    }
    await file.chmod(mode);
  } finally {
    await file.close();
  }
}

/** The same out of the zip for Windows, which the tar of Linux does not read. The list at its end says where a file is. */
async function zipMember(archive, name, path, mode) {
  const wrong = () => Error('Cannot extract '+name+': it is not in the archive as expected');
  // The list ends with a mark and 18 more bytes, when no note follows.
  const end = archive.length - 22;
  if (end < 0 || archive.readUInt32LE(end) !== 0x06054b50) throw wrong();
  let at = archive.readUInt32LE(end + 16), bytes;
  for (let left = archive.readUInt16LE(end + 10); left && !bytes; left--) {
    if (at + 46 > end || archive.readUInt32LE(at) !== 0x02014b50) throw wrong();
    const [method, packed, size, local] = [archive.readUInt16LE(at + 10), archive.readUInt32LE(at + 20), archive.readUInt32LE(at + 24), archive.readUInt32LE(at + 42)];
    const after = at + 46 + archive.readUInt16LE(at + 28);
    if (archive.toString('utf8', at + 46, after) === name) {
      if (local + 30 > at || archive.readUInt32LE(local) !== 0x04034b50 || !size || size > MAX_MEMBER) throw wrong();
      const from = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28), data = archive.subarray(from, from + packed);
      bytes = method === 8 ? inflateRawSync(data, {maxOutputLength:MAX_MEMBER}) : data;
      if (![0, 8].includes(method) || bytes.length !== size) throw wrong();
    }
    at = after + archive.readUInt16LE(at + 30) + archive.readUInt16LE(at + 32);
  }
  if (!bytes) throw wrong();
  await writeFile(path, bytes, {flag:'wx', mode});
  await chmod(path, mode);
}

/** The CLI only calls this with NODE_RELEASE. An explicit spec enables small deterministic tests. */
export async function stageNodeRelease(archivePath, output, spec, headers = false) {
  const {version,target,bytes,sha256} = spec;
  if (!/^\d+\.\d+\.\d+$/.test(version) || !Object.hasOwn(NODE_RELEASE.targets,target) ||
      !Number.isSafeInteger(bytes) || bytes < 1 || bytes > MAX_ARCHIVE || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw Error('Invalid Node release specification');
  }
  const windows = target === 'win-x64';
  // They are for the capture of the Mac, and the zip has none.
  if (windows && headers) throw Error('There are no capture headers for Windows');
  const file = await open(archivePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  let archive;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size !== bytes) throw Error('Unexpected archive size or type');
    // One bounded snapshot, not a second read of a potentially replaced file.
    archive = Buffer.alloc(bytes);
    let offset=0;
    while(offset<bytes) {
      const {bytesRead}=await file.read(archive,offset,bytes-offset,offset);
      if (!bytesRead) break;
      offset+=bytesRead;
    }
    if (offset !== bytes || (await file.stat()).size !== bytes) throw Error('Archive size changed');
  } finally {
    await file.close();
  }
  if (createHash('sha256').update(archive).digest('hex') !== sha256) {
    throw Error('Node archive SHA-256 does not match the pinned release');
  }
  const prefix = `node-v${version}-${target}`;
  try { await mkdir(output,{mode:0o700}); }
  catch (error) {
    if (error.code === 'EEXIST') throw Error('Output already exists: '+output);
    throw error;
  }
  const identity=await lstat(output,{bigint:true});
  try {
    await mkdir(join(output,'bin'));
    const put = windows ? zipMember : member, program = windows ? 'node.exe' : 'node';
    await put(archive,prefix+(windows ? '/' : '/bin/')+program,join(output,'bin',program),0o755);
    await put(archive,prefix+'/LICENSE',join(output,'LICENSE'),0o644);
    if (headers) {
      await mkdir(join(output,'capture-headers'),{mode:0o700});
      for (const name of ['node_api.h','node_api_types.h','js_native_api.h','js_native_api_types.h'])
        await member(archive,prefix+'/include/node/'+name,join(output,'capture-headers',name),0o600);
    }
    const archiveName=prefix+(windows ? '.zip' : '.tar.gz');
    await writeFile(join(output,'runtime.json'),JSON.stringify({
      version,target,archive:archiveName,bytes,sha256,
      source:`https://nodejs.org/dist/v${version}/${archiveName}`,
    },null,2)+'\n',{flag:'wx'});
  } catch (error) {
    // Clean only the directory newly created here; don't remove a replaced destination.
    const found=await lstat(output,{bigint:true}).catch(()=>null);
    if(found?.isDirectory() && found.dev===identity.dev && found.ino===identity.ino) {
      await rm(output,{recursive:true,force:true});
    }
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  try {
    const [target,archive,output,...rest]=process.argv.slice(2);
    if (!target || !archive || !output || (rest.length && (rest.length!==1 || rest[0]!=='--capture-headers')) || !Object.hasOwn(NODE_RELEASE.targets,target)) {
      throw Error('Usage: node scripts/stage-node.mjs <darwin-arm64|darwin-x64|linux-x64|win-x64> <official-archive> <new-output-directory>');
    }
    await stageNodeRelease(resolve(archive),resolve(output),{version:NODE_RELEASE.version,target,...NODE_RELEASE.targets[target]},rest.length===1);
    console.log('Staged verified Node runtime at '+resolve(output));
  } catch(error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode=1;
  }
}
