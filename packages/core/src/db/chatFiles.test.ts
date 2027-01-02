import { existsSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tidyChatFiles, UNSENT_FILE_DAYS } from "./chatFiles.js";
import { Conversations, type NewTurn } from "./conversations.js";
import { installHomeConversationSchema } from "./homeConversationSchema.js";
import { OneDb } from "./oneDb.js";
import type { AttachmentMeta } from "../types.js";

let dir: string, db: OneDb, chats: Conversations;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "solum-chat-files-"));
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
  chats = new Conversations(db);
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

const put = (name: string, text = "a", recordId?: string) => db.addAttachment({ name, bytes: Buffer.from(text), recordId });
/** As the app does it: every file by itself, and then the list of them. */
const folder = (...names: string[]) => {
  const files = names.map((name) => put(name));
  return { files, list: db.addAttachment({ name: "trip", kind: "folder", mimeType: "application/json", bytes: Buffer.from(JSON.stringify(files.map(({ id, name }) => ({ path: name, id })))) }) };
};
const say = (...files: AttachmentMeta[]): NewTurn => ({ message: "Look", reply: "Yes", modelUsed: "claude", onDevice: false, context: [], files: files.map(({ id, name }) => ({ id, name })) });
const there = (...files: AttachmentMeta[]) => files.map(({ relativePath }) => existsSync(join(db.workspaceDir, relativePath)));
const later = (days: number) => new Date(Date.now() + days * 86_400_000);

describe("the files of a chat", () => {
  it("takes the files of a folder away with the last chat that has the folder", () => {
    const { files, list } = folder("a.txt", "b.txt"), other = put("other.txt");
    const first = chats.add(undefined, say(list, other))!, second = chats.add(undefined, say(list))!;
    chats.delete(first.id);
    expect(there(list, ...files, other)).toEqual([true, true, true, false]);
    chats.delete(second.id);
    expect(readdirSync(join(db.workspaceDir, "uploads"))).toEqual([]);
    expect(db.listAttachments()).toEqual([]);
  });

  it("leaves what a list names but does not own: files of a record, of another chat and of the draft", () => {
    installHomeConversationSchema(db);
    const record = db.createRecord({ type: "note", title: "N", provenance: "user_direct" });
    const kept = [put("record.txt", "a", record.id), put("chat.txt"), put("draft.txt")], outside = join(dir, "mine.txt");
    writeFileSync(outside, "mine");
    db.sqlite.prepare("UPDATE home_conversation SET draft_files = ?").run(JSON.stringify([kept[2]!.id]));
    chats.add(undefined, say(kept[1]!));
    const list = put("list.json", JSON.stringify([...kept.map(({ id }) => ({ id })), { id: "../../mine.txt", path: outside }, null, 5]));
    db.sqlite.prepare("UPDATE attachments SET kind = 'folder' WHERE id = ?").run(list.id);
    chats.delete(chats.add(undefined, say(list, kept[2]!))!.id);
    expect([...there(list, ...kept), existsSync(outside)]).toEqual([false, true, true, true, true]);
  });
});

describe("files that were never sent", () => {
  it("go when nothing has named them for long, and never before", () => {
    installHomeConversationSchema(db);
    const { files, list } = folder("a.txt"), sent = put("sent.txt"), loose = put("loose.txt"), draft = put("draft.txt"), cut = put("cut.txt"), beside = put("beside.txt"), half = put("half-of-a-folder.txt");
    const record = db.createRecord({ type: "note", title: "N", provenance: "user_direct" }), ofRecord = put("record.txt", "a", record.id);
    chats.add(undefined, say(sent, list));
    db.sqlite.prepare("UPDATE home_conversation SET draft_files = ?, active_files = ?").run(JSON.stringify([draft.id]), JSON.stringify([cut.id]));
    db.sqlite.prepare("INSERT INTO home_aside (active_id, active_message, active_phase, active_started, active_files) VALUES ('a', 'What is in it?', 'running', '2026-01-01T00:00:00.000Z', ?)").run(JSON.stringify([beside.id]));
    expect(tidyChatFiles(db, later(UNSENT_FILE_DAYS - 1))).toBe(0);
    expect(tidyChatFiles(db, later(UNSENT_FILE_DAYS + 1))).toBe(2);
    expect(there(loose, half)).toEqual([false, false]);
    expect(there(list, ...files, sent, draft, cut, beside, ofRecord)).toEqual(Array(7).fill(true));
    expect(tidyChatFiles(db, later(UNSENT_FILE_DAYS + 1))).toBe(0);
  });

  it("stay while the list of a folder in use cannot be read, or is only a link by now", () => {
    const { files, list } = folder("a.txt"), path = join(db.workspaceDir, list.relativePath), outside = join(dir, "list.json");
    chats.add(undefined, say(list));
    writeFileSync(path, "[{");
    expect(tidyChatFiles(db, later(90))).toBe(0);
    writeFileSync(outside, "[]"); rmSync(path); symlinkSync(outside, path);
    expect(tidyChatFiles(db, later(90))).toBe(0);
    expect(there(...files)).toEqual([true]);
  });
});
