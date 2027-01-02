import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { fileText, forgetFileText, keepFileText } from "./fileTexts.js";

let dir: string, db: OneDb;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-file-texts-")); db = new OneDb({ workspaceDir: dir }); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

it("keeps what was read with the file, and no longer than that", () => {
  const record = db.createRecord({ type: "note", title: "Trip", provenance: "user_direct" }), file = db.addAttachment({ name: "plan.pdf", bytes: Buffer.from("%PDF"), recordId: record.id });
  expect(fileText(db, file.id)).toBeUndefined();
  keepFileText(db, file.id, { kind: "pdf", text: "[Page 1]\nDay one", pages: 2, scanned: [2], cut: true });
  expect(fileText(db, file.id)).toEqual({ kind: "pdf", text: "[Page 1]\nDay one", pages: 2, scanned: [2], cut: true });
  keepFileText(db, file.id, { kind: "pdf", unread: "locked", text: "" });
  expect(fileText(db, file.id)).toEqual({ kind: "pdf", unread: "locked", text: "" });
  db.deleteRecord(record.id);
  expect(db.sqlite.prepare("SELECT count(*) AS n FROM attachment_texts").get()).toEqual({ n: 0 });
  // It was deleted while it was read.
  keepFileText(db, file.id, { kind: "pdf", text: "Day one" });
  expect(fileText(db, file.id)).toBeUndefined();
});

it("reads again what it was told to forget, and what an older reader has read", () => {
  const [a, b] = [1, 2].map((name) => db.addAttachment({ name: `${name}.m4a`, bytes: Buffer.from("x") }));
  for (const { id } of [a!, b!]) keepFileText(db, id, { kind: "sound", text: "Hello", seconds: 3, language: "en-US" });
  forgetFileText(db, a!.id);
  db.sqlite.exec("UPDATE attachment_texts SET reader = 0");
  expect([a!, b!].map(({ id }) => fileText(db, id))).toEqual([undefined, undefined]);
});
