import { crc32, createInflateRaw, deflateRawSync, inflateRawSync } from "node:zlib";
import { told } from "../texts.js";

/** A file inside an archive or a folder that is read. Paths use forward slashes and are relative. */
export interface BundleFile {
  path: string;
  bytes: Uint8Array;
}

/** The user can do something about it, so the message goes to them. */
export class TransferError extends Error {}
export class UnsafePathError extends TransferError {}

/** For everything that is read or written at once, wherever it comes from, because all of it is held in memory. */
export const TRANSFER_LIMITS = { files: 20_000, bytes: 512 * 1024 * 1024, zipsInZips: 3 };

export const tooMuch = () => told(TransferError, "This is more than Solum takes at once: {files} files or {size} MB.",
  { files: TRANSFER_LIMITS.files, size: TRANSFER_LIMITS.bytes / 1024 / 1024 });
const damaged = () => told(TransferError, "This zip file is damaged.");
const unreadable = () => told(TransferError, "This zip file uses something that Solum cannot read, such as a password or more than 4 GB.");

/** Whether a path that `safeRelativePath` refuses leads somewhere else, or only has a name that not every system takes. */
export const leadsAway = (path: string) => /^[a-z]:|^\/|\\/i.test(path) || path.split("/").includes("..");

/**
 * A path that stays in its folder, with forward slashes. Letters that can be written in two ways are written in one: a Mac takes
 * Korean ones apart in the names of files, and links to them are typed in one piece.
 */
export function safeRelativePath(raw: string): string {
  const parts = raw.replace(/^\.\//, "").split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || /[\\:\x00-\x1f]/.test(part))) {
    throw told(UnsafePathError, "This path leads out of its folder or cannot be used everywhere: {path}", { path: raw });
  }
  return parts.join("/").normalize("NFC");
}

/** A syllable of Korean among letters of two bytes. Japanese has no letter that begins like it. */
const HANGUL = /^(?:[\x00-\x7f]|[\x81-\xfe][\x00-\xff])*?[\xb0-\xc8][\xa1-\xfe]/;
const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー]{2}/u;

/**
 * The names in a zip. The Explorer of a Korean or Japanese Windows writes them in the letters of that system, and leaves out the mark
 * for UTF-8. A Mac leaves it out too, but writes UTF-8. So the names without the mark are looked at together, because a short one can
 * be read in more than one way. What cannot be read stays with signs for that.
 */
