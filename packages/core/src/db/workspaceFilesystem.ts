import { execFileSync } from "node:child_process";
import { lstatSync, realpathSync, statfsSync } from "node:fs";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";
import { findPowerShell, powerShellEnvironment } from "../security/windowsCredentialManager.js";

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

/** The database file and the SQLite files that live beside it. */
export const WORKSPACE_DATABASE_FILES = ["solum.db", "solum.db-wal", "solum.db-shm", "solum.db-journal"] as const;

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
  /** Returns the filesystem type of the path; the default uses fs.statfsSync on Linux and Windows (macOS has no usable type there). */
  statfs?: (path: string) => { type?: number | bigint } | undefined;
  /** Windows only: type of the drive that holds the path ("remote" for a mapped network drive); the default asks Windows for it. */
  driveType?: (path: string) => "fixed" | "remote" | "removable" | "unknown" | undefined;
  /**
   * macOS only: the filesystem type name for the path when the system reports it structurally ("apfs", "hfs", "nfs",
   * "smbfs"). The default asks `diskutil info -plist` for the volume's `FilesystemType`; when that gives nothing the
   * mount table below is used. (Darwin's `stat -f %T` is a file-type suffix, not a filesystem type.)
   */
  fsTypeName?: (path: string) => string | undefined;
  /**
   * macOS only: the native mount table (`/sbin/mount` output: lines of `<source> on <mount-point> (<type>, <options>)`).
   * The default reads `/sbin/mount`.
   */
  mountTable?: () => string | undefined;
}

/** f_type values of network or virtual filesystems (Linux magic.h, 9p, FUSE/virtiofs, macOS NFS). */
const NETWORK_MAGIC: Record<string, string> = {
  "0x6969": "NFS mount",
  "0x6e667364": "NFS mount",
  "0xfe534d42": "SMB/CIFS mount",
  "0xff534d42": "SMB/CIFS mount",
  "0x517b": "SMB mount",
  "0x65735546": "FUSE mount",
  "0x1021997": "9p mount",
  "0x564c": "NCP mount",
  "0x5346414f": "AFS mount",
  "0x6b414653": "AFS mount",
  "0xc36400": "Ceph mount",
  "0x73757245": "Coda mount",
};

/**
 * f_type values of filesystems that are known to be local. Anything else — an unusual filesystem, 0 (no type), an
 * invalid value — is `unknown`, never `local`: only positive evidence counts.
 */
const LOCAL_MAGIC: Record<string, string> = {
  "0xef53": "ext2/3/4", "0x1021994": "tmpfs", "0x58465342": "XFS", "0x9123683e": "Btrfs", "0x794c7630": "overlayfs",
  "0x2fc12fc1": "ZFS", "0xf2f52010": "F2FS", "0x52654973": "ReiserFS", "0x73717368": "SquashFS", "0x3153464a": "JFS",
  "0x5346544e": "NTFS", "0x2011bab0": "exFAT", "0x4d44": "FAT", "0x858458f6": "ramfs", "0x15013346": "UDF",
  "0x9660": "ISO 9660", "0xf932d85c": "eCryptfs", "0x4244": "HFS",
};

/** Filesystem names from the macOS mount table that are network filesystems. */
const DARWIN_NETWORK_TYPES = new Set(["nfs", "smbfs", "cifs", "afpfs", "webdav", "osxfuse", "macfuse", "macfuseosx", "fuse", "sshfs", "9p", "virtiofs", "ftp"]);
const DARWIN_LOCAL_TYPES = new Set(["apfs", "hfs", "exfat", "msdos", "ntfs", "udf", "udf_fs", "cd9660", "iso9660", "tmpfs", "devfs", "ufs"]);

const trimSlash = (path: string) => path.length > 1 ? path.replace(/\/+$/, "") : path;
const insidePosix = (path: string, root: string, foldCase: boolean) => {
  const p = foldCase ? path.toLowerCase() : path;
  const r = foldCase ? root.toLowerCase() : root;
  return p === r || p.startsWith(r === "/" ? "/" : `${r}/`);
};

