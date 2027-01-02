import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "./oneDb.js";
import { setPartOf } from "./recordLinks.js";
import { RecordTrash } from "./recordTrash.js";
import { Devices } from "../adapters/devices.js";
import { applyView, DEFAULT_VIEW, madeBy, parseView, partsOf, rollup, type RecordViewSpec } from "./recordViews.js";
import { SavedViews } from "./savedViews.js";

let dir: string, db: OneDb, trash: RecordTrash;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-views-"));
  db = new OneDb({ workspaceDir: dir });
  trash = new RecordTrash(db);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});
const add = (id: string, more: Partial<Parameters<OneDb["createRecord"]>[0]> = {}) =>
  db.createRecord({ id, type: "task", title: id, provenance: "user_direct", ...more });
const partOf = (id: string) => db.getRecord(id)?.partOf;
const itemOf = (id: string) => trash.list().items.find(({ recordId }) => recordId === id)!.id;

describe("records that are part of others", () => {
  beforeEach(() => { for (const id of ["a", "b", "p", "q"]) add(id); });

  it("links and unlinks, and refuses what makes no sense", () => {
    expect(setPartOf(db, "a", "p", true)).toMatchObject({ id: "a", partOf: ["p"] });
    setPartOf(db, "a", "p", true);
    setPartOf(db, "a", "q", true);
    expect(partOf("a")!.sort()).toEqual(["p", "q"]);
    expect(db.listRecords().find(({ id }) => id === "p")).not.toHaveProperty("partOf");
    expect(() => setPartOf(db, "a", "a", true)).toThrow(/itself/);
    expect(() => setPartOf(db, "p", "a", true)).toThrow(/already part/);
    expect([setPartOf(db, "a", "gone", true), setPartOf(db, "gone", "a", true)]).toEqual([null, null]);
    setPartOf(db, "a", "p", false);
    expect(partOf("a")).toEqual(["q"]);
  });

  it("goes with a deleted record, leaves the other one, and comes back from the trash", () => {
    setPartOf(db, "a", "p", true);
    setPartOf(db, "b", "p", true);
    trash.put("p", "me");
    expect([db.getRecord("a"), partOf("a"), partOf("b")]).toMatchObject([{ id: "a" }, undefined, undefined]);
    trash.restore(itemOf("p"), "me");
    expect([partOf("a"), partOf("b")]).toEqual([["p"], ["p"]]);
    trash.put("a", "me");
    trash.restore(itemOf("a"), "me");
    expect(partOf("a")).toEqual(["p"]);
    db.deleteRecord("p");
    expect([partOf("a"), partOf("b")]).toEqual([undefined, undefined]);
  });

  it.each([["a", "p"], ["p", "a"]])("comes back when both were deleted, %s first, in any order", (first, second) => {
    setPartOf(db, "a", "p", true);
    for (const order of [[first, second], [second, first]]) {
      trash.put(first, "me");
      trash.put(second, "me");
      for (const id of order) trash.restore(itemOf(id), "me");
      expect(partOf("a")).toEqual(["p"]);
    }
    // Also when the first one goes back into the trash meanwhile.
    trash.put(first, "me");
    trash.put(second, "me");
    trash.restore(itemOf(first), "me");
    expect(partOf("a")).toBeUndefined();
    trash.put(first, "me");
    trash.restore(itemOf(second), "me");
    trash.restore(itemOf(first), "me");
    expect(partOf("a")).toEqual(["p"]);
    // One that is gone for good does not come back.
    trash.put(first, "me");
    trash.put(second, "me");
    trash.purge(itemOf(second));
    trash.restore(itemOf(first), "me");
    expect(partOf("a")).toBeUndefined();
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM trash_links").get()!.n).toBe(0);
  });

  it("makes no circle, over any number of records, also when one comes back from the trash", () => {
    setPartOf(db, "a", "b", true);
    setPartOf(db, "b", "p", true);
    setPartOf(db, "p", "q", true);
    for (const whole of ["a", "b", "p"]) expect(() => setPartOf(db, "q", whole, true)).toThrow(/through others/);
    // Two ways up to the same record are no circle.
    setPartOf(db, "a", "q", true);
    // While b is away, p becomes part of a. b would close the circle a, b, p, so only its link to one of them comes back.
    trash.put("b", "me");
    setPartOf(db, "p", "a", true);
    trash.restore(itemOf("b"), "me");
    const links = db.sqlite.prepare("SELECT part_id || whole_id AS link FROM record_links ORDER BY link").all().map(({ link }) => link);
    expect(links).toEqual(["ab", "aq", "pa", "pq"]);
    expect(() => setPartOf(db, "b", "p", true)).toThrow(/through others/);
  });

  it("counts the parts, without those in the trash", () => {
    const sum = () => rollup(partsOf(db.listRecords()).get("p") ?? []);
    expect(sum()).toEqual({ count: 0, done: 0, donePct: null });
    db.updateRecord("a", { status: "done", dueAt: "2030-01-01" });
    db.updateRecord("b", { dueAt: "2030-03-01" });
    db.updateRecord("q", { status: "archived", dueAt: "2030-01-02" });
    add("c", { dueAt: "2030-02-01T10:00:00.000Z" });
    for (const id of ["a", "b", "c", "q"]) setPartOf(db, id, "p", true);
    expect(sum()).toEqual({ count: 4, done: 1, donePct: 33, nextDue: "2030-02-01T10:00:00.000Z" });
    trash.put("c", "me");
    expect(sum()).toEqual({ count: 3, done: 1, donePct: 50, nextDue: "2030-03-01" });
  });
});

