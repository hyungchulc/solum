/** A time that a question names in words, as the days that it covers. */
export interface QuestionDate {
  /** As it stands in the question, in composed letters. */
  said: string;
  /** The first and the last day, `YYYY-MM-DD`, in the time zone of this computer. */
  since: string;
  until: string;
}

const MAX_DATES = 4, DAY = 86_400_000;
/** A day without a zone, as the UTC midnight of the same date, so that no clock change moves it. */
type Day = number;
const dayOf = (year: number, month: number, day: number): Day => Date.UTC(year, month - 1, day);
const text = (day: Day) => new Date(day).toISOString().slice(0, 10);
const real = (year: number, month: number, day: number) => {
  const at = dayOf(year, month, day), date = new Date(at);
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? at : undefined;
};

const EN_MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const EN_DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
/** Counted from Monday, with which a week begins here in all three languages. */
const weekday = (word: string) => {
  const cjk = "월화수목금토일".indexOf(word[0]!), ja = "月火水木金土日".indexOf(word[0]!);
  return cjk >= 0 ? cjk : ja >= 0 ? ja : EN_DAYS.indexOf(word.toLowerCase());
};
const enMonth = (word: string) => EN_MONTHS.findIndex((name) => name.startsWith(word.toLowerCase().slice(0, 3))) + 1;

/** How many weeks, months or years away, by the word in front. */
const AWAY: Record<string, number> = {
  지지난: -2, 저저번: -2, 재작: -2, 지난: -1, 저번: -1, 작: -1, 이번: 0, 올: 0, 다음: 1, 내: 1, 다다음: 2, 내후: 2,
  先々: -2, 先: -1, 今: 0, 来: 1, 再来: 2, さ来: 2, 一昨: -2, 昨: -1, 去: -1,
  last: -1, previous: -1, this: 0, next: 1,
};
const away = (word: string) => AWAY[word.toLowerCase()]!;

const EN_WEEKDAY = `(${EN_DAYS.join("|")})`, EN_MONTH = `(${EN_MONTHS.map((name) => name.slice(0, 3) + (name.length > 3 ? `(?:${name.slice(3)}|\\.)?` : "")).join("|")})`;
// The week after some other one, "그다음 주", is not counted from today.
const KO_WHEN = "(?<!그\\s?)(지지난|저저번|지난|저번|이번|다다음|다음)", JA_WHEN = "(先々|先|今|再来|さ来|来)", EN_WHEN = "(last|previous|this|next)";

