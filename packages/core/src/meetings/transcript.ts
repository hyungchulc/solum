/**
 * The transcript of a meeting is a part of its record, as text that a person can read and edit. So the search, the history of changes
 * and the backups have it like any other text. The app imports this file, so nothing here may need Node.
 */
import type { Language } from "../languages.js";

export interface SpokenLine {
  /** From the start of the recording, when the transcript says so. */
  ms?: number;
  speaker: string;
  text: string;
}

/** The heading that the transcript stands under, in each language of the app. Under any other one, it is ordinary text. */
export const TRANSCRIPT_HEADINGS = {
  en: "Transcript", ko: "대화 내용", ja: "文字起こし", "zh-Hans": "文字稿", "zh-Hant": "逐字稿", es: "Transcripción", "pt-BR": "Transcrição", fr: "Transcription", de: "Transkript", sv: "Transkription",
} as const satisfies Record<Language, string>;
/** Stands in a transcript where a part of the recording gave no text. */
export const MISSING_PARTS: Record<Language, string> = {
  en: "(This part could not be transcribed.)", ko: "(이 부분은 받아쓰지 못했습니다.)", ja: "（この部分は文字に起こせませんでした。）",
  "zh-Hans": "（这一部分无法转写。）", "zh-Hant": "（這一段無法轉成文字。）", es: "(Esta parte no se pudo transcribir.)", "pt-BR": "(Não foi possível transcrever esta parte.)",
  fr: "(Cette partie n’a pas pu être transcrite.)", de: "(Dieser Teil konnte nicht transkribiert werden.)", sv: "(Den här delen kunde inte transkriberas.)",
};
export const TRANSCRIPT_LIMITS = { characters: 2_000_000, lines: 20_000 };

export function clockOf(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000)), two = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(total / 3600), rest = `${two(Math.floor((total % 3600) / 60))}:${two(total % 60)}`;
  return hours ? `${hours}:${rest}` : rest;
}

