import { expect, it } from "vitest";
import { questionDates } from "./questionDates.js";

// A Wednesday.
const now = new Date(2026, 11, 30, 9);
const read = (question: string) => questionDates(question, now).map(({ since, until }) => (since === until ? since : `${since}..${until}`));

it.each([
  ["지난주 화요일에 뭐 했지?", "2026-12-22"], ["저번 주 화요일 회의", "2026-12-22"], ["지난 화요일 회의", "2026-12-29"], ["다음 주 월요일 일정", "2027-01-04"],
  ["어제 본 화면", "2026-12-29"], ["그저께", "2026-12-28"], ["지난주에 정한 것", "2026-12-21..2026-12-27"], ["지난 주말", "2026-12-26..2026-12-27"],
  ["지난달 지출", "2026-11-01..2026-11-30"], ["3일 전", "2026-12-27"], ["2주 전", "2026-12-14..2026-12-20"], ["12월 5일 메모", "2026-12-05"], ["1월 5일 약속", "2027-01-05"],
  ["2025년 3월 1일", "2025-03-01"], ["작년 3월", "2025-03-01..2025-03-31"], ["작년에 산 것", "2025-01-01..2025-12-31"], ["2026-12-22에", "2026-12-22"],
  ["先週の火曜日の会議", "2026-12-22"], ["昨日見た画面", "2026-12-29"], ["一昨日", "2026-12-28"], ["先月", "2026-11-01..2026-11-30"], ["この前の火曜日", "2026-12-29"], ["１２月５日", "2026-12-05"], ["3日前", "2026-12-27"], ["2週間前", "2026-12-14..2026-12-20"],
  ["What did I decide last Tuesday?", "2026-12-29"], ["the meeting on Tuesday of last week", "2026-12-22"], ["last week's Tuesday call", "2026-12-22"], ["yesterday", "2026-12-29"], ["the day before yesterday", "2026-12-28"],
  ["on December 5th", "2026-12-05"], ["5 Dec 2025", "2025-12-05"], ["two notes from 3 days ago", "2026-12-27"], ["in March", "2026-03-01..2026-03-31"], ["last month", "2026-11-01..2026-11-30"],
])("reads the time in %s", (question, days) => { expect(read(question)).toEqual([days]); });

it("reads letters that came apart like whole ones, and keeps the words as whole letters", () => {
  expect(questionDates("지난주 화요일에 뭐 했지?".normalize("NFD"), now)).toEqual([{ said: "지난주 화요일", since: "2026-12-22", until: "2026-12-22" }]);
});

it.each([
  ["다다음 주 화요일에 뭐 있어?", ["2027-01-12"]], ["다다음주 일정", ["2027-01-11..2027-01-17"]], ["다다음 달 여행", ["2027-02-01..2027-02-28"]], ["다다음 주말", ["2027-01-16..2027-01-17"]],
  ["내일모레 뭐 해?", ["2027-01-02"]], ["내일 모레 일정", ["2027-01-02"]], ["내후년 계획", ["2028-01-01..2028-12-31"]], ["그다음 주에는?", []],
  ["さ来週の火曜日", ["2027-01-12"]], ["再来年の予定", ["2028-01-01..2028-12-31"]], ["What is on day after tomorrow", ["2027-01-02"]],
])("does not take %s for the nearer time whose word is in it", (question, days) => {
  expect(questionDates(question, new Date(2026, 11, 31, 15)).map(({ since, until }) => (since === until ? since : `${since}..${until}`))).toEqual(days);
});

it("leaves a month to the model that can as well be the one that comes soon, and goes by the word before it", () => {
  const eve = new Date(2026, 11, 31, 15), all = (question: string, at = eve) => questionDates(question, at).map(({ since }) => since);
  // On New Year's Eve this was the January that is long over, and the plans for the next month were not found.
  expect([all("1월에 뭐 있어?"), all("1月の予定は？"), all("What do I have in January?"), all("8월 휴가", new Date(2026, 5, 10))]).toEqual([[], [], [], []]);
  expect([all("지난 1월에 뭐 했지?"), all("last January"), all("since January"), all("올해 1월"), all("11월에 쓴 돈"), all("12월", new Date(2027, 0, 3))]).toEqual([["2026-01-01"], ["2026-01-01"], ["2026-01-01"], ["2026-01-01"], ["2026-11-01"], ["2026-12-01"]]);
  expect([all("오는 1월 일정"), all("내년 1월 일정"), all("1월 3일 일정")]).toEqual([["2027-01-01"], ["2027-01-01"], ["2027-01-03"]]);
});

it("reads two times in the order of the question", () => {
  expect(read("어제와 지난주 월요일을 비교해 줘")).toEqual(["2026-12-29", "2026-12-21"]);
});

it.each(["지난주말 말고 언제든", "화요일", "2월 30일", "I may march on", "24/7 support", "이번 주인공은 누구야", "매일 하는 일"])("does not make up a time in %s", (question) => {
  expect(read(question).every((day) => !/02-30|03-02/.test(day))).toBe(true);
  if (!question.startsWith("지난주말")) expect(read(question)).toEqual([]);
});

it("goes by the calendar of the first week of a year", () => {
  expect(questionDates("지난주 수요일", new Date(2027, 0, 1)).map(({ since }) => since)).toEqual(["2026-12-23"]);
  expect(questionDates("12월 28일", new Date(2027, 0, 1)).map(({ since }) => since)).toEqual(["2026-12-28"]);
});
