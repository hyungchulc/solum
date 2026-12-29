import type { Language } from "../languages.js";
import { readTranscript, SUMMARY_HEADINGS, TRANSCRIPT_HEADINGS, TRANSCRIPT_LIMITS, withSummary, withTranscript, type SpokenLine } from "../meetings/transcript.js";

const PARTS = {
  en: { decisions: "Decisions", actionItems: "To do", keyPoints: "Main points" },
  ko: { decisions: "결정한 것", actionItems: "할 일", keyPoints: "주요 내용" },
  ja: { decisions: "決定事項", actionItems: "やること", keyPoints: "要点" },
} as const;

function parsed(json: string | undefined): unknown {
  try {
    return json && JSON.parse(json);
  } catch {
    return undefined;
  }
}

/** Without what would end a name in the text of a transcript. */
const nameOf = (speaker: unknown) => (typeof speaker === "string" ? speaker.replace(/[^\p{L}\p{N} ._'’()-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 40).trim() : "");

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
