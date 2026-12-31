import type { Language } from "../languages.js";
import { readTranscript, speakerName, SUMMARY_HEADINGS, TRANSCRIPT_HEADINGS, TRANSCRIPT_LIMITS, withSummary, withTranscript, type SpokenLine } from "../meetings/transcript.js";

const PARTS = {
  en: { decisions: "Decisions", actionItems: "To do", keyPoints: "Main points" },
  ko: { decisions: "결정한 것", actionItems: "할 일", keyPoints: "주요 내용" },
  ja: { decisions: "決定事項", actionItems: "やること", keyPoints: "要点" },
  "zh-Hans": { decisions: "决定", actionItems: "待办", keyPoints: "要点" },
  "zh-Hant": { decisions: "決定", actionItems: "待辦事項", keyPoints: "重點" },
  es: { decisions: "Decisiones", actionItems: "Pendientes", keyPoints: "Puntos principales" },
  "pt-BR": { decisions: "Decisões", actionItems: "A fazer", keyPoints: "Pontos principais" },
  fr: { decisions: "Décisions", actionItems: "À faire", keyPoints: "Points principaux" },
  de: { decisions: "Entscheidungen", actionItems: "Zu erledigen", keyPoints: "Wichtigste Punkte" },
  sv: { decisions: "Beslut", actionItems: "Att göra", keyPoints: "Huvudpunkter" },
} as const satisfies Record<Language, object>;

function parsed(json: string | undefined): unknown {
  try {
    return json && JSON.parse(json);
  } catch {
    return undefined;
  }
}

const nameOf = (speaker: unknown) => (typeof speaker === "string" ? speakerName(speaker) : "");

/** What was said, with the times and speakers where Reprise has them. */
function linesOf(text: string, segments: string | undefined): SpokenLine[] {
  const timed = parsed(segments);
  const lines = !Array.isArray(timed) ? [] : timed.flatMap((segment: Record<string, unknown> | null) => {
    const said = typeof segment?.text === "string" ? segment.text.trim() : "", start = segment?.start;
    return said && typeof start === "number" && start >= 0 ? [{ ms: Math.round(start * 1000), speaker: nameOf(segment!.speaker), text: said }] : [];
  });
  return (lines.length ? lines.sort((a, b) => a.ms - b.ms) : readTranscript(text)).slice(0, TRANSCRIPT_LIMITS.lines);
}

function summaryText(json: string | undefined, language: Language): string {
  const summary = parsed(json) as Record<string, unknown> | undefined;
  if (typeof summary !== "object" || summary === null) return "";
  const lists = (["decisions", "actionItems", "keyPoints"] as const).flatMap((part) => {
    const items = Array.isArray(summary[part]) ? (summary[part] as unknown[]).filter((item): item is string => typeof item === "string" && !!item.trim()) : [];
    return items.length ? [`**${PARTS[language][part]}**\n\n${items.map((item) => `- ${item.replace(/\s+/g, " ").trim()}`).join("\n")}`] : [];
  });
  return [typeof summary.overview === "string" ? summary.overview.trim() : "", ...lists].filter(Boolean).join("\n\n");
}

/** The text of a meeting of Solum: the summary above what was said, each under its heading. */
export function meetingText({ text, segments, summary }: { text: string; segments?: string; summary?: string }, language: Language): string {
  const lines = linesOf(text, segments), short = summaryText(summary, language);
  const said = lines.length ? withTranscript("", lines, TRANSCRIPT_HEADINGS[language]) : "";
  return (short ? withSummary(said, short, SUMMARY_HEADINGS[language]) : said).trim();
}