function providerName(folder: string): string {
  const lower = folder.toLowerCase();
  if (lower.includes("onedrive")) return "OneDrive";
  if (lower.includes("sharepoint")) return "SharePoint";
  if (lower.includes("google")) return "Google Drive";
  if (lower.includes("dropbox")) return "Dropbox";
  if (lower.includes("icloud")) return "iCloud Drive";
  if (lower.includes("box")) return "Box";
  return folder;
}

/**
 * Sync services that name their folder in the home folder, including organization variants such as "OneDrive - Acme",
 * "OneDrive-Acme", "OneDrive for Business" and the environment folder names "OneDriveCommercial" / "OneDriveConsumer".
 */
const syncedFolderName = (name: string): string | undefined => {
  if (/^dropbox($|[-_ (])/i.test(name)) return "Dropbox";
  if (/^onedrive($|[-_ (]|(?:commercial|consumer|business|personal)$)/i.test(name)) return "OneDrive";
  if (/^google ?drive($|[-_ (])/i.test(name)) return "Google Drive";
  return undefined;
};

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
    const name = syncedFolderName(first);
    if (name) return { kind: "synced", reason: name };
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
  for (const key of ["OneDrive", "OneDriveConsumer", "OneDriveCommercial", "OneDriveBusiness"] as const) {
    const dir = env[key];
    if (dir && insideWin(p, win32.normalize(dir))) return { kind: "synced", reason: "OneDrive" };
  }
  const h = win32.normalize(home);
  if (insideWin(p, h)) {
    const first = p.slice(h.replace(/\\+$/, "").length).replace(/^\\+/, "").split("\\")[0] ?? "";
    const name = syncedFolderName(first);
    if (name) return { kind: "synced", reason: name };
  }
  return null;
}

const driveTypes = new Map<string, "fixed" | "remote" | "removable" | "unknown" | undefined>();

/** Asks Windows for the type of the drive letter (4 is a network drive). Cached per letter; undefined when it cannot ask. */
function windowsDriveTypeFromSystem(path: string): "fixed" | "remote" | "removable" | "unknown" | undefined {
  const letter = /^([A-Za-z]):/.exec(path.replace(/\//g, "\\"))?.[1]?.toUpperCase();
  if (!letter) return undefined;
  if (driveTypes.has(letter)) return driveTypes.get(letter);
  let answer: "fixed" | "remote" | "removable" | "unknown" | undefined;
  try {
    // The one of the system, also when the PATH does not lead there. It says the same numbers as the system, and loads no module for it.
    const tool = findPowerShell()!, out = execFileSync(tool, [
      "-NoProfile", "-NonInteractive", "-Command", `[int](New-Object IO.DriveInfo '${letter}').DriveType`,
    ], { env: powerShellEnvironment(tool), encoding: "utf8", timeout: 5000, windowsHide: true });
    const type = Number(out.trim());
    answer = type === 4 ? "remote" : type === 3 ? "fixed" : type === 2 ? "removable" : type === 5 ? "fixed" : Number.isFinite(type) ? "unknown" : undefined;
  } catch {
    answer = undefined;
  }
  driveTypes.set(letter, answer);
  return answer;
}

export interface MountEntry {
  mountPoint: string;
  type: string;
  options: string[];
}

/**
 * Reads the mount table of macOS (`/sbin/mount`): lines of "<source> on <mount-point> (<type>, <options>)" where the first
 * option is the filesystem type and local volumes carry "local". Also accepts the Linux /proc/mounts shape.
 *
 * A macOS line is `<source> on <mount-point> (<type>, <options>)` where the options are the final "(...)" with no
 * nested parentheses. Both a source (an NFS export path such as `server:/Research on /sub`) and a mount point (a
 * directory whose name ends with "on " followed by `/sub`, or a name with a legal trailing space such as
 * "/Volumes/Research ") can legally contain ` on /`. Every ` on /` in the line is therefore kept as a possible
 * delimiter (exact mount point, trailing spaces included); a path that matches several candidates is classified with
 * network winning over local, so an ambiguous reading never turns into a false `local`. Lines that match neither shape
 * are skipped rather than guessed.
 */
export function parseMountTable(text: string): MountEntry[] {
  const entries: MountEntry[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const mac = /^(.*) \(([^()]*)\)$/.exec(trimmed);
    if (mac) {
      const prefix = mac[1]!;
      const options = mac[2]!.split(",").map((option) => option.trim().toLowerCase()).filter(Boolean);
      let found = false;
      for (let at = prefix.indexOf(" on /"); at !== -1; at = prefix.indexOf(" on /", at + 1)) {
        const source = prefix.slice(0, at);
        const mountPoint = prefix.slice(at + " on ".length);
        if (!source || !mountPoint.startsWith("/")) continue;
        found = true;
        entries.push({ mountPoint, type: options[0] ?? "", options });
      }
      if (found) continue;
    }
    const fields = trimmed.split(/\s+/);
    if (fields.length >= 4 && fields[0]!.startsWith("/") && fields[1]!.startsWith("/")) {
      entries.push({ mountPoint: fields[1]!.replace(/\\040/g, " "), type: fields[2]!.toLowerCase(), options: fields[3]!.split(",").map((option) => option.toLowerCase()) });
    }
  }
  return entries;
}

/**
 * The filesystem type of the longest mount point that holds this path, or undefined when the table has none. When two
 * entries name the same longest mount point (e.g. an ambiguous line whose candidates land on an existing local mount),
 * the most conservative reading wins regardless of their order: known network, then unknown, then local, with the type
 * name as a deterministic tie-break.
 */
export function filesystemFromMountTable(text: string, path: string): { type: string; local?: boolean } | undefined {
  const target = posix.resolve(path);
  const matches: MountEntry[] = [];
  let longest = -1;
  for (const entry of parseMountTable(text)) {
    const mount = posix.resolve(entry.mountPoint);
    if (!(target === mount || target.startsWith(mount === "/" ? "/" : `${mount}/`))) continue;
    if (mount.length > longest) {
      longest = mount.length;
      matches.length = 0;
    }
    if (mount.length === longest) matches.push(entry);
  }
  if (!matches.length) return undefined;
  const rank = (entry: MountEntry) => {
    const type = entry.type.toLowerCase();
    if (DARWIN_NETWORK_TYPES.has(type)) return 3;
    if (entry.options.includes("local") || DARWIN_LOCAL_TYPES.has(type)) return 1;
    return 2; // an unrecognized type is more conservative than a local one
  };
  matches.sort((a, b) => rank(b) - rank(a) || a.type.localeCompare(b.type));
  const best = matches[0]!;
  return { type: best.type, ...(best.options.includes("local") && { local: true }) };
}

/** Classifies a filesystem type name that macOS reports directly ("apfs", "nfs", "smbfs"). */
function darwinFilesystemFromType(type: string): WorkspaceFilesystem {
  const lower = type.trim().toLowerCase();
  if (DARWIN_NETWORK_TYPES.has(lower)) return { kind: "network", reason: `${lower.toUpperCase()} mount` };
  if (DARWIN_LOCAL_TYPES.has(lower)) return { kind: "local", reason: `local filesystem (${lower})` };
  return { kind: "unknown", reason: `unrecognized filesystem type "${lower}"` };
}

function darwinFilesystemFromMounts(mounts: string, path: string): WorkspaceFilesystem | undefined {
  const found = filesystemFromMountTable(mounts, path);
  if (!found) return undefined;
  const type = found.type.toLowerCase();
  if (DARWIN_NETWORK_TYPES.has(type)) return { kind: "network", reason: `${type.toUpperCase()} mount` };
  // "local" on a volume is the mount table's own statement; apfs/hfs and friends are local types regardless.
  if (found.local || DARWIN_LOCAL_TYPES.has(type)) return { kind: "local", reason: `local filesystem (${type})` };
  return { kind: "unknown", reason: `unrecognized filesystem type "${type}"` };
}

/** `diskutil info -plist` names the filesystem type of the volume that holds a path (`FilesystemType`: apfs, hfs, exfat, …). */
function darwinTypeFromSystem(path: string): string | undefined {
  for (const binary of ["/usr/sbin/diskutil", "diskutil"]) {
    let out: string;
    try {
      out = execFileSync(binary, ["info", "-plist", path], { encoding: "utf8", timeout: 4000 });
    } catch (error) {
      // Not installed at this path: try the other name. Any other failure (the volume cannot be asked, a timeout) means
      // no structured answer, and the mount table is used.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      return undefined;
    }
    const match = /<key>FilesystemType<\/key>\s*<string>([^<]+)<\/string>/i.exec(out);
    const type = match?.[1]?.trim().toLowerCase();
    return type && /^[a-z0-9_]+$/.test(type) ? type : undefined;
  }
  return undefined;
}

function defaultDarwinMounts(): string | undefined {
  try {
    return execFileSync("/sbin/mount", [], { encoding: "utf8", timeout: 2000 });
  } catch {
    return undefined;
  }
}

/**
 * Whether the database sits somewhere that keeps files in sync or does not keep SQLite's locks. Network evidence (a UNC
 * path, a remote drive, a GVFS or network mount type) always wins over a sync-folder name, so an NFS mount inside a synced
 * folder or a mapped remote drive under OneDrive is still refused. Only a positively known local filesystem is `local`.
 */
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
  const candidates = [...new Set([resolveReal(path), path])];

  let winDriveTypes: ("fixed" | "remote" | "removable" | "unknown" | undefined)[] | undefined;
  if (platform === "win32") {
    for (const candidate of candidates) {
      if (isUnc(candidate)) return { kind: "network", reason: "UNC path" };
    }
    const driveType = probe.driveType ?? (platform === process.platform ? windowsDriveTypeFromSystem : undefined);
    // The canonical (resolved) path too: a link on a fixed drive can resolve to a mapped network drive, and that is the
    // drive the database really sits on.
    winDriveTypes = candidates.map((candidate) => {
      try { return driveType?.(candidate); } catch { return undefined; }
    });
    if (winDriveTypes.includes("remote")) return { kind: "network", reason: "mapped network drive" };
  } else {
    const onNativePlatform = platform === process.platform;
    const readType = probe.fsTypeName ?? (platform === "darwin" && onNativePlatform ? darwinTypeFromSystem : undefined);
    const readMounts = probe.mountTable ?? (platform === "darwin" && onNativePlatform ? defaultDarwinMounts : undefined);
    if (platform === "darwin" && !probe.statfs) {
      // macOS statfs has no usable filesystem type: prefer the structured type name (`diskutil info -plist`, cached per
      // path), and use the native mount table (read once) too. Network evidence from either one wins over a local answer
      // from the other, so a known network mount is never called local.
      let mounts: string | undefined;
      let mountsRead = false;
      const mountText = () => {
        if (!mountsRead) {
          mountsRead = true;
          try { mounts = readMounts?.() ?? undefined; } catch { mounts = undefined; }
        }
        return mounts;
      };
      const typeReadings = new Map<string, string | undefined>();
      const typeOf = (candidate: string): string | undefined => {
        if (!typeReadings.has(candidate)) {
          let value: string | undefined;
          try { value = readType?.(candidate)?.trim(); } catch { value = undefined; }
          typeReadings.set(candidate, value && /^[A-Za-z0-9_.+-]+$/.test(value) ? value : undefined);
        }
        return typeReadings.get(candidate);
      };
      const evidence = (candidate: string): WorkspaceFilesystem | undefined => {
        const typeName = typeOf(candidate);
        const fromType = typeName ? darwinFilesystemFromType(typeName) : undefined;
        const text = mountText();
        const fromMounts = text === undefined ? undefined : darwinFilesystemFromMounts(text, candidate);
        if (fromType?.kind === "network") return fromType;
        if (fromMounts?.kind === "network") return fromMounts;
        if (fromType?.kind === "local") return fromType;
        return fromMounts ?? fromType;
      };
      for (const candidate of candidates) {
        const found = evidence(candidate);
        if (found?.kind === "network") return found;
      }
      for (const candidate of candidates) {
        const synced = posixSynced(candidate, platform, home, env);
        if (synced) return synced;
      }
      for (const candidate of candidates) {
        const found = evidence(candidate);
        if (found) return found;
      }
      return { kind: "unknown", reason: "filesystem type could not be read" };
    }
    // GVFS mounts on Linux are network filesystems, whatever a sync-folder name in the path says.
    for (const candidate of candidates) {
      const synced = posixSynced(candidate, platform, home, env);
      if (synced?.kind === "network") return synced;
    }
  }

  // Filesystem type evidence: a network type always wins over a sync-folder name.
  let type: number | bigint | undefined;
  let unreadable = false;
  try {
    type = (probe.statfs ?? ((value: string) => statfsSync(value)))(path)?.type;
  } catch {
    type = undefined;
    unreadable = true;
  }
  const reading = filesystemMagic(type);
  if (reading.invalid) return { kind: "unknown", reason: "invalid filesystem type" };
  const magic = reading.magic;
  const name = magic === undefined ? undefined : NETWORK_MAGIC[`0x${magic.toString(16)}`];
  if (name) return { kind: "network", reason: name };

  if (platform !== "win32") {
    for (const candidate of candidates) {
      const synced = posixSynced(candidate, platform, home, env);
      if (synced) return synced;
    }
  } else {
    for (const candidate of candidates) {
      const synced = windowsSynced(candidate, home, env);
      if (synced) return synced;
    }
    // A remote drive already returned network above (for the given path and the resolved one). For local, only the
    // canonical (resolved) path counts: an original path on a fixed drive does not make a resolved path on an unknown
    // drive local.
    const canonicalDrive = winDriveTypes?.[0];
    if (canonicalDrive === "fixed" || canonicalDrive === "removable") return { kind: "local", reason: "local filesystem" };
  }

  if (unreadable || magic === undefined) return { kind: "unknown", reason: "filesystem type could not be read" };
  const localName = LOCAL_MAGIC[`0x${magic.toString(16)}`];
  if (localName) return { kind: "local", reason: "local filesystem" };
  return { kind: "unknown", reason: `unrecognized filesystem type 0x${magic.toString(16)}` };
}

/**
 * Names of the database or sidecar files that are symbolic links (lstat, never followed). SQLite would open the target,
 * which can be on a share or in a synced folder while the workspace folder itself looks local; the daemon refuses these.
 */
export function workspaceDatabaseLinks(workspaceDir: string): string[] {
  const links: string[] = [];
  for (const name of WORKSPACE_DATABASE_FILES) {
    try {
      if (lstatSync(join(workspaceDir, name)).isSymbolicLink()) links.push(name);
    } catch {
      // Not there yet, which is fine.
    }
  }
  return links;
}

/**
 * The 32-bit filesystem type a `statfs` result carries. A signed 32-bit negative value is read as its unsigned
 * two's-complement type (some platforms report it that way). Anything else — a fraction, NaN, infinity, or a value
 * outside the 32-bit range — is invalid: it never maps onto a known local type.
 */
function filesystemMagic(type: unknown): { magic?: number; invalid?: boolean } {
  if (type === undefined || type === null) return {};
  if (typeof type === "bigint") {
    if (type < -(1n << 31n) || type > 0xffffffffn) return { invalid: true };
    return { magic: Number(BigInt.asUintN(32, type)) };
  }
  if (typeof type !== "number" || !Number.isFinite(type) || !Number.isInteger(type)) return { invalid: true };
  if (type < -0x80000000 || type > 0xffffffff) return { invalid: true };
  return { magic: type < 0 ? type + 0x100000000 : type };
}
