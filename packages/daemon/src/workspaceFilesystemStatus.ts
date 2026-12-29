import { workspaceDatabaseLinks, workspaceFilesystem, type WorkspaceFilesystem } from "@solum/core";

/** Explicit acceptance of the risk of running SQLite's WAL on a network filesystem. */
export const ALLOW_NETWORK_WORKSPACE_ENV = "SOLUM_ALLOW_NETWORK_WORKSPACE";

/** What the daemon and the app know about where the workspace lives (#242). */
export interface WorkspaceFilesystemState extends WorkspaceFilesystem {
  /** Present for a synced, network or unknown folder; shown in the app as long as the workspace is there. */
  warning?: string;
  /** The user set SOLUM_ALLOW_NETWORK_WORKSPACE=1 and the daemon started on a network filesystem anyway. */
  override?: boolean;
}

export interface WorkspaceFilesystemCheckOptions {
  classify?: (path: string) => WorkspaceFilesystem;
  /** Returns which of solum.db and its sidecars are symbolic links. */
  databaseLinks?: (path: string) => string[];
  env?: Record<string, string | undefined>;
  warn?: (message: string) => void;
}

/**
 * Classifies the workspace folder. A network filesystem is refused before anything opens the database, unless the user set
 * SOLUM_ALLOW_NETWORK_WORKSPACE=1. A synced folder is allowed with a warning that stays in the context and in
 * /api/bootstrap; an unknown filesystem type is treated the same way, because it is not known to be local. A database or
 * sidecar file that is a symbolic link is refused: SQLite would open the target, which can be on a share while the folder
 * itself looks local.
 */
export function checkWorkspaceFilesystem(workspaceDir: string, options: WorkspaceFilesystemCheckOptions = {}): WorkspaceFilesystemState {
  const links = (options.databaseLinks ?? workspaceDatabaseLinks)(workspaceDir);
  if (links.length) {
    const names = links.join(", ");
    throw new Error(
      `Solum will not open the workspace at ${workspaceDir}: ${names} ${links.length === 1 ? "is a symbolic link" : "are symbolic links"}. ` +
      "SQLite would open the file the link leads to, which can be on a network or synced drive. Move the real database into the workspace and remove the link.",
    );
  }
  const filesystem = (options.classify ?? workspaceFilesystem)(workspaceDir);
  const env = options.env ?? process.env;
  const warn = options.warn ?? ((message: string) => console.warn(message));
  if (filesystem.kind === "network") {
    if (env[ALLOW_NETWORK_WORKSPACE_ENV] !== "1") {
      throw new Error(
        `Solum will not open the workspace at ${workspaceDir}: it is on a ${filesystem.reason}, a network filesystem. ` +
        "SQLite's WAL mode needs shared memory and reliable locks that network filesystems do not guarantee, so the database can be corrupted. " +
        `Move the workspace to a local disk. To accept the risk anyway, set ${ALLOW_NETWORK_WORKSPACE_ENV}=1.`,
      );
    }
    const warning =
      `Warning: the workspace at ${workspaceDir} is on a ${filesystem.reason}, a network filesystem. ` +
      `SQLite's WAL mode can be corrupted there; ${ALLOW_NETWORK_WORKSPACE_ENV}=1 overrides this protection.`;
    warn(warning);
    return { ...filesystem, warning, override: true };
  }
  if (filesystem.kind === "synced") {
    const warning =
      `Warning: the workspace at ${workspaceDir} is in ${filesystem.reason}, which a sync service keeps in sync. ` +
      "The service can copy solum.db and its -wal/-shm files at different moments and corrupt the database. " +
      "Move the workspace to a local folder; Solum's backups already work with an external folder.";
    warn(warning);
    return { ...filesystem, warning };
  }
  if (filesystem.kind === "unknown") {
    const warning =
      `Warning: Solum could not determine the filesystem type of the workspace at ${workspaceDir} (${filesystem.reason}). ` +
      "If it is on a network or synced drive, move the workspace to a local disk. Solum's backups already work with an external folder.";
    warn(warning);
    return { ...filesystem, warning };
  }
  return filesystem;
}
