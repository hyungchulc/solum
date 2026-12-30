import { extname, posix } from "node:path";

function cut(text: string, bytes: number): string {
  let out = "", size = 0;
  for (const char of text) {
    if ((size += Buffer.byteLength(char)) > bytes) break;
    out += char;
  }
  return out;
}

const clean = (name: string) => name.normalize("NFC").replace(/[\\/:*?"<>|#^[\]\x00-\x1f\x7f]/g, "-").replace(/\s+/g, " ").replace(/[. ]+$/, "");

/** A name for a file or folder that every system takes, and that a link can hold. `behind` is how many bytes still come after it. */
export function safeName(name: string, behind = 0): string {
  const short = cut(clean(name).replace(/^[. ]+/, ""), 120 - behind).replace(/[. ]+$/, "") || "Untitled";
  // Windows keeps these for devices, whatever their ending.
  return /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(short) ? "_" + short : short;
}

/**
 * The name with its ending, and with a number when it is taken. Names that differ only in case, or in how a letter such as "é" or "한"
 * is written, are the same on most Macs, and the first also on Windows.
 */
export function freeName(stem: string, ending: string, taken: Set<string>): string {
  const key = (name: string) => name.normalize("NFC").toLowerCase();
  let name = stem + ending;
  for (let i = 2; taken.has(key(name)); i++) name = `${stem} (${i})${ending}`;
  taken.add(key(name));
  return name;
}

/** The same for a file that has its ending in its name. A long name loses its end, and never the ending: without it, no program knows what the file is. */
export function freeFile(name: string, taken: Set<string>): string {
  const whole = clean(name), last = extname(whole), ending = Buffer.byteLength(last) <= 16 ? last : "";
  return freeName(safeName(whole.slice(0, whole.length - ending.length), Buffer.byteLength(ending)), ending, taken);
}

const same = (path: string) => path.normalize("NFC").toLowerCase();

/** Finds the file that a link means. `several` when it could be more than one, and then none is taken. */
export function finder(paths: Iterable<string>) {
  const exact = new Set<string>(), byPath = new Map<string, string[]>(), byName = new Map<string, string[]>();
  for (const path of paths) {
    exact.add(path);
    for (const [index, key] of [[byPath, same(path)], [byName, same(posix.basename(path))]] as const) index.set(key, [...(index.get(key) ?? []), path]);
  }
  return (from: string, link: string, wiki: boolean): { path?: string; several?: boolean } => {
    const target = link.normalize("NFC"), beside = posix.normalize(posix.join(posix.dirname(from), target));
    const root = posix.normalize(target.replace(/^\/+/, ""));
    // A Markdown link starts at its own folder. Obsidian writes [[a/b]] from the top.
    const places = target.startsWith("/") ? [root] : wiki ? [root, beside] : [beside, root];
    for (const place of places) if (exact.has(place)) return { path: place };
    for (const place of places) {
      const found = byPath.get(same(place));
      if (found) return found.length === 1 ? { path: found[0]! } : { several: true };
    }
    const end = "/" + same(root.replace(/^(?:\.\.\/)+/, ""));
    const named = (byName.get(same(posix.basename(root))) ?? []).filter((path) => ("/" + same(path)).endsWith(end));
    return named.length > 1 ? { several: true } : named.length ? { path: named[0]! } : {};
  };
}

/** A path as the target of a Markdown link. */
export const linkTarget = (path: string) => path.split("/").map((part) => encodeURIComponent(part).replace(/[()]/g, (c) => (c === "(" ? "%28" : "%29"))).join("/");

/** An address, or a place on the same page, and not a file of the folder. */
export const leadsOut = (target: string) => /^[a-z][a-z\d+.-]*:/i.test(target) || target.startsWith("//") || !target;
