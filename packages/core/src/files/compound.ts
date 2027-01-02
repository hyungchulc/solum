/** How the older files of Office, of Hangul, and Office files with a password begin: a small disk of its own with files in it. */
export const COMPOUND = Buffer.from("d0cf11e0a1b11ae1", "hex");
/** Marks in the tables of such a file instead of the number of a next sector. */
const LAST = 0xfffffffe, MOST_SECTORS = 4_000_000, MOST_ENTRIES = 50_000;

/** The files in it by their paths, such as "BodyText/Section0". Only what is asked for is put together. Throws a RangeError when it is not built as it says. */
export class Compound {
  private readonly sector: number;
  private readonly next: number[] = [];
  private readonly nextSmall: number[] = [];
  private readonly small: Buffer;
  private readonly entries = new Map<string, { start: number; size: number }>();
  private readonly cutoff: number;

  constructor(private readonly data: Buffer) {
    if (!data.subarray(0, 8).equals(COMPOUND)) throw new RangeError("This is no compound file.");
    const shift = data.readUInt16LE(30);
    if (shift !== 9 && shift !== 12) throw new RangeError("This is no compound file.");
    this.sector = 1 << shift;
    this.cutoff = data.readUInt32LE(56);
    const tables: number[] = [];
    for (let at = 76; at < 512 && tables.length < data.readUInt32LE(44); at += 4) tables.push(data.readUInt32LE(at));
    // Of a large file, the list of tables goes on elsewhere.
    for (let more = data.readUInt32LE(68), steps = data.readUInt32LE(72); more < LAST && steps > 0; steps--) {
      const part = this.at(more);
      for (let at = 0; at < this.sector - 4 && tables.length < data.readUInt32LE(44); at += 4) tables.push(part.readUInt32LE(at));
      more = part.readUInt32LE(this.sector - 4);
    }
    for (const table of tables) { const part = this.at(table); for (let at = 0; at < this.sector; at += 4) this.next.push(part.readUInt32LE(at)); }
    const folder = this.chain(data.readUInt32LE(48)), smallTable = data.readUInt32LE(60) < LAST ? this.chain(data.readUInt32LE(60)) : Buffer.alloc(0);
    for (let at = 0; at + 4 <= smallTable.length; at += 4) this.nextSmall.push(smallTable.readUInt32LE(at));
    const entry = (index: number) => {
      const from = index * 128, length = folder.readUInt16LE(from + 64);
      return { name: folder.toString("utf16le", from, from + Math.max(0, Math.min(length, 64) - 2)), kind: folder[from + 66]!, left: folder.readUInt32LE(from + 68), right: folder.readUInt32LE(from + 72), child: folder.readUInt32LE(from + 76), start: folder.readUInt32LE(from + 116), size: folder.readUInt32LE(from + 120) };
    };
    const root = entry(0), waiting: { index: number; path: string }[] = [{ index: root.child, path: "" }], seen = new Set<number>();
    this.small = root.start < LAST && root.size ? this.chain(root.start, root.size) : Buffer.alloc(0);
    while (waiting.length && seen.size < MOST_ENTRIES) {
      const { index, path } = waiting.pop()!;
      if (index * 128 + 128 > folder.length || seen.has(index)) continue;
      seen.add(index);
      const { name, kind, left, right, child, start, size } = entry(index);
      waiting.push({ index: left, path }, { index: right, path });
      if (kind === 1) waiting.push({ index: child, path: `${path}${name}/` });
      else if (kind === 2) this.entries.set(path + name, { start, size });
    }
  }

  get paths(): string[] { return [...this.entries.keys()]; }
  has(path: string): boolean { return this.entries.has(path); }
  file(path: string): Buffer | undefined {
    const found = this.entries.get(path);
    if (!found) return undefined;
    if (!found.size) return Buffer.alloc(0);
    if (found.size >= this.cutoff) return this.chain(found.start, found.size);
    const parts: Buffer[] = [];
    for (let at = found.start, left = found.size; left > 0; at = this.nextSmall[at] ?? LAST, left -= 64) {
      if (at >= LAST || at * 64 >= this.small.length || parts.length > MOST_SECTORS) throw new RangeError("A file in it breaks off.");
      parts.push(this.small.subarray(at * 64, at * 64 + Math.min(64, left)));
    }
    return Buffer.concat(parts);
  }

  private at(sector: number): Buffer {
    const from = (sector + 1) * this.sector;
    if (from >= this.data.length) throw new RangeError("A part of it is not there.");
    const part = this.data.subarray(from, from + this.sector);
    // The last one can be cut off.
    return part.length === this.sector ? part : Buffer.concat([part, Buffer.alloc(this.sector - part.length)]);
  }
  private chain(start: number, size = Infinity): Buffer {
    const parts: Buffer[] = [];
    let length = 0;
    for (let at = start; at < LAST && length < size; at = this.next[at] ?? LAST) {
      // No chain is longer than the file, so one that is goes around in a circle.
      if (parts.length * this.sector > this.data.length) throw new RangeError("It goes around in a circle.");
      const part = this.at(at);
      parts.push(part);
      length += part.length;
    }
    return Buffer.concat(parts).subarray(0, Math.min(size, length));
  }
}
