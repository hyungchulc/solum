import type { Language } from "../languages.js";
import type { SpokenDay } from "./spokenDay.js";
import { clockOf, summaryIn, summaryOf, transcriptOf, type SpokenLine } from "./transcript.js";

/**
 * How the summary of a meeting is written, and read back. Everything is in the text of the record, also where an item was said and
 * who is to do it: so the user can change it like any other text, and the search, the history, the export, the other computers and
 * whoever reads it without Solum have it too. The app imports this file, so nothing here may need Node.
 */

/** A line of the transcript that an item rests on: its time in the recording, or its number when the transcript has no times. */
export interface NotePlace { ms?: number; /** Counted from 1. */ line?: number }
export interface MeetingItem {
  text: string;
  places: NotePlace[];
  /** Nobody said it in so many words. */
  inferred?: true;
  who?: { name: string; inferred?: true };
  due?: SpokenDay;
  /** No line of the transcript was named that it could rest on. */
  unfound?: true;
}
export const NOTE_PARTS = ["decisions", "todos", "questions", "points"] as const;
export type NotePart = typeof NOTE_PARTS[number];
/** A bare text is of a model that did not say where it has it from. */
export type MeetingNotes = Record<NotePart, (MeetingItem | string)[]>;

/** The headings, and what stands behind an item, in each language of the app. */
export const NOTE_WORDS = {
  en: { decisions: "Decisions", todos: "To do", questions: "Open questions", points: "Main points", who: "Who", due: "Due", inferred: "inferred", unfound: "not found in the recording" },
  ko: { decisions: "결정한 것", todos: "할 일", questions: "아직 정해지지 않은 것", points: "주요 내용", who: "담당", due: "기한", inferred: "추정", unfound: "녹음에서 찾지 못함" },
  ja: { decisions: "決定事項", todos: "やること", questions: "まだ決まっていないこと", points: "要点", who: "担当", due: "期限", inferred: "推定", unfound: "録音の中に見つかりません" },
  "zh-Hans": { decisions: "决定", todos: "待办", questions: "未决问题", points: "要点", who: "负责人", due: "截止日期", inferred: "推断", unfound: "录音中未找到" },
  "zh-Hant": { decisions: "決定", todos: "待辦事項", questions: "未決問題", points: "重點", who: "負責人", due: "截止日期", inferred: "推測", unfound: "錄音中找不到" },
  es: { decisions: "Decisiones", todos: "Pendientes", questions: "Preguntas abiertas", points: "Puntos principales", who: "Quién", due: "Fecha límite", inferred: "deducido", unfound: "no se encontró en la grabación" },
  "pt-BR": { decisions: "Decisões", todos: "A fazer", questions: "Perguntas em aberto", points: "Pontos principais", who: "Quem", due: "Prazo", inferred: "deduzido", unfound: "não encontrado na gravação" },
  fr: { decisions: "Décisions", todos: "À faire", questions: "Questions ouvertes", points: "Points principaux", who: "Qui", due: "Échéance", inferred: "déduit", unfound: "introuvable dans l’enregistrement" },
  de: { decisions: "Entscheidungen", todos: "Zu erledigen", questions: "Offene Fragen", points: "Wichtigste Punkte", who: "Wer", due: "Frist", inferred: "abgeleitet", unfound: "nicht in der Aufnahme gefunden" },
  sv: { decisions: "Beslut", todos: "Att göra", questions: "Öppna frågor", points: "Huvudpunkter", who: "Vem", due: "Slutdatum", inferred: "antaget", unfound: "hittades inte i inspelningen" },
} as const satisfies Record<Language, Record<NotePart | "who" | "due" | "inferred" | "unfound", string>>;
type Words = Record<keyof typeof NOTE_WORDS.en, string>;

/** Between an item and what is known of it. */
const BESIDE = " · ";
export const placeText = ({ ms, line }: NotePlace) => (ms !== undefined ? `[${clockOf(ms)}]` : `[#${line}]`);

function written(item: MeetingItem | string, part: NotePart, words: Words): string {
  // Only what is known to rest on the recording gets a box: a text of the older kind stays the plain line that it was.
  if (typeof item === "string") return `- ${item}`;
  const guess = (inferred?: true) => (inferred ? ` (${words.inferred})` : "");
  return (part === "todos" || part === "questions" ? "- [ ] " : "- ") + [
    item.text + guess(item.inferred),
    ...(item.who ? [`${words.who}: ${item.who.name}${guess(item.who.inferred)}`] : []),
    ...(item.due ? [`${words.due}: ${item.due.day}${guess(item.due.inferred)}`] : []),
    ...(item.places.length ? [item.places.map(placeText).join(" ")] : item.unfound ? [words.unfound] : []),
  ].join(BESIDE);
}

/** The text of a summary, each part that has something under its heading. */
export const writtenNotes = (notes: Partial<MeetingNotes>, language: Language): string => NOTE_PARTS.flatMap((part) => (notes[part]?.length
  ? [`**${NOTE_WORDS[language][part]}**\n\n${notes[part].map((item) => written(item, part, NOTE_WORDS[language])).join("\n")}`] : [])).join("\n\n");

