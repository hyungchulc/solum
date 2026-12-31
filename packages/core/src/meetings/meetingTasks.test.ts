import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { OneDb, StaleRecordError } from "../db/oneDb.js";
import { RecordTrash } from "../db/recordTrash.js";
import { makeMeetingTasks, undoMeetingTasks } from "./meetingTasks.js";
import { todosOf } from "./todos.js";
import { withSummary } from "./transcript.js";

const texts = (summary: string) => todosOf(withSummary("Notes\n\n- not this", summary, "Summary")).map(({ text }) => text);

it("reads what stands under the to-dos of a summary, in each language and as people write it", () => {
  expect(texts("**Decisions**\n\n- Ship it\n\n**To do**\n\n- Call Ana\n- Send the *plan*\n\n**Main points**\n\n- Late")).toEqual(["Call Ana", "Send the *plan*"]);
  expect(texts("**결정 사항**\n\n- 확정\n\n**할 일**\n\n- 견적 보내기: 금요일까지\n- 견적  보내기: 금요일까지\n- 회의실 예약\n\n**주요 내용**\n\n- 끝")).toEqual(["견적 보내기: 금요일까지", "회의실 예약"]);
  expect(texts("## やること\n1. 見積もり\n2) 予約\n\n- [x] 済み\n- [ ] まだ\n### 主なポイント\n- 終わり")).toEqual(["見積もり", "予約", "まだ"]);
  expect(texts("To do:\n* **Ana**: send it\n\nMain points:\n- no")).toEqual(["Ana: send it"]);
  expect([texts("- Call Ana"), texts("**Decisions**\n\n- Ship it"), todosOf("**To do**\n\n- not in a summary")]).toEqual([[], [], []]);
  // The Mac and the app can write the same words in two ways.
  expect(todosOf(withSummary("", "**할 일**\n- 예약".normalize("NFD").replace("할 일".normalize("NFD"), "할 일"), "요약"))[0]!.key).toBe(todosOf(withSummary("", "**할 일**\n- 예약", "요약"))[0]!.key);
});

it.each(["Zu erledigen", "Por hacer", "Pendientes", "À faire", "A fazer", "待办", "待辦", "待辦事項"])("reads them under \"%s\" too, however its letters are stored", (name) => {
  expect(texts(`**Main**\n\n- no\n\n**${name}**\n\n- Call Ana\n\n**Other**\n\n- no`)).toEqual(["Call Ana"]);
  expect(texts(`## ${name.normalize("NFD")}\n- Call Ana`)).toEqual(["Call Ana"]);
});

let dir: string, db: OneDb;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "solum-todos-")); db = new OneDb({ workspaceDir: dir }); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
const meet = (summary: string) => db.createRecord({ type: "event", title: "Weekly", body: withSummary("", summary, "Summary"), provenance: "user_direct", properties: { kind: "meeting" } });
const keys = (id: string) => todosOf(db.getRecord(id)!.body).map(({ key }) => key);
const tasks = () => db.listRecords({ type: "task" });

it("makes one task of each chosen to-do, part of the meeting, however often it is asked", () => {
  const { id } = meet("**To do**\n\n- Call Ana by Friday\n- Send the plan"), [first, second] = keys(id);
  expect(makeMeetingTasks(db, id, [first!, first!])).toMatchObject({ made: [{ id: expect.any(String) }], there: 0 });
  expect(tasks()).toMatchObject([{ title: "Call Ana by Friday", status: "todo", provenance: "meet", partOf: [id], properties: { meetingTodo: first } }]);
  // No deadline is guessed from the words.
  expect(tasks()[0]).not.toHaveProperty("dueAt");
  // The user works on it, and presses again.
  db.updateRecord(tasks()[0]!.id, { title: "Call Ana", status: "done" });
  expect(makeMeetingTasks(db, id, [first!, second!])).toMatchObject({ made: [{}], there: 1 }); expect(tasks().map(({ title }) => title).sort()).toEqual(["Call Ana", "Send the plan"]);
  // Another meeting with the same words has a task of its own.
  const other = meet("**To do**\n\n- Send the plan"); expect(makeMeetingTasks(db, other.id, keys(other.id))!.made).toHaveLength(1);
});

it("makes nothing of words that are not in the summary now, and of no other record", () => {
  const { id } = meet("**To do**\n\n- Call Ana\n- Send the plan"), seen = keys(id);
  db.updateRecord(id, { body: withSummary("", "**To do**\n\n- Call Ana", "Summary") });
  expect(() => makeMeetingTasks(db, id, seen)).toThrow(StaleRecordError); expect(tasks()).toEqual([]);
  const note = db.createRecord({ type: "note", title: "N", body: withSummary("", "**To do**\n\n- x", "Summary"), provenance: "user_direct" });
  expect([makeMeetingTasks(db, note.id, keys(note.id)), makeMeetingTasks(db, "none", [])]).toEqual([null, null]);
});

it("keeps a long to-do whole", () => {
  const long = "Ask ".repeat(100).trim(), { id } = meet(`**To do**\n\n- ${long}`); makeMeetingTasks(db, id, keys(id));
  expect(tasks()[0]!.title.length).toBeLessThanOrEqual(200); expect(tasks()[0]!.body).toBe(long);
});

it("takes back exactly what was made, and only while nobody has worked on it", async () => {
  const { id } = meet("**To do**\n\n- Call Ana\n- Send the plan"), { made } = makeMeetingTasks(db, id, keys(id))!, mine = db.createRecord({ type: "task", title: "Mine", provenance: "user_direct" });
  await new Promise((resolve) => setTimeout(resolve, 5)); db.updateRecord(made[0]!.id, { priority: "high" });
  expect(undoMeetingTasks(db, id, [...made, { id: mine.id, updatedAt: mine.updatedAt }, { id: "gone", updatedAt: "" }], "user")).toEqual({ undone: 1, kept: 2 });
  expect(tasks().map(({ id: one }) => one).sort()).toEqual([made[0]!.id, mine.id].sort()); expect(new RecordTrash(db).list({}).items).toHaveLength(1);
  // It can be made again after that.
  expect(makeMeetingTasks(db, id, keys(id))).toMatchObject({ made: [{}], there: 1 });
});

it("gives a task who and until when as the summary says it, or as the user has changed that", () => {
  const { id } = meet("**할 일**\n\n- [ ] 견적 보내기 · 담당: 민수 (추정) · 기한: 2027-01-08 · [01:05] [02:00]\n- [ ] 예약 · 담당: 민수 · 기한: 2027-01-08\n- [ ] 전화 · 기한: 2027-01-09 (추정)\n- 그냥"), [offer, book, call, plain] = keys(id);
  makeMeetingTasks(db, id, [offer!, book!, call!, plain!], [{ key: book!, title: " 회의실  예약 ", who: "", due: "2027-01-10" }, { key: call!, who: "지수", due: "" }]);
  expect(Object.fromEntries(tasks().map(({ title, dueAt, properties: { meetingTodo: _, ...properties } }) => [title, [dueAt, properties]]))).toEqual({
    "견적 보내기": ["2027-01-08", { 담당: "민수", meetingAt: "01:05" }], "회의실 예약": ["2027-01-10", {}], 전화: [undefined, { 담당: "지수" }], 그냥: [undefined, {}],
  });
  // Another name or day beside it, or another place, is still the same to-do.
  db.updateRecord(id, { body: withSummary("", "**To do**\n\n- 견적 보내기 · Who: Ana · [03:00]", "Summary") });
  expect(makeMeetingTasks(db, id, keys(id))).toEqual({ made: [], there: 1 });
});
