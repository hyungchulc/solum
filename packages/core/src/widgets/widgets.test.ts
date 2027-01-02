import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb, type CreateRecordInput } from "../db/oneDb.js";
import type { WidgetPart, WidgetSpec } from "../types.js";
import { UsageLog } from "../models/usage.js";
import type { Language } from "../languages.js";
import { localWidgetPlan } from "./local.js";
import { widgetAdds } from "./adds.js";
import { changedByHand, checkedWidget, linesOf, readWidget } from "./description.js";
import { readyWidget } from "./ready.js";
import { MadeWidgets, StaleWidgetError, WidgetAddsError } from "./store.js";
import { widgetValues, type WidgetPartValues } from "./values.js";

const spec = (...parts: object[]) => ({ version: 1, title: "Mine", size: "medium", parts }) as unknown as WidgetSpec;
const bills = spec({ kind: "check_list", query: { types: ["task"], tags: ["bills"], when: { by: "due", in: "this_month" }, sort: "due", limit: 10 } });
const problems = (value: unknown) => { const read = readWidget(value); return "problems" in read ? read.problems.join("\n") : ""; };

describe("local card commands", () => {
  it.each([
    ["이번 주 모델별 사용량 카드 만들어 줘", "this_week", "model"],
    ["Usage 카드가 보고 싶어", "last_7_days", "total"],
    ["홈에서 모델별 사용량을 보고 싶어요", "last_7_days", "model"],
    ["다음을 보여 주는 위젯을 만들어 줘: 오늘 토큰 사용량", "today", "total"],
    ["I want to see Usage on my dashboard", "last_7_days", "total"],
    ["Show this week’s usage by model on my dashboard", "this_week", "model"],
    ["Please make me a card showing daily requests over the last 30 days", "last_30_days", "day"],
    ["Add a widget for usage by model this month", "this_month", "model"],
    ["Create a usage card by model for this week", "this_week", "model"],
    ["I'd like a daily usage card for the past 7 days on my dashboard", "last_7_days", "day"],
    ["今週のモデル別使用量のカードを作って", "this_week", "model"],
  ])("understands %s", (message, period, groupBy) => {
    expect(localWidgetPlan(message)).toMatchObject({ widget: { parts: [{ kind: "usage", period, groupBy }] } });
  });
  it.each(["Explain how to make a usage card", "Show my usage", "Usage dashboard is wrong", 'Add a card that says "show usage"', "Create a usage card for last year", "Make a card for today's usage by model and by day", "Don't create a usage card", "모델별 사용량 카드 지워줘", "다른 앱 사용량 카드 만들어줘"])("leaves the ordinary planner in charge of %s", (message) => {
    expect(localWidgetPlan(message)).toBeUndefined();
  });
  it("offers other data and distinguishes a missing source", () => {
    expect(localWidgetPlan("Show overdue tasks on my dashboard")).toMatchObject({ widget: { parts: [{ kind: "check_list", query: { when: { in: "overdue" } } }] } });
    expect(localWidgetPlan("날씨 카드 만들어 줘")).toEqual({ refused: "noData" });
  });
  it("has the title in the language of the app, whatever the message is written in", () => {
    const title = (message: string, language: Language) => { const plan = localWidgetPlan(message, language); return plan && "widget" in plan && plan.widget.title; };
    expect(["en", "ko", "de"].map((language) => title("이번 주 모델별 사용량 카드 만들어 줘", language as Language))).toEqual(["Usage by model", "모델별 사용량", "Nutzung nach Modell"]);
    expect([title("Show overdue tasks on my dashboard", "ja"), title("이번 주 할 일 카드 만들어 줘", "en")]).toEqual(["期限切れのタスク", "Due this week"]);
  });
});

