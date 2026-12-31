import type { AttachmentMeta } from "@solum/core";

/** For the model, in the place of the text of a file that Solum cannot read. Without it, a model writes about a file that it has never seen. */
export const NOT_READ = "[Solum cannot read what is in this file, so only its name is here. Say so when the message is about what is in it.]";
/** About how much of the files of one message goes along, in tokens as `tokensOf` counts them, and what each of them gets in any case. */
const ALL_FILES = 20_000, EACH = 700;
/** What a file gets of a request: a share of all files, and in a small window no more than leaves room for the rest. */
export const roomForEach = (files: number, window?: number): number => Math.max(EACH, Math.floor(Math.min(ALL_FILES, (window ?? Infinity) / 3) / Math.max(1, files)));

const TEXTUAL = /^text\/|json|xml|yaml/, UNKNOWN = /^(?:application\/octet-stream)?$/;
/** Signs that no text has. */
const BINARY = /[\x00-\x08\x0e-\x1a\x1c-\x1f]/;
const decoded = (bytes: Buffer, encoding: string, fatal: boolean): string | undefined => {
  // As a stream, so that a letter which is only half there at the end is left out and is no mistake.
  try { return new TextDecoder(encoding, { fatal }).decode(bytes, { stream: true }); } catch { return undefined; }
};
const often = (text: string | undefined, letters: RegExp) => text?.match(letters)?.length ?? 0;

/** The start of a file as text. A Korean or Japanese Windows writes many files in letters of its own, such as a CSV of a bank, and Excel some in UTF-16. */
function textIn(bytes: Buffer, mimeType: string): string | undefined {
  const known = TEXTUAL.test(mimeType);
  if (!known && !UNKNOWN.test(mimeType) || bytes.subarray(0, 5).toString("latin1") === "%PDF-") return undefined;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return decoded(bytes, "utf-16le", false);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return decoded(bytes, "utf-16be", false);
  const utf8 = decoded(bytes, "utf-8", true);
  if (utf8 !== undefined) return !known && BINARY.test(utf8) ? undefined : utf8;
  // Text with one broken letter in it is still that text.
  const broken = decoded(bytes, "utf-8", false)!;
  if (known && often(broken, /\ufffd/g) * 50 < broken.length) return broken;
  const korean = decoded(bytes, "euc-kr", true), japanese = decoded(bytes, "shift_jis", true);
  const hangul = often(korean, /[가-힣]/g), kana = often(japanese, /[ぁ-んァ-ヶ]/g), read = hangul > kana ? korean : kana ? japanese : undefined;
  return read !== undefined && !BINARY.test(read) ? read : known ? broken : undefined;
}

/** What a model gets of a file that the user has put into a chat: its name, and its text as far as `most` tokens go. What is missing is said. */
export function attachedSnippet({ name, kind, mimeType }: Pick<AttachmentMeta, "name" | "kind" | "mimeType">, bytes: Buffer, most: number): string {
  const label = `Attached ${kind}: ${name}`, looked = bytes.subarray(0, most * 6 + 4), text = textIn(looked, mimeType);
  if (text === undefined) return `${label}\n${NOT_READ}`;
  let left = most, end = 0;
  for (const letter of text) {
    left -= letter <= "\x7f" ? 1 / 3 : letter.length;
    if (left < 0) break;
    end += letter.length;
  }
  const part = text.slice(0, end).trim(), share = Math.round(100 * (end / text.length) * (looked.length / bytes.length));
  if (!text.trim()) return `${label}\n[The file is empty.]`;
  return `${label}\n${part}${end < text.length || looked.length < bytes.length ? `\n[Only the start of this file is here, about ${Math.max(1, Math.min(99, share))}% of it. The rest did not fit. Say so when the answer can depend on it.]` : ""}`;
}
