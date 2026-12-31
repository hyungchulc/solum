import { describe, expect, it } from "vitest";
import { daySaid, deadlineIn } from "./spokenDay.js";

/** A Thursday, the last day of a year. */
const THURSDAY = "2026-12-31";
const day = (words: string, meeting = THURSDAY) => { const said = daySaid(words, meeting); return said && said.day + (said.inferred ? "?" : ""); };

describe("the day that somebody meant", () => {
  it.each([
    ["by Friday", "2027-01-01?"], ["Thursday", "2027-01-07?"], ["next Friday", "2027-01-08?"], ["this Friday", "2027-01-01?"], ["by Weds", "2027-01-06?"], ["Fri.", "2027-01-01?"],
    ["tomorrow", "2027-01-01"], ["today", "2026-12-31"], ["end of day", "2026-12-31"], ["the day after tomorrow", "2027-01-02"], ["in two weeks", "2027-01-14?"], ["within 10 days", "2027-01-10?"],
    ["January 8", "2027-01-08"], ["the 8th of January", "2027-01-08"], ["Jan 8th, 2027", "2027-01-08"], ["2027-01-08", "2027-01-08"], ["by the 15th", "2027-01-15?"], ["end of the month", "2026-12-31?"], ["the end of next month", "2027-01-31?"],
    ["금요일까지", "2027-01-01?"], ["다음 주 금요일", "2027-01-08?"], ["이번 주 금요일", "2027-01-01?"], ["내일", "2027-01-01"], ["모레까지", "2027-01-02"], ["1월 8일까지", "2027-01-08"], ["15일까지", "2027-01-15?"], ["3일 안에", "2027-01-03?"], ["2주 뒤", "2027-01-14?"], ["월말까지", "2026-12-31?"], ["다음 달 말", "2027-01-31?"], ["담주 수욜", "2027-01-06?"],
    ["金曜日まで", "2027-01-01?"], ["来週の月曜", "2027-01-04?"], ["明日", "2027-01-01"], ["明後日", "2027-01-02"], ["1月8日", "2027-01-08"], ["来月末", "2027-01-31?"],
    ["下周五", "2027-01-08?"], ["bis Freitag", "2027-01-01?"], ["8. Januar", "2027-01-08"], ["el viernes", "2027-01-01?"], ["pasado mañana", "2027-01-02"], ["vendredi", "2027-01-01?"], ["le 1er février", "2027-02-01"], ["sexta-feira", "2027-01-01?"],
  ])("%s", (words, expected) => expect(day(words)).toBe(expected));

  it.each(["", "soon", "next week", "다음 주까지", "来週", "이번 주", "by the end of the week", "Monday or Tuesday", "January 8 or 9 January", "last Friday", "지난 금요일", "December 3", "2026-12-30", "2030-01-01", "February 30", "3일 동안", "the sun", "mon retour", "31"])
  ("is not known from “%s”", (words) => expect(day(words)).toBeUndefined());

  it("counts from the day of the meeting, over the end of a month and in a leap year", () => {
    // February has no 30th.
    expect([day("tomorrow", "2028-02-28"), day("by the 30th", "2027-02-10"), day("by the 5th", "2027-02-10"), day("this Monday", THURSDAY), day("Friday", "not a day")]).toEqual(["2028-02-29", "2027-03-30?", "2027-03-05?", undefined, undefined]);
  });
});

it("reads a day behind \"next month\" and \"this month\" in Japanese and Korean, and none that is over", () => {
  expect([day("来月5日までに"), day("今月31日まで"), day("今月 20 日", "2026-12-10"), day("来月の20日", "2026-12-10"), day("다음 달 5일까지"), day("이번 달 20일까지", "2026-12-10")]).toEqual(["2027-01-05?", "2026-12-31?", "2026-12-20?", "2027-01-20?", "2027-01-05?", "2026-12-20?"]);
  // Nobody means January with them.
  expect([day("今月20日まで"), day("이번 달 20일까지"), day("이달 20일까지"), day("the 20th of this month")]).toEqual([undefined, undefined, undefined, undefined]);
  expect(deadlineIn("田中さんは来月5日までに見積もりを送ります。", THURSDAY)?.day).toBe("2027-01-05");
});

it("goes two months on for the month after next", () => {
  expect([day("再来月5日までに"), day("再来月末"), day("다다음 달 5일까지"), day("다다음달 말까지"), day("the 5th of the month after next"), day("下下个月5日"), day("the end of the month after next"), day("再来月5日", "2026-11-30")])
    .toEqual(["2027-02-05?", "2027-02-28?", "2027-02-05?", "2027-02-28?", "2027-02-05?", "2027-02-05?", "2027-02-28?", "2027-01-05?"]);
  // That month has no 30th.
  expect(day("再来月30日")).toBeUndefined();
  expect(deadlineIn("田中さんは再来月5日までに見積もりを送ります。", THURSDAY)?.day).toBe("2027-02-05");
});

it("takes a day for a deadline only where the sentence says so", () => {
  const due = (sentence: string) => deadlineIn(sentence, THURSDAY)?.day;
  expect([due("Bob will send the draft by Friday."), due("I'll write up what we discussed on Friday."), due("Bob will do it by Friday, or by Monday."), due("민수: 금요일까지 견적을 보내겠습니다."), due("鈴木さんは金曜日までに送ります。"), due("The report is due January 8."), due("By then we will know.")])
    .toEqual(["2027-01-01", undefined, undefined, "2027-01-01", "2027-01-01", "2027-01-08", undefined]);
});
