import { deflateRawSync } from "node:zlib";
import { writeZip } from "../transfer/zip.js";
import { COMPOUND } from "./compound.js";

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const zipped = (parts: Record<string, string | Buffer>) => writeZip(Object.entries(parts).map(([path, part]) => ({ path, bytes: typeof part === "string" ? Buffer.from(part) : part })));

/** `rels` are the relations of each part by its path: id, kind and where to. */
export function officeFile(main: string, parts: Record<string, string>, rels: Record<string, [id: string, kind: string, target: string, outside?: true][]> = {}): Buffer {
  const relations = (list: [string, string, string, true?][]) => `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, kind, target, outside]) =>
    `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${target}"${outside ? ' TargetMode="External"' : ""}/>`).join("")}</Relationships>`;
  return zipped({
    "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`,
    "_rels/.rels": relations([["rId1", "officeDocument", main]]),
    ...Object.fromEntries(Object.entries(rels).map(([path, list]) => [path.replace(/([^/]*)$/, "_rels/$1.rels"), relations(list)])),
    ...Object.fromEntries(Object.entries(parts).map(([path, xml]) => [path, XML + xml])),
  });
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
export const wordFile = (body: string, parts: Record<string, string> = {}, rels: [string, string, string, true?][] = []) =>
  officeFile("word/document.xml", { "word/document.xml": `<w:document ${W}><w:body>${body}</w:body></w:document>`, ...Object.fromEntries(Object.entries(parts).map(([path, xml]) => [path, xml.replace(/^<([\w:]+)/, `<$1 ${W}`)])) }, { "word/document.xml": rels });

/** An OpenDocument file or one of Hangul, which say in a first part what they are. */
export const declaredFile = (type: string, parts: Record<string, string | Buffer>) => zipped({ mimetype: type, ...parts });

/** A file as Office wrote it until 2007, and Hangul until 2021: a small disk with these files in it. Small ones share one chain, as there. */
export function compoundFile(files: Record<string, Buffer>): Buffer {
  const SECTOR = 512, SMALL = 64, CUTOFF = 4096, END = 0xfffffffe, FREE = 0xffffffff, next: number[] = [], sectors: Buffer[] = [];
  const put = (bytes: Buffer) => {
    const first = sectors.length, count = Math.ceil(bytes.length / SECTOR);
    for (let at = 0; at < count; at++) { const sector = Buffer.alloc(SECTOR); bytes.copy(sector, 0, at * SECTOR, (at + 1) * SECTOR); sectors.push(sector); next.push(at + 1 < count ? first + at + 1 : END); }
    return count ? first : END;
  };
  const small: Buffer[] = [], nextSmall: number[] = [];
  const entries: { name: string; kind: number; child: number; right: number; start: number; size: number }[] = [{ name: "Root Entry", kind: 5, child: FREE, right: FREE, start: END, size: 0 }];
  const folders = new Map<string, number>([["", 0]]);
  /** Each folder holds a plain list: the tree of a real one is read the same way. */
  const add = (folder: number, entry: { name: string; kind: number; start: number; size: number }) => { entries.push({ ...entry, child: FREE, right: entries[folder]!.child }); return entries[folder]!.child = entries.length - 1; };
  for (const [path, bytes] of Object.entries(files)) {
    const parts = path.split("/"), name = parts.pop()!, within = parts.join("/");
    if (!folders.has(within)) folders.set(within, add(0, { name: within, kind: 1, start: 0, size: 0 }));
    let start = END;
    if (bytes.length >= CUTOFF) start = put(bytes);
    else if (bytes.length) {
      start = nextSmall.length;
      for (let at = 0; at < bytes.length; at += SMALL) { const piece = Buffer.alloc(SMALL); bytes.copy(piece, 0, at, at + SMALL); small.push(piece); nextSmall.push(at + SMALL < bytes.length ? nextSmall.length + 1 : END); }
    }
    add(folders.get(within)!, { name, kind: 2, start, size: bytes.length });
  }
  const numbers = (list: number[]) => { const bytes = Buffer.alloc(Math.ceil(list.length / 128) * SECTOR, 0xff); list.forEach((value, at) => bytes.writeUInt32LE(value, at * 4)); return bytes; };
  Object.assign(entries[0]!, { start: put(Buffer.concat(small)), size: small.length * SMALL });
  const smallTable = put(numbers(nextSmall));
  const folder = put(Buffer.concat(entries.map(({ name, kind, child, right, start, size }) => {
    const entry = Buffer.alloc(128);
    entry.write(name, "utf16le");
    entry.writeUInt16LE(name.length * 2 + 2, 64);
    entry[66] = kind;
    for (const [at, value] of [[68, FREE], [72, right], [76, child], [116, start], [120, size]] as const) entry.writeUInt32LE(value, at);
    return entry;
  })));
  const tables = Math.ceil((next.length + 2) / 127), table = sectors.length, head = Buffer.alloc(SECTOR, 0xff);
  for (let at = 0; at < tables; at++) next.push(0xfffffffd);
  COMPOUND.copy(head);
  head.fill(0, 8, 76);
  for (const [at, value] of [[24, 0x3e], [26, 3], [28, 0xfffe], [30, 9], [32, 6]] as const) head.writeUInt16LE(value, at);
  for (const [at, value] of [[44, tables], [48, folder], [56, CUTOFF], [60, smallTable], [64, 1], [68, END], [72, 0]] as const) head.writeUInt32LE(value, at);
  for (let at = 0; at < tables; at++) head.writeUInt32LE(table + at, 76 + at * 4);
  return Buffer.concat([head, ...sectors, numbers(next)]);
}

/** One entry of a section of Hangul 5. */
export function hangulEntry(kind: number, level: number, body: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32LE((kind | (level << 10) | (body.length << 20)) >>> 0);
  return Buffer.concat([head, body]);
}
/** `flags`: 1 is packed, 2 has a password, 4 was given out to be read only. */
export function oldHangulFile(section: Buffer[], flags = 1): Buffer {
  const head = Buffer.alloc(256), all = Buffer.concat(section);
  head.write("HWP Document File", "latin1");
  head.writeUInt32LE(0x05000300, 32);
  head.writeUInt32LE(flags, 36);
  return compoundFile({ FileHeader: head, "BodyText/Section0": flags & 1 ? deflateRawSync(all) : all });
}
