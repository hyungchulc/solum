import { closeSync, constants, fstatSync, lstatSync, openSync, type BigIntStats } from "node:fs";
import { lstat, open, type FileHandle } from "node:fs/promises";

const { O_NOFOLLOW } = constants as { O_NOFOLLOW?: number };
/** The second one waits for nobody, also when a pipe has the name. */
export const READ = constants.O_RDONLY, READ_NOW = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);

/** With the codes that the other systems have for it, so that every caller treats it as there. */
const refused = (code: "ELOOP" | "EISDIR" | "EINVAL", path: string) =>
  Object.assign(new Error(`${code}: ${code === "ELOOP" ? "a link, or not the file that was there" : "not a plain file"}, open '${path}'`), { code, path });

/** Junctions are links here too. */
function requirePlain(info: BigIntStats, path: string): BigIntStats {
  if (info.isSymbolicLink()) throw refused("ELOOP", path);
  if (!info.isFile()) throw refused(info.isDirectory() ? "EISDIR" : "EINVAL", path);
  return info;
}
function requireSame(before: BigIntStats, opened: BigIntStats, after: BigIntStats, path: string): void {
  requirePlain(after, path);
  if ([opened, after].some(({ dev, ino }) => dev !== before.dev || ino !== before.ino)) throw refused("ELOOP", path);
}

/**
 * Opens a file that has to be one itself and no link to one. macOS and Linux see to that when they open it (`O_NOFOLLOW`), and the caller
 * looks what it has opened. Windows has no such way: there it is looked at before and after, and it must have been the very same file all
 * the time. A link fails with ELOOP on all of them. The folders on the way are not looked at. `flags` are for a file that is there already.
 */
export async function openPlain(path: string, flags: number = READ, noFollow = O_NOFOLLOW): Promise<FileHandle> {
  if (noFollow) return open(path, flags | noFollow);
  const before = requirePlain(await lstat(path, { bigint: true }), path), file = await open(path, flags);
  try {
    requireSame(before, await file.stat({ bigint: true }), await lstat(path, { bigint: true }), path);
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

/** The same without waiting. Whoever calls it closes what it gives. */
export function openPlainSync(path: string, flags: number = READ, noFollow = O_NOFOLLOW): number {
  if (noFollow) return openSync(path, flags | noFollow);
  const before = requirePlain(lstatSync(path, { bigint: true }), path), file = openSync(path, flags);
  try {
    requireSame(before, fstatSync(file, { bigint: true }), lstatSync(path, { bigint: true }), path);
    return file;
  } catch (error) {
    closeSync(file);
    throw error;
  }
}
