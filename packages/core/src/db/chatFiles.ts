import { closeSync, fstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { openPlainSync, READ_NOW } from "../openPlain.js";
import { HOME_TURN_TABLES } from "./homeConversationSchema.js";
import type { OneDb } from "./oneDb.js";

/**
 * Files that were put into the field of a chat. They have no record, so nothing removes them with one: they stay for as long as a
 * message, a waiting message or the draft of Home names them. A dropped folder is a file as well, a list of the files that came with
 * it, and only that one is named by the message.
 */
const NAMED = `SELECT json_extract(value, '$.id') AS id FROM conversation_turns, json_each(files)
  UNION SELECT json_extract(value, '$.id') FROM chat_queue, json_each(files)
  UNION SELECT json_extract(value, '$.id') FROM home_next, json_each(files)`;
/** A list of a hundred thousand files is smaller than this. */
const LIST_BYTES = 32 * 1024 * 1024;
/** How long a file that nothing names stays after it came. A window may still have it in its field without having saved that. */
export const UNSENT_FILE_DAYS = 30;

/** The files that came with a folder. Null when its list cannot be read, so nobody can say. */
function filesIn(db: OneDb, relativePath: string): string[] | null {
  let file: number | undefined;
  try {
    const path = join(db.workspaceDir, relativePath);
    file = openPlainSync(path, READ_NOW);
    const info = fstatSync(file);
    if (!info.isFile() || info.size > LIST_BYTES) return null;
    const list: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!Array.isArray(list)) return null;
    return list.flatMap((item: { id?: unknown } | null) => (typeof item?.id === "string" ? [item.id] : []));
  } catch {
    return null;
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

/** Everything that is named, also through a folder. `sure` is false when the list of such a folder cannot be read. */
function named(db: OneDb): { ids: Set<string>; sure: boolean } {
  const home = HOME_TURN_TABLES.filter((table) => db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table));
  const ids = new Set(db.sqlite.prepare([NAMED, ...home.map((table) => `SELECT value FROM ${table}, json_each(active_files)`), ...(home.length ? ["SELECT value FROM home_conversation, json_each(draft_files)"] : [])].join(" UNION ")).all().map(({ id }) => id as string));
  let sure = true;
  for (const folder of db.sqlite.prepare("SELECT id, relative_path FROM attachments WHERE kind = 'folder' AND record_id IS NULL").all()) {
    if (!ids.has(folder.id as string)) continue;
    const files = filesIn(db, folder.relative_path as string);
    if (!files) sure = false;
    for (const id of files ?? []) ids.add(id);
  }
  return { ids, sure };
}

/**
 * Removes those of `files` that nothing names any more, a folder with what came with it. The caller holds the transaction in which the
 * messages went, and removes the files of the disk after it.
 */
export function dropChatFiles(db: OneDb, files: readonly string[]): void {
  if (!files.length) return;
  const { ids } = named(db);
  const find = db.sqlite.prepare("SELECT kind, relative_path FROM attachments WHERE id = ? AND record_id IS NULL"), remove = db.sqlite.prepare("DELETE FROM attachments WHERE id = ? AND record_id IS NULL");
  for (const id of new Set(files)) {
    const file = ids.has(id) ? undefined : find.get(id);
    if (!file) continue;
    for (const one of file.kind === "folder" ? filesIn(db, file.relative_path as string) ?? [] : []) if (!ids.has(one)) remove.run(one);
    remove.run(id);
  }
}

/** Every file of the chats, for when all chats and the draft go. Returns how many. */
export function dropAllChatFiles(db: OneDb): number {
  return Number(db.sqlite.prepare("DELETE FROM attachments WHERE record_id IS NULL").run().changes);
}

/**
 * Removes the files that were never sent and that nothing has named for long, and what a deleted chat has left. Nothing goes while the
 * list of a folder that is in use cannot be read, because it could be one of its files. Returns how many.
 */
export function tidyChatFiles(db: OneDb, now = new Date()): number {
  const before = new Date(now.getTime() - UNSENT_FILE_DAYS * 86_400_000).toISOString();
  const removed = db.transaction(() => {
    const old = db.sqlite.prepare("SELECT id FROM attachments WHERE record_id IS NULL AND uploaded_at < ?").all(before);
    if (!old.length) return 0;
    const { ids, sure } = named(db), remove = db.sqlite.prepare("DELETE FROM attachments WHERE id = ?");
    const loose = sure ? old.filter(({ id }) => !ids.has(id as string)) : [];
    for (const { id } of loose) remove.run(id!);
    if (loose.length) db.markScrubNeeded();
    return loose.length;
  });
  if (removed) {
    db.removeDeletedFiles({ scrub: false });
    db.flushScrub();
  }
  return removed;
}