const LANGUAGES_OF = Object.entries(NOTE_WORDS) as [Language, Words][];
const HEADINGS = new Map<string, { part: NotePart; language: Language }>(LANGUAGES_OF.flatMap(([language, words]) => NOTE_PARTS.map((part) => [words[part].toLowerCase(), { part, language }] as const)));
// What the app wrote above them in these two languages before.
for (const [words, language] of [["por hacer", "es"], ["待辦", "zh-Hant"]] as const) HEADINGS.set(words, { part: "todos", language });
const any = (name: "who" | "due" | "inferred" | "unfound") => [...new Set(LANGUAGES_OF.map(([, words]) => words[name]))].join("|");
const GUESS = String.raw`(?:\s*[(（](${any("inferred")})[)）])?`;
const WHO = new RegExp(`^(?:${any("who")})\\s*[:：]\\s*(\\S.{0,79}?)${GUESS}$`, "iu"), DUE = new RegExp(`^(?:${any("due")})\\s*[:：]\\s*(\\d{4}-\\d\\d-\\d\\d)${GUESS}$`, "iu");
const UNFOUND = new RegExp(`^(?:${any("unfound")})$`, "iu"), INFERRED = new RegExp(`^(.+?)\\s*[(（](?:${any("inferred")})[)）]$`, "isu");
const PLACE = /\[(?:(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d)|#([1-9]\d{0,5}))\]/g, PLACES = new RegExp(`^(?:${PLACE.source}\\s*)+$`);
/** A day that there is, as YYYY-MM-DD. */
export const isWholeDay = (day: string) => /^\d{4}-\d\d-\d\d$/.test(day) && !Number.isNaN(Date.parse(day)) && new Date(Date.parse(day)).toISOString().startsWith(day);

/** An item without what stands behind it, and that apart. */
export function readItem(line: string): MeetingItem {
  const item: MeetingItem = { text: line.normalize("NFC").replace(/\s+/g, " ").trim(), places: [] };
  for (let cut; (cut = item.text.lastIndexOf(BESIDE)) > 0; item.text = item.text.slice(0, cut).trimEnd()) {
    const beside = item.text.slice(cut + BESIDE.length).trim(), who = WHO.exec(beside), due = DUE.exec(beside);
    if (PLACES.test(beside)) item.places = [...beside.matchAll(PLACE)].map(([, hours, minutes, seconds, number]) => (number ? { line: Number(number) }
      : { ms: ((Number(hours ?? 0) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000 }));
    else if (who) item.who = { name: who[1]!, ...(who[2] && { inferred: true }) };
    else if (due && isWholeDay(due[1]!)) item.due = { day: due[1]!, ...(due[2] && { inferred: true }) };
    else if (UNFOUND.test(beside)) item.unfound = true;
    else break;
  }
  const guessed = INFERRED.exec(item.text);
  return guessed ? { ...item, text: guessed[1]!, inferred: true } : item;
}

/** The words of a line that is a heading of its own: "### To do", "**To do**" or "To do:". Undefined for any other line. */
const heading = (line: string) => /^(?:#{1,6}\s+(.+)|\*\*([^*]+)\*\*\s*[:：]?|([^-*+\d\s][^:：]{0,40})[:：])$/.exec(line.normalize("NFC"))?.slice(1).find((part) => part !== undefined)?.replace(/[*:：]/g, "").trim().toLowerCase();

export interface SummaryItem extends MeetingItem {
  /** Undefined under a heading that Solum does not write. */
  part?: NotePart;
  language: Language;
  /** In the text of the summary, counted from 0. */
  line: number;
  /** Whether the box is ticked. Undefined without one. */
  done?: boolean;
}

/** Everything that stands in the summary of a meeting as an item, in its order, also what the user has written there. */
export function summaryItems(body: string): SummaryItem[] {
  let under: { part?: NotePart; language: Language } = { language: "en" };
  return summaryOf(body).split("\n").flatMap((row, line) => {
    const text = row.trim(), name = heading(text), item = /^(?:[-*+]|\d{1,3}[.)])\s+(?:\[([ xX])\]\s+)?(.+)$/.exec(text);
    if (name !== undefined) under = HEADINGS.get(name) ?? { language: under.language };
    else if (item) return [{ ...readItem(item[2]!.replace(/\*\*|__|`/g, "")), ...under, line, ...(item[1] !== undefined && { done: item[1] !== " " }) }];
    return [];
  });
}

/** The line of the transcript that a place means, counted from 0. Undefined for one that is not there, such as after another transcript came. */
export function lineAt(lines: readonly SpokenLine[], { ms, line }: NotePlace): number | undefined {
  if (ms === undefined) return line !== undefined && line <= lines.length ? line - 1 : undefined;
  // The text has whole seconds.
  const index = lines.findIndex((spoken) => spoken.ms !== undefined && Math.floor(spoken.ms / 1000) === Math.floor(ms / 1000));
  return index < 0 ? undefined : index;
}

/** Where the lines of a record's text with an item point to in its recording, by their number, counted from 1. */
export function summaryPlaces(body: string): Map<number, number> {
  const summary = summaryIn(body), places = new Map<number, number>();
  if (!summary) return places;
  const before = body.slice(0, summary.from).split("\n").length, lines = transcriptOf(body);
  for (const { line, places: [first] } of summaryItems(body)) {
    const at = first?.ms !== undefined ? lineAt(lines, first) : undefined;
    if (at !== undefined) places.set(before + line, lines[at]!.ms!);
  }
  return places;
}
