import { crc32 } from "node:zlib";

/**
 * Takes the place out of a photo. A camera writes it into Exif and XMP, and programs into IPTC and comments. So nothing is searched for: of
 * what is not needed to show the picture, only the color profile and how the picture is turned stay, and everything else goes, also what
 * nobody here knows. The picture itself is not changed and not packed anew.
 *
 * - JPEG, PNG and WebP are put together again from the parts that stay.
 * - HEIC and AVIF have tables with the place of each part in the file, so there the bytes are overwritten where they are.
 * - Sound in an MP4 or a WebM has such tables too, so it is the same there. A file with a picture that moves is no sound.
 *
 * A file that is not built as its format says is given back to nobody: `undefined`, and the caller refuses it. That is on purpose, because
 * a remover that guesses would leave a place in it.
 */
export function withoutPlace(bytes: Buffer): Buffer | undefined {
  try {
    if (isJpeg(bytes)) return jpeg(bytes);
    if (isPng(bytes)) return png(bytes);
    if (isWebp(bytes)) return webp(bytes);
    if (isHeif(bytes)) return heif(bytes);
    return isMp4(bytes) ? mp4Sound(bytes) : isMatroska(bytes) ? webmSound(bytes) : undefined;
  } catch (error) {
    // Reading behind the end of the file, too.
    if (error instanceof Unclear || error instanceof RangeError) return undefined;
    throw error;
  }
}

/**
 * What can be done about the place in a file, by its first bytes. `removable`: `withoutPlace` can take it out. `stuck`: it can have one that
 * nothing here can take out, such as a film or a raw photo. `none`: no camera writes a place into such a file. An MP4 or a WebM says only
 * further on whether it is a film, so `sound` is that somebody has said that this one is a sound.
 */
export function placeIn(start: Buffer, sound = false): "none" | "removable" | "stuck" {
  if (isJpeg(start) || isPng(start) || isWebp(start) || isHeif(start) || isM4a(start) || (sound && (isMp4(start) || isMatroska(start)))) return "removable";
  const text = start.toString("latin1", 0, 16);
  // MP4, MOV, CR3 and JPEG 2000 and XL in their boxes, TIFF with the raw photos that are one (DNG, CR2, NEF, ARW), ORF, RW2, RAF, Matroska and WebM, and AVI.
  return /^.{4}(?:ftyp|moov|mdat|wide|free|skip|pnot|jP {2}|JXL )/s.test(text) || /^(?:II[*+U]\0|MM\0[*+]|IIR[OS]|FUJIFILMCCD-RAW|\x1aE\xdf\xa3|RIFF.{4}AVI )/s.test(text) ? "stuck" : "none";
}

/** A file is not built as it says. */
class Unclear extends Error {}
const need = (fine: unknown) => { if (!fine) throw new Unclear("This is not built as its format says."); };

const isJpeg = (b: Buffer) => b.toString("latin1", 0, 3) === "\xff\xd8\xff";
const isPng = (b: Buffer) => b.toString("latin1", 0, 8) === "\x89PNG\r\n\x1a\n";
const isWebp = (b: Buffer) => /^RIFF.{4}WEBP/s.test(b.toString("latin1", 0, 12));
const isHeif = (b: Buffer) => /^.{4}ftyp(?:hei[cxms]|hev[cxms]|mif[12]|msf1|avi[fs])/s.test(b.toString("latin1", 0, 12));

/** The pictures in such boxes have names of their own. */
const isMp4 = (b: Buffer) => /^.{4}ftyp(?!crx |avi[fs]|hei|hev|mif|msf|jp|jxl)/s.test(b.toString("latin1", 0, 12));
const isM4a = (b: Buffer) => /^.{4}ftypM4[AB]/s.test(b.toString("latin1", 0, 11));
const isMatroska = (b: Buffer) => b.toString("latin1", 0, 4) === "\x1aE\xdf\xa3";
/** Of a sound that `withoutPlace` has given back. */
export const soundTypeOf = (b: Buffer) => (isMatroska(b) ? "audio/webm" : isMp4(b) ? "audio/mp4" : undefined);

