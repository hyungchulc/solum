import { execFileSync } from "node:child_process";
import { win32 } from "node:path";

/**
 * What the access control list (DACL) of one file says about other accounts on Windows, where files have no POSIX
 * modes. "private": only the current account, SYSTEM, Administrators and OWNER RIGHTS are allowed. "shared": another
 * account is allowed to read or change it. "unknown": the list could not be read, or no current account SID is known.
 */
export type FileRights = "private" | "shared" | "unknown";

/** Runs a Windows system program directly, without a shell. Injected in tests; the real programs are the default. */
export type AclRun = (program: string, args: string[]) => { status: number; stdout: string; stderr: string };

export interface WindowsAclOptions {
  /** `process.platform` by default. */
  platform?: NodeJS.Platform;
  /** Runs `icacls.exe` and `whoami.exe`. */
  run?: AclRun;
  /** Where Windows is installed; `SystemRoot` (or `windir`) from the environment by default. */
  systemRoot?: string;
  /** The SID of the account Solum runs as. Read through `whoami /user` when omitted. */
  userSid?: string;
}

/** Well-known Windows accounts that may read a private file. */
export const SYSTEM_SID = "S-1-5-18";
export const ADMINISTRATORS_SID = "S-1-5-32-544";
export const OWNER_RIGHTS_SID = "S-1-3-4";

const SID = /S-\d+-\d+(?:-\d+)+/i;
const TRUSTED_SIDS = new Set<string>([SYSTEM_SID, ADMINISTRATORS_SID, OWNER_RIGHTS_SID]);

function platformOf(options: WindowsAclOptions): NodeJS.Platform {
  return options.platform ?? process.platform;
}

/** A fixed program of the Windows installation, never found through PATH and never run through a shell. */
function systemProgram(name: string, options: WindowsAclOptions): string {
  const root = options.systemRoot ?? process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows";
  return win32.join(root, "System32", name);
}

function runProgram(program: string, args: string[]): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(program, args, { encoding: "utf8", timeout: 15_000, maxBuffer: 1024 * 1024, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    const failure = error as { status?: number | null; stdout?: string | Buffer; stderr?: string | Buffer };
    return typeof failure.status === "number"
      ? { status: failure.status, stdout: String(failure.stdout ?? ""), stderr: String(failure.stderr ?? "") }
      : { status: -1, stdout: "", stderr: "" };
  }
}

function runAclTool(name: string, args: string[], options: WindowsAclOptions) {
  return (options.run ?? runProgram)(systemProgram(name, options), args);
}

/** The SID of the account Solum runs as, read through `whoami /user`; undefined when Windows cannot say. */
export function currentUserSid(options: WindowsAclOptions = {}): string | undefined {
  if (platformOf(options) !== "win32") return undefined;
  const result = runAclTool("whoami.exe", ["/user", "/fo", "csv", "/nh"], options);
  return result.status === 0 ? result.stdout.match(SID)?.[0]?.toUpperCase() : undefined;
}

export interface AclEntry {
  sid: string;
  flags: string;
}

/**
 * The entries of `icacls <path> /sid`, whose principals are SIDs and so do not depend on the language of Windows.
 * The integrity label (`S-1-16-…`) is not part of the DACL and is left out.
 */
export function parseIcaclsSidOutput(output: string): AclEntry[] {
  const entries: AclEntry[] = [];
  for (const match of output.matchAll(/\*?(S-\d+-\d+(?:-\d+)+):((?:\([^)]*\))+)/gi)) {
    const sid = match[1]!.toUpperCase();
    if (sid.startsWith("S-1-16-")) continue;
    entries.push({ sid, flags: match[2]! });
  }
  return entries;
}

function readAcl(target: string, options: WindowsAclOptions): AclEntry[] | undefined {
  const result = runAclTool("icacls.exe", [target, "/sid"], options);
  return result.status === 0 ? parseIcaclsSidOutput(result.stdout) : undefined;
}

/** Entries that let somebody in: a deny or a "no access" entry grants nothing. */
function allowing(entries: readonly AclEntry[]): AclEntry[] {
  return entries.filter((entry) => !/\(DENY\)/i.test(entry.flags) && !/\(N\)/i.test(entry.flags));
}

/**
 * Reads the access list of a file or folder on Windows through `icacls <path> /sid`. A list counts as private when
 * only the current account (its SID), SYSTEM, Administrators and OWNER RIGHTS are allowed. On every other system it
 * answers "unknown" and runs nothing.
 */
export function inspectWindowsAcl(target: string, options: WindowsAclOptions = {}): FileRights {
  if (platformOf(options) !== "win32") return "unknown";
  const entries = readAcl(target, options);
  if (!entries) return "unknown";
  const allowed = allowing(entries);
  if (!allowed.length) return "unknown";
  const others = allowed.filter((entry) => !TRUSTED_SIDS.has(entry.sid));
  if (!others.length) return "private";
  const userSid = options.userSid?.toUpperCase() ?? currentUserSid(options);
  if (!userSid) return "unknown";
  return others.every((entry) => entry.sid === userSid) ? "private" : "shared";
}

/**
 * Restricts a folder on Windows to the current account, SYSTEM and Administrators, inherited by new files and
 * subfolders, as mode 700 does on macOS and Linux. Existing entries of other accounts are removed first. Answers true
 * only when the folder's access list is private afterwards, so a failure to set it fails closed.
 */
export function grantPrivateWindowsAcl(target: string, options: WindowsAclOptions = {}): boolean {
  if (platformOf(options) !== "win32") return true;
  const userSid = options.userSid?.toUpperCase() ?? currentUserSid(options);
  if (!userSid) return false;
  const allowed = new Set<string>([...TRUSTED_SIDS, userSid]);
  // Inherited entries go first; explicit entries of other accounts are removed next.
  if (runAclTool("icacls.exe", [target, "/inheritance:r", "/Q"], options).status !== 0) return false;
  const remaining = readAcl(target, options);
  if (!remaining) return false;
  const others = [...new Set(allowing(remaining).filter((entry) => !allowed.has(entry.sid)).map((entry) => entry.sid))];
  if (others.length && runAclTool("icacls.exe", [target, "/remove", ...others.map((sid) => `*${sid}`), "/Q"], options).status !== 0) return false;
  const managed = [SYSTEM_SID, ADMINISTRATORS_SID, userSid];
  const granted = runAclTool("icacls.exe", [target, ...managed.flatMap((sid) => ["/grant:r", `*${sid}:(OI)(CI)F`]), "/Q"], options);
  if (granted.status !== 0) return false;
  return inspectWindowsAcl(target, { ...options, userSid }) === "private";
}
