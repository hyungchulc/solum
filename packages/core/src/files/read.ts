import { Archive } from "./archive.js";
import { MOST_LETTERS, PART_BREAK } from "./blocks.js";
import { readBook } from "./book.js";
import { COMPOUND, Compound } from "./compound.js";
import { LockedHangul, readHangul, readOldHangul } from "./hangul.js";
import { readOpenSheets, readOpenTalk, readOpenText } from "./openDocument.js";
import { textIn } from "./plainText.js";
import { readWorkbook } from "./sheets.js";
import { readTalk } from "./slides.js";
import { readWord } from "./word.js";

/** What a file is, by its first bytes and not by its name. "document": only the system can read it, such as a .doc. */
export type FileKind = "picture" | "pdf" | "document" | "office" | "archive" | "sound" | "film" | "text" | "other";
/** Why nothing of a file can be read. */
export type Unread = "unknown" | "locked" | "damaged" | "tooLarge" | "empty";
export class UnreadFile extends Error { constructor(readonly why: Unread) { super(why); } }

const PICTURE = /^(?:\x89PNG\r\n\x1a\n|\xff\xd8\xff|GIF8[79]a|RIFF[^]{4}WEBP|BM[^]{4}\0\0\0\0|II\*\0|MM\0\*|[^]{4}ftyp(?:hei[cxms]|hev[cxms]|mif[12]|msf1|avi[fs]))/;
const SOUND = /^(?:RIFF[^]{4}WAVE|ID3[\x02-\x04]|OggS|fLaC|FORM[^]{4}AIF[FC]|caff|#!AMR|\.snd|\xff[\xe2-\xe7\xf1-\xf3\xf9-\xfb]|[^]{4}ftypM4[ABP])/;
const FILM = /^(?:[\0-\x1f][^]{3}(?:ftyp|moov|mdat|wide|free|skip|pnot)|RIFF[^]{4}AVI |\x1aE\xdf\xa3)/;

/** `type` is what whoever gave it calls it, and only decides between two that begin alike. */
export function kindOf(bytes: Buffer, type = ""): FileKind {
  const start = bytes.toString("latin1", 0, 16);
  if (PICTURE.test(start)) return "picture";
  if (bytes.subarray(0, 1024).includes("%PDF-")) return "pdf";
  if (/^PK(?:\x03\x04|\x05\x06)/.test(start)) return "archive";
  if (bytes.subarray(0, 8).equals(COMPOUND)) return "office";
  if (start.startsWith("{\\rtf")) return "document";
  if (SOUND.test(start)) return "sound";
  if (FILM.test(start)) return type.startsWith("audio/") ? "sound" : "film";
  return textIn(bytes.subarray(0, 64 * 1024), type) === undefined ? "other" : "text";
}

/** Reads what this computer alone cannot, such as a PDF. Nothing when it cannot either. */
export type ReadElse = (name: string, bytes: Buffer, kind: FileKind) => Promise<string | undefined>;

/** The text of a file of Office, OpenDocument or Hangul, of a book, or of all files in an archive. Throws an `UnreadFile` that says why not. */
export async function readPacked(bytes: Buffer, readElse?: ReadElse): Promise<{ text: string; /** Only its start. */ cut: boolean } | "document"> {
  const text = await saying(() => (bytes.subarray(0, 8).equals(COMPOUND) ? readCompound(bytes) : readArchive(bytes, readElse)));
  if (text === "document") return text;
  if (!text.trim()) throw new UnreadFile("empty");
  return { text: text.slice(0, MOST_LETTERS), cut: text.length > MOST_LETTERS };
}
async function saying<T>(read: () => Promise<T> | T): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof UnreadFile) throw error;
    throw new UnreadFile(error instanceof LockedHangul || hasPassword(error) ? "locked" : "damaged");
  }
}
const hasPassword = (error: unknown) => /password/.test((error as Error).message);

function readCompound(bytes: Buffer): string | "document" {
  const file = new Compound(bytes);
  if (file.has("FileHeader")) return readOldHangul(file);
  // An Office file that has a password is put into such a file as a whole.
  if (file.has("EncryptedPackage")) throw new UnreadFile("locked");
  if (file.has("WordDocument")) return "document";
  throw new UnreadFile("unknown");
}

