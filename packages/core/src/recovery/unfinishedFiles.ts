import { lstat, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { INCOMING_FOLDER } from "../adapters/deviceFiles.js";
import type { OneDb } from "../db/oneDb.js";
import { RECORDINGS_FOLDER } from "../meetings/recordings.js";
import { RECOVERY_FOLDER } from "./recovery.js";

const ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", DAY_MS = 86_400_000;
/** A new version of a small file of Solum's own, before it takes the name of the old one. */
const OF_WORKSPACE = new RegExp(`^(?:model-updates\\.json|\\.backup-folder|\\.workspace-identity|\\.recovery-journal\\.json)\\.${ID}\\.tmp$`);
const OF_RECOVERY = /^\.[\w.-]+\.\d+\.[0-9a-f]{8}\.new$/;
/** The same for a page of memory and for what Solum notes about the pages. */
const OF_MEMORY = new RegExp(`.\\.(?:md|json|txt)\\.${ID}\\.tmp$`), MEMORIES = ["memory-forest", "llm-wiki"];
/** A sound file that is only its header: it was made, and Solum stopped before the meeting was written down. */
const RECORDING = new RegExp(`^(${ID})\\.wav$`), HEADER_BYTES = 44;
/** A large file on its way from a window, or its sound. Whoever sent it has it. */
const COMING = new RegExp(`^${ID}(?:\\.[a-z0-9]+)?$`);

/** Nothing for a link, so nobody is led out of the workspace. */
const folderThere = async (path: string) => !!(await lstat(path).catch(() => undefined))?.isDirectory();

async function* filesIn(folder: string, deep = false): AsyncGenerator<{ path: string; name: string }> {
  if (!(await folderThere(folder))) return;
  for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
    if (entry.isFile()) yield { path: join(folder, entry.name), name: entry.name };
    else if (deep && entry.isDirectory()) yield* filesIn(join(folder, entry.name), true);
  }
}

/**
 * For the start of solumd: files that a stop in the middle of writing has left in the folders of the workspace. Only names that Solum
 * gives, only plain files, and never through a link. Another program can be writing one right now, so it has to be a day old, and a
 * page of memory a month, because it can hold words that are nowhere else. A recording with sound in it always stays.
 */
export async function clearUnfinishedFiles(db: OneDb, now = Date.now()): Promise<number> {
  let removed = 0;
  const remove = async (path: string, days: number, most = Infinity) => {
    const info = await lstat(path).catch(() => undefined);
    if (!info?.isFile() || info.size > most || now - info.mtimeMs < days * DAY_MS) return;
    await unlink(path).then(() => { removed++; }, () => { /* The next start looks again. */ });
  };
  for await (const { path, name } of filesIn(db.workspaceDir)) if (OF_WORKSPACE.test(name)) await remove(path, 1);
  for await (const { path, name } of filesIn(join(db.workspaceDir, RECOVERY_FOLDER))) if (OF_RECOVERY.test(name)) await remove(path, 1);
  for (const memory of MEMORIES) for await (const { path, name } of filesIn(join(db.workspaceDir, memory), true)) if (OF_MEMORY.test(name)) await remove(path, 30);
  for await (const { path, name } of filesIn(join(db.workspaceDir, INCOMING_FOLDER))) if (COMING.test(name)) await remove(path, 1);
  const known = db.sqlite.prepare("SELECT 1 FROM recordings WHERE attachment_id = ?");
  for await (const { path, name } of filesIn(join(db.workspaceDir, RECORDINGS_FOLDER))) {
    const id = RECORDING.exec(name)?.[1];
    if (id && !known.get(id)) await remove(path, 1, HEADER_BYTES);
  }
  return removed;
}
