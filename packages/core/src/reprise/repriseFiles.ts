import { createDecipheriv, hkdfSync } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath, statfs, type FileHandle } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { told } from "../texts.js";

/** The pictures and recordings beside a library of Reprise. See VaultCipher in its source for how it encrypts them. */
export interface RepriseFiles {
  /** The folder of Reprise. */
  root: string;
  /** Missing for a library that is not encrypted. */
  key?: Buffer;
}

/** Only what Reprise itself writes, so a path in a library cannot name another file of the user. */
const PATH = /^(?:captures|archive|meetings|imports)\/(?!.*(?:^|\/)\.)[^\\\0]+$/;
const MAGIC = "RPV1", HEADER = 32, TAG = 16;
const PIECE = 1024 * 1024;
/** Left free on the disk of the workspace. */
const ROOM = 512 * 1024 * 1024;

/** Nothing else fits any more, so the import stops instead of failing at every file. */
export class NoRoomError extends Error {}

const damaged = () => told(Error, "A file of Reprise is damaged, or it was encrypted with another key.");

async function readFully(file: FileHandle, target: Buffer, position: number): Promise<void> {
  for (let done = 0; done < target.length;) {
    const { bytesRead } = await file.read(target, done, target.length - done, position + done);
    if (!bytesRead) throw damaged();
    done += bytesRead;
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

/** Writes the content of one of its files to `target`, which must not be there yet. Tells how long it is, and null when it is gone. */
export async function copyRepriseFile({ root, key }: RepriseFiles, path: string, target: string, signal?: AbortSignal): Promise<number | null> {
  if (!PATH.test(path)) throw damaged();
  const source = await realpath(join(root, path)).catch(() => null);
  if (source === null) return null;
  // Also not through a link.
  if (!source.startsWith((await realpath(root)) + sep)) throw damaged();
  const input = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const { size } = await input.stat(), { bavail, bsize } = await statfs(dirname(target));
    if (bavail * bsize < size + ROOM) throw told(NoRoomError, "There is not enough free space for the rest of the pictures and recordings.");
    const output = await open(target, "wx", 0o600);
    try {
      let written = 0;
      for await (const piece of contentOf(input, key)) {
        signal?.throwIfAborted();
        for (let done = 0; done < piece.length;) {
          const { bytesWritten } = await output.write(piece, done, piece.length - done, written + done);
          if (!bytesWritten) throw new Error("The file could not be written.");
          done += bytesWritten;
        }
        written += piece.length;
      }
      return written;
    } finally {
      await output.close();
    }
  } finally {
    await input.close();
  }
}
