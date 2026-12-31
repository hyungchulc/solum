import { LANGUAGES } from "../languages.js";

// The app imports this file, so nothing here may need Node.

/** `inferred`: worked out from words such as "by Friday", which can mean another day than this one. */
export interface SpokenDay { day: string; inferred?: true }

const DAY = 86_400_000;
/** A deadline further away than this was misheard, or is about something else. */
const FARTHEST = 400;
const at = (day: string) => Date.parse(`${day}T00:00:00Z`), textOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const plain = (words: string) => words.normalize("NFKC").toLowerCase().replace(/[’`]/g, "'").replace(/\s+/g, " ").trim();
const escaped = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Between spaces in languages that have them. The others write their words without. */
const word = (names: Iterable<string>) => `(?<![\\p{L}\\p{N}])(?:${[...names].sort((a, b) => b.length - a.length).map(escaped).join("|")})(?![\\p{L}\\p{N}])`;
const spaced = (name: string) => /^[\p{Script=Latin}' .-]+$/u.test(name);

/** The names of weekdays and months in every language of the app, as Intl knows them, each with its number. */
function names(part: "weekday" | "month", count: number, date: (index: number) => number): Map<string, number> {
  const found = new Map<string, number>();
  for (const language of LANGUAGES) for (const length of language === "en" ? ["long", "short"] as const : ["long"] as const) {
    const format = new Intl.DateTimeFormat(language, { [part]: length, timeZone: "UTC" });
    for (let index = 0; index < count; index++) {
      const name = plain(format.format(date(index)));
      // "7月" is read with its day as numbers.
      if (!/\d/.test(name)) found.set(name, index);
    }
  }
  return found;
}
// 2024-01-01 was a Monday.
const WEEKDAYS = names("weekday", 7, (index) => Date.UTC(2024, 0, 1 + index)), MONTHS = names("month", 12, (index) => Date.UTC(2024, index, 15));
// These are other words too: "mon retour", "the sun", "he sat".
for (const other of ["mon", "sat", "sun", "wed"]) WEEKDAYS.delete(other);
for (const [index, name] of [..."월화수목금토일"].entries()) { WEEKDAYS.set(`${name}요일`, index); WEEKDAYS.set(`${name}욜`, index); }
for (const [index, day] of [..."一二三四五六日"].entries()) for (const before of ["星期", "周", "週", "礼拜", "禮拜"]) WEEKDAYS.set(before + day, index);
for (const [index, day] of [..."月火水木金土日"].entries()) WEEKDAYS.set(`${day}曜`, index);
for (const [short, index] of [["tues", 1], ["weds", 2], ["thur", 3], ["thurs", 3], ["terça", 1], ["quarta", 2], ["sexta", 4]] as const) WEEKDAYS.set(short, index);
MONTHS.set("sept", 8);

const of = (map: Map<string, number>) => {
  const all = [...map.keys()], latin = all.filter(spaced), other = all.filter((name) => !spaced(name));
  return { latin: word(latin), all: `(?:${word(latin)}|${other.sort((a, b) => b.length - a.length).map(escaped).join("|") || "(?!)"})` };
};
const WEEKDAY = new RegExp(of(WEEKDAYS).all, "gu"), MONTH = of(MONTHS).latin;
const FULL = /(?<!\d)(\d{4})(?:\s*[-./]\s*|\s*[년年]\s*)(\d{1,2})(?:\s*[-./]\s*|\s*[월月]\s*)(\d{1,2})(?!\d)/gu;
const MONTH_DAY = /(?<!\d)(\d{1,2})\s*[월月]\s*(\d{1,2})\s*[일日号號]/gu;
const NAMED = new RegExp(`(${MONTH})\\.?,? (?:the )?(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)(?:,? (\\d{4}))?|(?<!\\d)(\\d{1,2})(?:st|nd|rd|th|er|\\.|º)? (?:of |de |d')?(${MONTH})(?:,? (?:de )?(\\d{4}))?`, "gu");
const NEAR: [RegExp, number][] = [
  [new RegExp(`${word(["the day after tomorrow", "day after tomorrow", "pasado mañana", "depois de amanhã", "après-demain", "übermorgen"])}|모레|明後日|あさって|后天|後天`, "u"), 2],
  [new RegExp(`${word(["today", "tonight", "end of day", "eod", "hoy", "hoje", "aujourd'hui", "heute"])}|오늘|今日|本日|今天`, "u"), 0],
  [new RegExp(`${word(["tomorrow", "amanhã", "demain", "morgen"])}|(?<!la )${word(["mañana"])}|내일|明日|あした|明天`, "u"), 1],
];
const NUMBERS: Record<string, number> = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10 };
const IN_DAYS = /(?<![\p{L}])(?:in|within) (\d{1,3}|a|one|two|three|four|five|six|seven|ten) (day|week)s?(?!\p{L})/u, IN_DAYS_CJK = /(?<!\d)(\d{1,3})\s*(일|日|天|주|週間|週|周)\s*(?:안|이내|내|후|뒤|以内|後|内|之内|后)/u;
const NEXT_WEEK = /다음\s*주|담주|来週|來週|下周|下週|下星期|下个?星期|下禮拜|(?<!\p{L})(?:next|nächst\p{L}*|kommend\p{L}*)(?!\p{L})|(?<!\p{L})(?:que viene|que vem|prochaine?|próxim[ao])(?!\p{L})/u;
const THIS_WEEK = /이번\s*주|今週|这周|這週|本周|本週|(?<!\p{L})this(?!\p{L})/u, LATER_WEEK = /다다음\s*주|再来週|下下|(?<!\p{L})after next(?!\p{L})/u;
const PAST = /지난|저번|先週|前の|上周|上週|上个|上個|(?<!\p{L})(?:last|letzte\p{L}*|vorige\p{L}*|pasad[ao]|passad[ao]|derni(?:er|ère))(?!\p{L})/u;
const NEXT_MONTH = /다음\s*달|来月|來月|下个?月|下個月|next month|kommenden? monat|nächsten? monat|mes que viene|próximo mês|mois prochain/u;
const MONTH_END = /월말|(?:이번|이|다음)?\s*달\s*말|月末|月底|end of (?:the |this |next )?month|fin(?:al)? de(?:l)? (?:este |mes)|fim do mês|fin du mois|ende des monats|monatsende/u;
const OF_MONTH = /(?<![\p{L}\d])the (\d{1,2})(?:st|nd|rd|th)(?![\p{L}\d])|(?<![\d월月년年]\s*)(?<!\d)(\d{1,2})\s*(?:일(?!\s*(?:간|안|이내|내|후|뒤|동안|정도))|日(?!\s*(?:間|以内|後|内|之内|后)))/gu;

/** "From the 5th to the 7th" in Korean and Japanese. The month is only said once. */
const RANGE = /^(.*?)\s*(?:부터|から|[~〜]|[-–](?=\s*\d{1,2}\s*[일日]))\s*(.*\S)$/u, IN_MONTH = /(?<!\d)(\d{1,2})\s*[월月](?!.*[월月])/u;

const lastOf = (year: number, month: number) => Date.UTC(year, month + 1, 0);
function dayOf(year: number, month: number, date: number): number | undefined {
  const ms = Date.UTC(year, month - 1, date), found = new Date(ms);
  return found.getUTCMonth() === month - 1 && found.getUTCDate() === date ? ms : undefined;
}

/**
 * The day that somebody meant with words such as "by Friday", counted from the day of the meeting, as YYYY-MM-DD. Nothing when the
 * words name no day ("next week", "soon"), name more than one, or name one that was over. No model works this out, so none gets the day.
 */
export function daySaid(words: string, meeting: string): SpokenDay | undefined {
  const text = plain(words), today = at(meeting);
  if (!text || Number.isNaN(today)) return undefined;
  const from = new Date(today), year = from.getUTCFullYear();
  const only = (days: (number | undefined)[], inferred: boolean): SpokenDay | undefined => {
    const [day, ...others] = new Set(days);
    return day === undefined || others.length || day < today || day > today + FARTHEST * DAY ? undefined : { day: textOf(day), ...(inferred && { inferred: true }) };
  };
  const full = [...text.matchAll(FULL)];
  if (full.length) return only(full.map(([, y, m, d]) => dayOf(Number(y), Number(m), Number(d))), false);
  const [, before = "", last = ""] = RANGE.exec(text) ?? [];
  if (last) {
    // What is to be done from one day to another is due on the last one.
    const month = IN_MONTH.exec(before)?.[1], own = last.replace(/(?<!\d|[월月]\s*)(\d{1,2})(?=\s*[일日])/u, (date) => (month && !/[월月주週年년]/u.test(last) ? `${month}월 ${date}` : date));
    const said = daySaid(own, meeting);
    if (said || /\d/.test(last)) return said;
  }
  // Without a year, it is the next time that this day comes.
  const coming = (month: number, date: number, own?: string) => {
    if (own) return dayOf(Number(own), month, date);
    const now = dayOf(year, month, date);
    return now !== undefined && now >= today ? now : dayOf(year + 1, month, date);
  };
  const numbered = [...text.matchAll(MONTH_DAY)], named = [...text.matchAll(NAMED)];
  if (numbered.length || named.length) return only([
    ...numbered.map(([, m, d]) => coming(Number(m), Number(d))),
    ...named.map((found) => coming(MONTHS.get((found[1] ?? found[5])!)! + 1, Number(found[2] ?? found[4]), found[3] ?? found[6])),
  ].map((day) => (day !== undefined && day - today > 330 * DAY ? undefined : day)), false);
  const weekdays = [...new Set([...text.matchAll(WEEKDAY)].map(([name]) => WEEKDAYS.get(name)!))], own = (from.getUTCDay() + 6) % 7;
  if (weekdays.length > 1 || weekdays.length && PAST.test(text)) return undefined;
  if (weekdays.length) {
    const [weekday] = weekdays as [number], monday = today - own * DAY;
    if (LATER_WEEK.test(text)) return only([monday + (14 + weekday) * DAY], true);
    if (NEXT_WEEK.test(text)) return only([monday + (7 + weekday) * DAY], true);
    if (THIS_WEEK.test(text)) return only([monday + weekday * DAY], true);
    // Said on a Friday, "by Friday" is the next one.
    return only([today + ((weekday - own + 6) % 7 + 1) * DAY], true);
  }
  const near = NEAR.find(([pattern]) => pattern.test(text));
  if (near) return only([today + near[1] * DAY], false);
  const count = IN_DAYS.exec(text) ?? IN_DAYS_CJK.exec(text);
  if (count) return only([today + (NUMBERS[count[1]!] ?? Number(count[1])) * (/^(?:day|일|日|天)$/.test(count[2]!) ? 1 : 7) * DAY], true);
  if (MONTH_END.test(text)) return only([lastOf(year, from.getUTCMonth() + (NEXT_MONTH.test(text) ? 1 : 0))], true);
  const dates = [...text.matchAll(OF_MONTH)].map((found) => Number(found[1] ?? found[2]));
  if (!dates.length) return undefined;
  const month = from.getUTCMonth() + 1, later = NEXT_MONTH.test(text);
  return only(dates.map((date) => {
    const now = later ? undefined : dayOf(year, month, date);
    return now !== undefined && now >= today ? now : month === 12 ? dayOf(year + 1, 1, date) : dayOf(year, month + 1, date);
  }), true);
}

const DEADLINE = /(?<!\p{L})(?:by|until|till|no later than|due(?: on| by)?|bis|até|antes d[eo]l?|d'ici|avant)(?!\p{L})\s*([^,.;!?]{1,40})|([^,.;!?。、]{1,20}?)\s*까지|([^,.;!?。、]{1,20}?)\s*まで/giu;

/** The day by which something is to be done, in a sentence that says so. A day alone is no deadline: "what we discussed on Friday". */
export function deadlineIn(sentence: string, meeting: string): SpokenDay | undefined {
  const found = [...plain(sentence).matchAll(DEADLINE)].flatMap((match) => daySaid((match[1] ?? match[2] ?? match[3])!, meeting) ?? []);
  return new Set(found.map(({ day }) => day)).size === 1 ? found[0] : undefined;
}
