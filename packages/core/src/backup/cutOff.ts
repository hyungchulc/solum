import { existsSync, mkdirSync, rmSync } from "node:fs";
import { lstat, readdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { OneDb } from "../db/oneDb.js";
import { locksFolder } from "../scheduler/jobLock.js";

type Workspace = Pick<OneDb, "dbPath" | "workspaceDir">;

/** What a backup is called until it is complete. The random part at the end is of one try alone. */
const UNFINISHED = /^\.solum-backup-\d{8}-\d{6}(?:-\d{1,3})?-[0-9a-f]{8}\.partial$/;
const NOTE = /^solum-backup-\d{8}-\d{6}(?:-\d{1,3})?-[0-9a-f]{8}\.partial$/;
const noteOf = (workspace: Workspace, folder: string) => join(locksFolder(workspace), basename(folder).slice(1));

/**
 * Notes in this workspace that a backup is being written into `folder`, before there is such a folder. The note is a file in `locks`
 * and not in the database, so no backup and no restored workspace on another computer has it: two computers can share a folder for
 * backups, and the id of the workspace too. Like a job's lock it is held until the returned function is called, and the system lets
 * go of it when the process ends. Called with false, it stays for `removeCutOff`.
 */
export function noteUnfinished(workspace: Workspace, folder: string): (gone: boolean) => void {
  const file = noteOf(workspace, folder);
  mkdirSync(locksFolder(workspace), { recursive: true });
  const note = new DatabaseSync(file);
  const end = (gone: boolean) => { note.close(); if (gone) rmSync(file, { force: true }); };
  try {
    note.exec("PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE; CREATE TABLE unfinished_backup (folder TEXT NOT NULL)");
    note.prepare("INSERT INTO unfinished_backup (folder) VALUES (?)").run(folder);
    note.exec("COMMIT; BEGIN IMMEDIATE");
  } catch (error) {
    end(true);
    throw error;
  }
  return end;
}

/**
 * Removes what backups of this workspace have left when they were cut off, wherever the folder for backups was then. One that is
 * being written stays, and so does the note about one on a disk that is not there. Nothing here is a reason to make no backup.
 */
export async function removeCutOff(workspace: Workspace): Promise<void> {
  for (const name of (await readdir(locksFolder(workspace)).catch(() => [])).filter((name) => NOTE.test(name))) {
    const file = join(locksFolder(workspace), name);
    let note: DatabaseSync | undefined, gone = false;
    try {
      note = new DatabaseSync(file);
      note.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");
      const written = note.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'unfinished_backup'").get() && note.prepare("SELECT folder FROM unfinished_backup").get();
      const folder = written?.folder;
      if (typeof folder === "string" && basename(folder) === `.${name}`) {
        await readdir(join(folder, ".."));
        const info = await lstat(folder).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
        if (info?.isDirectory()) await rm(folder, { recursive: true, force: true });
      }
      gone = true;
    } catch {
      // It is being written, or its disk is away. The next time looks again.
    } finally {
      note?.close();
    }
    if (gone) rmSync(file, { force: true });
  }
}

/** Unfinished backups in the folder that this workspace has no note about. Another computer could be writing one, so only the user can say. */
export async function unknownUnfinished(workspace: Workspace, folder: string): Promise<string[]> {
  return (await readdir(folder)).filter((name) => UNFINISHED.test(name) && !existsSync(noteOf(workspace, name))).sort();
}
