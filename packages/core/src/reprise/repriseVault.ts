import { createDecipheriv, createHash, createHmac, hkdfSync, pbkdf2Sync, timingSafeEqual } from "node:crypto";
import { open, stat, statfs } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { OneDb } from "../db/oneDb.js";
import { COPY_ROOM, type RepriseFiles } from "./repriseFiles.js";
import { openStaging } from "./staging.js";
import { told } from "../texts.js";

/**
 * Opens a library that Reprise 0.6 or later has encrypted, with the recovery key that Reprise shows its user. It only reads the
 * library. The formats are in the source of Reprise, RecoveryKey.swift and Vault.swift, and in the design of SQLCipher 4:
 * https://www.zetetic.net/sqlcipher/design/
 */

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const LIBRARY = "library.sqlite";

const PLAIN = "SQLite format 3\0";
const PAGE = 4096;
const SALT = 16, IV = 16, MAC = 64;
/** What SQLCipher keeps at the end of every page. */
const RESERVED = IV + MAC;
const PAGES_AT_ONCE = 256;
/** SQLite never writes the page at 1 GB, so it is not encrypted either. */
const EMPTY_PAGE = 2 ** 30 / PAGE + 1;

/** The key of the library, from the 11 groups after "R1". It has a checksum, so a typing mistake is not taken for a wrong key. */
export function readRecoveryKey(text: string): Buffer {
  const malformed = () => told(TypeError, "This is not a recovery key of Reprise. It starts with R1 and has 11 groups.");
  // Letters that look like digits are read as those, as Reprise does.
  const typed = text.toUpperCase().replace(/[\s-]/g, "").replaceAll("O", "0").replace(/[IL]/g, "1");
  if (!typed.startsWith("R1")) throw malformed();
  const bytes: number[] = [];
  let bits = 0, value = 0;
  for (const letter of typed.slice(2)) {
    const digit = ALPHABET.indexOf(letter);
    if (digit < 0) throw malformed();
    value = ((value << 5) | digit) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 0xff);
    }
  }
  if (bytes.length !== 34) throw malformed();
  const key = Buffer.from(bytes.slice(0, 32));
  if (!createHash("sha256").update(key).digest().subarray(0, 2).equals(Buffer.from(bytes.slice(32)))) {
    throw told(TypeError, "The recovery key has a typing mistake. Check each group and try again.");
  }
  return key;
}

/** Reprise has another key for each use, all from the one of the library. */
const keyFor = (master: Buffer, use: "database" | "media") => Buffer.from(hkdfSync("sha256", master, "Reprise vault", use, 32));

const macKeyOf = (key: Buffer, first: Buffer) => pbkdf2Sync(key, first.subarray(0, SALT).map((byte) => byte ^ 0x3a), 2, 32, "sha512");

/** Whether this is page `number` as it was written, with this key. */
function isWhole(macKey: Buffer, page: Buffer, number: number): boolean {
  const place = Buffer.alloc(4);
  place.writeUInt32LE(number);
  const mac = createHmac("sha512", macKey).update(page.subarray(number === 1 ? SALT : 0, PAGE - MAC)).update(place).digest();
  return timingSafeEqual(mac, page.subarray(PAGE - MAC));
}

const damaged = () => told(TypeError, "This library of Reprise is damaged, or it is not one.");
const wrongKey = () => told(TypeError, "This recovery key does not open this library.");
const notFound = () => told(TypeError, "No library of Reprise was found there.");

/** The state of the files, to see whether Reprise wrote to them meanwhile. */
async function stateOf(source: string) {
  const { size, mtimeMs, ino } = await stat(source);
  const waiting = await stat(`${source}-wal`).then((wal) => wal.size, (error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return 0;
    // It is not known whether something waits there.
    throw error;
  });
  if (waiting) throw told(TypeError, "Reprise is open, or it was not closed cleanly. Open Reprise, quit it, and try again.");
  return { size, key: [size, mtimeMs, ino].join(" ") };
}

