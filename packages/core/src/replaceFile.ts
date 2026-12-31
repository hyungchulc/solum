import { lstatSync, renameSync } from "node:fs";
import { rename } from "node:fs/promises";
import { told } from "./texts.js";

/** Windows says one of these while another program has the file open, such as an editor, a virus scanner or a backup. */
const IN_USE = new Set(["EPERM", "EBUSY", "EACCES"]);
/** Most of them look at a file for a moment only. Nothing else of Solum goes on while the one that does not wait tries again. */
const PATIENCE = { async: 3_000, sync: 800 };
const pauseAfter = (tries: number) => Math.min(10 * 2 ** tries, 100);

const cell = new Int32Array(new SharedArrayBuffer(4));
const infoOf = (path: string) => { try { return lstatSync(path); } catch { return undefined; } };

/** Undefined when it is not for another program, or when no waiting would help. */
function inUse(error: unknown, from: string, to: string, platform: NodeJS.Platform): { file: string } | undefined {
  if (platform !== "win32" || !IN_USE.has((error as NodeJS.ErrnoException)?.code ?? "")) return undefined;
  const there = infoOf(to), one = infoOf(from);
  // Windows says the same of a file that is read-only, and of a folder in the way.
  if (!one || (there && (there.isDirectory() || !(there.mode & 0o222)))) return undefined;
  return { file: there ? to : from };
}

/** With the code of the system, for whoever looks at that. */
const openElsewhere = (error: unknown, file: string) =>
  Object.assign(told(Error, "Another program has {file} open, so Solum could not finish this. Close it there, and try again.", { file }), { code: (error as NodeJS.ErrnoException).code, cause: error });

/**
 * Puts a file or folder in the place of another one, in one step. On macOS and Linux that is a rename and nothing else. Windows refuses it
 * while another program has one of the two open, so there it is tried again for a short time, and then the error says so. The old one is
 * whole then, and whoever has written the new one takes it away as after every other error.
 */
export async function replaceFile(from: string, to: string, { platform = process.platform, patience = PATIENCE.async } = {}): Promise<void> {
  const until = performance.now() + patience;
  for (let tries = 0; ; tries++) {
    try {
      return await rename(from, to);
    } catch (error) {
      const found = inUse(error, from, to, platform);
      if (!found) throw error;
      if (performance.now() >= until) throw openElsewhere(error, found.file);
    }
    await new Promise((resolve) => setTimeout(resolve, pauseAfter(tries)));
  }
}

/** The same for what cannot wait. Everything stands still meanwhile, so it gives up sooner. */
export function replaceFileSync(from: string, to: string, { platform = process.platform, patience = PATIENCE.sync } = {}): void {
  const until = performance.now() + patience;
  for (let tries = 0; ; tries++) {
    try {
      return renameSync(from, to);
    } catch (error) {
      const found = inUse(error, from, to, platform);
      if (!found) throw error;
      if (performance.now() >= until) throw openElsewhere(error, found.file);
    }
    Atomics.wait(cell, 0, 0, pauseAfter(tries));
  }
}
