import { createDecipheriv, hkdfSync } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath, statfs, type FileHandle } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { mediaType } from "../mediaType.js";
import { told } from "../texts.js";

/** The pictures and recordings beside a library of Reprise. See VaultCipher in its source for how it encrypts them. */
export interface RepriseFiles {
  /** The folder of Reprise. */
  root: string;
  /** Missing for a library that is not encrypted. */
  key?: Buffer;
}

/** Only where Reprise itself writes them, so a path in a library cannot name another file of the user. */
const PATHS = { picture: /^(?:captures|imports)\/(?!\.|.*\/\.)[^\\\0]+$/, sound: /^(?:meetings|imports)\/(?!\.|.*\/\.)[^\\\0]+$/ };
const MAGIC = "RPV1", HEADER = 32, TAG = 16;
const PIECE = 1024 * 1024;
/** Left free on the disk of the workspace. */
export const ROOM = 512 * 1024 * 1024;
/** What the copy of an encrypted library may take beside it, for each of its bytes. */
export const COPY_ROOM = 1.1;

/** Nothing else fits any more, so the import stops instead of failing at every file. */
export class NoRoomError extends Error {}

const damaged = () => told(Error, "A file of Reprise is damaged, or it was encrypted with another key.");
const notMedia = () => told(Error, "This is not a picture or a recording that Solum knows.");

async function readFully(file: FileHandle, target: Buffer, position: number): Promise<void> {
  for (let done = 0; done < target.length;) {
    const { bytesRead } = await file.read(target, done, target.length - done, position + done);
    if (!bytesRead) throw damaged();
    done += bytesRead;
  }
}

const SQLITE_HEADER = "SQLite format 3\0";
const DB_EXTENSIONS = new Set([".db", ".sqlite", ".sqlite3"]);

export async function detectFormat(path: string): Promise<"sqlite" | "jsonl" | "unreadable"> {
  const file = await open(path, "r");
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(4096), 0, 4096, 0);
    const head = buffer.subarray(0, bytesRead);
    if (head.toString("latin1", 0, 16) === SQLITE_HEADER) return "sqlite";
    if (DB_EXTENSIONS.has(extname(path).toLowerCase()) || head.includes(0)) return "unreadable";
    return "jsonl";
  } finally {
    await file.close();
  }
}

/** The content in pieces. Each piece of an encrypted file says where it belongs and whether it is the last, so nothing can be missing. */
async function* contentOf(file: FileHandle, key: Buffer | undefined): AsyncGenerator<Buffer> {
  const { size } = await file.stat();
  const header = Buffer.alloc(Math.min(HEADER, size));
  await readFully(file, header, 0);
  if (header.toString("latin1", 0, MAGIC.length) !== MAGIC) {
    // Reprise encrypts older files bit by bit, so one of them can still be as it was.
    for (let at = 0; at < size; at += PIECE) {
      const piece = Buffer.alloc(Math.min(PIECE, size - at));
      await readFully(file, piece, at);
      yield piece;
    }
    return;
  }
  const length = header.length === HEADER ? header.readUInt32LE(8) : 0;
  if (!key || header[4] !== 1 || length < 4096 || length > 1 << 26 || size < HEADER + TAG) throw damaged();
  const fileKey = Buffer.from(hkdfSync("sha256", key, header.subarray(16), "Reprise file", 32));
  const count = Math.ceil((size - HEADER) / (length + TAG));
  for (let index = 0; index < count; index++) {
    const at = HEADER + index * (length + TAG), sealed = Buffer.alloc(Math.min(length + TAG, size - at));
    if (sealed.length < TAG) throw damaged();
    await readFully(file, sealed, at);
    const nonce = Buffer.alloc(12);
    nonce.writeBigUInt64BE(BigInt(index));
    nonce[11] = Number(index === count - 1);
    const cipher = createDecipheriv("aes-256-gcm", fileKey, nonce, { authTagLength: TAG });
    cipher.setAAD(header).setAuthTag(sealed.subarray(-TAG));
    try {
      yield Buffer.concat([cipher.update(sealed.subarray(0, -TAG)), cipher.final()]);
    } catch {
      throw damaged();
    }
  }
}

/** Where a file of the folder is, and null when it is gone. `root` has no link in it. */
export async function placeOf(root: string, kind: "picture" | "sound", path: string): Promise<string | null> {
  if (!PATHS[kind].test(path)) throw notMedia();
  const place = join(root, path), source = await realpath(place).catch(() => null);
  // Not through a link on the way either, also when it stays in the folder of Reprise.
  if (source !== null && source !== place) throw notMedia();
  return source;
}

/**
 * Writes the content of one of its files to `target`, which must not be there yet. Tells how long and what it is, and null when it is
 * gone. A file that is no picture or recording by its content is refused, so nothing else comes over, encrypted or not.
 */
export async function copyRepriseFile({ root, key }: RepriseFiles, kind: "picture" | "sound", path: string, target: string, signal?: AbortSignal): Promise<{ bytes: number; type: string } | null> {
  const source = await placeOf(await realpath(root), kind, path);
  if (source === null) return null;
  const input = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await input.stat(), { size } = info;
    if (!info.isFile()) throw notMedia();
    const { bavail, bsize } = await statfs(dirname(target));
    if (bavail * bsize < size + ROOM) throw told(NoRoomError, "There is not enough free space for the rest of the pictures and recordings.");
    const output = await open(target, "wx", 0o600);
    try {
      let written = 0, type: string | undefined;
      for await (const piece of contentOf(input, key)) {
        signal?.throwIfAborted();
        type ??= mediaType(kind, piece);
        if (!type) throw notMedia();
        for (let done = 0; done < piece.length;) {
          const { bytesWritten } = await output.write(piece, done, piece.length - done, written + done);
          if (!bytesWritten) throw new Error("The file could not be written.");
          done += bytesWritten;
        }
        written += piece.length;
      }
      if (!type) throw notMedia();
      // Reprise's own may be deleted after the import.
      await output.sync();
      return { bytes: written, type };
    } finally {
      await output.close();
    }
  } finally {
    await input.close();
  }
}
