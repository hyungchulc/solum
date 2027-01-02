import { randomUUID } from "node:crypto";
import { mkdir, open, rm } from "node:fs/promises";
import { extname, join } from "node:path";
import { INCOMING_FOLDER, IncognitoError, isIncognito, requireRoom, told, type OneDb } from "@solum/core";

/** A window sends one piece after the other. When none has come for so long, nobody sends the rest. */
const SILENT_MS = 60_000;
interface Coming { path: string; size: number; at: number; silent?: NodeJS.Timeout }
const notWhole = () => told(Error, "The file did not come whole. Add it again.");

/** Files of a window that are larger than a request can be. Each comes in pieces, and nothing else knows of it before all of it is there. */
export class ComingFiles {
  private readonly coming = new Map<string, Coming>();
  constructor(private readonly db: OneDb, private readonly silentMs = SILENT_MS) {}

  private get folder() { return join(this.db.workspaceDir, INCOMING_FOLDER); }
  private allowed(incognito = false): void {
    if (incognito || isIncognito(this.db)) throw told(IncognitoError, "This file is so large that it has to be on the disk, and Solum keeps nothing there while it is incognito.");
  }
  private mine(id: string): Coming {
    const file = this.coming.get(id);
    if (!file) throw notWhole();
    return file;
  }

  /** The ending of its name stays, because macOS goes by that. `incognito`: it is for a chat that is kept nowhere. */
  async begin(name: string, size: unknown, incognito = false): Promise<{ id: string }> {
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) throw new TypeError("bytes must be the length of the file.");
    this.allowed(incognito);
    await requireRoom([{ dir: this.db.workspaceDir, bytes: size }]);
    const id = randomUUID(), [end = ""] = /^\.[a-z0-9]{1,8}$/.exec(extname(name).toLowerCase()) ?? [], file: Coming = { path: join(this.folder, id + end), size, at: 0 };
    await mkdir(this.folder, { recursive: true, mode: 0o700 });
    await (await open(file.path, "wx", 0o600)).close();
    this.coming.set(id, file);
    this.wait(id, file);
    return { id };
  }
  private wait(id: string, file: Coming): void {
    clearTimeout(file.silent);
    file.silent = setTimeout(() => void this.drop(id).catch(console.error), this.silentMs);
    file.silent.unref();
  }

  /** `at` is where the piece before it has ended. */
  async add(id: string, at: unknown, piece: Uint8Array): Promise<void> {
    const file = this.mine(id);
    try {
      this.allowed();
      if (at !== file.at || file.at + piece.length > file.size) throw notWhole();
      clearTimeout(file.silent);
      file.at += piece.length;
      const out = await open(file.path, "r+");
      try {
        for (let done = 0; done < piece.length;) done += (await out.write(piece, done, piece.length - done, at + done)).bytesWritten;
      } finally {
        await out.close();
      }
    } catch (error) {
      await this.drop(id);
      throw error;
    }
    if (this.coming.has(id)) this.wait(id, file);
  }

  /** Where all of it is now. Whoever takes it moves or removes it. */
  take(id: string): string {
    const file = this.mine(id);
    this.allowed();
    if (file.at !== file.size) throw notWhole();
    clearTimeout(file.silent);
    this.coming.delete(id);
    return file.path;
  }

  async drop(id: string): Promise<void> {
    const file = this.coming.get(id);
    if (!file) return;
    clearTimeout(file.silent);
    this.coming.delete(id);
    await rm(file.path, { force: true });
  }
  async close(): Promise<void> { await Promise.all([...this.coming.keys()].map((id) => this.drop(id))); }
}
