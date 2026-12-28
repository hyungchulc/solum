/**
 * The transcript of a meeting is a part of its record, as text that a person can read and edit. So the search, the history of changes
 * and the backups have it like any other text. The app imports this file, so nothing here may need Node.
 */

export interface SpokenLine {
  /** From the start of the recording, when the transcript says so. */
  ms?: number;
  speaker: string;
  text: string;
}

/** The heading that the transcript stands under, in each language of the app. Under any other one, it is ordinary text. */
export const TRANSCRIPT_HEADINGS = { en: "Transcript", ko: "대화 내용", ja: "文字起こし" } as const;
export const TRANSCRIPT_LIMITS = { characters: 2_000_000, lines: 20_000 };

export function clockOf(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000)), two = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(total / 3600), rest = `${two(Math.floor((total % 3600) / 60))}:${two(total % 60)}`;
  return hours ? `${hours}:${rest}` : rest;
}

const CLOCK = String.raw`(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d)(?:[.,](\d{1,3}))?`;
const msOf = ([, hours, minutes, seconds, part]: RegExpExecArray) =>
  ((Number(hours ?? 0) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000 + Number((part ?? "").padEnd(3, "0"));

const CUE = new RegExp(`^${CLOCK}\\s+-->\\s+[\\d:.,]+`), LEAD = new RegExp(`^[[(]?${CLOCK}[\\])]?(?:\\s+[-–]\\s+|\\s+|$)`);
const NAMED = /^([\p{L}\p{N}][\p{L}\p{N} ._'’()-]{0,39}?)\s*[:：]\s+(?=\S)/u, VOICE = /^<v(?:\.[^\s>]+)*\s+([^>]+)>/;

/** Reads what people and programs write: plain lines, "Ana: Hello", "[00:12] Ana: Hello", and WebVTT or SRT subtitles. */
export function readTranscript(input: string): SpokenLine[] {
  const lines: SpokenLine[] = [];
  const blocks = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split(/\n[ \t]*\n/);
  for (const block of blocks) {
    const rows = block.split("\n").map((row) => row.trim()).filter(Boolean);
    if (/^(?:WEBVTT|NOTE|STYLE|REGION)(?:\s|$)/.test(rows[0] ?? "") && !rows.some((row) => CUE.test(row))) continue;
    // In subtitles, the time stands above the text, and a number or a name above that.
    const at = rows.findIndex((row) => CUE.test(row)), cue = at < 0 ? undefined : msOf(CUE.exec(rows[at]!)!);
    let open: SpokenLine | undefined;
    for (let row of rows.slice(at + 1)) {
      let ms = open ? undefined : cue;
      const lead = cue === undefined ? LEAD.exec(row) : null;
      if (lead) { ms = msOf(lead); row = row.slice(lead[0].length); }
      const voice = VOICE.exec(row), named = voice ?? NAMED.exec(row);
      if (named) row = row.slice(named[0].length);
      const text = row.replace(/<[^>]*>/g, "").trim();
      // A line that says neither when nor who goes on with the one before it.
      if (open && !lead && !named) { if (text) open.text = `${open.text} ${text}`.trim(); continue; }
      open = { ...(ms !== undefined && { ms }), speaker: named?.[1]!.trim() ?? "", text };
      lines.push(open);
    }
  }
  return lines.filter(({ text }) => text);
}

const written = ({ ms, speaker, text }: SpokenLine) => `- ${ms === undefined ? "" : `[${clockOf(ms)}] `}${speaker && `${speaker}: `}${text.replace(/\s+/g, " ")}`;
const HEADING = new RegExp(`^## (?:${Object.values(TRANSCRIPT_HEADINGS).join("|")})[ \\t]*$`, "m");

/** Where the transcript is in the text of a record: from its heading to the next one, or to the end. */
function place(body: string): { from: number; start: number; end: number } | undefined {
  const heading = HEADING.exec(body);
  if (!heading) return undefined;
  const start = heading.index + heading[0].length, next = /^#{1,2} /m.exec(body.slice(start));
  return { from: heading.index, start, end: next ? start + next.index : body.length };
}

const ITEM = new RegExp(`^- (?:\\[${CLOCK}\\] )?(.*)$`);

/** The transcript in the text of a record. */
export function transcriptOf(body: string): SpokenLine[] {
  const at = place(body);
  return (at ? body.slice(at.start, at.end) : "").split("\n").flatMap((row) => {
    const item = ITEM.exec(row.trimEnd());
    if (!item?.[5]) return [];
    const named = NAMED.exec(item[5]);
    return [{ ...(item[3] !== undefined && { ms: msOf(item) }), speaker: named?.[1] ?? "", text: item[5].slice(named?.[0].length ?? 0) }];
  });
}

/** The text of the record with this transcript in place of the one it had. Everything else in it stays as it is. */
export function withTranscript(body: string, lines: readonly SpokenLine[], heading: string): string {
  const at = place(body), section = `## ${heading}\n\n${lines.map(written).join("\n")}\n`;
  if (!at) return `${body.trimEnd()}${body.trim() && "\n\n"}${section}`;
  const after = body.slice(at.end);
  return body.slice(0, at.from) + section + (after && "\n" + after);
}

/** The lines with another name for one speaker. A name that a line could not be read back with is not taken. */
export function renameSpeaker(lines: readonly SpokenLine[], from: string, to: string): SpokenLine[] | null {
  const name = to.replace(/\s+/g, " ").trim();
  if (NAMED.exec(`${name}: x`)?.[1] !== name) return null;
  return lines.map((line) => (line.speaker === from ? { ...line, speaker: name } : line));
}