describe("the description of a widget", () => {
  it("accepts only usage settings and calls out changes of scope", () => {
    const usage = { kind: "usage", period: "today", groupBy: "total" };
    for (const bad of [{ period: "forever" }, { groupBy: "message" }, { groupBy: undefined }, { query: { limit: 3 } }, { tokens: 12 }, { code: "run" }])
      expect(problems(spec({ ...usage, ...bad }))).not.toBe("");
    expect(widgetAdds(spec(usage), spec({ ...usage, period: "this_week" }))).toEqual(["usage"]);
    expect(widgetAdds(spec(usage), spec({ ...usage, groupBy: "model" }))).toEqual(["usage"]);
  });
  it("takes every part, and gives it back as it is", () => {
    const all = spec(
      { kind: "kpi", title: "Late", tone: "destructive", query: { types: ["task"], when: { by: "due", in: "overdue" }, limit: 1 } }, { kind: "record_list", query: { types: ["note"], words: "rent flat", sort: "changed", limit: 5 } },
      bills.parts[0]!, { kind: "progress", query: { types: ["task"], limit: 1 } }, { kind: "chart", style: "line", query: { when: { by: "done", in: "last_days", days: 14 }, limit: 1 } }, { kind: "countdown", to: "2030-12-24" },
    );
    expect(readWidget(all)).toEqual({ widget: all });
    const rest = spec({ kind: "clock", zone: "Asia/Tokyo" }, { kind: "text", text: "One line\nand another" }, { kind: "countdown", query: { types: ["event"], limit: 1 } }, { kind: "record_list", query: { limit: 3 } },
      { kind: "buttons", buttons: [{ do: "check_off" }, { do: "write_note", label: "New idea" }, { do: "ask_home", question: "What is next?" }] });
    expect(readWidget(rest)).toEqual({ widget: rest });
  });

  it.each([
    ["an unknown part", spec({ kind: "weather" }), /parts\[0\]\.kind: "weather" is not known\. Use one of: kpi, record_list/],
    ["a script", spec({ kind: "text", text: "<script>alert(1)</script>" }), /no HTML and no script/],
    ["a field for one", spec({ kind: "text", text: "Hi", onClick: "alert(1)" }), /there is no "onClick" here/],
    ["an address", spec({ kind: "text", text: "See https://example.org" }), /no address of the web/],
    ["an address without a scheme", { ...bills, title: "example.org/feed" }, /title: no address of the web/],
    ["an address in a question", spec({ kind: "buttons", buttons: [{ do: "ask_home", question: "Read www.example.org" }] }), /buttons\[0\]\.question: no address/],
    ["a query without a limit", spec({ kind: "record_list", query: { types: ["task"] } }), /parts\[0\]\.query\.limit: every query needs a limit, from 1 to 20/],
    ["too high a limit", spec({ kind: "record_list", query: { limit: 500 } }), /whole number from 1 to 20/],
    ["a color of its own", spec({ kind: "text", text: "Hi", tone: "#ff0000" }), /Use one of: neutral, info, success, warning, destructive/],
    ["another version", { ...bills, version: 2 }, /version: this must be 1/],
    ["another size", { ...bills, size: "huge" }, /small, medium, large/],
    ["the screen", spec({ kind: "record_list", query: { types: ["capture"], limit: 5 } }), /nothing that was on the screen/],
    ["a day that there is not", spec({ kind: "countdown", to: "2030-02-30" }), /a day that there is/],
    ["a countdown to nothing", spec({ kind: "countdown" }), /either "to" with a date or "query"/],
    ["a chart without days", spec({ kind: "chart", query: { limit: 1 } }), /it needs a span of days/],
    ["days without a number", spec({ kind: "kpi", query: { when: { by: "due", in: "next_days" }, limit: 1 } }), /"next_days" needs days/],
    ["check boxes for events", spec({ kind: "check_list", query: { types: ["event"], limit: 5 } }), /only tasks can be checked off/],
    ["check off without a list", spec({ kind: "buttons", buttons: [{ do: "check_off" }] }), /the widget needs a record_list or a check_list with tasks/],
    ["an unknown button", spec({ kind: "buttons", buttons: [{ do: "delete_all" }] }), /check_off, write_note, ask_home/],
    ["no parts", spec(), /1 to 6 parts/],
    ["no object", "widget", /must be a JSON object/],
  ])("refuses %s, with what would be right", (_, value, reason) => { expect(problems(value)).toMatch(reason); });

  it("says everything that is wrong at once, up to a limit", () => {
    expect(problems({ version: 1, title: "", size: "medium", parts: [{ kind: "kpi", query: { types: ["bill"] } }] }).split("\n")).toHaveLength(3);
    expect(problems(spec(...Array.from({ length: 6 }, () => ({ kind: "kpi", query: { a: 1, b: 2 } })))).split("\n")).toHaveLength(8);
  });

  it("is changed by hand in name, size and lines", () => {
    expect(linesOf(bills)).toBe(10);
    const changed = changedByHand(bills, { title: "Bills", size: "small", lines: 3 });
    expect(changed).toMatchObject({ title: "Bills", size: "small", parts: [{ query: { limit: 3, tags: ["bills"] } }] });
    expect(() => changedByHand(bills, { title: " " })).toThrow(TypeError);
  });
});

