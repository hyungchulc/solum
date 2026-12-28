import { createDecipheriv, createHash, createHmac, hkdfSync, pbkdf2Sync, randomUUID, timingSafeEqual } from "node:crypto";
import { lstat, mkdir, open, readdir, rm, rmdir, stat, statfs, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { RepriseFiles } from "./repriseFiles.js";
import { told } from "../texts.js";

/**
 * Opens a library that Reprise 0.6 or later has encrypted, with the recovery key that Reprise shows its user. It only reads the
 * library. The formats are in the source of Reprise, RecoveryKey.swift and Vault.swift, and in the design of SQLCipher 4:
 * https://www.zetetic.net/sqlcipher/design/
 */

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const LIBRARY = "library.sqlite";
/**
 * In the workspace, for the copy without encryption. An empty file with the same name and MARK is there before the copy is, and says
 * that Solum made it. The database cannot say so, because an older one can take its place before the next start.
 */
const COPIES = ".reprise-import";
const MARK = ".solum-copy", MARKED = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?=\.solum-copy$)/;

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
  const damaged = () => told(TypeError, "This library of Reprise is damaged, or it is not one.");
  if (!before.size || before.size % PAGE) throw damaged();
  const { bavail, bsize } = await statfs(join(target, ".."));
  if (bavail * bsize < before.size * 1.1) throw told(TypeError, "There is not enough free space to read this library.");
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
      macKey ??= pbkdf2Sync(key, chunk.subarray(0, SALT).map((byte) => byte ^ 0x3a), 2, 32, "sha512");
      for (let at = 0; at < length; at += PAGE, number++) {
        const page = chunk.subarray(at, at + PAGE);
        if (number === EMPTY_PAGE) { page.fill(0); continue; }
        const start = number === 1 ? SALT : 0, end = PAGE - RESERVED;
        const place = Buffer.alloc(4);
        place.writeUInt32LE(number);
        const mac = createHmac("sha512", macKey).update(page.subarray(start, end + IV)).update(place).digest();
        if (!timingSafeEqual(mac, page.subarray(end + IV))) {
          throw number === 1 ? told(TypeError, "This recovery key does not open this library.") : damaged();
        }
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
 * Runs `use` with the path of a copy without encryption, because Node's SQLite cannot open the other one. The copy is in a folder
 * that only the user's account can open, and is removed afterwards. A library from before version 0.6 is read as it is.
 */
export async function withRepriseLibrary<T>(
  { source, recoveryKey, workspaceDir, signal }: { source: string; recoveryKey: string; workspaceDir: string; signal?: AbortSignal },
  use: (path: string, files: RepriseFiles) => Promise<T>,
): Promise<T> {
  const master = readRecoveryKey(recoveryKey);
  const library = await repriseLibraryAt(source);
  if (!(await stat(library).then((found) => found.isFile(), () => false))) throw told(TypeError, "No library of Reprise was found there.");
  const files = { root: dirname(library), key: keyFor(master, "media") };
  if (await isPlain(library)) return use(library, files);
  const dir = await copiesFolder(workspaceDir), id = randomUUID(), copy = join(dir, `${id}.sqlite`);
  await writeFile(join(dir, id + MARK), "", { flag: "wx", mode: 0o600 });
  try {
    await decrypt(library, copy, keyFor(master, "database"), signal);
    return await use(copy, files);
  } finally {
    await removeCopy(dir, id);
  }
}

/** The folder, made when it is missing. Something else at its place, a link too, is left alone. */
async function copiesFolder(workspaceDir: string): Promise<string> {
  const dir = join(workspaceDir, COPIES);
  await mkdir(dir, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
  const found = await lstat(dir);
  if (!found.isDirectory() || found.mode & 0o077) throw told(Error, "Solum needs {path} for the import, but something else is there. Move it away and try again.", { path: dir });
  return dir;
}

async function kindOf(path: string): Promise<"file" | "folder" | "other" | undefined> {
  try {
    const found = await lstat(path);
    return found.isFile() ? "file" : found.isDirectory() ? "folder" : "other";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** The mark goes last, so that a copy which cannot be removed now is tried again. The folder goes when nothing else is in it. */
async function removeCopy(dir: string, id: string): Promise<void> {
  const copy = join(dir, `${id}.sqlite`), kind = await kindOf(copy);
  if (kind && kind !== "file") throw new Error(`${copy} is not a file any more.`);
  if (kind) await rm(copy);
  await rm(join(dir, id + MARK), { force: true });
  await rmdir(dir).catch(() => undefined);
}

/** For the start: a copy that is still there when Solum was stopped in the middle. Nothing may be importing. Returns how many are left. */
export async function removeRepriseCopies(workspaceDir: string): Promise<number> {
  const dir = join(workspaceDir, COPIES);
  let left = 0;
  try {
    const kind = await kindOf(dir);
    if (!kind) return 0;
    // Through a link, they could be files of somebody else.
    if (kind !== "folder") throw new Error("It is not a folder.");
    for (const name of await readdir(dir)) {
      const [id] = MARKED.exec(name) ?? [];
      if (!id || (await kindOf(join(dir, name))) !== "file") continue;
      await removeCopy(dir, id).catch((error: Error) => {
        left++;
        console.error(`A copy of a library of Reprise without encryption could not be removed yet: ${error.message}`);
      });
    }
  } catch (error) {
    left++;
    console.error(`${dir} could not be checked for copies of an import: ${(error as Error).message}`);
  }
  return left;
}
