type Kind = readonly [type: string, matches: (start: string) => boolean];

const PICTURES: readonly Kind[] = [
  ["image/png", (start) => start.startsWith("\x89PNG\r\n\x1a\n")],
  ["image/jpeg", (start) => start.startsWith("\xff\xd8\xff")],
  ["image/gif", (start) => /^GIF8[79]a/.test(start)],
  ["image/webp", (start) => /^RIFF.{4}WEBP/s.test(start)],
  // Only macOS can show it. Elsewhere the text of the capture stays.
  ["image/heic", (start) => /^.{4}ftyp(?:hei[cxms]|hev[cx]|mif1|msf1)/s.test(start)],
];
const SOUNDS: readonly Kind[] = [
  ["audio/wav", (start) => /^RIFF.{4}WAVE/s.test(start)],
  ["audio/mpeg", (start) => start.startsWith("ID3")],
  ["audio/ogg", (start) => start.startsWith("OggS")],
  ["audio/flac", (start) => start.startsWith("fLaC")],
  ["audio/mp4", (start) => /^.{4}ftypM4A/s.test(start)],
];

/** What a file is by its first bytes, and not by its name. Nothing for one that Solum cannot show or play. */
export function mediaType(kind: "picture" | "sound", bytes: Buffer): string | undefined {
  const start = bytes.toString("latin1", 0, 12);
  return (kind === "picture" ? PICTURES : SOUNDS).find(([, matches]) => matches(start))?.[0];
}
