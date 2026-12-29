import { createHash } from "node:crypto";
import { mkdir, open, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { cannotFlush } from "../backup/backup.js";

export interface WrittenFile {
  /** From the top of the export, with forward slashes. */
  path: string;
  bytes: number;
  sha256: string;
}

type Pieces = Iterable<string | Uint8Array> | AsyncIterable<string | Uint8Array>;
const AT_ONCE = 256 * 1024;

/** The folder that an export is written into. Every file goes through `write`, so the list of them has all, by what was written. */
export class Output {
  files: WrittenFile[] = [];
  bytes = 0;

  constructor(readonly root: string, private readonly signal?: AbortSignal, private readonly onProgress?: (written: { files: number; bytes: number }) => void) {}

  /** A piece at a time, so that nothing has to fit into memory, and never over a file that is there. Answers how many bytes it has. */
  async write(path: string, pieces: Pieces): Promise<number> {
    this.signal?.throwIfAborted();
    const full = join(this.root, ...path.split("/")), hash = createHash("sha256");
    await mkdir(dirname(full), { recursive: true, mode: 0o700 });
    const file = await open(full, "wx", 0o600);
    let bytes = 0, room: Buffer[] = [], waiting = 0;
    const put = async () => {
      this.signal?.throwIfAborted();
      const all = Buffer.concat(room);
      room = [];
      waiting = 0;
      hash.update(all);
      await file.appendFile(all);
      bytes += all.byteLength;
      this.bytes += all.byteLength;
      this.onProgress?.({ files: this.files.length, bytes: this.bytes });
    };
    try {
      for await (const piece of pieces) {
        const next = Buffer.from(piece as Uint8Array);
        room.push(next);
        if ((waiting += next.byteLength) >= AT_ONCE) await put();
      }
      await put();
      await file.sync().catch((error: unknown) => { if (!cannotFlush(error)) throw error; });
      await file.close();
    } catch (error) {
      await file.close().catch(() => {});
      await rm(full, { force: true });
      this.bytes -= bytes;
      throw error;
    }
    this.files.push({ path, bytes, sha256: hash.digest("hex") });
    return bytes;
  }

  /** Takes back a folder, to write it again. Without one, everything, also the names of folders. */
  async takeBack(folder?: string): Promise<void> {
    const stays = ({ path }: WrittenFile) => folder !== undefined && !path.startsWith(folder + "/");
    await rm(folder === undefined ? this.root : join(this.root, ...folder.split("/")), { recursive: true, force: true });
    if (folder === undefined) await mkdir(this.root, { mode: 0o700 });
    this.files = this.files.filter(stays);
    this.bytes = this.files.reduce((sum, { bytes }) => sum + bytes, 0);
  }
}
