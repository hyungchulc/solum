import { rmSync, writeFileSync } from "node:fs";
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

/**
 * A small copy of the configured backup folder next to the workspace, so a damaged solum.db (whose settings table cannot be
 * read) can still find the backups that the user configured. It holds only the folder path.
 */
export const BACKUP_FOLDER_POINTER_FILE = ".backup-folder";

export function backupFolderPointerPath(workspaceDir: string): string {
  return join(workspaceDir, BACKUP_FOLDER_POINTER_FILE);
}

export function rememberBackupFolder(workspaceDir: string, folder: string): void {
  const path = backupFolderPointerPath(workspaceDir);
  try {
    if (!folder || !isAbsolute(folder)) {
      rmSync(path, { force: true });
      return;
    }
    writeFileSync(path, JSON.stringify({ folder }) + "\n", { mode: 0o600 });
  } catch {
    // A read-only workspace or another owner of the file must not break the setting itself.
  }
}

export function readBackupFolder(workspaceDir: string): string | null {
  try {
    const parsed = JSON.parse(readFileSync(backupFolderPointerPath(workspaceDir), "utf8")) as { folder?: unknown };
    return typeof parsed?.folder === "string" && isAbsolute(parsed.folder) ? parsed.folder : null;
  } catch {
    return null;
  }
}
