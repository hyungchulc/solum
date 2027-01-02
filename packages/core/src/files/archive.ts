import { openZip, type ZippedFile } from "../transfer/zip.js";

/** How much of a part is unpacked, and how much of all parts of a file together. A letter takes some bytes of marks, and more text than `MOST_LETTERS` is not kept. */
const MOST_PART = 64 * 1024 * 1024, MOST_ALL = 256 * 1024 * 1024;

export interface Relation { type: string; target: string; /** An address, and no part of this file. */ outside: boolean }

/** A file of Office, OpenDocument or Hangul: an archive with parts that are XML and that name each other. */
export class Archive {
  private readonly parts = new Map<string, ZippedFile>();
  private left = MOST_ALL;

  constructor(data: Uint8Array, readonly files: readonly ZippedFile[] = openZip(data)) {
    for (const file of files) this.parts.set(nameOf(file.path), file);
  }

  has(path: string): boolean { return this.parts.has(nameOf(path)); }
  /** Paths that fit, in the order of their numbers: "slide10" comes after "slide9". */
  named(fits: RegExp): string[] { return this.files.map(({ path }) => path).filter((path) => fits.test(path)).sort((a, b) => a.localeCompare(b, "en", { numeric: true })); }

  async bytes(path: string, most = MOST_PART): Promise<Buffer | undefined> {
    const file = this.parts.get(nameOf(path));
    if (!file || this.left <= 0) return undefined;
    const { bytes } = await file.read(Math.min(most, this.left));
    this.left -= bytes.length;
    return bytes;
  }
  /** Empty when it is not there, since most parts can be missing. */
  async xml(path: string | undefined): Promise<string> {
    const bytes = path === undefined ? undefined : await this.bytes(path);
    if (!bytes) return "";
    const wide = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
    return new TextDecoder(wide).decode(bytes);
  }
  /** What a part of Office names, by the id that it uses for it. */
  async relations(path: string): Promise<Map<string, Relation>> {
    const at = path.lastIndexOf("/") + 1, found = new Map<string, Relation>();
    for (const [, tag] of (await this.xml(`${path.slice(0, at)}_rels/${path.slice(at)}.rels`)).matchAll(/<(?:[\w.-]+:)?Relationship\s([^>]*)>/g)) {
      const value = (name: string) => new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag!)?.slice(1).find((part) => part !== undefined)?.replaceAll("&amp;", "&");
      const [id, type, target] = [value("Id"), value("Type"), value("Target")], outside = value("TargetMode") === "External";
      if (id && type && target) found.set(id, { type: type.slice(type.lastIndexOf("/") + 1), target: outside ? target : resolved(path.slice(0, at), target), outside });
    }
    return found;
  }
}

/** Names of parts are the same in capitals and small letters. */
const nameOf = (path: string) => path.replaceAll("\\", "/").replace(/^\/+/, "").toLowerCase();
function resolved(folder: string, target: string): string {
  const parts: string[] = [];
  for (const part of (target.startsWith("/") ? target : folder + target).split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}
