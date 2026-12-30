import { constants, closeSync, fstatSync, lstatSync, openSync } from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { beginRun, endRun } from "@solum/core";
import { removeLeftSpeech } from "./nativeSpeechOwner.js";

/**
 * The daemon (not each CLI reader) owns one workspace at a time. The persistent
 * empty SQLite file is intentionally never unlinked: all contenders must lock
 * the same inode. The kernel releases the exclusive transaction on death.
 * This is local process coordination, not authentication or access control.
 */
export async function acquireDaemonWorkspace(workspace: string): Promise<() => void> {
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  const root = await realpath(workspace);
  const name = path.join(root, "daemon-ownership.sqlite");
  // Do not open a symlink or a non-regular file as a database. Its contents
  // are not used for data or ownership decisions.
  try {
    if (!lstatSync(name).isFile()) throw new Error("Daemon ownership file is not a regular file.");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const fd = openSync(name, constants.O_CREAT | constants.O_RDWR | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    if (!fstatSync(fd).isFile()) throw new Error("Daemon ownership file is not a regular file.");
  } finally {
    closeSync(fd);
  }

  const db = new DatabaseSync(name);
  try {
    db.exec("PRAGMA busy_timeout = 500; BEGIN EXCLUSIVE;");
  } catch (cause) {
    db.close();
    if (/busy|locked/i.test(String(cause))) throw new Error("Another daemon owns this workspace.", { cause });
    throw cause;
  }
  // A marker of this run in the workspace, so the next start can tell a clean stop from a kill or a crash (#190). A clean
  // exit (code 0) removes it as well, also when nobody calls the release: see `beginRun`.
  try {
    beginRun(root);
  } catch (error) {
    db.close();
    throw error;
  }
  // Nobody else has this workspace now, so what is there of a message that was spoken is from a run that was killed. One that cannot
  // be removed keeps nobody from starting: the list of what Solum has stored shows it.
  try { removeLeftSpeech(root); } catch { /* As above. */ }
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    endRun(root, process.pid);
    db.close();
  };
}
