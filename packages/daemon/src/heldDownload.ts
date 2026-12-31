import { randomUUID } from "node:crypto";
import { refuse } from "./refuse.js";

/** For a file that the app saves. */
export const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024;
/** Somebody who has not taken it by then has closed the window. */
const KEEP_MS = 5 * 60_000;

/**
 * A file that was asked for and that the packaged app is about to save. Its page gets only the id. The app itself then takes the bytes from
 * here and writes them, so that a large file never goes through the page as text. It is kept in memory alone, one at a time, and given out once.
 */
export class HeldDownload {
  private held?: { id: string; bytes: Buffer; timer: NodeJS.Timeout };
  hold(content: Buffer | string): { id: string; bytes: number } {
    const bytes = typeof content === "string" ? Buffer.from(content) : content;
    this.drop();
    if (bytes.byteLength > MAX_DOWNLOAD_BYTES) throw refuse(413, "This is too much for one file. Choose less of it.");
    const timer = setTimeout(() => this.drop(), KEEP_MS).unref();
    this.held = { id: randomUUID(), bytes, timer };
    return { id: this.held.id, bytes: bytes.byteLength };
  }
  take(id: string): Buffer {
    if (this.held?.id !== id) throw refuse(404, "This file is not here any more. Export it again.");
    const { bytes } = this.held;
    this.drop();
    return bytes;
  }
  drop(): void { clearTimeout(this.held?.timer); this.held = undefined; }
}
