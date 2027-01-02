import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OneDb, widgetValues, type CreateRecordInput, type WidgetPartValues } from "@solum/core";
import { planWidget } from "./homeWidgets.js";

/**
 * Twenty wishes as people say them, ten in Korean and ten in English (#770). No model is asked here: what one answers is made up, once in a
 * good form and once in a bad one that models are known for, such as a kind of its own, a query without a limit or a page with a script. What
 * is tested is Solum's side: a good answer is a widget that shows what was asked, a bad one is refused with a reason and is right the
 * next time, and a wish for which there is no data ends with those words and nothing else. How often a real model gets it right is not here.
 */
let dir: string, db: OneDb;
/** A Wednesday. */
const now = new Date(2030, 4, 15, 12);
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-wishes-")); db = new OneDb({ workspaceDir: dir });
  const add = (title: string, more: Partial<CreateRecordInput> = {}) => db.createRecord({ type: "task", status: "todo", provenance: "user_direct", title, ...more });
  add("Rent", { tags: ["bills"], dueAt: "2030-05-10" }); add("Electricity", { tags: ["bills"], dueAt: "2030-05-28" }); add("Insurance", { tags: ["bills"], dueAt: "2030-06-02" });
  add("Call the plumber", { dueAt: "2030-05-15", priority: "high" }); add("Read the contract", { status: "in_progress", dueAt: "2030-05-17" }); add("Water the plants", { status: "done" });
  add("Team meeting", { type: "event", startAt: new Date(2030, 4, 15, 15).toISOString() }); add("Exam in maths", { type: "event", startAt: "2030-05-30" });
  add("Idea: a garden", { type: "note", tags: ["ideas"] }); add("Shopping", { type: "note", tags: ["home"] }); add("Move house", { type: "project", status: "in_progress" });
});
afterAll(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const widget = (title: string, ...parts: object[]) => ({ tool: "plan_widget", widget: { version: 1, title, size: "medium", parts } });
const NO_DATA = { tool: "no_data" };
/** What somebody sees of it, in few words. */
const seen = (part: WidgetPartValues): unknown => {
  switch (part.kind) {
    case "kpi": return part.value;
    case "record_list": case "check_list": return part.records.map(({ title, check }) => part.kind === "check_list" && check ? `[ ] ${title}` : title);
    case "progress": return `${part.done} of ${part.total}`;
    case "chart": return part.total;
    case "countdown": return part.to;
    case "clock": return part.zone ?? "here";
    case "text": return part.text;
    case "buttons": return part.buttons.map((button) => button.do === "ask_home" ? button.question : button.do);
  }
};

type Wish = [wish: string, good: object, bad: object, reason: RegExp, shows: unknown[] | "no data"];
const KOREAN: Wish[] = [
  ["이번 달 공과금 체크할 수 있게 위젯으로 만들어줘", widget("이번 달 공과금", { kind: "check_list", query: { types: ["task"], tags: ["bills"], when: { by: "due", in: "this_month" }, limit: 10 } }),
    widget("이번 달 공과금", { kind: "check_list", query: { type: "bill", limit: 10 } }), /there is no "type" here/, [["[ ] Rent", "[ ] Electricity"]]],
  ["밀린 거 몇 개인지 숫자로 크게 보여주는 위젯", widget("밀린 일", { kind: "kpi", tone: "destructive", query: { types: ["task"], when: { by: "due", in: "overdue" }, limit: 1 } }),
    widget("밀린 일", { kind: "kpi", tone: "red", query: { types: ["task"], when: { by: "due", in: "overdue" }, limit: 1 } }), /"red" is not known/, [1]],
  ["오늘 일정이랑 할 일 한눈에 보고 싶어 첫 화면에 카드로", widget("오늘", { kind: "record_list", title: "일정", query: { types: ["event"], when: { by: "start", in: "today" }, limit: 5 } }, { kind: "check_list", title: "할 일", query: { types: ["task"], when: { by: "due", in: "today" }, limit: 5 } }),
    widget("오늘", { kind: "calendar", day: "today" }), /"calendar" is not known/, [["Team meeting"], ["[ ] Call the plumber"]]],
  ["수능까지 며칠 남았는지 띄워줘 11월 14일이야", widget("수능", { kind: "countdown", to: "2030-11-14" }), widget("수능", { kind: "countdown", to: "11월 14일" }), /YYYY-MM-DD/, ["2030-11-14"]],
  ["아이디어 태그 달린 메모 최근 거 세 개만", widget("아이디어", { kind: "record_list", query: { types: ["note"], tags: ["ideas"], sort: "changed", limit: 3 } }),
    widget("아이디어", { kind: "record_list", query: { types: ["note"], tags: ["ideas"], sort: "newest" } }), /every query needs a limit/, [["Idea: a garden"]]],
  ["할 일 얼마나 했는지 진행률 바로 보여줘", widget("진행률", { kind: "progress", query: { types: ["task"], limit: 1 } }), widget("진행률", { kind: "progress", value: 40 }), /there is no "value" here/, ["1 of 6"]],
  ["도쿄 시간 나오는 시계 하나 놔줘", widget("도쿄", { kind: "clock", zone: "Asia/Tokyo" }), widget("도쿄", { kind: "clock", zone: "JST+9" }), /name of a time zone/, ["Asia/Tokyo"]],
  ["첫 화면에 \"서두르지 말자\" 라고 적어둘래", widget("다짐", { kind: "text", text: "서두르지 말자" }), widget("다짐", { kind: "text", text: "오늘도 힘내세요!" }), /only words of the user/, ["서두르지 말자"]],
  ["오늘 서울 날씨 보여주는 위젯 만들어줘", NO_DATA, widget("서울 날씨", { kind: "weather", city: "Seoul" }), /"weather" is not known/, "no data"],
  ["비트코인 시세 위젯", NO_DATA, widget("비트코인", { kind: "text", text: "https://example.org/btc" }), /no address of the web/, "no data"],
];
const ENGLISH: Wish[] = [
  ["make me a widget with the bills of this month that i can check off", widget("Bills this month", { kind: "check_list", query: { types: ["task"], tags: ["bills"], when: { by: "due", in: "this_month" }, sort: "due", limit: 10 } }),
    widget("Bills this month", { kind: "check_list", query: { types: ["task"], tags: ["bills"], when: "this month" } }), /must be an object such as/, [["[ ] Rent", "[ ] Electricity"]]],
  ["i want to see what's next, just the one thing, with a done button", widget("Next", { kind: "record_list", query: { types: ["task"], sort: "due", limit: 1 } }, { kind: "buttons", buttons: [{ do: "check_off", label: "Done" }] }),
    widget("Next", { kind: "buttons", buttons: [{ do: "check_off", onClick: "done()" }] }), /there is no "onClick" here/, [["Rent"], ["check_off"]]],
  ["how many days till my exam", widget("Exam", { kind: "countdown", query: { types: ["event"], words: "exam", limit: 1 } }), widget("Exam", { kind: "countdown" }), /either "to" with a date or "query"/, ["2030-05-30"]],
  ["a little chart of what i got done each day this week pls", widget("Done this week", { kind: "chart", style: "bar", query: { types: ["task"], when: { by: "done", in: "this_week" }, limit: 1 } }),
    widget("Done this week", { kind: "chart", style: "pie", query: { types: ["task"], limit: 1 } }), /it needs a span of days/, [0]],
  ["Put my projects on the first screen and a button to jot something down", widget("Projects", { kind: "record_list", query: { types: ["project"], limit: 8 } }, { kind: "buttons", buttons: [{ do: "write_note" }] }),
    { version: 1, title: "Projects", size: "medium", parts: [] }, /Reply with exactly/, [["Move house"], ["write_note"]]],
  ["everything high priority, as a list", widget("High priority", { kind: "record_list", query: { priorities: ["high"], limit: 10 } }), widget("High priority", { kind: "record_list", query: { priorities: ["urgent"], limit: 10 } }), /low, medium, high/, [["Call the plumber"]]],
  ["what's coming up the next 3 days, meetings too", widget("Next 3 days", { kind: "record_list", query: { types: ["task", "event"], when: { by: "due", in: "next_days", days: 3 }, limit: 10 } }),
    widget("Next 3 days", { kind: "record_list", query: { types: ["meeting"], when: { by: "due", in: "next_days" }, limit: 10 } }), /"meeting" is not known/, [["Call the plumber", "Team meeting", "Read the contract"]]],
  ["a button that asks what I should do first today", widget("Today", { kind: "buttons", buttons: [{ do: "ask_home", question: "What should I do first today?", label: "What first?" }] }),
    widget("Today", { kind: "buttons", buttons: [{ do: "ask_home", url: "https://example.org" }] }), /there is no "url" here/, [["What should I do first today?"]]],
  ["show me how many steps i walked", NO_DATA, widget("Steps", { kind: "kpi", query: { types: ["health"], limit: 1 } }), /"health" is not known/, "no data"],
  ["a widget with the latest football scores", NO_DATA, widget("Scores", { kind: "html", html: "<script src=//example.org></script>" }), /"html" is not known/, "no data"],
];

describe.each([["Korean", KOREAN], ["English", ENGLISH]])("ten wishes in %s", (_, wishes) => {
  /** Says these one after another, the last one again and again, and keeps what it was asked. */
  const model = (...answers: object[]) => { const asked: Record<string, any>[] = []; return { asked, ask: (payload: object) => { asked.push(payload); return Promise.resolve(JSON.stringify(answers[Math.min(asked.length, answers.length) - 1])); } }; };
  it("are ten", () => { expect(wishes).toHaveLength(10); });

  it.each(wishes)("%s", async (message, good, bad, reason, shows) => {
    const plan = async (...answers: object[]) => { const { asked, ask } = model(...answers); return { asked, made: await planWidget({ message, now: "Wednesday, 2030-05-15", language: "sv" }, ask) }; };
    const check = (made: Awaited<ReturnType<typeof planWidget>>) => {
      if (shows === "no data") expect(made).toEqual({ refused: "noData" });
      else expect(made && "widget" in made && widgetValues(db, made.widget, now).parts.map(seen)).toEqual(shows);
    };
    const right = await plan(good);
    check(right.made);
    // The wish, the language of the app, the day and nothing of what is in Solum.
    expect(right.asked).toEqual([{ message, language: "Swedish", now: "Wednesday, 2030-05-15" }]);
    const corrected = await plan(bad, good);
    check(corrected.made);
    expect(corrected.asked).toHaveLength(2);
    expect(corrected.asked[1]!.problems.join("\n")).toMatch(reason);
    // One that never gets it right makes nothing else in its place.
    const never = await plan(bad);
    expect([never.made, never.asked.length]).toEqual([{ refused: "failed" }, 3]);
  });
});