// How a picture is turned. Without it, a photo from a phone lies on its side.

const EXIF = Buffer.from("Exif\0\0");
/** From the TIFF in Exif. 1 is not turned, and undefined when nothing says so. */
function turnOf(tiff: Buffer): number | undefined {
  const little = tiff.toString("latin1", 0, 4) === "II*\0";
  if (!little && tiff.toString("latin1", 0, 4) !== "MM\0*") return undefined;
  const two = (at: number) => (at + 2 > tiff.length ? 0 : little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const first = tiff.length < 8 ? 0 : little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4), count = two(first);
  for (let i = 0, at = first + 2; i < count && at + 12 <= tiff.length; i++, at += 12) {
    if (two(at) !== 0x0112 || two(at + 2) !== 3) continue;
    const turn = two(at + 8);
    return turn >= 1 && turn <= 8 ? turn : undefined;
  }
  return undefined;
}
/** A TIFF that says only that, or nothing. */
function tiffWith(turn?: number): Buffer {
  const entries = turn === undefined ? 0 : 1, tiff = Buffer.alloc(8 + 2 + entries * 12 + 4);
  tiff.write("MM\0*", 0, "latin1");
  tiff.writeUInt32BE(8, 4);
  tiff.writeUInt16BE(entries, 8);
  if (turn !== undefined) { tiff.writeUInt16BE(0x0112, 10); tiff.writeUInt16BE(3, 12); tiff.writeUInt32BE(1, 14); tiff.writeUInt16BE(turn, 18); }
  return tiff;
}
const exifIn = (part: Buffer) => turnOf(part.subarray(0, EXIF.length).equals(EXIF) ? part.subarray(EXIF.length) : part);

// JPEG: segments, and after the first scan also the picture between them.

function jpeg(b: Buffer): Buffer {
  const start: Buffer[] = [], rest: Buffer[] = [];
  let turn: number | undefined, scans = 0, at = 2;
  for (;;) {
    need(b[at] === 0xff);
    while (b[at + 1] === 0xff) at++;
    const marker = b[at + 1]!;
    if (marker === 0xd9) break;
    // Only what is followed by a length can be here: tables and frames, the scan, notes of programs, and comments.
    need((marker >= 0xc0 && marker <= 0xcf) || (marker >= 0xda && marker <= 0xef) || marker === 0xfe);
    const end = at + 2 + b.readUInt16BE(at + 2), part = b.subarray(at, end), says = (text: string) => part.toString("latin1", 4, 4 + text.length) === text;
    need(end >= at + 4 && end <= b.length);
    at = end;
    if (marker === 0xe1 && says("Exif\0\0")) turn ??= turnOf(part.subarray(10));
    // The color profile and what Adobe says about the colors change how the picture looks.
    else if (marker === 0xe0 ? says("JFIF\0") : marker === 0xe2 ? says("ICC_PROFILE\0") : marker === 0xee ? says("Adobe") : marker < 0xe0) (marker === 0xe0 && !scans ? start : rest).push(part);
    if (marker !== 0xda) continue;
    scans++;
    // The picture goes on until a marker that is not in it. One that was cut off ends with the file.
    let next = b.indexOf(0xff, at);
    while (next >= 0 && (b[next + 1] === 0 || (b[next + 1]! >= 0xd0 && b[next + 1]! <= 0xd7))) next = b.indexOf(0xff, next + 2);
    if (next < 0 || next + 1 >= b.length) { rest.push(b.subarray(at, next < 0 ? undefined : next)); break; }
    rest.push(b.subarray(at, next));
    at = next;
  }
  need(scans);
  // What is behind the end, such as a second picture or a short film of a phone, has an Exif or a place of its own, so it goes too.
  const exif: Buffer[] = [];
  if (turn !== undefined && turn !== 1) {
    const body = Buffer.concat([EXIF, tiffWith(turn)]), head = Buffer.from([0xff, 0xe1, 0, 0]);
    head.writeUInt16BE(body.length + 2, 2);
    exif.push(head, body);
  }
  return Buffer.concat([b.subarray(0, 2), ...start, ...exif, ...rest, Buffer.from([0xff, 0xd9])]);
}

