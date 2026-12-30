import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** Whether `path` is `folder` or in it, by their names. */
export function within(folder: string, path: string): boolean {
  const way = relative(folder, path);
  return way === "" || (way !== ".." && !way.startsWith(".." + sep) && !isAbsolute(way));
}

/**
 * The path without symbolic links, so a path through a link and the real one are the same. When it does not exist, or not yet, the
 * nearest existing parent is resolved, so the result is the same once it is made.
 */
export function physicalPath(path: string): string {
  const absolute = resolve(path);
  const missing: string[] = [];
  let current = absolute;
  for (;;) {
    try {
      return join(realpathSync(current), ...missing);
    } catch {
      const parent = dirname(current);
      if (parent === current) return absolute;
      missing.unshift(basename(current));
      current = parent;
    }
  }
}

/** Every way in which one place can be written: as it is given, where a link in it leads, and the link itself. Case and accents do not count, as on most Macs and on Windows. */
function waysTo(path: string): string[] {
  const absolute = resolve(path);
  // `..` after a link leads to another place than the text says.
  let followed = absolute;
  try { followed = realpathSync(path); } catch { /* Not there now. */ }
  return [absolute, followed, physicalPath(absolute), join(physicalPath(dirname(absolute)), basename(absolute))].map((way) => way.normalize("NFC").toLowerCase());
}

/** Whether `path` can be `folder` or in it, by any of the ways to them. For what must not be touched: a doubt counts as yes. */
export function canBeWithin(folder: string, path: string): boolean {
  const ways = waysTo(path);
  return waysTo(folder).some((from) => ways.some((way) => within(from, way)));
}
