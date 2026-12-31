import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { OneDb } from "../db/oneDb.js";
import { assessWindowsAcl, type WindowsAclAssessment, type WindowsAclRights } from "./windowsAclPolicy.js";
import { findPowerShell, powerShellEnvironment } from "./windowsCredentialManager.js";

/**
 * Reads who may open some files, from the very bytes that Windows keeps about each (`GetNamedSecurityInfo`), and not from the words of
 * `icacls` or the tidied list of `Get-Acl`, which leave things out (#239). It is fixed and changes nothing. The paths come in as JSON, and
 * what goes out are numbers and the ids of accounts. A file that only leads to another one is marked, because its own list says nothing.
 */
const SCRIPT = `
$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'
Add-Type -TypeDefinition @'
using System; using System.ComponentModel; using System.Runtime.InteropServices;
public static class SolumAcl {
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
  static extern uint GetNamedSecurityInfoW(string name, int type, uint what, IntPtr owner, IntPtr group, IntPtr dacl, IntPtr sacl, out IntPtr descriptor);
  [DllImport("advapi32.dll", ExactSpelling = true)] static extern uint GetSecurityDescriptorLength(IntPtr descriptor);
  [DllImport("kernel32.dll", ExactSpelling = true)] static extern IntPtr LocalFree(IntPtr memory);
  public static byte[] Read(string path) {
    IntPtr descriptor;
    uint error = GetNamedSecurityInfoW(path, 1, 5, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, out descriptor);
    if (error != 0) throw new Win32Exception((int)error);
    try { byte[] all = new byte[GetSecurityDescriptorLength(descriptor)]; Marshal.Copy(descriptor, all, 0, all.Length); return all; } finally { LocalFree(descriptor); }
  }
}
'@
$paths = ConvertFrom-Json (New-Object IO.StreamReader([Console]::OpenStandardInput(), (New-Object Text.UTF8Encoding $false))).ReadToEnd()
$files = @(foreach ($path in $paths) {
  try {
    $is = [IO.File]::GetAttributes($path)
    $about = New-Object Security.AccessControl.RawSecurityDescriptor -ArgumentList ([byte[]][SolumAcl]::Read($path)), 0
    $list = $about.DiscretionaryAcl
    @{ folder = [bool]([int]$is -band 16); link = [bool]([int]$is -band 1024); owner = [string]$about.Owner; given = [bool]([int]$about.ControlFlags -band 4); empty = ($null -eq $list)
       aces = @(foreach ($ace in $list) { @{ type = [int]$ace.AceType; flags = [int]$ace.AceFlags; mask = [long]$ace.AccessMask; sid = [string]$ace.SecurityIdentifier } }) }
  } catch { @{} }
})
[Console]::Out.Write((ConvertTo-Json -Compress -Depth 5 @{ user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; files = $files }))
`;
const READ_MS = 20_000;

type Said = { user?: unknown; files?: { folder?: unknown; link?: unknown; owner?: unknown; given?: unknown; empty?: unknown; aces?: { type?: unknown; flags?: unknown; mask?: unknown; sid?: unknown }[] }[] };
/** What was said about each path, by the rules of `windowsAclPolicy.ts`. Whatever is not as it should be is unknown there. */
export function assessAnswer(answer: string, paths: number): WindowsAclAssessment[] {
  let said: Said | null = {};
  try { said = JSON.parse(answer) as Said | null; } catch { /* Nothing is known. */ }
  return Array.from({ length: paths }, (_, at) => {
    const file = said?.files?.length === paths ? said.files[at] : undefined;
    return assessWindowsAcl(file && Array.isArray(file.aces) && {
      kind: file.folder === true ? "directory" : "file", currentUserSid: said!.user, ownerSid: file.owner, complete: file.link === false,
      dacl: file.given !== true ? "absent" : file.empty === true ? "null" : "present",
      // Only these two kinds say plainly who may do what. .NET gives the mask with a sign.
      aces: file.aces.map(({ type, flags, mask, sid }) => ({ type: type === 0 ? "allow" : type === 1 ? "deny" : "other", flags, mask: typeof mask === "number" ? mask >>> 0 : mask, sid })),
    });
  });
}

/** Whether other accounts can open these files, in the moment of the question. Unknown where Windows does not say it. */
export function windowsRights(paths: readonly string[], powershell = findPowerShell()): Promise<WindowsAclAssessment[]> {
  return new Promise((resolve) => {
    const none = () => resolve(assessAnswer("", paths.length));
    if (!powershell) return none();
    const child = execFile(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(SCRIPT, "utf16le").toString("base64")], { cwd: dirname(powershell), env: powerShellEnvironment(powershell), timeout: READ_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => { if (error) none(); else resolve(assessAnswer(stdout, paths.length)); });
    child.stdin!.on("error", () => {}).end(JSON.stringify(paths));
  });
}

/** Of several files together: one that others can open is enough. */
export const worstRights = (all: readonly WindowsAclAssessment[]): WindowsAclRights =>
  all.some(({ rights }) => rights === "shared") ? "shared" : !all.length || all.some(({ rights }) => rights === "unknown") ? "unknown" : "private";

/** Of a workspace: the folder itself, and the files of its database that are there. It is one question, because each takes a second or more. */
export async function workspaceRights(workspace: string, powershell?: string): Promise<{ folder: WindowsAclRights; database: WindowsAclRights }> {
  const files = ["solum.db", "solum.db-wal", "solum.db-shm"].map((name) => join(workspace, name)).filter((path) => existsSync(path));
  const [folder, ...database] = await windowsRights([workspace, ...files], powershell);
  return { folder: worstRights([folder!]), database: worstRights(database) };
}

/** What a start on Windows does not wait for: until this has an answer, the rights of an open database are unknown. */
export async function lookAtRights(db: OneDb, powershell?: string): Promise<void> {
  db.rights = (await workspaceRights(db.workspaceDir, powershell)).database;
}
