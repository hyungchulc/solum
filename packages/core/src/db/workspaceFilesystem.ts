import { realpathSync, statfsSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";

/**
 * Where the workspace database lives. SQLite in WAL mode needs the `-shm` index shared between processes and reliable file
 * locking; network filesystems do not always give either. Sync services copy solum.db and its sidecar files separately.
 */
export type WorkspaceFilesystemKind = "local" | "network" | "synced" | "unknown";

export interface WorkspaceFilesystem {
  kind: WorkspaceFilesystemKind;
  /** What was recognized, such as "Dropbox", "NFS mount" or "local filesystem". */
  reason: string;
}

/**
 * Everything outside this process that the classifier looks at, so it can be tested on any platform without a network or a
 * mounted drive. Omitted fields use the real system.
 */
export interface WorkspaceFilesystemProbe {
  platform?: NodeJS.Platform;
  homedir?: string;
  env?: Record<string, string | undefined>;
  /** Resolves symbolic links; the default uses fs.realpathSync on the running platform. */
  realpath?: (path: string) => string;
  /** Returns the filesystem type of the path; the default uses fs.statfsSync. */
  statfs?: (path: string) => { type?: number | bigint } | undefined;
  /** Windows only: type of the drive that holds the path ("remote" for a mapped network drive). */
  driveType?: (path: string) => "fixed" | "remote" | "removable" | "unknown" | undefined;
}

/** f_type values of network or virtual filesystems (Linux magic.h, 9p, FUSE/virtiofs, macOS NFS). */
const NETWORK_MAGIC: Record<string, string> = {
  "0x6969": "NFS mount",
  "0x6e667364": "NFS mount",
  "0xfe534d42": "SMB/CIFS mount",
  "0xff534d42": "SMB/CIFS mount",
  "0x517b": "SMB mount",
  "0x534d4253": "SMB mount",
  "0x65735546": "FUSE mount",
  "0x1021997": "9p mount",
  "0x564c": "NCP mount",
  "0x5346414f": "AFS mount",
  "0x6b414653": "AFS mount",
  "0xc36400": "Ceph mount",
  "0x73757245": "Coda mount",
  "0x52654973": "GlusterFS mount",
};

const trimSlash = (path: string) => path.length > 1 ? path.replace(/\/+$/, "") : path;
const insidePosix = (path: string, root: string, foldCase: boolean) => {
  const p = foldCase ? path.toLowerCase() : path;
  const r = foldCase ? root.toLowerCase() : root;
  return p === r || p.startsWith(r === "/" ? "/" : `${r}/`);
};

function providerName(folder: string): string {
  const lower = folder.toLowerCase();
  if (lower.includes("onedrive")) return "OneDrive";
  if (lower.includes("google")) return "Google Drive";
  if (lower.includes("dropbox")) return "Dropbox";
  if (lower.includes("icloud")) return "iCloud Drive";
  if (lower.includes("box")) return "Box";
  return folder;
}

function posixSynced(path: string, platform: NodeJS.Platform, home: string, env: Record<string, string | undefined>): WorkspaceFilesystem | null {
  const fold = platform === "darwin";
  const p = trimSlash(posix.resolve(path));
  const h = trimSlash(posix.resolve(home));
  const under = (root: string) => insidePosix(p, root, fold);

  if (platform === "darwin") {
    const mobile = posix.join(h, "Library", "Mobile Documents");
    if (under(mobile)) return { kind: "synced", reason: "iCloud Drive" };
    const cloud = posix.join(h, "Library", "CloudStorage");
    if (under(cloud)) {
      const rest = p.slice(cloud.length).replace(/^\/+/, "");
      const folder = rest.split("/")[0] ?? "";
      const provider = folder ? providerName(folder) : "CloudStorage";
      return { kind: "synced", reason: provider === "CloudStorage" ? "CloudStorage folder" : `${provider} (CloudStorage)` };
    }
  }
  if (under(h)) {
    const first = p.slice(h.length).replace(/^\/+/, "").split("/")[0] ?? "";
    if (/^dropbox($| |\()/i.test(first)) return { kind: "synced", reason: "Dropbox" };
    if (/^onedrive($| |\()/i.test(first)) return { kind: "synced", reason: "OneDrive" };
    if (/^google ?drive($| |\()/i.test(first)) return { kind: "synced", reason: "Google Drive" };
  }
  if (platform === "linux") {
    const xdg = env.XDG_RUNTIME_DIR;
    if (xdg && under(posix.join(posix.resolve(xdg), "gvfs"))) return { kind: "network", reason: "GVFS mount" };
    if (/^\/run\/user\/[^/]+\/gvfs(\/|$)/.test(p)) return { kind: "network", reason: "GVFS mount" };
  }
  return null;
}

const winLower = (path: string) => path.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
const insideWin = (path: string, root: string) => {
  const p = winLower(path), r = winLower(root);
  return p === r || p.startsWith(`${r}\\`);
};
const isUnc = (path: string) => {
  const p = path.replace(/\//g, "\\");
  if (/^\\\\\?\\UNC\\/i.test(p)) return true;
  // \\server\share is UNC; \\?\C:\... and \\.\device are not.
  return /^\\\\/.test(p) && !/^\\\\[?.]\\/i.test(p);
};

function windowsSynced(path: string, home: string, env: Record<string, string | undefined>): WorkspaceFilesystem | null {
  const p = win32.normalize(path.replace(/\//g, "\\"));
  for (const key of ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"] as const) {
    const dir = env[key];
    if (dir && insideWin(p, win32.normalize(dir))) return { kind: "synced", reason: "OneDrive" };
  }
  const h = win32.normalize(home);
  if (insideWin(p, h)) {
    const first = p.slice(h.replace(/\\+$/, "").length).replace(/^\\+/, "").split("\\")[0] ?? "";
    if (/^dropbox($| |\()/i.test(first)) return { kind: "synced", reason: "Dropbox" };
    if (/^onedrive($| |\()/i.test(first)) return { kind: "synced", reason: "OneDrive" };
    if (/^google ?drive($| |\()/i.test(first)) return { kind: "synced", reason: "Google Drive" };
  }
  return null;
}

/** Whether the database sits somewhere that keeps files in sync or does not keep SQLite's locks. */
export function workspaceFilesystem(path: string, probe: WorkspaceFilesystemProbe = {}): WorkspaceFilesystem {
  const platform = probe.platform ?? process.platform;
  const home = probe.homedir ?? homedir();
  const env = probe.env ?? process.env;
  const resolveReal = (value: string): string => {
    if (probe.realpath) {
      try { return probe.realpath(value); } catch { return value; }
    }
    // A path for another platform cannot be resolved on this one; the caller's fixture is used as it is.
    if (platform === process.platform) {
      try { return realpathSync(value); } catch { return value; }
    }
    return value;
  };
  const candidates = [resolveReal(path), path];

  if (platform === "win32") {
    for (const candidate of candidates) {
      if (isUnc(candidate)) return { kind: "network", reason: "UNC path" };
    }
    for (const candidate of candidates) {
      const synced = windowsSynced(candidate, home, env);
      if (synced) return synced;
    }
    const drive = probe.driveType?.(path);
    if (drive === "remote") return { kind: "network", reason: "mapped network drive" };
  } else {
    for (const candidate of candidates) {
      const synced = posixSynced(candidate, platform, home, env);
      if (synced) return synced;
    }
  }

  let type: number | bigint | undefined;
  try {
    type = (probe.statfs ?? ((value: string) => statfsSync(value)))(path)?.type;
  } catch {
    type = undefined;
  }
  if (type === undefined || type === null) return { kind: "unknown", reason: "filesystem type could not be read" };
  let magic: number;
  try {
    magic = Number(BigInt.asUintN(32, typeof type === "bigint" ? type : BigInt(numberOf(type))));
  } catch {
    return { kind: "unknown", reason: "filesystem type could not be read" };
  }
  const name = NETWORK_MAGIC[`0x${magic.toString(16)}`];
  return name ? { kind: "network", reason: name } : { kind: "local", reason: "local filesystem" };
}

function numberOf(value: number): number {
  if (!Number.isFinite(value)) throw new TypeError("Invalid filesystem type");
  return Math.trunc(value);
}