describe("what a changed one adds", () => {
  const list = (query: object, kind = "record_list") => spec({ kind, query: { types: ["task"], limit: 5, ...query } });
  it.each([
    ["nothing with another name, size, color and order", list({}), { ...list({ sort: "title" }), title: "Other", size: "large" as const }, []],
    ["nothing with less", list({ when: { by: "due", in: "next_days", days: 7 } }), list({ when: { by: "due", in: "today" }, tags: ["home"], limit: 2 }), []],
    ["nothing with a number of what is listed already", list({}), spec(...list({}).parts, { kind: "record_list", query: { types: ["task"], tags: ["home"], limit: 2 } }), []],
    ["more lines", list({}), list({ limit: 8 }), ["lines"]],
    ["other records", list({}), list({ types: ["task", "note"] }), ["records"]],
    ["records of more days", list({ when: { by: "due", in: "today" } }), list({ when: { by: "due", in: "overdue" } }), ["records"]],
    ["what is done", list({}), list({ statuses: ["done"] }), ["records"]],
    ["another tag", list({ tags: ["home"] }), list({ tags: ["home", "work"] }), ["records"]],
    ["fewer words", list({ words: "rent flat" }), list({ words: "rent" }), ["records"]],
    ["a check box", list({}), list({}, "check_list"), ["check"]],
    ["another part", list({}), spec(...list({}).parts, { kind: "clock" }), ["part"]],
    ["buttons", list({}), spec(...list({}).parts, { kind: "buttons", buttons: [{ do: "write_note" }, { do: "ask_home", question: "What is next?" }] }), ["note", "ask"]],
  ] as const)("%s", (_, before, now, adds) => { expect(widgetAdds(before as WidgetSpec, now as WidgetSpec)).toEqual(adds); });
});

