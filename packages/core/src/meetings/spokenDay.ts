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
const LATER_MONTH = /다다음\s*달|다음\s*다음\s*달|再来月|再來月|下下个?月|下下個月|month after next/u;
const THIS_MONTH = /(?:이번|요번)\s*달|이달|当月|今月|这个?月|這個?月|本月|(?<!\p{L})this month(?!\p{L})/u;
const MONTH_END = /월말|(?:이번|이|다음)?\s*달\s*말|月末|月底|end of (?:the |this |next )?month|fin(?:al)? de(?:l)? (?:este |mes)|fim do mês|fin du mois|ende des monats|monatsende/u;
const OF_MONTH = /(?<![\p{L}\d])the (\d{1,2})(?:st|nd|rd|th)(?![\p{L}\d])|(?<!(?:\d|박|泊|월|년|年|(?<![来來今当個个本这這])月)\s*)(?<!\d)(\d{1,2})\s*(?:일(?!\s*(?:간|안|이내|내|후|뒤|동안|정도|연속|치|짜리|째|씩))|日(?!\s*(?:間|以内|後|内|之内|后|連続|分|目)))/gu;
const LAST_OF = /(?<!\d)(\d{1,2})\s*[월月]\s*(?:말(?!씀|[하한했])|末)/u;

// From one to another, as "1월 5일부터 7일까지". から also means "because", and a hyphen stands in a date of its own.
const RANGE = /^(.*?)\s*(?:부터|(?<!だ|です|ます|[いうくすつぬむるん]|(?<!あし)た)から|[~〜]|(?<!\d{4}|\d{4}\s*[-–]\s*\d{1,2})[-–](?=\s*\d{1,2}\s*[일日]))\s*(.*\S)$/u;
const any = (...patterns: RegExp[]) => patterns.map(({ source }) => `(?:${source})`).join("|");
const NUMBERED = new RegExp(any(FULL, MONTH_DAY, NAMED), "u"), DATE = new RegExp(OF_MONTH.source, "u"), IN_WEEK = new RegExp(WEEKDAY.source, "u"), WEEK = new RegExp(any(NEXT_WEEK, THIS_WEEK, LATER_WEEK), "u");
const MONTH_ONLY = /(?<!\d)(\d{1,2})\s*[월月](?!\s*\d)/u;
/** Another day than this one is meant whatever the range begins with. */
const FIXED = new RegExp(any(FULL, ...NEAR.map(([pattern]) => pattern), NEXT_MONTH, LATER_MONTH, THIS_MONTH), "u");
const DAY_WORDS = new RegExp(any(FIXED, NUMBERED, LAST_OF, IN_WEEK, DATE, MONTH_END, IN_DAYS, IN_DAYS_CJK), "u");
/** A time without a day. */
const PERIOD = new RegExp(any(WEEK, NEXT_MONTH, LATER_MONTH, THIS_MONTH, MONTH_ONLY, /주말|週末|周末|연[말초]|월초|年末|月初|내년|올해|来年|今年|분기|반기|\d{4}\s*[년年]/u), "u");
/** The day that stands right before "from", with a time of it. Any other day in front of it is about something else. */
const BEGINNING = new RegExp(`(?:(?:${any(DAY_WORDS, PERIOD, PAST, /오전|오후|새벽|아침|점심|저녁|밤|정오|午前|午後|朝|昼|夕方|夜|\d{1,2}\s*[시時](?:\s*반|半|\s*\d{1,2}\s*[분分])?|\d{1,2}:\d{2}/u)})(?:[\\s의の초일日]|\\(\\p{L}\\))*)+$`, "u");
/** Of a day with its month, the month counts also when more stands between: "1월 5일 회의부터 7일까지". */
const MONTH_ONCE = new RegExp(MONTH_DAY.source, "u");
const REPEATED = /매[주달월년]|毎[週月年]|每/u;
/** Nobody plans anything in a meeting that goes on for longer. */
const LONGEST = 183;

