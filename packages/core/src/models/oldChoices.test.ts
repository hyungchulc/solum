import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Conversations } from "../db/conversations.js";
import { installHomeConversationSchema } from "../db/homeConversationSchema.js";
import { OneDb } from "../db/oneDb.js";
import { moveOldChoices } from "./oldChoices.js";

let dir: string, db: OneDb;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-old-choices-")); db = new OneDb({ workspaceDir: dir }); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

const values = (sql: string) => db.sqlite.prepare(sql).all().map((row) => Object.values(row));

it("goes on with Quota where a draft, a waiting message or a chat had one of the earlier choices, and leaves every other choice", () => {
  // Nothing of the chat is there yet.
  moveOldChoices(db);
  const chats = new Conversations(db);
  installHomeConversationSchema(db);
  for (const model of ["auto", "auto_quota", "quota", "claude/opus", undefined]) chats.touch(undefined, `Asked ${model}`, model, false);
  db.sqlite.exec("UPDATE home_conversation SET draft = 'Not sent yet', draft_model = 'auto_quota', revision = 7");
  const waits = db.sqlite.prepare("INSERT INTO home_next (id, message, on_device, model, chosen, files, help, policy, authorized, state, revision, created_at) VALUES (?, ?, 0, ?, ?, '[]', '{}', '', 1, 'waiting', 0, '2027-01-01T00:00:00.000Z')");
  waits.run("a", "By the default", null, "auto_quota");
  waits.run("b", "Picked", "auto", "auto");
  waits.run("c", "Picked by name", "codex", "codex");

  moveOldChoices(db);
  expect(values("SELECT model FROM conversations ORDER BY rowid")).toEqual([["quota"], ["quota"], ["quota"], ["claude/opus"], [null]]);
  expect(values("SELECT draft, draft_model, revision FROM home_conversation")).toEqual([["Not sent yet", "quota", 7]]);
  expect(values("SELECT id, model, chosen FROM home_next ORDER BY number")).toEqual([["a", null, "quota"], ["b", "quota", "quota"], ["c", "codex", "codex"]]);
});
