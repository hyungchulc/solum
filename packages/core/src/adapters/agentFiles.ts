import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { extname } from "node:path";
import { mediaType } from "../mediaType.js";
import { freeFile } from "../transfer/names.js";

/** What an agent may send along with an answer, and the picture that stands for it. All of it is data of somebody else. */
export const AGENT_FILE_LIMITS = { files: 5, each: 1024 * 1024, all: 2 * 1024 * 1024, name: 300, /** A picture of 64 × 64 is smaller than this in every form. */ icon: 24_000 } as const;

export interface GivenFile { name: string; contentBase64: string }
export interface TakenFile { name: string; type: string; bytes: Buffer; sha256: string }

/** The endings that belong to what a file is. A text with any other one, such as a script or a web page, gets `.txt`, so that no press runs or draws it. */
const ENDINGS: Record<string, readonly [string, ...string[]]> = {
  "image/png": [".png"], "image/jpeg": [".jpg", ".jpeg"], "image/gif": [".gif"], "image/webp": [".webp"], "image/heic": [".heic", ".heif"],
  "audio/wav": [".wav"], "audio/mpeg": [".mp3"], "audio/ogg": [".ogg", ".oga", ".opus"], "audio/flac": [".flac"], "audio/mp4": [".m4a"],
  "application/pdf": [".pdf"], "application/zip": [".zip", ".docx", ".xlsx", ".pptx", ".odt", ".ods", ".odp", ".epub"],
  "text/plain": [".txt", ".md", ".csv", ".tsv", ".json", ".log", ".yaml", ".yml", ".xml", ".ics"],
};
/** They change the order in which a name is read, or are not seen, so "exe.pdf" can look like something else. */
const HIDDEN = /[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;

/** What it is by its content. Nothing for a program, or for anything else that Solum does not know. */
function typeOf(bytes: Buffer): string | undefined {
  const known = mediaType("picture", bytes) ?? mediaType("sound", bytes);
  if (known) return known;
  const start = bytes.toString("latin1", 0, 5);
  if (start === "%PDF-") return "application/pdf";
  if (start.startsWith("PK\x03\x04")) return "application/zip";
  return isUtf8(bytes) && !bytes.includes(0) ? "text/plain" : undefined;
}

/** Strict, because `Buffer.from` drops what it does not know. */
function decoded(text: string): Buffer | undefined {
  if (text.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return undefined;
  const bytes = Buffer.from(text, "base64");
  return bytes.toString("base64") === text ? bytes : undefined;
}

/** The files as they are kept, or in words for the agent why none of them is. */
export function takeFiles(given: readonly GivenFile[]): TakenFile[] | { code: "invalid" | "too_long"; why: string } {
  const { files, each, all } = AGENT_FILE_LIMITS, names = new Set<string>(), taken: TakenFile[] = [];
  if (given.length > files) return { code: "too_long", why: `An answer takes at most ${files} files. This one has ${given.length}. Nothing was taken.` };
  let size = 0;
  for (const [i, { name, contentBase64 }] of given.entries()) {
    const which = `File ${i + 1}`;
    if (name.length > AGENT_FILE_LIMITS.name) return { code: "too_long", why: `${which}: the name is too long. Nothing was taken.` };
    const bytes = decoded(contentBase64);
    if (!bytes) return { code: "invalid", why: `${which}: contentBase64 is not valid Base64. Nothing was taken.` };
    if (!bytes.length) return { code: "invalid", why: `${which} is empty. Nothing was taken.` };
    if (bytes.length > each || (size += bytes.length) > all) return { code: "too_long", why: `A file can have at most ${each} bytes, and all of an answer ${all}. Nothing was taken.` };
    const type = typeOf(bytes);
    if (!type) return { code: "invalid", why: `${which}: only pictures, sounds, PDF, ZIP and text in UTF-8 are taken. Nothing was taken.` };
    const plain = name.replace(HIDDEN, "").split(/[\\/]/).at(-1)!.trim() || "file", endings = ENDINGS[type]!;
    taken.push({ name: freeFile(endings.includes(extname(plain).toLowerCase()) ? plain : plain + endings[0], names), type, bytes, sha256: createHash("sha256").update(bytes).digest("hex") });
  }
  return taken;
}

/** A small picture that the app has made of one that the user chose. It is the whole picture, so nothing is ever loaded for it, and it cannot be a drawing with a program in it. */
export function isIconPicture(text: string): boolean {
  const [, type, data] = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(text) ?? [], bytes = data === undefined ? undefined : decoded(data);
  return !!bytes && bytes.length <= AGENT_FILE_LIMITS.icon && mediaType("picture", bytes) === type;
}