describe("in One DB", () => {
  let dir: string, db: OneDb;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-widgets-")); db = new OneDb({ workspaceDir: dir }); });
  afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  /** A Wednesday. */
  const now = new Date(2030, 4, 15, 12);
  const add = (input: Partial<CreateRecordInput> & { title: string }) => db.createRecord({ type: "task", status: "todo", provenance: "user_direct", ...input });
  const value = (part: object) => widgetValues(db, checkedWidget(spec(part)), now).parts[0]! as WidgetPartValues & Record<string, any>;
  const titles = (query: object, kind: WidgetPart["kind"] = "record_list") => value({ kind, query: { limit: 20, ...query } }).records.map(({ title }: { title: string }) => title);

  it("reads the local calendar and only exposes the requested aggregate, also on a new workspace and after restart", () => {
    const usage = { kind: "usage", period: "this_week", groupBy: "model" };
    const schema = () => db.sqlite.prepare("SELECT name FROM sqlite_master WHERE name='model_usage'").get();
    const before = schema();
    expect(value(usage)).toMatchObject({ total: { calls: 0 }, rows: [] });
    expect(schema()).toEqual(before);
    const log = new UsageLog(db);
    function record(model: string, day: number, source: "measured" | "estimated" | "unknown", hour = 0) {
      log.record({ model, at: new Date(2030, 4, day, hour).toISOString(), task: "SECRET", reason: "SECRET", status: source === "unknown" ? "error" : "ok",
        inputTokens: source === "unknown" ? 0 : 10, cachedInputTokens: source === "unknown" ? 0 : 6, outputTokens: source === "unknown" ? 0 : 7, durationMs: 5, usageSource: source, costUsd: 1 });
    }
    record("outside", 12, "measured", 23); record("one", 13, "estimated"); record("one", 15, "measured", 12);
    record("two", 15, "unknown"); record("future", 15, "measured", 13);
    const result = value(usage);
    expect(result.total).toEqual({ calls: 3, failures: 1, tokens: 34, estimatedCalls: 1, unknownCalls: 1 });
    expect(result.rows).toMatchObject([{ label: "one", calls: 2, tokens: 34, estimatedCalls: 1 }, { label: "two", calls: 1, unknownCalls: 1 }]);
    expect(JSON.stringify(result)).not.toMatch(/SECRET|outside|future|cost|cached|duration/i);
    const daily = value({ ...usage, groupBy: "day" });
    expect(daily.rows).toMatchObject([{ label: "2030-05-13", calls: 1 }, { label: "2030-05-15", calls: 2 }]);
    expect(value({ ...usage, period: "this_month" }).total.calls).toBe(4);
    expect(value({ ...usage, period: "today", groupBy: "total" })).toMatchObject({ total: { calls: 2 }, rows: [] });
    const saved = new MadeWidgets(db).add({ widget: spec(usage) });
    db.close(); db = new OneDb({ workspaceDir: dir });
    expect(widgetValues(db, new MadeWidgets(db).get(saved.id)!.widget, now).parts[0]).toEqual(result);
  });

  it("finds by kind, status, priority, tag and words of the title", () => {
    add({ title: "Pay the rent", tags: ["Home"], priority: "high" }); add({ title: "Pay the phone", tags: ["work"], status: "in_progress" }); add({ title: "Old", status: "done" }); add({ title: "Gone", status: "archived" });
    add({ type: "note", title: "Rent: what it covers", body: "pay" });
    // A capture of the screen is a moment of its own store (#957): a widget of One DB never shows it.
    db.createRecord({ id: "a-window", type: "capture", title: "A window", status: "inbox", provenance: "ocr" });
    expect(titles({ types: ["task"], sort: "title" })).toEqual(["Pay the phone", "Pay the rent"]);
    expect(titles({ tags: ["home"] })).toEqual(["Pay the rent"]);
    expect(titles({ words: "RENT pay" })).toEqual(["Pay the rent"]);
    expect(titles({ statuses: ["done", "archived"], sort: "title" })).toEqual(["Gone", "Old"]);
    expect(titles({ priorities: ["high"] })).toEqual(["Pay the rent"]);
    expect(titles({ sort: "priority", types: ["task"] })).toEqual(["Pay the rent", "Pay the phone"]);
    expect(titles({ sort: "title" })).not.toContain("A window");
  });

  it("goes by the days of the calendar here", () => {
    for (const [title, dueAt] of [["Sunday before", "2030-05-12"], ["Monday", "2030-05-13"], ["this morning", new Date(2030, 4, 15, 9).toISOString()], ["today", "2030-05-15"], ["tomorrow", "2030-05-16"], ["Sunday", "2030-05-19"], ["in a week", "2030-05-22"], ["June", "2030-06-01"]] as const) add({ title, dueAt });
    add({ type: "event", title: "a trip", startAt: "2030-05-14", endAt: "2030-05-16" }); add({ title: "without a date" });
    const due = (span: string, days?: number, by = "due") => titles({ when: { by, in: span, ...(days && { days }) } });
    expect(due("overdue")).toEqual(["Sunday before", "Monday", "this morning"]);
    expect(due("today")).toEqual(["a trip", "today", "this morning"]);
    expect(due("tomorrow")).toEqual(["a trip", "tomorrow"]);
    expect(due("this_week")).toEqual(["Monday", "a trip", "today", "this morning", "tomorrow", "Sunday"]);
    expect(due("this_month")).toHaveLength(8);
    expect(due("next_days", 7)).toEqual(["a trip", "today", "this morning", "tomorrow", "Sunday"]);
    expect(due("last_days", 3)).toEqual(["Monday", "a trip", "today", "this morning"]);
    expect(due("this_week", undefined, "start")).toEqual(["a trip"]);
  });

  it("knows when something was done from its history, and not from a later change", () => {
    const day = 24 * 60 * 60_000, one = add({ title: "done long ago" }), two = add({ title: "done today" });
    for (const { id } of [one, two]) db.updateRecord(id, { status: "done" }, "desktop_ui");
    db.sqlite.prepare("UPDATE record_changes SET at = ? WHERE record_id = ?").run(new Date(Date.now() - 20 * day).toISOString(), one.id);
    db.updateRecord(one.id, { title: "done long ago, named today" }, "desktop_ui");
    const { parts } = widgetValues(db, readyWidget("done_lately", { title: "Done" }));
    expect(parts[0]).toMatchObject({ kind: "chart", total: 1 });
    expect((parts[0] as { days: { count: number }[] }).days.map(({ count }) => count)).toEqual([0, 0, 0, 0, 0, 0, 1]);
    expect(parts[1]).toMatchObject({ total: 1, records: [{ title: "done today", check: false }] });
  });

  it("counts, compares with all, and counts for each day", () => {
    add({ title: "a", dueAt: "2030-05-15" }); add({ title: "b", dueAt: "2030-05-17", status: "done" }); add({ title: "c", dueAt: "2030-05-17" }); add({ title: "d", status: "archived" });
    expect(value({ kind: "kpi", tone: "info", query: { types: ["task"], limit: 1 } })).toEqual({ kind: "kpi", tone: "info", value: 2 });
    expect(value({ kind: "progress", query: { types: ["task"], limit: 1 } })).toMatchObject({ done: 1, total: 3 });
    expect(value({ kind: "chart", query: { when: { by: "due", in: "next_days", days: 3 }, limit: 1 } })).toEqual({ kind: "chart", style: "bar", total: 3, days: [{ day: "2030-05-15", count: 1 }, { day: "2030-05-16", count: 0 }, { day: "2030-05-17", count: 2 }] });
  });

  it("goes to a date or to what comes next", () => {
    expect(value({ kind: "countdown", to: "2030-12-24" })).toEqual({ kind: "countdown", to: "2030-12-24" });
    expect(value({ kind: "countdown", query: { types: ["event"], limit: 1 } })).toEqual({ kind: "countdown" });
    add({ type: "event", title: "over", startAt: new Date(2030, 4, 15, 9).toISOString() });
    const next = add({ type: "event", title: "next", startAt: "2030-05-20" }); add({ type: "event", title: "later", startAt: "2030-05-21" });
    expect(value({ kind: "countdown", query: { types: ["event"], limit: 1 } })).toEqual({ kind: "countdown", to: "2030-05-20", record: { id: next.id, title: "next", at: "2030-05-20", check: false } });
  });

  it("offers to check off the first open task of its list", () => {
    const first = add({ title: "first", dueAt: "2030-05-15" }); add({ title: "second", dueAt: "2030-05-16" });
    const read = () => widgetValues(db, spec({ kind: "record_list", query: { types: ["task"], sort: "due", limit: 2 } }, { kind: "buttons", buttons: [{ do: "check_off" }, { do: "write_note" }] }), now).parts[1];
    expect(read()).toEqual({ kind: "buttons", buttons: [{ do: "check_off", record: { id: first.id, title: "first", at: "2030-05-15", check: true } }, { do: "write_note" }] });
    for (const { id } of db.listRecords()) db.updateRecord(id, { status: "done" }, "desktop_ui");
    expect(read()).toEqual({ kind: "buttons", buttons: [{ do: "check_off" }, { do: "write_note" }] });
  });

  it("says of a record its id, title and time, and whether it can be checked off, and nothing else", () => {
    const parent = add({ type: "project", title: "House" });
    const record = add({ title: "Pay the rent", body: "SECRET TEXT", tags: ["SECRET TAG"], dueAt: "2030-05-15", priority: "high", properties: { place: "SECRET PLACE", people: ["SECRET PERSON"] } });
    db.addAttachment({ name: "SECRET.txt", bytes: new TextEncoder().encode("SECRET FILE"), recordId: record.id });
    const values = widgetValues(db, spec(...(["kpi", "record_list", "check_list", "progress", "chart", "countdown"] as const).map((kind) => ({ kind, query: { ...(kind !== "check_list" && { types: ["task", "project"] }), ...(kind === "chart" && { when: { by: "due", in: "today" } }), limit: 5 } }))), now);
    expect(JSON.stringify(values)).not.toContain("SECRET");
    const lists = values.parts.flatMap((part) => "records" in part ? part.records : []);
    expect(lists.map(({ id }) => id)).toEqual(expect.arrayContaining([record.id, parent.id]));
    for (const one of lists) expect(Object.keys(one).filter((name) => name !== "at").sort()).toEqual(["check", "id", "title"]);
  });

  it("is kept with its wish next to the dashboards, and is none of them", () => {
    const made = new MadeWidgets(db), board = db.createDashboard({ title: "Board", widgets: [] }), widget = made.add({ widget: bills, wish: "the bills of this month that I can check off" });
    expect(made.list()).toEqual([widget]);
    expect(widget).toMatchObject({ widget: bills, wish: "the bills of this month that I can check off" });
    expect(db.listDashboards()).toEqual([board]);
    expect(db.getDashboard(widget.id)).toBeNull();
    expect(made.get(board.id)).toBeUndefined();
    expect(() => made.add({ id: widget.id, widget: bills })).toThrow(StaleWidgetError);
    expect(() => made.add({ widget: { ...bills, size: "huge" } })).toThrow(TypeError);
  });

  it("is changed only as it was seen, and with a yes to what is new", () => {
    const made = new MadeWidgets(db), first = made.add({ widget: bills, wish: "bills" }), more = changedByHand(bills, { lines: 15 });
    const refused = () => made.change(first.id, { widget: more, seen: first.updatedAt });
    expect(refused).toThrow(WidgetAddsError);
    try { refused(); } catch (error) { expect((error as WidgetAddsError).adds).toEqual(["lines"]); }
    expect(made.get(first.id)).toEqual(first);
    const second = made.change(first.id, { widget: more, seen: first.updatedAt, agreed: true });
    expect(second).toMatchObject({ widget: more, wish: "bills", createdAt: first.createdAt });
    expect(() => made.change(first.id, { widget: bills, seen: first.updatedAt })).toThrow(/changed since you looked/);
    // Back to before is Undo, and needs no yes, because it is less.
    expect(made.change(first.id, { widget: bills, seen: second.updatedAt }).widget).toEqual(bills);
  });

  it("goes, and comes back as it was", () => {
    const made = new MadeWidgets(db), first = made.add({ widget: bills, wish: "bills" }); made.add({ widget: readyWidget("due_this_week", { title: "Due this week" }) });
    db.sqlite.prepare("UPDATE dashboards SET created_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(first.id);
    const gone = made.remove(first.id, first.updatedAt);
    expect(made.list().map(({ id }) => id)).not.toContain(first.id);
    expect(() => made.remove(first.id, first.updatedAt)).toThrow(/not there any more/);
    expect(made.add(gone)).toMatchObject({ id: first.id, widget: bills, wish: "bills", createdAt: gone.createdAt });
    expect(made.list()[0]!.id).toBe(first.id);
  });

  it("leaves one that it cannot read where it is, and takes no more than it has room for", () => {
    const made = new MadeWidgets(db), one = made.add({ widget: bills });
    db.sqlite.prepare("UPDATE dashboards SET version = 2 WHERE id = ?").run(one.id);
    expect(made.list()).toEqual([]);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM dashboards").get()!.n).toBe(1);
    for (let n = 0; n < 15; n++) made.add({ widget: bills });
    expect(() => made.add({ widget: bills })).toThrow(/16 widgets already/);
  });

  it("has ready ones that are ordinary descriptions", () => {
    expect(readyWidget("countdown", { title: "Holiday", to: "2030-07-01" }).parts).toEqual([{ kind: "countdown", to: "2030-07-01" }]);
    expect(readyWidget("tagged_notes", { title: "Ideas", tag: "#ideas" }).parts[0]!.query!.tags).toEqual(["ideas"]);
    expect(() => readyWidget("countdown", { title: "Holiday" })).toThrow(TypeError);
    expect(() => readyWidget("tagged_notes", { title: "Ideas" })).toThrow(TypeError);
  });
});