/** May be over. */
interface Found { ms: number; inferred: boolean }
const lastOf = (year: number, month: number) => Date.UTC(year, month + 1, 0);
function dayOf(year: number, month: number, date: number): number | undefined {
  const ms = Date.UTC(year, month - 1, date), found = new Date(ms);
  return found.getUTCMonth() === month - 1 && found.getUTCDate() === date ? ms : undefined;
}
const mondayOf = (today: number) => today - (new Date(today).getUTCDay() + 6) % 7 * DAY;

/** Where a range begins. A week and a month begin with their first day here. */
function beginning(text: string, today: number): Found | undefined {
  const found = read(text, today);
  if (found || IN_WEEK.test(text)) return found;
  const from = new Date(today), year = from.getUTCFullYear(), now = from.getUTCMonth() + 1, monday = mondayOf(today);
  if (WEEK.test(text)) return { ms: monday + (LATER_WEEK.test(text) ? 14 : NEXT_WEEK.test(text) ? 7 : 0) * DAY, inferred: true };
  if (LATER_MONTH.test(text) || NEXT_MONTH.test(text)) return { ms: Date.UTC(year, now + Number(LATER_MONTH.test(text)), 1), inferred: true };
  const month = Number(MONTH_ONLY.exec(text)?.[1]), ms = month && dayOf(month < now ? year + 1 : year, month, 1);
  return ms && ms - today <= LONGEST * DAY ? { ms, inferred: true } : undefined;
}

/**
 * What goes from one day to another is due on the last one. Whatever its words leave out, they have from the beginning: the week, the month,
 * and the day itself when only a time, a count or a length follows. Null when the words are no such range.
 */
function ending(before: string, last: string, today: number): Found | undefined | null {
  // "5~7일" is the 7th, and "3~5시" five o'clock. "30~2일" goes on into the next month.
  const one = /(?<![\d:])\d{1,2}$/.exec(before)?.[0], [other, unit] = /^\d{1,2}(?![\d:]|\s*[-./월月])\s*([일日])?/u.exec(last) ?? [];
  if (one && other) {
    if (Number(one) <= parseInt(other)) return read(before.slice(0, -one.length) + last, today);
    if (unit && DATE.test(last)) before += unit;
  }
  const lead = BEGINNING.exec(before)?.[0] ?? (MONTH_ONCE.test(before) ? before : "");
  if (!DAY_WORDS.test(last)) return PERIOD.test(last) ? undefined : (lead && read(lead, today)) || null;
  const from = lead ? beginning(lead, today) : undefined, weekday = IN_WEEK.test(last);
  if (FIXED.test(last) || NUMBERED.test(last) || LAST_OF.test(last) || weekday && WEEK.test(last)) {
    const end = read(last, today);
    if (!end || !from || end.ms >= from.ms) return end;
    // It has begun already, such as in November when the meeting is in December, or its end is before its beginning.
    const round = FIXED.test(lead) || WEEK.test(lead) ? 0 : NUMBERED.test(lead) ? 365 : 31;
    return round && end.ms - from.ms + round * DAY <= LONGEST * DAY ? end : undefined;
  }
  if (PAST.test(lead) || REPEATED.test(before) || !from && DAY_WORDS.test(lead)) return undefined;
  if (!from) return read(last, today);
  // From tomorrow to Friday can be one day. From Friday to Friday is a week.
  const end = read(last, weekday && !IN_WEEK.test(lead) ? from.ms - DAY : from.ms), dated = NUMBERED.test(lead);
  // On the 31st, "from the 30th" was yesterday or is in a month.
  if (DATE.test(lead) && !dated && !NEXT_MONTH.test(lead) && !LATER_MONTH.test(lead) && new Date(from.ms).getUTCMonth() !== new Date(today).getUTCMonth() && read(last, today)?.ms !== end?.ms) return undefined;
  return end && { ms: end.ms, inferred: end.inferred && !(dated && DATE.test(last) && !weekday) };
}

