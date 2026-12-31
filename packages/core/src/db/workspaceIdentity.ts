import { closeSync, existsSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { replaceFileSync } from "../replaceFile.js";

/**
 * The identity of this workspace kept beside the database, so a damaged solum.db (whose settings table cannot be read) can
 * still prove which backups are its own. It holds the workspace id (the same one that every backup manifest carries) and the
 * canonical folder of the workspace. Like `.backup-folder`, it is Solum's own file, not a setting of the database.
 */
export const WORKSPACE_IDENTITY_FILE = ".workspace-identity";

export interface WorkspaceIdentity {
  workspaceId: string;
  /** The canonical (real) path of the workspace folder this id was pinned for. */
  folder: string;
}

export function workspaceIdentityPath(workspaceDir: string): string {
  return join(workspaceDir, WORKSPACE_IDENTITY_FILE);
}

/** The real path of the workspace folder, or the resolved path when it does not exist. */
export function canonicalWorkspaceFolder(workspaceDir: string): string {
  try { return realpathSync(workspaceDir); } catch { return resolve(workspaceDir); }
}

/**
 * Pins the workspace id beside the workspace. The write is Solum's own and atomic: a new file is written and flushed, then
 * renamed over the name. A symbolic link already at that name is replaced, never written through.
 */
export function pinWorkspaceIdentity(workspaceDir: string, workspaceId: string): void {
  if (!workspaceId) return;
  const target = workspaceIdentityPath(workspaceDir);
  // A random name created exclusively (wx): a symbolic link or file placed at the temporary name by someone else makes the
  // write fail instead of being written through or over.
  const tmp = `${target}.${randomUUID()}.tmp`;
  try {
    const identity: WorkspaceIdentity = { workspaceId, folder: canonicalWorkspaceFolder(workspaceDir) };
    writeFileSync(tmp, JSON.stringify(identity) + "\n", { flag: "wx", mode: 0o600 });
    const fd = openSync(tmp, "r+");
    try { fsyncSync(fd); } finally { closeSync(fd); }
    replaceFileSync(tmp, target);
    try {
      const dir = openSync(dirname(target), "r");
      try { fsyncSync(dir); } finally { closeSync(dir); }
    } catch { /* Some filesystems cannot flush a folder. */ }
  } catch {
    try { rmSync(tmp, { force: true }); } catch { /* nothing to clean */ }
  }
}

/**
 * The pinned identity of the workspace, or null when it is missing, is a symbolic link or another kind of file, or does not
 * name a workspace id and folder. Never follows a link.
 */
export function readWorkspaceIdentity(workspaceDir: string): WorkspaceIdentity | null {
  const target = workspaceIdentityPath(workspaceDir);
  try {
    const info = lstatSync(target);
    if (!info.isFile() || info.isSymbolicLink()) return null;
    const parsed = JSON.parse(readFileSync(target, "utf8")) as { workspaceId?: unknown; folder?: unknown };
    if (typeof parsed?.workspaceId !== "string" || !parsed.workspaceId.trim()) return null;
    if (typeof parsed?.folder !== "string" || !parsed.folder.trim()) return null;
    return { workspaceId: parsed.workspaceId, folder: parsed.folder };
  } catch {
    return null;
  }
}

/** True when the identity file is there at all (used only to tell "never pinned" from "pinned for another folder"). */
export function hasWorkspaceIdentityFile(workspaceDir: string): boolean {
  return existsSync(workspaceIdentityPath(workspaceDir));
}

/** A positively pinned identity for this actual workspace folder, not a claim made by a backup. */
export function pinnedWorkspaceId(workspaceDir: string): string | undefined {
  const pin = readWorkspaceIdentity(workspaceDir);
  return pin && canonicalWorkspaceFolder(pin.folder) === canonicalWorkspaceFolder(workspaceDir) ? pin.workspaceId : undefined;
}
