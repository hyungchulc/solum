import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { RecordSearch } from "../db/recordSearch.js";
import { updateSettings } from "../settings/settings.js";
import { checkedChatRecordContext, mayAnswerFrom, recordReceipt } from "./chatRecords.js";

let dir: string, db: OneDb;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "solum-receipt-")); db = new OneDb({ workspaceDir: dir }); });
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
const note = (title: string, body: string) => db.createRecord({ type: "note", title, body, provenance: "user_direct" });
const first = async (query: string) => (await new RecordSearch(db).search(query))[0]!;

it("takes whole lines around the one that matched, says which, and cuts only a line that is too long for that alone", async () => {
  note("Long", [...Array.from({ length: 80 }, (_, index) => `line ${index + 1} of the ledger`), "the zebra stands here", ...Array.from({ length: 80 }, (_, index) => `later ${index}`)].join("\n"));
  const receipt = recordReceipt(db, await first("zebra"))!;
  expect(receipt.source.line).toBe(81);
  expect(receipt.text.split("\n")[81 - receipt.startLine]).toBe("the zebra stands here");
  expect(receipt.text.split("\n")).toHaveLength(receipt.endLine - receipt.startLine + 1);
  expect(receipt.text.length).toBeLessThanOrEqual(1200);
  const onward = recordReceipt(db, { ...await first("zebra"), line: 100, excerpt: "" }, { limit: 60, onward: true })!;
  expect([onward.startLine, onward.text.split("\n")[0]]).toEqual([100, "later 18"]);

  note("Wide", `${"x ".repeat(3000)}needle ${"y ".repeat(3000)}`);
  const wide = recordReceipt(db, await first("needle"))!;
  expect([wide.text.length <= 1200, wide.text.includes("needle"), wide.startLine, wide.endLine]).toEqual([true, true, 1, 1]);
});

it("holds only as long as the record says the same and may be read", async () => {
  const screen = db.createRecord({ type: "capture", title: "Chat", body: "zebra", provenance: "ocr", properties: { appName: "KakaoTalk", bundleId: "com.kakao" } });
  const receipt = recordReceipt(db, await first("zebra"))!;
  expect(receipt.current()).toBe(true);
  updateSettings(db, { privacy: { excludeApps: ["KakaoTalk"] } });
  expect([receipt.current(), recordReceipt(db, await first("zebra"))]).toEqual([false, undefined]);
  updateSettings(db, { privacy: { excludeApps: [] } });
  expect(receipt.current()).toBe(true);
  db.updateRecord(screen.id, { body: "zebra crossing" });
  expect(receipt.current()).toBe(false);
});

it("asks the rules of now about the app, its site, the title and the text of a capture, and leaves what the user wrote alone", () => {
  updateSettings(db, { privacy: { excludeApps: ["Clinic"], excludeNotificationKeywords: ["passcode"] } });
  const capture = (more: object) => mayAnswerFrom(db, { type: "capture", title: "Window", body: "text", properties: { appName: "Safari" }, ...more });
  expect(capture({})).toBe(true);
  expect([capture({ properties: { appName: "Safari", url: "https://my.clinic.example/a" } }), capture({ title: "Clinic portal" }), capture({ body: "your passcode is" }), capture({ properties: { appName: "MyClinic" } })]).toEqual([false, false, false, false]);
  expect(mayAnswerFrom(db, { type: "note", title: "Clinic", body: "passcode", properties: {} })).toBe(true);
});

it("finds the app of a capture by its name in whole letters or in parts of them", async () => {
  db.createRecord({ type: "capture", title: "Chat", body: "zebra", provenance: "ocr", properties: { appName: "카카오톡".normalize("NFD") } });
  db.createRecord({ type: "capture", title: "Other", body: "zebra", provenance: "ocr", properties: { appName: "메모" } });
  expect((await new RecordSearch(db).search("zebra", { app: "카카오톡" })).map(({ title }) => title)).toEqual(["Chat"]);
  expect((await new RecordSearch(db).search("zebra", { captures: false }))).toEqual([]);
});

it("keeps two places of one record, and nothing that is not a place", () => {
  const source = { recordId: "a", type: "event" as const, title: "Call", at: "2026-12-22", updatedAt: "2026-12-22", cited: true };
  expect(checkedChatRecordContext({ sources: [{ ...source, line: 2, ms: 0 }, { ...source, line: 9 }] })?.sources).toHaveLength(2);
  for (const wrong of [{ line: 0 }, { ms: -1 }, { line: 1.5 }, { line: "2" }]) expect(checkedChatRecordContext({ sources: [{ ...source, ...wrong }] })).toBeUndefined();
  expect(checkedChatRecordContext({ sources: [{ ...source, line: 2 }, { ...source, line: 2 }] })).toBeUndefined();
});