type Range = readonly [Day, Day];
/** What each way of saying a time means, the longer ones first: what one has taken, no later one reads again. */
const WAYS: readonly (readonly [RegExp, (found: RegExpExecArray, now: Now) => Range | undefined])[] = [
  [/(?<!\d)(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?!\d)/g, ([, y, m, d]) => one(real(+y!, +m!, +d!))],
  [/(?:(\d{4})\s*[년年]\s*|(작년|재작년|올해|내년|내후년|去年|昨年|一昨年|今年|来年|再来年)\s*の?\s*)?(?<!\d)(\d{1,2})\s*[월月]\s*(\d{1,2})\s*[일日]/g, ([, y, word, m, d], now) => one(dated(now, y ? +y : word ? now.year + away(word.slice(0, -1)) : undefined, +m!, +d!))],
  [new RegExp(String.raw`\b${EN_MONTH}\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b`, "gi"), ([, m, d, y], now) => one(dated(now, y ? +y : undefined, enMonth(m!), +d!))],
  [new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?${EN_MONTH}(?:,?\s+(\d{4}))?\b`, "gi"), ([, d, m, y], now) => one(dated(now, y ? +y : undefined, enMonth(m!), +d!))],
  // A day of a named week.
  [new RegExp(`${KO_WHEN}\\s*주에?\\s*([월화수목금토일])요일`, "g"), ([, when, day], now) => one(now.week(away(when!)) + weekday(day!) * DAY)],
  [new RegExp(`${JA_WHEN}週の?\\s*([月火水木金土日])曜`, "g"), ([, when, day], now) => one(now.week(away(when!)) + weekday(day!) * DAY)],
  [new RegExp(String.raw`\b${EN_WEEKDAY}\s+(?:of\s+)?${EN_WHEN}\s+week\b`, "gi"), ([, day, when], now) => one(now.week(away(when!)) + weekday(day!) * DAY)],
  [new RegExp(String.raw`\b${EN_WHEN}\s+week(?:'s)?\s+(?:on\s+)?${EN_WEEKDAY}\b`, "gi"), ([, when, day], now) => one(now.week(away(when!)) + weekday(day!) * DAY)],
  // Without a week: the nearest one before today, or after it.
  [/(지난|저번|이번|다음)\s*([월화수목금토일])요일/g, ([, when, day], now) => one(now.nearest(away(when!), weekday(day!)))],
  [/(?:この)?(前|次)の\s*([月火水木金土日])曜/g, ([, when, day], now) => one(now.nearest(when === "前" ? -1 : 1, weekday(day!)))],
  [new RegExp(String.raw`\b${EN_WHEN}\s+${EN_WEEKDAY}\b`, "gi"), ([, when, day], now) => one(now.nearest(away(when!), weekday(day!)))],
  [new RegExp(`${KO_WHEN}\\s*주말`, "g"), ([, when], now) => days(now.week(away(when!)) + 5 * DAY, 2)],
  [new RegExp(`${JA_WHEN}週末`, "g"), ([, when], now) => days(now.week(away(when!)) + 5 * DAY, 2)],
  [new RegExp(String.raw`\b${EN_WHEN}\s+weekend\b`, "gi"), ([, when], now) => days(now.week(away(when!)) + 5 * DAY, 2)],
  [new RegExp(`${KO_WHEN}\\s*주(?![\\p{Script=Hangul}])|${KO_WHEN}\\s*주(?=에|의|는|은|도|부터|까지|동안)`, "gu"), ([, a, b], now) => days(now.week(away(a ?? b!)), 7)],
  [new RegExp(`${JA_WHEN}週`, "g"), ([, when], now) => days(now.week(away(when!)), 7)],
  [new RegExp(String.raw`\b${EN_WHEN}\s+week\b`, "gi"), ([, when], now) => days(now.week(away(when!)), 7)],
  [new RegExp(`${KO_WHEN}\\s*달`, "g"), ([, when], now) => month(now.year, now.month + away(when!))],
  [new RegExp(`${JA_WHEN}月`, "g"), ([, when], now) => month(now.year, now.month + away(when!))],
  [new RegExp(String.raw`\b${EN_WHEN}\s+month\b`, "gi"), ([, when], now) => month(now.year, now.month + away(when!))],
  // A month alone, by the word before it if there is one.
  [/(?<!\d)(지난|저번|오는|다음)\s*(\d{1,2})\s*월(?!\s*\d)/g, ([, word, m], now) => named(now, undefined, +m!, /지난|저번/.test(word!) ? -1 : 1)],
  [/(?:(\d{4})\s*[년年]\s*|(작년|재작년|올해|내년|내후년|去年|昨年|一昨年|今年|来年|再来年)\s*の?\s*)?(?<!\d)(\d{1,2})\s*[월月](?!\s*\d)/g, ([, y, word, m], now) => named(now, y ? +y : word ? now.year + away(word.slice(0, -1)) : undefined, +m!)],
  [new RegExp(String.raw`\b(in|during|since|last)\s+${EN_MONTH}(?:\s+(\d{4}))?\b`, "gi"), ([, word, m, y], now) => named(now, y ? +y : undefined, enMonth(m!), /since|last/i.test(word!) ? -1 : undefined)],
  [/재작년|작년|올해|내후년|내년|一昨年|去年|昨年|今年|再来年|来年/g, ([word], now) => year(now.year + away(word.slice(0, -1)))],
  [new RegExp(String.raw`\b${EN_WHEN}\s+year\b`, "gi"), ([, when], now) => year(now.year + away(when!))],
  // So long ago.
  [/(?<!\d)(\d{1,3})\s*(?:일\s*전|日前|days?\s+ago\b)/gi, ([, n], now) => one(now.today - +n! * DAY)],
  [/(?<!\d)(\d{1,2})\s*(?:주일?\s*전|週間?前|weeks?\s+ago\b)/gi, ([, n], now) => days(now.week(-+n!), 7)],
  [/(?<!\d)(\d{1,2})\s*(?:개월\s*전|달\s*전|[かカヶケ]月前|months?\s+ago\b)/gi, ([, n], now) => month(now.year, now.month - +n!)],
  [/그끄저께/g, (_, now) => one(now.today - 3 * DAY)],
  [/그저께|그제|おととい|一昨日|\b(?:the )?day before yesterday\b/gi, (_, now) => one(now.today - 2 * DAY)],
  [/어제|어젯밤|昨日|きのう|昨夜|\byesterday\b|\blast night\b/gi, (_, now) => one(now.today - DAY)],
  [/내일\s*모레|모레|明後日|あさって|\b(?:the )?day after tomorrow\b/gi, (_, now) => one(now.today + 2 * DAY)],
  [/내일|明日|あした|\btomorrow\b/gi, (_, now) => one(now.today + DAY)],
  [/오늘|今日|きょう|\btoday\b|\btonight\b/gi, (_, now) => one(now.today)],
];

interface Now { today: Day; year: number; month: number; week(away: number): Day; nearest(away: number, weekday: number): Day }

const days = (first: Day, count: number): Range => [first, first + (count - 1) * DAY];
const one = (day: Day | undefined): Range | undefined => (day === undefined ? undefined : [day, day]);
const month = (year: number, month: number): Range => [Date.UTC(year, month - 1, 1), Date.UTC(year, month, 0)];
const year = (year: number): Range => [dayOf(year, 1, 1), dayOf(year, 12, 31)];
/** Of the years around today the one that brings it nearest, because "12월 28일" in January is last week. */
function dated({ today, year }: Now, given: number | undefined, month: number, day: number): Day | undefined {
  if (given !== undefined) return real(given, month, day);
  return [year - 1, year, year + 1].map((each) => real(each, month, day)).filter((at) => at !== undefined).sort((a, b) => Math.abs(a - today) - Math.abs(b - today))[0];
}
/**
 * Without a year mostly the last one that has begun, because questions are about what was. One that comes in the next two months can as
 * well be meant, "1월에 뭐 있어?" in December, so nothing is said of it, unless a word such as "지난" (-1) or "오는" (1) does.
 */
function named(now: Now, given: number | undefined, which: number, word?: -1 | 1): Range | undefined {
  if (which < 1 || which > 12) return undefined;
  if (given !== undefined) return month(given, which);
  const ahead = (which - now.month + 12) % 12;
  if (word === 1) return month(which > now.month ? now.year : now.year + 1, which);
  if (word === undefined && (ahead === 1 || ahead === 2)) return undefined;
  return month(which > now.month ? now.year - 1 : now.year, which);
}

/**
 * The times that a question names in Korean, Japanese or English, worked out here, so that no model has to count days. What it does
 * not know, it leaves out: the question goes to the model as it is anyway.
 */
export function questionDates(question: string, at = new Date()): QuestionDate[] {
  const today = dayOf(at.getFullYear(), at.getMonth() + 1, at.getDate()), sinceMonday = (new Date(today).getUTCDay() + 6) % 7;
  const now: Now = {
    today, year: at.getFullYear(), month: at.getMonth() + 1,
    week: (away) => today + (away * 7 - sinceMonday) * DAY,
    nearest: (away, wanted) => {
      const on = today + (wanted - sinceMonday) * DAY;
      return away < 0 ? (on < today ? on : on - 7 * DAY) : away > 0 ? (on > today ? on : on + 7 * DAY) : on;
    },
  };
  // Decomposed letters and wide digits are the same words to a person.
  let rest = question.slice(0, 4000).normalize("NFKC");
  const found: (QuestionDate & { place: number })[] = [];
  for (const [pattern, meaning] of WAYS) {
    rest = rest.replace(pattern, (...all) => {
      const place = all.findIndex((value) => typeof value === "number"), groups = all.slice(0, place) as unknown as RegExpExecArray, range = meaning(groups, now);
      if (!range) return all[0] as string;
      found.push({ said: (all[0] as string).trim(), since: text(range[0]), until: text(range[1]), place: all[place] as number });
      return "\0".repeat((all[0] as string).length);
    });
  }
  return found.sort((a, b) => a.place - b.place).slice(0, MAX_DATES).map(({ said, since, until }) => ({ said, since, until }));
}
