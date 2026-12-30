import { posix } from "node:path";
import type { MemorySearchHit } from "../types.js";

const MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec";
const EN_MONTH = `(${MONTHS})[a-z]*\\.?`;
/** Years of this and the last century only, so that a price or a version is no date. */
const DATE = new RegExp([
  String.raw`(?<![\d.])(?<y1>(?:19|20)\d\d)[-./](?<m1>\d{1,2})(?:[-./](?<d1>\d{1,2}))?(?!\d)`,
  String.raw`(?<!\d)(?<y2>(?:19|20)\d\d)\s*[년年]\s*(?<m2>\d{1,2})\s*[월月](?:\s*(?<d2>\d{1,2})\s*[일日])?`,
  String.raw`\b(?:(?<d3>\d{1,2})(?:st|nd|rd|th)?\s+)?(?<m3>${EN_MONTH})(?:\s+(?<e3>\d{1,2})(?:st|nd|rd|th)?)?,?\s+(?<y3>(?:19|20)\d\d)\b`,
].join("|"), "giu");

/** The first day or month that a text names, as `YYYY-MM-DD` or `YYYY-MM`, and where. Both compare as text. */
function found(text: string): { date: string; said: string } | undefined {
  for (const match of text.normalize("NFKC").matchAll(DATE)) {
    const { y1, m1, d1, y2, m2, d2, y3, m3, d3, e3 } = match.groups!;
    const month = m3 ? MONTHS.split("|").indexOf(m3.slice(0, 3).toLowerCase()) + 1 : Number(m1 ?? m2), day = Number(d1 ?? d2 ?? d3 ?? e3 ?? 1);
    if (month < 1 || month > 12 || day < 1 || day > 31) continue;
    const two = (value: number) => String(value).padStart(2, "0");
    return { date: [y1 ?? y2 ?? y3, two(month), ...(d1 ?? d2 ?? d3 ?? e3 ? [two(day)] : [])].join("-"), said: match[0] };
  }
  return undefined;
}

/** A line that is a date and at most a weekday, so that it stands for what follows. */
const onlyDate = (line: string, said: string) =>
  /^(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*|[월화수목금토일](?:요일)?|[月火水木金土日](?:曜日?)?)?$/i.test(line.normalize("NFKC").replace(said, "").replace(/[^\p{L}]/gu, ""));

/**
 * From when each line of a page is: the date in it, or in a heading above that it still belongs to, or in the name of the page. What
 * has none of them is undefined.
 */
export function datesOf(lines: readonly string[], path = ""): (string | undefined)[] {
  const page = found(posix.basename(path))?.date, above: { level: number; date: string }[] = [];
  return lines.map((line) => {
    const own = found(line), heading = /^\s*(#{1,6})\s/.exec(line)?.[1]!.length, level = heading ?? (own && onlyDate(line, own.said) ? 7 : undefined);
    if (level) {
      while (above.length && above.at(-1)!.level >= level) above.pop();
      if (own) above.push({ level, date: own.date });
    }
    return own?.date ?? above.at(-1)?.date ?? page;
  });
}

/** Whether the later one of two lines is the newer one. Without both dates, new text stands below. */
export const isNewer = (later: string | undefined, earlier: string | undefined) => !later || !earlier || later >= earlier;

/** What a model gets of a hit: its excerpt, or with the other lines that match as well, in the order of time. */
export function excerptOf({ line, date, dateOf, excerpt, also }: MemorySearchHit): string {
  if (!also?.length) return excerpt;
  const all = [{ line, excerpt, ...(date && dateOf === "line" && { date }) }, ...also], dated = all.every((each) => each.date);
  return all.sort((a, b) => (dated && a.date !== b.date ? (a.date! < b.date! ? -1 : 1) : a.line - b.line))
    .map((each) => `line ${each.line}${each.date ? `, ${each.date}` : ""}: ${each.excerpt}`).join("\n");
}