// PNG: chunks.

/** What the picture is made of, its colors, its size on paper, and how it moves. No text and no time. */
const PNG_STAYS = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "sBIT", "bKGD", "hIST", "pHYs", "sPLT", "cICP", "mDCV", "cLLI", "acTL", "fcTL", "fdAT"]);

function png(b: Buffer): Buffer {
  const parts: Buffer[] = [];
  let turn: number | undefined, type = "", at = 8;
  while (type !== "IEND") {
    const length = b.readUInt32BE(at), end = at + 12 + length;
    type = b.toString("latin1", at + 4, at + 8);
    need(end <= b.length && /^[A-Za-z]{4}$/.test(type) && (parts.length > 0 || type === "IHDR"));
    if (PNG_STAYS.has(type)) parts.push(b.subarray(at, end));
    // One that every program has to know and that is not known here.
    else need(type.charCodeAt(0) >= 97);
    if (type === "eXIf") turn ??= exifIn(b.subarray(at + 8, end - 4));
    at = end;
  }
  if (turn !== undefined && turn !== 1) {
    const body = Buffer.concat([Buffer.from("eXIf"), tiffWith(turn)]), chunk = Buffer.alloc(body.length + 8);
    chunk.writeUInt32BE(body.length - 4, 0);
    body.copy(chunk, 4);
    chunk.writeUInt32BE(crc32(body), body.length + 4);
    parts.splice(1, 0, chunk);
  }
  return Buffer.concat([b.subarray(0, 8), ...parts]);
}

// WebP: chunks of RIFF.

const WEBP_STAYS = new Set(["VP8X", "VP8 ", "VP8L", "ALPH", "ANIM", "ANMF", "ICCP"]);
const HAS = { exif: 0x08, xmp: 0x04 };

function riff(b: Buffer, from: number, to: number): { type: string; body: Buffer }[] {
  const chunks = [];
  // Some programs leave out the last byte that fills up an odd length.
  for (let at = from; at < to;) {
    const length = b.readUInt32LE(at + 4), end = at + 8 + length;
    need(end <= to);
    chunks.push({ type: b.toString("latin1", at, at + 4), body: b.subarray(at + 8, end) });
    at = end + (length % 2);
  }
  return chunks;
}
function riffChunk(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(type, 0, "latin1");
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body, Buffer.alloc(body.length % 2)]);
}

function webp(b: Buffer): Buffer {
  const size = b.readUInt32LE(4) + 8;
  need(size <= b.length);
  const all = riff(b, 12, size), exif = all.find(({ type }) => type === "EXIF"), turn = exif && exifIn(exif.body), turned = turn !== undefined && turn !== 1 && all[0]?.type === "VP8X";
  need(all.some(({ type }) => type === "VP8 " || type === "VP8L" || type === "ANMF"));
  const parts = all.filter(({ type }) => WEBP_STAYS.has(type)).map(({ type, body }) => {
    if (type === "VP8X") {
      need(body.length >= 10);
      const flags = Buffer.from(body);
      flags[0] = (flags[0]! & ~(HAS.exif | HAS.xmp)) | (turned ? HAS.exif : 0);
      return riffChunk(type, flags);
    }
    // A frame of a picture that moves has chunks in it, too.
    return type === "ANMF" ? riffChunk(type, Buffer.concat([body.subarray(0, 16), ...riff(body, 16, body.length).filter((inner) => WEBP_STAYS.has(inner.type)).map((inner) => riffChunk(inner.type, inner.body))])) : riffChunk(type, body);
  });
  if (turned) parts.push(riffChunk("EXIF", tiffWith(turn)));
  const content = Buffer.concat([Buffer.from("WEBP"), ...parts]), head = Buffer.alloc(8);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(content.length, 4);
  return Buffer.concat([head, content]);
}