async function readArchive(bytes: Buffer, readElse?: ReadElse): Promise<string> {
  const archive = new Archive(bytes), kind = (await archive.bytes("mimetype", 200))?.toString("latin1").trim() ?? "";
  if (archive.has("[Content_Types].xml")) {
    const main = [...(await archive.relations("")).values()].find(({ type, outside }) => type === "officeDocument" && !outside)?.target;
    const root = main && /<(?:[\w.-]+:)?(document|workbook|presentation)[\s>]/.exec((await archive.xml(main)).slice(0, 20_000))?.[1];
    if (root === "document") return readWord(archive, main!);
    if (root === "workbook") return readWorkbook(archive, main!);
    if (root === "presentation") return readTalk(archive, main!);
    throw new UnreadFile("unknown");
  }
  if (kind.startsWith("application/vnd.oasis.opendocument.")) {
    if ((await archive.xml("META-INF/manifest.xml")).includes("encryption-data")) throw new UnreadFile("locked");
    if (/\.text/.test(kind)) return readOpenText(archive);
    if (/\.spreadsheet/.test(kind)) return readOpenSheets(archive);
    if (/\.presentation/.test(kind)) return readOpenTalk(archive);
    throw new UnreadFile("unknown");
  }
  if (kind === "application/hwp+zip" || archive.named(/^Contents\/section\d+\.xml$/i).length) return readHangul(archive);
  if (kind === "application/epub+zip") return readBook(archive);
  // Pages, Numbers and Keynote write what they have in a form of their own.
  if (archive.named(/\.iwa$/i).length) throw new UnreadFile("unknown");
  return listed(archive.files.map(({ path, size, read }) => ({ path, size, read: async () => (await read(MOST_OF_ONE)).bytes })), readElse);
}

const MOST_OF_ONE = 32 * 1024 * 1024, MOST_READ = 200, MOST_NAMED = 2000;
/** What systems put into an archive and a folder for themselves. */
const ITS_OWN = /(?:^|\/)(?:__MACOSX\/|\.DS_Store$|Thumbs\.db$|desktop\.ini$|\._)/i;
const sizeOf = (bytes: number) => (bytes < 1024 ? `${bytes} bytes` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/** Files that came together, in an archive or a folder: their names, and then the text of each as far as it goes. One in an archive of its own only says its name. */
export async function listed(files: readonly { path: string; size?: number; read(): Promise<Buffer | string | undefined> }[], readElse?: ReadElse): Promise<string> {
  const shown = files.filter(({ path }) => !ITS_OWN.test(path)), parts: string[] = [];
  let letters = 0, locked = false;
  for (const { path, read } of shown.slice(0, MOST_READ)) {
    if (letters > MOST_LETTERS) break;
    const bytes = await read().catch((error: unknown) => { locked ||= hasPassword(error); return undefined; }), text = typeof bytes === "string" ? bytes : bytes && await textOfOne(path, bytes, readElse).catch(() => undefined);
    if (!text?.trim()) continue;
    letters += text.length;
    parts.push(`[File "${path}"]\n${text.trim()}`);
  }
  const names = shown.slice(0, MOST_NAMED).map(({ path, size }) => `- ${path}${size === undefined ? "" : ` (${sizeOf(size)})`}`);
  return [[`[${shown.length === 1 ? "1 file is" : `${shown.length} files are`} in it.]`, ...names, ...(shown.length > MOST_NAMED ? [`[And ${shown.length - MOST_NAMED} more.]`] : []), ...(locked ? ["[What is in them cannot be read without the password.]"] : [])].join("\n"), ...parts].join(`\n${PART_BREAK}\n`);
}
async function textOfOne(name: string, bytes: Buffer, readElse?: ReadElse): Promise<string | undefined> {
  const kind = kindOf(bytes);
  if (kind === "text") return textIn(bytes, "");
  if (kind === "office" || kind === "archive") {
    // A list of a list would only be names.
    const archive = kind === "archive" ? new Archive(bytes) : undefined;
    if (archive && !archive.has("[Content_Types].xml") && !archive.has("mimetype")) return undefined;
    const read = await readPacked(bytes);
    return read === "document" ? readElse?.(name, bytes, "document") : read.text;
  }
  return kind === "other" ? undefined : readElse?.(name, bytes, kind);
}
