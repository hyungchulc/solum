import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, isAbsolute, join } from "node:path";
import { replaceFileSync } from "../replaceFile.js";

/**
 * A small copy of the configured backup folder next to the workspace, so a damaged solum.db (whose settings table cannot be
 * read) can still find the backups that the user configured. It holds only the folder path.
 */
export const BACKUP_FOLDER_POINTER_FILE = ".backup-folder";

export function backupFolderPointerPath(workspaceDir: string): string {
  return join(workspaceDir, BACKUP_FOLDER_POINTER_FILE);
}

/**
 * Writes the remembered folder as Solum's own file: a new file is created, flushed and renamed over the name, so a symbolic
 * link at that name is replaced and never followed, and a stop in the middle leaves the old pointer or none.
 */
export function rememberBackupFolder(workspaceDir: string, folder: string): void {
  const path = backupFolderPointerPath(workspaceDir);
  if (!folder || !isAbsolute(folder)) {
    try { rmSync(path, { force: true }); } catch { /* nothing to remove */ }
    return;
  }
  // A random name created exclusively (wx): a symbolic link or file placed at the temporary name by someone else makes the
  // write fail instead of being written through or over.
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify({ folder }) + "\n", { flag: "wx", mode: 0o600 });
    const fd = openSync(tmp, "r+");
    try { fsyncSync(fd); } finally { closeSync(fd); }
    replaceFileSync(tmp, path);
    try {
      const dir = openSync(dirname(path), "r");
      try { fsyncSync(dir); } finally { closeSync(dir); }
    } catch { /* Some filesystems cannot flush a folder. */ }
  } catch {
    try { rmSync(tmp, { force: true }); } catch { /* nothing to clean */ }
  }
}

/** Reads the remembered folder. A symbolic link or anything else that is not Solum's own file is ignored. */
export function readBackupFolder(workspaceDir: string): string | null {
  const path = backupFolderPointerPath(workspaceDir);
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.isSymbolicLink()) return null;
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { folder?: unknown };
    return typeof parsed?.folder === "string" && isAbsolute(parsed.folder) ? parsed.folder : null;
  } catch {
    return null;
  }
}