describe("views", () => {
  const now = new Date(2030, 0, 10, 12);
  const show = (view: Partial<RecordViewSpec>) => applyView(db.listRecords(), { ...DEFAULT_VIEW, ...view }, now).map(({ id }) => id);

  it("filters by every field", () => {
    add("a", { tags: ["Work", "x"], properties: { cost: 12, area: "Seoul", empty: "" }, dueAt: "2030-01-09", priority: "high" });
    add("b", { tags: ["work"], type: "note", status: "done", dueAt: "2030-01-09", properties: { cost: 3 } });
    add("c", { body: "find me", type: "event", startAt: new Date(2030, 0, 10, 15).toISOString() });
    add("d", { dueAt: "2030-01-16" });
    add("e", { dueAt: "2030-01-17" });
    add("f", { dueAt: "2030-01-10" });
    db.setBookmark("c", true);
    const sorted = (view: Partial<RecordViewSpec>) => show(view).sort().join("");
    expect(sorted({})).toBe("abcdef");
    expect([sorted({ text: " FIND " }), sorted({ type: "note" }), sorted({ status: "done" }), sorted({ priority: "high" }), sorted({ bookmarked: true })]).toEqual(["c", "b", "b", "a", "c"]);
    expect([sorted({ tags: ["work"] }), sorted({ tags: ["work", "X"] })]).toEqual(["ab", "a"]);
    expect([sorted({ due: "overdue" }), sorted({ due: "today" }), sorted({ due: "week" }), sorted({ due: "none" })]).toEqual(["a", "cf", "cdf", ""]);
    const property = (name: string, value = "") => sorted({ properties: [{ name, value }] });
    expect([property("cost"), property("cost", "12"), property("area", "seoul"), property("empty"), property("toString"), property("cost", "1")]).toEqual(["ab", "a", "a", "", "", ""]);
  });

  it("finds Korean that was typed or came from the Finder, whichever way the letters are kept", () => {
    add("a", { title: "보고서 " + "한글 파일.pdf".normalize("NFD"), tags: ["회의".normalize("NFD")], properties: { 팀: "디자인".normalize("NFD") } });
    add("b", { title: "보고서 한글 파일.pdf", body: "café", tags: ["회의"], properties: { 팀: "디자인" } });
    for (const form of ["NFC", "NFD"]) {
      const typed = (text: string) => text.normalize(form);
      expect([show({ text: typed("보고서 한글") }), show({ tags: [typed("회의")] }), show({ properties: [{ name: "팀", value: typed("디자인") }] }), show({ text: typed("CAFÉ") })]).toEqual([["b", "a"], ["b", "a"], ["b", "a"], ["b"]]);
    }
  });

  it("shows what goes on today, also when it has begun or is over", () => {
    const at = (day: number, hour: number) => new Date(2030, 0, day, hour).toISOString();
    add("a", { type: "event", startAt: at(10, 11), endAt: at(10, 13) });
    add("b", { type: "event", startAt: at(10, 9), endAt: at(10, 10) });
    add("c", { type: "event", startAt: "2030-01-08", endAt: "2030-01-12" });
    add("d", { type: "event", startAt: at(9, 9), endAt: at(9, 10) });
    // It is over at the midnight that today begins with.
    add("g", { type: "event", startAt: at(9, 22), endAt: at(10, 0) });
    add("e", { dueAt: at(10, 9) });
    add("f", { dueAt: at(10, 9), status: "done" });
    const sorted = (due: RecordViewSpec["due"]) => show({ due }).sort().join("");
    expect([sorted("today"), sorted("week"), sorted("overdue")]).toEqual(["abcf", "abcf", "e"]);
  });

  it("reads days in the time zone that is given, and as the computer's without one", () => {
    const at = new Date("2030-01-10T12:00:00Z"), computer = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const inZone = (due: RecordViewSpec["due"], timeZone?: string) => applyView(db.listRecords(), { ...DEFAULT_VIEW, due }, at, timeZone).map(({ id }) => id).sort().join("");
    add("a", { dueAt: "2030-01-10" });
    add("b", { dueAt: "2030-01-11" });
    add("c", { type: "event", startAt: "2030-01-11T05:00:00.000Z" });
    // It is already 11 January in Kiritimati (UTC+14) while the computer is on the 10th.
    expect([inZone("today", "Pacific/Kiritimati"), inZone("overdue", "Pacific/Kiritimati")]).toEqual(["bc", "a"]);
    // Without a zone, and with one that Solum does not know, the days are the computer's as before.
    expect([inZone("today", computer), inZone("today", "Mars/Olympus")]).toEqual([inZone("today"), inZone("today")]);
    expect([inZone("today"), inZone("overdue")]).toEqual(["a", ""]);
  });

  it("sorts, with what has no value last in both directions", () => {
    add("a", { properties: { n: -5 }, priority: "high", dueAt: "2030-02-01" });
    add("b", { properties: { n: 3 }, priority: "low", dueAt: "2030-01-31T23:00:00.000Z" });
    add("c", { properties: { n: 0.25 }, status: "done" });
    add("d");
    const by = (field: NonNullable<RecordViewSpec["sort"]>["field"], direction: 1 | -1 = 1) => show({ sort: { field, direction } }).join("");
    expect([by("property:n"), by("property:n", -1), by("title", -1)]).toEqual(["acbd", "bcad", "dcba"]);
    expect(by("priority")[0] + by("priority").at(-1)).toBe("ba");
    expect(by("dueAt", -1).slice(2).split("").sort().join("")).toBe("cd");
    expect(by("status").at(-1)).toBe("c");
    expect(show({})).toEqual(["d", "c", "b", "a"]);
  });

  it("sorts texts without setting up the order of the language again for every comparison", () => {
    for (const title of ["회의 10", "회의 9", "가계부", "Zebra"]) add(title);
    const each = vi.spyOn(String.prototype, "localeCompare");
    const sorted = show({ sort: { field: "title", direction: 1 } });
    // With options it looks the language up each time, which took seconds for a large workspace, on every key typed in the search.
    expect(each.mock.calls.filter(([, , options]) => options)).toEqual([]);
    each.mockRestore();
    expect(sorted.filter((title) => title.startsWith("회의"))).toEqual(["회의 9", "회의 10"]);
    expect(sorted.indexOf("가계부")).toBeLessThan(sorted.indexOf("회의 9"));
  });

  it("tells who or what has made a record, and shows and sorts the records by it", () => {
    new Devices(db).writeNote({ id: "d1", name: "iPhone" }, { text: "From the phone", key: "k" });
    add("mine");
    // What the user writes into a record of their own makes it nobody else's.
    add("named", { properties: { device: "camera", plugin: "x", agent: "y", calendarEvent: "z" } });
    add("home", { properties: { taskAdmissionId: "run" } });
    add("event", { type: "event", provenance: "web", properties: { calendar: "Work", calendarEvent: "uid 2030-01-10" } });
    add("listed", { provenance: "web", properties: { calendar: "Errands", calendarTask: "a" } });
    add("ticked", { provenance: "meet", properties: { meetingTodo: "k" } });
    add("page", { provenance: "web" });
    // An agent cannot pass for something else.
    add("agent", { provenance: "agent_service", properties: { agent: "codex", plugin: "x" } });
    add("plugin", { provenance: "tool_output", properties: { plugin: "weather" } });
    add("sample", { provenance: "tool_output", properties: { demo: true } });
    add("screen", { type: "capture", provenance: "ocr", properties: { source: "solum-native-screen", appName: "Notes" } });
    add("old", { type: "capture", provenance: "ocr", properties: { source: "reprise" } });
    add("file", { type: "note", provenance: "file" });
    const made = Object.fromEntries(db.listRecords({ captures: true }).map((record) => [record.title, Object.values(madeBy(record)).join(" · ")]));
    expect(made).toEqual({
      "From the phone": "device · iPhone", mine: "you", named: "you", home: "chat", event: "calendar · Work", listed: "calendar · Errands", ticked: "you", page: "other", agent: "agent · codex", plugin: "plugin · weather",
      sample: "example", screen: "screen · Notes", old: "import · Reprise", file: "import",
    });
    expect([show({ source: "calendar" }).sort(), show({ source: "you" }).sort(), show({ source: "plugin", text: "nothing" })]).toEqual([["event", "listed"], ["mine", "named", "ticked"], []]);
    const order = show({ sort: { field: "source", direction: 1 } });
    expect([order.slice(0, 3).sort(), order[3], order.at(-1)]).toEqual([["mine", "named", "ticked"], "home", "page"]);
  });

  it("keeps ten thousand moments out of every view, so that five notes and three tasks are the eight records there (#957)", () => {
    for (let i = 0; i < 5; i++) add(`note-${i}`, { type: "note", title: `Note ${i}` });
    for (let i = 0; i < 3; i++) add(`task-${i}`, { type: "task", title: `Task ${i}` });
    const moment = (i: number) => ({ id: `m${i}`, type: "capture", title: "Window", body: "", status: "inbox", priority: "medium", tags: [], properties: {}, provenance: "ocr", attachments: [], createdAt: "2030-01-01T00:00:00Z", updatedAt: "2030-01-01T00:00:00Z" });
    const records = [...db.listRecords({ captures: true }), ...Array.from({ length: 10_000 }, (_, i) => moment(i))] as Parameters<typeof applyView>[0];
    for (const view of [DEFAULT_VIEW, { ...DEFAULT_VIEW, mode: "Calendar" as const }, { ...DEFAULT_VIEW, mode: "Board" as const, group: "type" as const }]) {
      const shown = applyView(records, view);
      expect(shown).toHaveLength(8);
      expect(shown.map(({ title }) => title).sort()).toEqual(["Note 0", "Note 1", "Note 2", "Note 3", "Note 4", "Task 0", "Task 1", "Task 2"]);
    }
  });

  it("reads a view from before there was a choice of who made a record", () => {
    const { source: _, ...old } = DEFAULT_VIEW;
    expect(parseView({ ...old, mode: "Board" })).toEqual({ ...DEFAULT_VIEW, mode: "Board" });
  });

  it("shows no capture of the screen in any One DB view, and reads a saved type filter for it as no filter (#957)", () => {
    add("note", { type: "note" }); add("task", { type: "task" });
    add("screen", { type: "capture", provenance: "ocr", startAt: "2030-01-10T09:00:00.000Z", properties: { appName: "Notes" } });
    for (const view of [DEFAULT_VIEW, { ...DEFAULT_VIEW, mode: "Board" as const, group: "type" as const }]) {
      expect(applyView(db.listRecords({ captures: true }), view).map(({ title }) => title).sort()).toEqual(["note", "task"]);
    }
    expect(parseView({ ...DEFAULT_VIEW, type: "capture" })).toEqual(DEFAULT_VIEW);
    expect(applyView(db.listRecords({ captures: true }), parseView({ ...DEFAULT_VIEW, type: "capture" })).map(({ title }) => title).sort()).toEqual(["note", "task"]);
  });

  it("keeps a view with a name, also after a restart", () => {
    let views = new SavedViews(db);
    const spec: RecordViewSpec = { ...DEFAULT_VIEW, mode: "Board", tags: ["work"], due: "week", sort: { field: "property:cost", direction: -1 }, group: "priority", properties: [{ name: "area", value: "" }] };
    const { id } = views.create(" Work week ", spec, true);
    views.create("Other", { mode: "Gallery" });
    db.close();
    db = new OneDb({ workspaceDir: dir });
    views = new SavedViews(db);
    expect(views.list()).toEqual([{ id, name: "Work week", pinned: true, view: spec }, expect.objectContaining({ name: "Other", pinned: false, view: { ...DEFAULT_VIEW, mode: "Gallery" } })]);
    expect(views.update(id, { name: "Week", pinned: false, view: { ...spec, text: "x" } })).toEqual({ id, name: "Week", pinned: false, view: { ...spec, text: "x" } });
    expect(() => views.update(id, { name: "Other", pinned: true })).toThrow(/already/);
    expect(() => views.create(" ", spec)).toThrow(/name/);
    expect(views.list()[0]).toMatchObject({ name: "Week", pinned: false });
    expect([views.update("gone", { name: "x" }), views.remove("gone"), views.remove(id)]).toEqual([null, false, true]);
    db.sqlite.exec(`UPDATE saved_views SET view = '{"mode":"Hologram"}'`);
    expect(views.list()).toEqual([]);
  });

  it.each([
    [null], [[]], ["x"], [{ mode: "x" }], [{ extra: 1 }], [{ tags: "a" }], [{ tags: [" "] }], [{ sort: "title" }], [{ sort: { field: "body", direction: 1 } }], [{ sort: { field: "title", direction: 0 } }],
    [{ properties: [null] }], [{ properties: [{ name: "" }] }], [{ bookmarked: "yes" }], [{ text: "x".repeat(201) }], [{ due: "tomorrow" }], [{ source: "toString" }], [{ mode: "Dashboard" }],
  ])("refuses %j", (value) => {
    expect(() => parseView(value)).toThrow(TypeError);
  });
});
