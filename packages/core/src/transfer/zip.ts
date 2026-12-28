import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";

/** A file inside an archive or a folder that is read. Paths use forward slashes and are relative. */
export interface BundleFile {
  path: string;
  bytes: Uint8Array;
}

export class UnsafePathError extends Error {}

export const ZIP_LIMITS = {
  /** Most files in one archive, nested archives counted. */
  entries: 20_000,
  /** Most bytes one archive may unpack to. */
  totalBytes: 512 * 1024 * 1024,
  nestedDepth: 3,
};

/**
 * A safe relative path: forward slashes, no empty, "." or ".." parts, no drive letters, no leading slash,
 * no backslashes, colons or control characters. Throws {@link UnsafePathError} otherwise.
 */
export function safeRelativePath(raw: string): string {
  const path = raw.replace(/^\.\//, "");
  if (!path || path.startsWith("/") || /^[a-zA-Z]:/.test(path)) throw new UnsafePathError("Path is absolute: " + raw);
  const parts = path.split("/").filter((part, index, all) => !(part === "" && index === all.length - 1));
  for (const part of parts) {
    if (!part || part === "." || part === "..") throw new UnsafePathError("Path leaves its folder: " + raw);
    if (/[\\:\x00-\x1f]/.test(part)) throw new UnsafePathError("Path has characters that are not allowed: " + raw);
  }
  return parts.join("/");
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

function findEnd(view: DataView): number {
  const start = Math.max(0, view.byteLength - 22 - 0xffff);
  for (let at = view.byteLength - 22; at >= start; at--) {
    if (view.getUint32(at, true) === EOCD) return at;
  }
  throw new Error("This is not a zip file.");
}

/** Reads every file of a zip archive. Refuses paths that escape the folder, and archives that unpack too far. */
export function readZip(data: Uint8Array, budget = { entries: 0, bytes: 0 }, depth = 0): BundleFile[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const end = findEnd(view);
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  if (count === 0xffff || at === 0xffffffff) throw new Error("Zip64 archives are not supported.");
  const files: BundleFile[] = [];
  for (let i = 0; i < count; i++) {
    if (at + 46 > view.byteLength || view.getUint32(at, true) !== CENTRAL) throw new Error("The zip file is damaged.");
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const compressedSize = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const external = view.getUint32(at + 38, true);
    const localAt = view.getUint32(at + 42, true);
    const rawName = Buffer.from(data.subarray(at + 46, at + 46 + nameLength)).toString("utf8");
    at += 46 + nameLength + extraLength + commentLength;
    if (rawName.endsWith("/")) continue;
    // Unix symbolic links are stored as files whose content is the target. They are left out.
    if (((external >>> 16) & 0xf000) === 0xa000) continue;
    const path = safeRelativePath(rawName);
    if (flags & 0x1) throw new Error("Encrypted zip files are not supported: " + path);
    if (compressedSize === 0xffffffff || size === 0xffffffff) throw new Error("Zip64 archives are not supported.");
    if (++budget.entries > ZIP_LIMITS.entries) throw new Error("The zip file has too many files.");
    if (localAt + 30 > view.byteLength || view.getUint32(localAt, true) !== LOCAL) throw new Error("The zip file is damaged.");
    const start = localAt + 30 + view.getUint16(localAt + 26, true) + view.getUint16(localAt + 28, true);
    if (start + compressedSize > view.byteLength) throw new Error("The zip file is damaged.");
    if (budget.bytes + size > ZIP_LIMITS.totalBytes) throw new Error("The zip file unpacks to too much data.");
    const packed = data.subarray(start, start + compressedSize);
    let bytes: Uint8Array;
    if (method === 0) bytes = packed;
    else if (method === 8) {
      try {
        bytes = inflateRawSync(packed, { maxOutputLength: Math.max(1, ZIP_LIMITS.totalBytes - budget.bytes) });
      } catch {
        throw new Error("The zip file is damaged: " + path);
      }
    } else throw new Error("The zip file uses a compression that is not supported: " + path);
    if (bytes.length !== size || (crc32(bytes) >>> 0) !== crc) throw new Error("The zip file is damaged: " + path);
    budget.bytes += bytes.length;
    if (/\.zip$/i.test(path) && depth < ZIP_LIMITS.nestedDepth) {
      // Notion puts a zip inside the zip it gives you.
      const folder = path.slice(0, -4);
      for (const inner of readZip(bytes, budget, depth + 1)) files.push({ path: folder + "/" + inner.path, bytes: inner.bytes });
      continue;
    }
    files.push({ path, bytes });
  }
  return files;
}

function dosTime(date: Date): { time: number; date: number } {
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    date: ((Math.max(1980, date.getFullYear()) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

/** Writes a zip archive with deflated files and UTF-8 names. */
export function writeZip(files: BundleFile[], now = new Date()): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  const stamp = dosTime(now);
  let offset = 0;
  const names = new Set<string>();
  for (const file of files) {
    const path = safeRelativePath(file.path);
    if (names.has(path)) continue;
    names.add(path);
    const name = Buffer.from(path, "utf8");
    const raw = Buffer.from(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength);
    const packed = deflateRawSync(raw);
    const crc = crc32(raw) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(stamp.time, 10);
    local.writeUInt16LE(stamp.date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(CENTRAL, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt16LE(stamp.time, 12);
    entry.writeUInt16LE(stamp.date, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    parts.push(local, name, packed);
    central.push(entry, name);
    offset += local.length + name.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(EOCD, 0);
  end.writeUInt16LE(names.size, 8);
  end.writeUInt16LE(names.size, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}