// HEIC and AVIF: boxes. `iinf` says what the items of the file are, and `iloc` where the bytes of each are.

interface Box { type: string; at: number; body: number; end: number }
interface Span { from: number; to: number }

function boxes(b: Buffer, from: number, to: number): Box[] {
  const found: Box[] = [];
  for (let at = from; at < to;) {
    const short = b.readUInt32BE(at), long = short === 1, length = short === 0 ? to - at : long ? Number(b.readBigUInt64BE(at + 8)) : short, body = at + (long ? 16 : 8), end = at + length;
    need(end >= body && end <= to);
    found.push({ type: b.toString("latin1", at + 4, at + 8), at, body, end });
    at = end;
  }
  return found;
}
/** Makes it a box that everybody passes over. All others stay where they are. */
const erase = (b: Buffer, { at, body, end }: Box) => { b.write("free", at + 4, "latin1"); b.fill(0, body, end); };
const IN_META = new Set(["hdlr", "pitm", "iinf", "iloc", "iprp", "iref", "idat", "dinf", "grpl"]);
/** How a picture is turned is a property of its own here (`irot`, `imir`), so Exif is not needed for it. */
const TELLS = new Set(["Exif", "mime", "uri "]);

function heif(b: Buffer): Buffer {
  const all = boxes(b, 0, b.length), metas = all.filter(({ type }) => type === "meta"), [meta] = metas;
  need(metas.length === 1 && all[0]!.type === "ftyp");
  // A film beside the picture, and whatever else a phone puts there.
  for (const box of all) if (!["ftyp", "meta", "mdat"].includes(box.type)) erase(b, box);
  const inner = boxes(b, meta!.body + 4, meta!.end), one = (type: string) => { const same = inner.filter((box) => box.type === type); need(same.length <= 1); return same[0]; };
  for (const box of inner) if (!IN_META.has(box.type)) erase(b, box);
  const kinds = itemKinds(b, one("iinf")), idat = one("idat"), media = all.filter(({ type }) => type === "mdat"), places = itemPlaces(b, one("iloc"), idat, media);
  // Words about the picture as one of its properties. Its place in the list has to stay, because others go by their number.
  for (const { body, end } of inner.filter(({ type }) => type === "iprp")) for (const list of boxes(b, body, end)) if (list.type === "ipco") for (const box of boxes(b, list.body, list.end)) if (box.type === "udes" || box.type === "uuid") erase(b, box);
  const tells = [...kinds].filter(([, kind]) => TELLS.has(kind)).map(([id]) => id), picture = [...places].filter(([id]) => !tells.includes(id)).flatMap(([, spans]) => spans);
  for (const id of tells) {
    const spans = places.get(id) ?? [];
    // The bytes of the picture are never written over.
    need(spans.every(({ from, to }) => picture.every((other) => to <= other.from || from >= other.to)));
    for (const { from, to } of spans) b.fill(kinds.get(id) === "mime" ? 0x20 : 0, from, to);
    // An Exif without an entry, so that no program stumbles over it. The four zeros before it say that it begins at once.
    const [first] = spans, empty = tiffWith();
    if (first && kinds.get(id) === "Exif" && first.to - first.from >= 4 + empty.length) empty.copy(b, first.from + 4);
  }
  // Something that no table knows of, or a JPEG within it with an Exif of its own.
  for (const { body, end } of [...media, ...(idat ? [idat] : [])]) need(!["Exif\0\0", "http://ns.adobe.com/xap/", "<x:xmpmeta", "exif:GPS"].some((text) => b.subarray(body, end).includes(text, 0, "latin1")));
  return b;
}