function namesOf(raw: { bytes: Buffer; marked: boolean }[]): string[] {
  const bare = raw.flatMap(({ bytes, marked }) => (marked ? [] : [bytes]));
  const fits = (encoding: string) => {
    const decoder = new TextDecoder(encoding, { fatal: true });
    try {
      return bare.map((name) => decoder.decode(name));
    } catch {
      return undefined;
    }
  };
  let encoding = "utf-8";
  if (!fits(encoding)) {
    if (bare.some((name) => HANGUL.test(name.toString("latin1")))) encoding = "euc-kr";
    else if (fits("shift_jis")?.some((name) => JAPANESE.test(name))) encoding = "shift_jis";
  }
  const decoder = new TextDecoder(encoding);
  return raw.map(({ bytes, marked }) => (marked ? bytes.toString("utf8") : decoder.decode(bytes)));
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

function findEnd(view: DataView): number {
  const start = Math.max(0, view.byteLength - 22 - 0xffff);
  for (let at = view.byteLength - 22; at >= start; at--) {
    if (view.getUint32(at, true) === EOCD) return at;
  }
  throw damaged();
}

interface ZipEntry { /** As it is written there, and not checked. */ name: string; flags: number; method: number; crc: number; packed: number; size: number; external: number; localAt: number }

/** What the list at the end of an archive says is in it. Folders are left out. */
function directoryOf(data: Uint8Array, view: DataView): ZipEntry[] {
  const end = findEnd(view);
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  if (count === 0xffff || at === 0xffffffff) throw unreadable();
  const entries: ZipEntry[] = [], raw: { bytes: Buffer; marked: boolean }[] = [];
  for (let i = 0; i < count; i++) {
    if (at + 46 > view.byteLength || view.getUint32(at, true) !== CENTRAL) throw damaged();
    const flags = view.getUint16(at + 8, true), nameLength = view.getUint16(at + 28, true);
    raw.push({ bytes: Buffer.from(data.subarray(at + 46, at + 46 + nameLength)), marked: !!(flags & 0x800) });
    entries.push({
      name: "", flags, method: view.getUint16(at + 10, true), crc: view.getUint32(at + 16, true), packed: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true), external: view.getUint32(at + 38, true), localAt: view.getUint32(at + 42, true),
    });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  for (const [i, name] of namesOf(raw).entries()) entries[i]!.name = name;
  // Unix symbolic links are stored as files whose content is the target. They are left out, too.
  return entries.filter(({ name, external }) => !name.endsWith("/") && ((external >>> 16) & 0xf000) !== 0xa000);
}

/** The bytes of one file, as they are packed. */
function packedOf(data: Uint8Array, view: DataView, { flags, packed, size, localAt }: ZipEntry): Uint8Array {
  if (flags & 0x1 || packed === 0xffffffff || size === 0xffffffff) throw unreadable();
  if (localAt + 30 > view.byteLength || view.getUint32(localAt, true) !== LOCAL) throw damaged();
  const start = localAt + 30 + view.getUint16(localAt + 26, true) + view.getUint16(localAt + 28, true);
  if (start + packed > view.byteLength) throw damaged();
  return data.subarray(start, start + packed);
}

/**
 * Reads every file of a zip archive. Refuses all of it when a path leads out of the folder, or when it unpacks too far. `odd` gets
 * the files whose names not every system takes, such as "Icon\\r" of a Mac. With `wanted`, only those files are looked at and unpacked.
 */
export function readZip(data: Uint8Array, odd: string[] = [], budget = { entries: 0, bytes: 0 }, depth = 0, wanted?: (path: string) => boolean): BundleFile[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const files: BundleFile[] = [], paths = new Set<string>();
  for (const entry of directoryOf(data, view)) {
    const { name: rawName, method, crc, size } = entry;
    if (wanted && !wanted(rawName)) continue;
    if (/[:\x00-\x1f]/.test(rawName) && !leadsAway(rawName)) {
      odd.push(rawName);
      continue;
    }
    const path = safeRelativePath(rawName);
    // Which of the two would it be?
    if (paths.has(path)) throw damaged();
    paths.add(path);
    if (++budget.entries > TRANSFER_LIMITS.files) throw tooMuch();
    const packed = packedOf(data, view, entry);
    if (budget.bytes + size > TRANSFER_LIMITS.bytes) throw tooMuch();
    let bytes: Uint8Array;
    if (method === 0) bytes = packed;
    else if (method === 8) {
      try {
        bytes = inflateRawSync(packed, { maxOutputLength: Math.max(1, TRANSFER_LIMITS.bytes - budget.bytes) });
      } catch {
        throw damaged();
      }
    } else throw unreadable();
    if (bytes.length !== size || (crc32(bytes) >>> 0) !== crc) throw damaged();
    budget.bytes += bytes.length;
    files.push({ path, bytes });
  }
  // Notion puts zips into the zip it gives you, and nothing else. A zip among other files is one of the files.
  if (depth >= TRANSFER_LIMITS.zipsInZips || !files.every((file) => /\.zip$/i.test(file.path))) return files;
  const parts = files.map((file) => ({ name: file.path.slice(0, -4), files: readZip(file.bytes, odd, budget, depth + 1) }));
  const all = parts.flatMap((part) => part.files);
  // The parts of a large export are one folder, with links between them.
  if (new Set(all.map((file) => file.path)).size === all.length) return all;
  return parts.flatMap((part) => part.files.map((file) => ({ path: part.name + "/" + file.path, bytes: file.bytes })));
}

/** A file in an archive that is only looked at: its name leads nowhere, because nothing is written. */
export interface ZippedFile {
  path: string;
  /** As the archive says. What comes out can be more, so `read` counts for itself. */
  size: number;
  /** At most so many bytes from its start. `whole` is false when there is more. */
  read(most: number): Promise<{ bytes: Buffer; whole: boolean }>;
}
/** The list of an archive, without unpacking anything. */
export function openZip(data: Uint8Array): ZippedFile[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return directoryOf(data, view).map((entry) => ({
    path: entry.name, size: entry.size,
    read: async (most) => {
      const packed = packedOf(data, view, entry);
      if (entry.method === 0) return { bytes: Buffer.from(packed.subarray(0, most)), whole: packed.length <= most };
      if (entry.method !== 8) throw unreadable();
      const parts: Buffer[] = [], inflate = createInflateRaw();
      let size = 0;
      try {
        inflate.end(packed);
        for await (const part of inflate as AsyncIterable<Buffer>) {
          parts.push(part);
          if ((size += part.length) > most) break;
        }
      } catch {
        throw damaged();
      } finally {
        inflate.destroy();
      }
      return { bytes: Buffer.concat(parts).subarray(0, most), whole: size <= most };
    },
  }));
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
  if (files.length > TRANSFER_LIMITS.files) throw tooMuch();
  for (const file of files) {
    const path = safeRelativePath(file.path);
    // On most Macs and on Windows, a file whose name differs only in case would take its place.
    if (names.has(path.toLowerCase())) throw new Error(`Two files of the same name: ${path}`);
    names.add(path.toLowerCase());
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
