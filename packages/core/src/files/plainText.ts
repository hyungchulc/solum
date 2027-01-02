/** Text by its type. A type of Office only has "xml" somewhere in its name. Any other type, or none, goes by what is in the file. */
const TEXTUAL = /^text\/|[/+-](?:nd|geo)?(?:json|xml|yaml)$/, NEVER = /^(?:image|audio|video|font)\//;
/** How a PDF and a zip begin. Word, Excel and PowerPoint write a zip. */
const PACKED = /^(?:%PDF-|PK\x03\x04)/;
/** Signs that no text has. */
const BINARY = /[\x00-\x08\x0e-\x1a\x1c-\x1f]/, NO_LETTER = /[\x80-\x9f\p{Cn}\p{Co}]/u;
const decoded = (bytes: Uint8Array, encoding: string, fatal: boolean): string | undefined => {
  // As a stream, so that a letter which is only half there at the end is left out and is no mistake.
  try { return new TextDecoder(encoding, { fatal }).decode(bytes, { stream: true }); } catch { return undefined; }
};
const often = (text: string, letters: RegExp) => text.match(letters)?.length ?? 0;

/** The letters behind these first bytes. Both encodings put the everyday ones together and the rare ones elsewhere. */
function everyday(encoding: string, from: number, to: number, second: number): Set<string> {
  const letters = new Set<string>();
  for (let lead = from; lead <= to; lead++) for (let trail = second; trail < 0xff; trail++) {
    const letter = decoded(Uint8Array.of(lead, trail), encoding, true);
    if (letter && /^[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(letter)) letters.add(letter);
  }
  return letters;
}
/** Where Windows has put a syllable that is not one of the 2350, counted in their own order. */
function rareAt(lead: number, trail: number): number | undefined {
  const row = trail >= 0x41 && trail <= 0x5a ? trail - 0x41 : trail >= 0x61 && trail <= 0x7a ? trail - 0x47 : trail >= 0x81 && trail <= 0xfe ? trail - 0x4d : undefined;
  if (row === undefined || lead < 0x81 || lead > 0xc6) return undefined;
  return lead <= 0xa0 ? (lead - 0x81) * 178 + row : trail <= 0xa0 ? 32 * 178 + (lead - 0xa1) * 84 + row : undefined;
}
/** The decoder of Node knows only the 2350 syllables, and makes "c" of "똠". Windows writes the 8822 others in order too, in the places that are free. */
function korean(bytes: Buffer, usual: Set<string>): string | undefined {
  const others = Array.from({ length: 11_172 }, (_, index) => String.fromCharCode(0xac00 + index)).filter((letter) => !usual.has(letter));
  let text = "", from = 0;
  for (let at = 0; at < bytes.length; at++) {
    if (bytes[at]! < 0x80) continue;
    const place = rareAt(bytes[at]!, bytes[at + 1] ?? 0), letter = place === undefined ? undefined : others[place];
    if (letter) {
      const before = decoded(bytes.subarray(from, at), "euc-kr", true);
      if (before === undefined) return undefined;
      text += before + letter; from = at + 2;
    }
    at++;
  }
  const rest = decoded(bytes.subarray(from), "euc-kr", true);
  return rest === undefined ? undefined : text + rest;
}
let everydayLetters: Record<"korea" | "japan", Set<string>> | undefined;
/**
 * Text as Windows writes it in Korea or Japan. Nearly all bytes can be read as either, and then give rare letters. So it is the one of
 * which everyday letters come out: the 2350 syllables of Korea, or kana and the common characters of Japan.
 */
function ofWindows(bytes: Buffer): string | undefined {
  const { korea, japan } = everydayLetters ??= { korea: everyday("euc-kr", 0xb0, 0xc8, 0xa1), japan: everyday("shift_jis", 0x82, 0x98, 0x40) };
  for (const [letters, read] of [[korea, () => korean(bytes, korea)], [japan, () => decoded(bytes, "shift_jis", true)]] as const) {
    const text = read();
    if (text === undefined || BINARY.test(text) || NO_LETTER.test(text)) continue;
    let common = 0, rare = 0;
    // The narrow katakana of a bank in Japan count for nothing: every text of Korea has some of their bytes.
    for (const letter of text.match(/[\p{Script=Hangul}\p{Script=Han}ぁ-ヿ]/gu) ?? []) if (letters.has(letter)) common++; else rare++;
    // In "it’s" of a Windows in the West, one such byte stands alone between letters of ASCII. That is no word of Japan.
    const alone = often(bytes.toString("latin1"), /(?<![\x80-\xff][@-~]?)[\x80-\xff][@-~](?![\x80-\xff])/g);
    if (common > rare * 3 && alone * 2 < common) return text;
  }
}
/** UTF-16 that does not begin with a mark. Its spaces, digits and ends of lines have a zero byte, always on the same side. */
function withoutMark(bytes: Buffer): string | undefined {
  const zeros = [0, 0];
  for (const [at, byte] of bytes.entries()) if (!byte) zeros[at % 2]!++;
  const text = zeros[0] && zeros[1] ? undefined : decoded(bytes, zeros[1] ? "utf-16le" : "utf-16be", true);
  return text === undefined || BINARY.test(text) || NO_LETTER.test(text) ? undefined : text;
}

/** The start of a file as text, or nothing when it is no text. A Korean or Japanese Windows writes many files in letters of its own, such as a CSV of a bank, and Excel some in UTF-16. */
export function textIn(bytes: Buffer, type: string): string | undefined {
  const mimeType = type.split(";")[0]!.trim().toLowerCase(), textual = TEXTUAL.test(mimeType);
  if (!textual && NEVER.test(mimeType) || PACKED.test(bytes.toString("latin1", 0, 5))) return undefined;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return decoded(bytes, "utf-16le", false);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return decoded(bytes, "utf-16be", false);
  if (bytes.includes(0)) return withoutMark(bytes);
  const utf8 = decoded(bytes, "utf-8", true);
  if (utf8 !== undefined) return !textual && BINARY.test(utf8) ? undefined : utf8;
  // Text with one broken letter in it is still that text. It is measured by the other letters like it, since numbers are the same in every encoding.
  const broken = decoded(bytes, "utf-8", false)!;
  if (textual && often(broken, /\ufffd/g) * 10 < often(broken, /[^\x00-\x7f\ufffd]/g)) return broken;
  return ofWindows(bytes) ?? (textual ? broken : undefined);
}