function itemKinds(b: Buffer, iinf: Box | undefined): Map<number, string> {
  need(iinf);
  const wide = b[iinf!.body] !== 0, kinds = new Map<number, string>();
  for (const { type, body, end } of boxes(b, iinf!.body + (wide ? 8 : 6), iinf!.end)) {
    const version = b[body]!, id = version === 3 ? b.readUInt32BE(body + 4) : b.readUInt16BE(body + 4), kind = body + (version === 3 ? 10 : 8);
    // The older ones do not say what an item is.
    need(type === "infe" && (version === 2 || version === 3) && kind + 4 <= end && !kinds.has(id));
    kinds.set(id, b.toString("latin1", kind, kind + 4));
  }
  return kinds;
}

function itemPlaces(b: Buffer, iloc: Box | undefined, idat: Box | undefined, media: Box[]): Map<number, Span[]> {
  need(iloc);
  let at = iloc!.body + 4;
  const number = (size: number) => { need(at + size <= iloc!.end); const value = size === 0 ? 0 : size === 8 ? Number(b.readBigUInt64BE(at)) : b.readUIntBE(at, size); at += size; return value; };
  const version = b[iloc!.body]!, sizes = number(2), [offset, length, base, index] = [sizes >> 12, (sizes >> 8) & 15, (sizes >> 4) & 15, version ? sizes & 15 : 0], places = new Map<number, Span[]>();
  need(version <= 2 && [offset, length, base, index].every((size) => size === 0 || size === 4 || size === 8));
  for (let items = number(version === 2 ? 4 : 2); items > 0; items--) {
    const id = number(version === 2 ? 4 : 2), way = version ? number(2) & 15 : 0, elsewhere = number(2), from = number(base!), spans: Span[] = [];
    // In this very file: from its beginning, or in `idat`.
    need(!elsewhere && (way === 0 || (way === 1 && idat)) && !places.has(id));
    for (let extents = number(2); extents > 0; extents--) {
      number(index!);
      const begins = from + number(offset!) + (way ? idat!.body : 0), long = number(length!), ends = begins + long;
      need(long > 0 && (way ? [idat!] : media).some(({ body, end }) => begins >= body && ends <= end));
      spans.push({ from: begins, to: ends });
    }
    places.set(id, spans);
  }
  return places;
}

// Sound in an MP4: the same boxes. `moov` has the tracks, and words of the program and the place beside them. Nothing moves, because the tables count from the beginning of the file.

const MP4_STAYS = new Set(["ftyp", "styp", "moov", "mdat", "moof", "mfra", "sidx"]), IN_MOOV = new Set(["mvhd", "trak", "mvex", "iods"]), IN_TRACK = new Set(["tkhd", "edts", "mdia", "tref"]);
const IN_MEDIA = new Set(["mdhd", "hdlr", "minf", "elng"]), IN_FRAGMENT = new Set(["mfhd", "traf"]), IN_RUN = new Set(["tfhd", "tfdt", "trun", "sdtp", "sbgp", "sgpd", "subs", "saiz", "saio"]);

function mp4Sound(b: Buffer): Buffer {
  /** What stays of a box. The rest of it is written over. */
  const inside = ({ body, end }: Box, stays: ReadonlySet<string>) => boxes(b, body, end).filter((box) => stays.has(box.type) || void erase(b, box));
  const all = inside({ type: "", at: 0, body: 0, end: b.length }, MP4_STAYS), movies = all.filter(({ type }) => type === "moov"), tracks = movies.flatMap((movie) => inside(movie, IN_MOOV)).filter(({ type }) => type === "trak");
  need(movies.length === 1 && tracks.length && all.some(({ type }) => type === "mdat"));
  for (const track of tracks) for (const media of inside(track, IN_TRACK).filter(({ type }) => type === "mdia")) {
    const [kind, second] = inside(media, IN_MEDIA).filter(({ type }) => type === "hdlr");
    // A picture that moves, or where the phone was at each moment.
    need(kind && !second && kind.body + 12 <= kind.end && b.toString("latin1", kind.body + 8, kind.body + 12) === "soun");
  }
  for (const part of all) if (part.type === "moof") for (const run of inside(part, IN_FRAGMENT)) if (run.type === "traf") inside(run, IN_RUN);
  return b;
}

