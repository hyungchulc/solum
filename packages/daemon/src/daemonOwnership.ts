import { constants, closeSync, fstatSync, lstatSync, openSync } from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { beginRun, endRun, keepAlive } from "@solum/core";

/** How exactly the next start can tell when this run was ended by force. */
const ALIVE_MS = 60_000;

/** For a start of the app: the solumd of an app that has just gone may still be ending (#725). */
export interface LockPatience { ms: number; waiting: () => void; stopped: () => boolean }

/**
 * The daemon (not each CLI reader) owns one workspace at a time. The persistent
 * empty SQLite file is intentionally never unlinked: all contenders must lock
 * the same inode. The kernel releases the exclusive transaction on death.
 * This is local process coordination, not authentication or access control.
 */
export async function acquireDaemonWorkspace(workspace: string, patience?: LockPatience): Promise<() => void> {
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

  const db = new DatabaseSync(name), until = performance.now() + (patience?.ms ?? 0);
  for (;;) {
    try {
      db.exec("PRAGMA busy_timeout = 500; BEGIN EXCLUSIVE;");
      break;
    } catch (cause) {
      const held = /busy|locked/i.test(String(cause));
      if (held && patience && !patience.stopped() && performance.now() < until) {
        patience.waiting();
        await sleep(100);
        continue;
      }
      db.close();
      if (held) throw new Error("Another daemon owns this workspace.", { cause });
      throw cause;
    }
  }
  // A marker of this run in the workspace, so the next start can tell a clean stop from a kill or a crash (#190). A clean
  // exit (code 0) removes it as well, also when nobody calls the release: see `beginRun`.
  try {
    beginRun(root);
  } catch (error) {
    db.close();
    throw error;
  }
  const alive = setInterval(() => keepAlive(root), ALIVE_MS);
  alive.unref();
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    clearInterval(alive);
    endRun(root, process.pid);
    db.close();
  };
}