const CLOCK = String.raw`(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d)(?:[.,](\d{1,3}))?`;
const msOf = ([, hours, minutes, seconds, part]: RegExpExecArray) =>
  ((Number(hours ?? 0) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000 + Number((part ?? "").padEnd(3, "0"));

const CUE = new RegExp(`^${CLOCK}\\s+-->\\s+[\\d:.,]+`), LEAD = new RegExp(`^[[(]?${CLOCK}(?:\\]\\s*(?:[-–]\\s+)?|[\\])]?(?:\\s+[-–]\\s+|\\s+|$))`);
const NAME = String.raw`([\p{L}\p{N}][\p{L}\p{N} ._'’()-]{0,39}?)`, NAMED = new RegExp(String.raw`^${NAME}\s*[:：]\s+(?=\S)`, "u"), VOICE = /^<v(?:\.[^\s>]+)*\s+([^>]+)>/;

/** A line of its own above what was said, with who and when: "Ana 00:12". */
const ABOVE = new RegExp(String.raw`^[ \t]*${NAME}[ \t]+[[(]?((?:\d{1,2}:)?\d{1,3}:[0-5]\d)[\])]?[ \t]*\n\s*(?=\S)`, "gmu");

/** Such lines in the form of all the others. A single one can be a sentence that ends with a time, and so can one in subtitles. */
const besides = (text: string) => text.includes("-->") || (text.match(ABOVE)?.length ?? 0) < 2 ? text : text.replace(ABOVE, "[$2] $1: ");

/** Reads what people and programs write: plain lines, "Ana: Hello", "[00:12] Ana: Hello", "Ana 00:12" above the words, and WebVTT or SRT subtitles. */
export function readTranscript(input: string): SpokenLine[] {
  const lines: SpokenLine[] = [];
  const blocks = besides(input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n")).split(/\n[ \t]*\n/);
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
      // Only subtitles have tags. Anywhere else, "<" is what the person wrote.
      const text = (cue === undefined ? row : withSigns(row.replace(/<[^>]*>/g, ""))).trim();
      // A line that says neither when nor who goes on with the one before it.
      if (open && !lead && !named) { if (text) open.text += (open.text && " ") + text; continue; }
      open = { ...(ms !== undefined && { ms }), speaker: voice ? speakerName(withSigns(voice[1]!)) : named?.[1]!.trim() ?? "", text };
      lines.push(open);
    }
  }
  return lines.filter(({ text }) => text);
}

/** A name without what would end it in the text of a transcript, such as the comma in "Kim, Minsu". */
export const speakerName = (name: string) => name.normalize("NFC").replace(/[^\p{L}\p{N} ._'’()-]/gu, " ").replace(/\s+/g, " ").replace(/^[^\p{L}\p{N}]+/u, "").slice(0, 40).trim();

const SIGNS: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " ", lrm: "", rlm: "" };
/** Subtitles write these signs as names, because a bare one would begin something else there. */
const withSigns = (text: string) => text.replace(/&(amp|lt|gt|quot|#39|nbsp|lrm|rlm);/g, (_, name: string) => SIGNS[name]!);

const written = ({ ms, speaker, text }: SpokenLine) => `- ${ms === undefined ? "" : `[${clockOf(ms)}] `}${speaker && `${speaker}: `}${text.replace(/\s+/g, " ")}`;

/** Where a section is in the text of a record: from its heading to the next one, or to the end. */
function place(body: string, headings: Record<string, string>): { from: number; start: number; end: number } | undefined {
  const heading = new RegExp(`^## (?:${Object.values(headings).join("|")})[ \\t]*$`, "m").exec(body);
  if (!heading) return undefined;
  const start = heading.index + heading[0].length, next = /^#{1,2} /m.exec(body.slice(start));
  return { from: heading.index, start, end: next ? start + next.index : body.length };
}

const ITEM = new RegExp(`^- (?:\\[${CLOCK}\\] )?(.*)$`);

/** The transcript in the text of a record. */
export function transcriptOf(body: string): SpokenLine[] {
  const at = place(body, TRANSCRIPT_HEADINGS);
  return (at ? body.slice(at.start, at.end) : "").split("\n").flatMap((row) => {
    const item = ITEM.exec(row.trimEnd());
    if (!item?.[5]) return [];
    const named = NAMED.exec(item[5]);
    return [{ ...(item[3] !== undefined && { ms: msOf(item) }), speaker: named?.[1] ?? "", text: item[5].slice(named?.[0].length ?? 0) }];
  });
}

/** At which line of the text of a record, counted from 1, something was said that has a time in the recording. */
export function transcriptPlaces(body: string): Map<number, number> {
  const at = place(body, TRANSCRIPT_HEADINGS), places = new Map<number, number>();
  if (!at) return places;
  const before = body.slice(0, at.start).split("\n").length;
  for (const [index, row] of body.slice(at.start, at.end).split("\n").entries()) {
    const item = ITEM.exec(row.trimEnd());
    if (item?.[3] !== undefined && item[5]) places.set(before + index, msOf(item));
  }
  return places;
}

/** The text of the record with this transcript in place of the one it had. Everything else in it stays, also what somebody wrote under it. */
export function withTranscript(body: string, lines: readonly SpokenLine[], heading: string): string {
  const at = place(body, TRANSCRIPT_HEADINGS), section = `## ${heading}\n\n${lines.map(written).join("\n")}\n`;
  if (!at) return `${body.trimEnd()}${body.trim() && "\n\n"}${section}`;
  const after = body.slice(at.end);
  // The end of the text is where people write, and that is under the last line of the transcript.
  const kept = body.slice(at.start, at.end).split("\n").filter((row) => !ITEM.exec(row.trimEnd())?.[5]).join("\n").trim();
  return body.slice(0, at.from) + section + (kept && `\n${kept}\n`) + (after && "\n" + after);
}

/** The summary of a meeting stands above its transcript, under its own heading. */
export const SUMMARY_HEADINGS = {
  en: "Summary", ko: "요약", ja: "要約", "zh-Hans": "摘要", "zh-Hant": "摘要", es: "Resumen", "pt-BR": "Resumo", fr: "Résumé", de: "Zusammenfassung", sv: "Sammanfattning",
} as const satisfies Record<Language, string>;

/** The summary, and where its first letter is in the text of the record. */
export function summaryIn(body: string): { from: number; text: string } | undefined {
  const at = place(body, SUMMARY_HEADINGS), section = at && body.slice(at.start, at.end), text = section?.trim();
  return text ? { from: at!.start + section!.length - section!.trimStart().length, text } : undefined;
}

export const summaryOf = (body: string): string => summaryIn(body)?.text ?? "";

/** The text of the record with a change within its summary, and nothing else changed. */
export function withinSummary(body: string, change: (summary: string) => string): string {
  const at = summaryIn(body);
  return at ? body.slice(0, at.from) + change(at.text) + body.slice(at.from + at.text.length) : body;
}

/** The text of the record with this summary in place of the one it had. A heading in it would end it, so it becomes a smaller one. */
export function withSummary(body: string, summary: string, heading: string): string {
  const section = `## ${heading}\n\n${summary.trim().replace(/^#{1,2} /gm, "### ")}\n`;
  const old = place(body, SUMMARY_HEADINGS), at = old ?? place(body, TRANSCRIPT_HEADINGS);
  const before = body.slice(0, at?.from ?? body.length).trimEnd(), after = old ? body.slice(old.end) : body.slice(at?.from ?? body.length);
  return `${before}${before && "\n\n"}${section}${after && "\n" + after}`;
}

/** The lines with another name for one speaker. A name that a line could not be read back with is not taken. */
export function renameSpeaker(lines: readonly SpokenLine[], from: string, to: string): SpokenLine[] | null {
  const name = to.replace(/\s+/g, " ").trim();
  if (NAMED.exec(`${name}: x`)?.[1] !== name) return null;
  return lines.map((line) => (line.speaker === from ? { ...line, speaker: name } : line));
}