// Sound in a WebM: elements with a number, a length and what is in them. A program that records does not know yet how long the last ones will be.

const EBML = { head: 0x1a45dfa3, segment: 0x18538067, cluster: 0x1f43b675, tracks: 0x1654ae6b, track: 0xae, trackType: 0x83, trackName: 0x536e, info: 0x1549a966, void: 0xec };
/** Where to jump to. And in a cluster without a length: its time, the sound, and how long the one before was. */
const WEBM_STAYS = new Set([0x114d9b74, 0x1c53bb6b, 0xe7, 0xa3, 0xa0, 0xa7, 0xab, 0x5854]);
/** The scale of the time, the length, and which programs have made it. Not its title and not its name. */
const IN_INFO = new Set([0x2ad7b1, 0x4489, 0x4d80, 0x5741]);
interface Element { id: number; at: number; body: number; /** Missing when it is not known. */ end?: number }

function elementAt(b: Buffer, at: number, to: number): Element {
  const wide = Math.clz32(b.readUInt8(at)) - 23, size = at + wide, long = Math.clz32(b.readUInt8(size)) - 23;
  need(wide <= 4 && long <= 8 && size + long <= to);
  let length = b[size]! & (0xff >> long), known = length !== (0xff >> long);
  for (let i = 1; i < long; i++) { const byte = b[size + i]!; known ||= byte !== 0xff; length = length * 256 + byte; }
  const body = size + long;
  need(!known || body + length <= to);
  return { id: b.readUIntBE(at, wide), at, body, ...(known && { end: body + length }) };
}
/** Those in one whose length is known, and theirs is too. */
function elements(b: Buffer, from: number, to: number): Required<Element>[] {
  const found: Required<Element>[] = [];
  for (let at = from; at < to; at = found.at(-1)!.end) { const one = elementAt(b, at, to); need(one.end !== undefined); found.push(one as Required<Element>); }
  return found;
}
/** Makes it one that everybody passes over, as long as it was. */
function blank(b: Buffer, { at, end }: Required<Element>) {
  const length = end - at;
  b.fill(0, at, end);
  b[at] = EBML.void;
  if (length < 0x80) b[at + 1] = 0x80 | (length - 2);
  else { b[at + 1] = 0x01; b.writeUIntBE(length - 9, at + 3, 6); }
}

function webmSound(b: Buffer): Buffer {
  const head = elementAt(b, 0, b.length), segment = elementAt(b, head.end ?? b.length, b.length);
  need(head.id === EBML.head && segment.id === EBML.segment);
  let sounds = 0;
  for (let at = segment.body, end = segment.end ?? b.length; at < end;) {
    const one = elementAt(b, at, end);
    // One without a length goes on until the next one that cannot be in it, so what is in it is looked at here like all others.
    if (one.end === undefined) { need(one.id === EBML.cluster); at = one.body; continue; }
    const known = one as Required<Element>;
    if (one.id === EBML.tracks) for (const track of elements(b, one.body, one.end)) {
      if (track.id !== EBML.track) { blank(b, track); continue; }
      const parts = elements(b, track.body, track.end), kinds = parts.filter(({ id }) => id === EBML.trackType);
      need(kinds.length === 1 && b.readUIntBE(kinds[0]!.body, Math.min(6, kinds[0]!.end - kinds[0]!.body)) === 2);
      for (const part of parts) if (part.id === EBML.trackName) blank(b, part);
      sounds++;
    } else if (one.id === EBML.info) { for (const part of elements(b, one.body, one.end)) if (!IN_INFO.has(part.id)) blank(b, part); }
    else if (one.id !== EBML.cluster && !WEBM_STAYS.has(one.id)) blank(b, known);
    at = one.end;
  }
  need(sounds);
  return b;
}