function read(text: string, today: number): Found | undefined {
  const from = new Date(today), year = from.getUTCFullYear();
  const only = (days: (number | undefined)[], inferred: boolean): Found | undefined => {
    const [ms, ...others] = new Set(days);
    return ms === undefined || others.length ? undefined : { ms, inferred };
  };
  const [, before = "", last] = RANGE.exec(text) ?? [], end = last ? ending(before, last, today) : null;
  if (end !== null) return end;
  const full = [...text.matchAll(FULL)];
  if (full.length) return only(full.map(([, y, m, d]) => dayOf(Number(y), Number(m), Number(d))), false);
  // Without a year, it is the next time that this day comes. One that is nearly a year away was a short while ago.
  const coming = (find: (year: number) => number | undefined) => {
    const now = find(year), next = now !== undefined && now >= today ? now : find(year + 1);
    return next !== undefined && next - today > 330 * DAY ? now === next ? find(year - 1) : now : next;
  };
  const named = (month: number, date: number, own?: string) => {
    const day = own ? dayOf(Number(own), month, date) : coming((year) => dayOf(year, month, date));
    return day !== undefined && day - today > 330 * DAY ? undefined : day;
  };
  const numbered = [...text.matchAll(MONTH_DAY)], names = [...text.matchAll(NAMED)];
  if (numbered.length || names.length) return only([
    ...numbered.map(([, m, d]) => named(Number(m), Number(d))),
    ...names.map((found) => named(MONTHS.get((found[1] ?? found[5])!)! + 1, Number(found[2] ?? found[4]), found[3] ?? found[6])),
  ], false);
  const weekdays = [...new Set([...text.matchAll(WEEKDAY)].map(([name]) => WEEKDAYS.get(name)!))], own = (from.getUTCDay() + 6) % 7;
  if (weekdays.length > 1 || weekdays.length && PAST.test(text)) return undefined;
  if (weekdays.length) {
    const [weekday] = weekdays as [number], monday = mondayOf(today);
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
  const lastMonth = Number(LAST_OF.exec(text)?.[1]);
  if (lastMonth) return only([lastMonth > 12 ? undefined : coming((year) => lastOf(year, lastMonth - 1))], true);
  // "Next month" is in the words for the one after it too.
  const later = LATER_MONTH.test(text) ? 2 : NEXT_MONTH.test(text) ? 1 : 0;
  if (MONTH_END.test(text)) return only([lastOf(year, from.getUTCMonth() + later)], true);
  const dates = [...text.matchAll(OF_MONTH)].map((found) => Number(found[1] ?? found[2]));
  if (!dates.length) return undefined;
  const month = from.getUTCMonth() + 1, on = (away: number, date: number) => dayOf(year + Math.floor((month - 1 + away) / 12), (month - 1 + away) % 12 + 1, date);
  return only(dates.map((date) => {
    if (later) return on(later, date);
    const now = on(0, date);
    if (now !== undefined && now >= today) return now;
    return THIS_MONTH.test(text) ? undefined : on(1, date);
  }), true);
}

/**
 * The day that somebody meant with words such as "by Friday", counted from the day of the meeting, as YYYY-MM-DD. Nothing when the
 * words name no day ("next week", "soon"), name more than one, or name one that was over. No model works this out, so none gets the day.
 */
export function daySaid(words: string, meeting: string): SpokenDay | undefined {
  const text = plain(words), today = at(meeting), found = text && !Number.isNaN(today) ? read(text, today) : undefined;
  return found && found.ms >= today && found.ms <= today + FARTHEST * DAY ? { day: textOf(found.ms), ...(found.inferred && { inferred: true }) } : undefined;
}

const DEADLINE = /(?<!\p{L})(?:by|until|till|no later than|due(?: on| by)?|bis|até|antes d[eo]l?|d'ici|avant)(?!\p{L})\s*([^,.;!?]{1,40})|((?:[^,.;!?。、]{1,24}?(?:부터|から|[~〜]))?[^,.;!?。、]{1,20}?)\s*(?:까지|まで)/giu;

/** The day by which something is to be done, in a sentence that says so. A day alone is no deadline: "what we discussed on Friday". */
export function deadlineIn(sentence: string, meeting: string): SpokenDay | undefined {
  const found = [...plain(sentence).matchAll(DEADLINE)].flatMap((match) => daySaid((match[1] ?? match[2])!, meeting) ?? []);
  return new Set(found.map(({ day }) => day)).size === 1 ? found[0] : undefined;
}