async function decrypt(source: string, target: string, key: Buffer, signal?: AbortSignal): Promise<void> {
  const before = await stateOf(source);
  if (!before.size || before.size % PAGE) throw damaged();
  const { bavail, bsize } = await statfs(join(target, "..")), needed = Math.ceil(before.size * COPY_ROOM);
  if (bavail * bsize < needed) throw told(TypeError, "This needs {neededBytes}, and {freeBytes} are free.", { neededBytes: needed, freeBytes: bavail * bsize });
  const input = await open(source, "r");
  const output = await open(target, "wx", 0o600).catch(async (error: unknown) => { await input.close(); throw error; });
  try {
    const chunk = Buffer.alloc(PAGE * PAGES_AT_ONCE);
    let macKey: Buffer | undefined;
    for (let position = 0, number = 1; position < before.size;) {
      signal?.throwIfAborted();
      const length = Math.min(chunk.length, before.size - position);
      for (let read = 0; read < length;) {
        const { bytesRead } = await input.read(chunk, read, length - read, position + read);
        if (!bytesRead) throw damaged();
        read += bytesRead;
      }
      macKey ??= macKeyOf(key, chunk);
      for (let at = 0; at < length; at += PAGE, number++) {
        const page = chunk.subarray(at, at + PAGE);
        if (number === EMPTY_PAGE) { page.fill(0); continue; }
        const start = number === 1 ? SALT : 0, end = PAGE - RESERVED;
        if (!isWhole(macKey, page, number)) throw number === 1 ? wrongKey() : damaged();
        const cipher = createDecipheriv("aes-256-cbc", key, page.subarray(end, end + IV)).setAutoPadding(false);
        const plain = Buffer.concat([cipher.update(page.subarray(start, end)), cipher.final()]);
        plain.copy(page, start);
        page.fill(0, end);
        if (number === 1) {
          page.write(PLAIN, 0, "latin1");
          // Without a log beside it. SQLite would want to make one.
          page[18] = page[19] = 1;
          // How many pages there are, when SQLite wrote that together with the last change.
          if (page.readUInt32BE(24) === page.readUInt32BE(92) && before.size / PAGE < page.readUInt32BE(28)) throw damaged();
        }
      }
      for (let written = 0; written < length;) {
        const { bytesWritten } = await output.write(chunk, written, length - written, position + written);
        if (!bytesWritten) throw new Error("The copy could not be written.");
        written += bytesWritten;
      }
      position += length;
    }
    if ((await stateOf(source)).key !== before.key) throw told(TypeError, "Reprise changed this library meanwhile. Quit Reprise and try again.");
  } finally {
    await Promise.all([input.close(), output.close()]);
  }
}

/** `source` itself, or the library in the folder of Reprise. */
export async function repriseLibraryAt(source: string): Promise<string> {
  return (await stat(source).then((found) => found.isDirectory(), () => false)) ? join(source, LIBRARY) : source;
}

async function isPlain(library: string): Promise<boolean> {
  const file = await open(library, "r");
  try {
    const { buffer } = await file.read(Buffer.alloc(PLAIN.length), 0, PLAIN.length, 0);
    return buffer.toString("latin1") === PLAIN;
  } finally {
    await file.close();
  }
}

/**
 * The folder of a library with the key of the files in it. It reads one page of the library, so that a wrong recovery key is said once,
 * and not taken for damage in every file.
 */
export async function repriseFilesOf(source: string, recoveryKey?: string): Promise<RepriseFiles> {
  const master = recoveryKey ? readRecoveryKey(recoveryKey) : undefined, library = await repriseLibraryAt(source);
  if (!(await stat(library).then((found) => found.isFile(), () => false))) throw notFound();
  const files = { root: dirname(library), ...(master && { key: keyFor(master, "media") }) };
  if (await isPlain(library)) return files;
  if (!master) throw told(TypeError, "This library of Reprise is encrypted. Enter its recovery key.");
  const file = await open(library, "r");
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(PAGE), 0, PAGE, 0);
    if (bytesRead < PAGE) throw damaged();
    if (!isWhole(macKeyOf(keyFor(master, "database"), buffer), buffer, 1)) throw wrongKey();
  } finally {
    await file.close();
  }
  return files;
}

/**
 * Runs `use` with the path of a copy without encryption, because Node's SQLite cannot open the other one. The copy is in a folder
 * that only the user's account can open, and is removed afterwards. A library from before version 0.6 is read as it is.
 */
export async function withRepriseLibrary<T>(
  { source, recoveryKey, db, signal }: { source: string; recoveryKey: string; db: OneDb; signal?: AbortSignal },
  use: (path: string, files: RepriseFiles) => Promise<T>,
): Promise<T> {
  const master = readRecoveryKey(recoveryKey);
  const library = await repriseLibraryAt(source);
  if (!(await stat(library).then((found) => found.isFile(), () => false))) throw notFound();
  const files = { root: dirname(library), key: keyFor(master, "media") };
  if (await isPlain(library)) return use(library, files);
  const staging = await openStaging(db);
  try {
    await decrypt(library, staging.library, keyFor(master, "database"), signal);
    return await use(staging.library, files);
  } finally {
    await staging.end();
  }
}
