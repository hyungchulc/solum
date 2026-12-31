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
    ["1월 5일부터 7일까지", "2027-01-07"], ["3월 5~7일까지", "2027-03-07"], ["3월 5일 ~ 7일", "2027-03-07"], ["3월 5-7일", "2027-03-07"], ["내일부터 5일까지", "2027-01-05?"], ["오늘부터 금요일까지", "2027-01-01?"], ["1월 30일부터 2월 2일까지", "2027-02-02"], ["1월 5일부터", "2027-01-05"], ["2027-01-08일", "2027-01-08"],
    ["1月5日から7日まで", "2027-01-07"], ["明日から金曜日まで", "2027-01-01?"],
  ])("%s", (words, expected) => expect(day(words)).toBe(expected));

  it.each(["", "soon", "next week", "다음 주까지", "来週", "이번 주", "by the end of the week", "Monday or Tuesday", "January 8 or 9 January", "last Friday", "지난 금요일", "December 3", "2026-12-30", "2030-01-01", "February 30", "3일 동안", "the sun", "mon retour", "31"])
  ("is not known from “%s”", (words) => expect(day(words)).toBeUndefined());

  it.each([
    // Both ends are counted from the beginning: its week, its month, and the next month when the date is over in it.
    ["다음 주 월요일부터 금요일까지", "2027-01-08?"], ["다음 주 월요일 오전 10시부터 수요일 오후 3시까지", "2027-01-06?"], ["다음 주부터 금요일까지", "2027-01-08?"], ["월요일부터 금요일까지", "2027-01-08?"], ["이번 주 월요일부터 금요일까지", "2027-01-01?"], ["다음 주 금요일부터 다음 주 월요일까지", undefined],
    ["1월 30일부터 2일까지", "2027-02-02"], ["12월 30일부터 2일까지", "2027-01-02"], ["1월 30~2일", "2027-02-02"], ["2027-01-30~2일", "2027-02-02"], ["다음 달 25일부터 3일까지", "2027-02-03?"], ["2027년 1월 5일부터 7일까지", "2027-01-07"], ["2027-01-05 ~ 2027-01-07", "2027-01-07"], ["2027-01-05부터 2027-01-07까지", "2027-01-07"], ["1월 5일(화)부터 7일(목)까지", "2027-01-07"], ["1월 5일부터 월말까지", "2027-01-31?"],
    ["오늘부터 내일까지", "2027-01-01"], ["오늘 밤부터 내일 아침까지", "2027-01-01"], ["오늘부터 3일 안에", "2027-01-03?"], ["12월 28일부터 1월 5일까지", "2027-01-05"], ["11월 5일부터 1월 3일까지", "2027-01-03"], ["지난 월요일부터 이번 주 금요일까지", "2027-01-01?"], ["지금부터 금요일까지", "2027-01-01?"], ["월요일에 말한 대로 수요일부터 금요일까지", "2027-01-08?"],
    ["来週の月曜から金曜まで", "2027-01-08?"], ["1月30日から2日まで", "2027-02-02"], ["今日から明日まで", "2027-01-01"], ["来週から金曜日まで", "2027-01-08?"], ["月曜~金曜", "2027-01-08?"], ["Jan 5~7", "2027-01-07"], ["鈴木さんから金曜日までに", "2027-01-01?"],
    // Only a time, a count or a length: the day before it stays.
    ["1월 5일부터 3일간", "2027-01-05"], ["1월 5일부터 3박 4일", "2027-01-05"], ["내일부터 2주 동안", "2027-01-01"], ["내일 오후 2시부터 4시까지", "2027-01-01"], ["1월 5일부터 3시까지", "2027-01-05"], ["1월 5일 3~5시", "2027-01-05"], ["1월 5일 오전 10~2시", "2027-01-05"], ["1월 5일 14:30~16:00", "2027-01-05"], ["내일 1장부터 3장까지", "2027-01-01"], ["내일 처음부터 끝까지", "2027-01-01"], ["금요일 2~3명", "2027-01-01?"],
    ["明日の3時から5時", "2027-01-01"], ["来週の月曜から3日間", "2027-01-04?"], ["明日の朝から夕方まで", "2027-01-01"],
    // Nobody said which day that ends. An end before the beginning is none either.
    ["내일부터 다음 주까지", undefined], ["1월 5일부터 3월까지", undefined], ["今日から今月末まで", "2026-12-31?"], ["明日から来週まで", undefined], ["2월 5일부터 1월 3일까지", undefined], ["다음 주 월요일부터 내일까지", undefined], ["지난 월요일부터 수요일까지", undefined], ["30일부터 2일까지", undefined], ["매주 월요일부터 금요일까지", undefined],
    // It is "because" here.
    ["月曜は休みだから金曜までに", undefined],
    ["3월 말까지", "2027-03-31?"], ["2月末まで", "2027-02-28?"], ["12월 말", "2026-12-31?"],
  ])("%s, from one to another", (words, expected) => expect(day(words)).toBe(expected));

  it.each([
    ["다다음 달 5일부터 7일까지", "2027-02-07?"], ["再来月5日から7日まで", "2027-02-07?"], ["다다음 달부터 10일까지", "2027-02-10?"], ["다다음 달 5일까지", "2027-02-05?"], ["다음 달 5일부터 7일까지", "2027-01-07?"], ["다다음 달 25일부터 3일까지", "2027-03-03?"],
  ])("knows the month after next in a range: %s", (words, expected) => expect(day(words, "2026-12-10")).toBe(expected));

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
  expect([due("Bob will send the draft by Friday."), due("I'll write up what we discussed on Friday."), due("Bob will do it by Friday, or by Monday."), due("민수: 금요일까지 견적을 보내겠습니다."), due("鈴木さんは金曜日までに送ります。"), due("The report is due January 8."), due("By then we will know."),
    due("민수: 2027년 1월 5일 화요일부터 2027년 1월 7일 목요일까지 정리하겠습니다."), due("다음 주 월요일 오후 2시부터 금요일 오후 6시까지 해야 합니다."), due("내일 오후 2시부터 4시까지 해야 합니다."), due("明日の3時から5時までにします。"), due("월요일 회의 때 말씀하신 것부터 금요일까지 할게요.")])
    .toEqual(["2027-01-01", undefined, undefined, "2027-01-01", "2027-01-01", "2027-01-08", undefined, "2027-01-07", "2027-01-08", "2027-01-01", "2027-01-01", "2027-01-01"]);
});
