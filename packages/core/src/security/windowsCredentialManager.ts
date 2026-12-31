import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, closeSync, constants, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { Stats } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { replaceFileSync } from "../replaceFile.js";
import { setTimeout as sleep } from "node:timers/promises";
import { keychainAccount, type SecretVault } from "./keychain.js";
import { askProgram, StoreRefused, type StoreRun } from "./passwordGate.js";

/** Runs Windows PowerShell for one Credential Manager request. Injected in tests; it never goes through a shell. */
export type PowerShellRun = StoreRun;

/** The name of every item Solum writes in Windows Credential Manager (generic credential target name prefix). */
export const CREDENTIAL_TARGET_PREFIX = "com.solum.credentials/";
/** `CRED_MAX_CREDENTIAL_BLOB_SIZE` (5 * 512) in wincred.h: the largest CredentialBlob of a generic credential. */
export const MAX_BLOB = 5 * 512;
/** Nothing that Solum saves is longer than this, as in the macOS keychain vault. */
const MAX_VALUE = 256 * 1024;
/** A nonce of 12 bytes goes before what is encrypted, and a tag of 16 after it. */
const NONCE = 12, TAG = 16;
/** An encrypted long value in the index folder: `<account>.<version>.sealed`; the credential holds `v3:<version>:<key>`. */
const SEALED = /^(.+)\.([0-9a-f]{16})\.sealed$/, SEALED_BY = /^v3:([0-9a-f]{16}):([A-Za-z0-9+/]{43}=)$/;
const ACCOUNT = /^[a-z0-9]{24}-[A-Za-z0-9_.-]+$/;
/** The index of what this workspace stored in the OS keyring; shared with the Linux Secret Service vault. Never a secret. */
const INDEX = ".solum-keyring";
const LOCK_WAIT_MS = 5_000;
const SQLITE_BUSY = 5;
const NO_FOLLOW = (constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
const TIMEOUT_MS = 30_000;

/**
 * Fixed PowerShell program that calls the Credential Manager through advapi32 (CredReadW / CredWriteW / CredDeleteW).
 * It carries no secret or item name: the request arrives as JSON on stdin and the answer is written as JSON on
 * stdout, both as UTF-8 bytes on the standard streams, so nothing depends on the console code page. Only the fixed
 * script is on the command line (base64, UTF-16LE, for `-EncodedCommand`). It is written for Windows PowerShell 5.1
 * (C# 5 for Add-Type).
 */
const SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  // Otherwise it can report on stderr how the loading of its own modules goes, and anything there counts as a failure.
  "$ProgressPreference = 'SilentlyContinue'",
  "$utf8 = New-Object System.Text.UTF8Encoding($false)",
  "$outStream = [Console]::OpenStandardOutput()",
  "$writer = New-Object System.IO.StreamWriter($outStream, $utf8)",
  "$writer.AutoFlush = $true",
  "try {",
  "  $source = @'",
  "using System;",
  "using System.Runtime.InteropServices;",
  "public static class SolumCred {",
  "  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]",
  "  public struct CREDENTIAL {",
  "    public uint Flags;",
  "    public uint Type;",
  "    public string TargetName;",
  "    public string Comment;",
  "    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;",
  "    public uint CredentialBlobSize;",
  "    public IntPtr CredentialBlob;",
  "    public uint Persist;",
  "    public uint AttributeCount;",
  "    public IntPtr Attributes;",
  "    public string TargetAlias;",
  "    public string UserName;",
  "  }",
  "  [DllImport(\"advapi32.dll\", EntryPoint = \"CredReadW\", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]",
  "  [return: MarshalAs(UnmanagedType.Bool)]",
  "  public static extern bool CredRead(string target, uint type, uint flags, out IntPtr credential);",
  "  [DllImport(\"advapi32.dll\", EntryPoint = \"CredWriteW\", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]",
  "  [return: MarshalAs(UnmanagedType.Bool)]",
  "  public static extern bool CredWrite(ref CREDENTIAL credential, uint flags);",
  "  [DllImport(\"advapi32.dll\", EntryPoint = \"CredDeleteW\", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]",
  "  [return: MarshalAs(UnmanagedType.Bool)]",
  "  public static extern bool CredDelete(string target, uint type, uint flags);",
  "  [DllImport(\"advapi32.dll\", ExactSpelling = true)]",
  "  public static extern void CredFree(IntPtr buffer);",
  "  public static string Read(string target) {",
  "    IntPtr ptr;",
  "    if (!CredRead(target, 1, 0, out ptr)) {",
  "      int err = Marshal.GetLastWin32Error();",
  "      if (err == 1168) return null;",
  "      throw new System.ComponentModel.Win32Exception(err);",
  "    }",
  "    try {",
  "      CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(ptr, typeof(CREDENTIAL));",
  "      byte[] blob = new byte[(int)c.CredentialBlobSize];",
  "      if (c.CredentialBlobSize > 0) Marshal.Copy(c.CredentialBlob, blob, 0, (int)c.CredentialBlobSize);",
  "      return Convert.ToBase64String(blob);",
  "    } finally {",
  "      CredFree(ptr);",
  "    }",
  "  }",
  "  public static void Write(string target, string comment, string base64) {",
  "    byte[] blob = Convert.FromBase64String(base64);",
  "    IntPtr data = Marshal.AllocHGlobal(blob.Length > 0 ? blob.Length : 1);",
  "    try {",
  "      if (blob.Length > 0) Marshal.Copy(blob, 0, data, blob.Length);",
  "      CREDENTIAL c = new CREDENTIAL();",
  "      c.Type = 1;",
  "      c.TargetName = target;",
  "      c.Comment = comment;",
  "      c.CredentialBlobSize = (uint)blob.Length;",
  "      c.CredentialBlob = data;",
  "      c.Persist = 2;",
  "      c.UserName = \"Solum\";",
  "      if (!CredWrite(ref c, 0)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());",
  "    } finally {",
  "      Marshal.FreeHGlobal(data);",
  "    }",
  "  }",
  "  public static bool Delete(string target) {",
  "    if (CredDelete(target, 1, 0)) return true;",
  "    int err = Marshal.GetLastWin32Error();",
  "    if (err == 1168) return false;",
  "    throw new System.ComponentModel.Win32Exception(err);",
  "  }",
  "}",
  "'@",
  "  Add-Type -TypeDefinition $source -Language CSharp",
  "  $reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8)",
  "  $raw = $reader.ReadToEnd()",
  "  $req = ConvertFrom-Json $raw",
  "  $answer = @{ ok = $true }",
  "  switch ([string]$req.op) {",
  "    'ping' { $answer.op = 'ping' }",
  "    'get' {",
  "      $value = [SolumCred]::Read([string]$req.target)",
  "      if ($null -eq $value) { $answer.found = $false } else { $answer.found = $true; $answer.data = $value }",
  "    }",
  "    'set' { [SolumCred]::Write([string]$req.target, [string]$req.comment, [string]$req.data) }",
  "    'delete' { $answer.deleted = [SolumCred]::Delete([string]$req.target) }",
  "    default { throw 'unknown request' }",
  "  }",
  "  $writer.Write(($answer | ConvertTo-Json -Compress))",
  "} catch {",
  "  $code = 0",
  "  if ($_.Exception.InnerException -is [System.ComponentModel.Win32Exception]) { $code = $_.Exception.InnerException.NativeErrorCode }",
  "  elseif ($_.Exception -is [System.ComponentModel.Win32Exception]) { $code = $_.Exception.NativeErrorCode }",
  "  $message = ([string]$_.Exception.Message) -replace '[^\\x20-\\x7E]', '?'",
  "  $writer.Write((@{ ok = $false; code = $code; message = $message } | ConvertTo-Json -Compress))",
  "  exit 1",
  "} finally {",
  "  $writer.Flush()",
  "}",
].join("\n");

/** The fixed arguments every request is run with; no secret or item name is ever in them. */
const PS_ARGS = ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(SCRIPT, "utf16le").toString("base64")];

/** Windows PowerShell 5.1, which ships with Windows, under SystemRoot; undefined where there is none. */
export function findPowerShell(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const root = env.SystemRoot || env.windir;
  if (!root) return undefined;
  for (const relative of [["System32", "WindowsPowerShell", "v1.0", "powershell.exe"], ["Sysnative", "WindowsPowerShell", "v1.0", "powershell.exe"]]) {
    const path = join(root, ...relative);
    try {
      if (statSync(path).isFile()) return path;
    } catch {
      // Not here.
    }
  }
  return undefined;
}

/**
 * What PowerShell is started with. It gets only its own modules, because it searches all that it is given when it starts: without this
 * variable that took a minute on one computer, and some programs start solum-mcp without it.
 */
export const powerShellEnvironment = (tool: string, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv =>
  ({ ...Object.fromEntries(Object.entries(env).filter(([name]) => name.toLowerCase() !== "psmodulepath")), PSModulePath: join(dirname(tool), "Modules") });

/** Both streams count on every exit; a message on stderr beside exit 0 still means the outcome is unknown. */
const powerShell = (tool: string): PowerShellRun => (args, input) => askProgram(tool, args, input, "Windows Credential Manager could not be reached.", TIMEOUT_MS, powerShellEnvironment(tool));

interface CredentialAnswer {
  ok: boolean;
  op?: string;
  found?: boolean;
  data?: string;
  deleted?: boolean;
  code?: number;
  message?: string;
}

const unreadable = () => new Error("Windows Credential Manager gave an answer that cannot be read.");

function parseAnswer(stdout: string): CredentialAnswer {
  const text = stdout.trim();
  if (text === "" || text.length > 1024 * 1024) throw unreadable();
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw unreadable();
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw unreadable();
  const answer = value as Partial<CredentialAnswer>;
  if (typeof answer.ok !== "boolean") throw unreadable();
  return answer as CredentialAnswer;
}

/** Once it has answered it is there. Each look compiles the helper anew, and every kind of password looks for itself. */
let reached = false;
/**
 * Whether this Windows computer can reach the Credential Manager through Windows PowerShell: `SystemRoot` holds
 * Windows PowerShell 5.1 and a `ping` request through it compiles the P/Invoke helper and returns its answer. The
 * probe reads and changes no credential. A machine without `SystemRoot` (relative to the caller: another platform,
 * a test environment) has no Windows PowerShell and so no Credential Manager backend.
 */
export async function credentialManagerAvailable(env: NodeJS.ProcessEnv = process.env, run?: PowerShellRun): Promise<boolean> {
  const tool = findPowerShell(env);
  if (!tool) return false;
  if (reached && !run) return true;
  try {
    const result = await (run ?? powerShell(tool))(PS_ARGS, JSON.stringify({ op: "ping" }));
    if (result.status !== 0 || result.stderr.trim() !== "") return false;
    const answer = parseAnswer(result.stdout);
    const there = answer.ok === true && answer.op === "ping";
    if (there && !run) reached = true;
    return there;
  } catch {
    return false;
  }
}

const badItem = () => new Error("The item in Windows Credential Manager is not one that Solum saved.");
const indexError = () => new Error("The credential index cannot be read.");
const readError = () => new Error("The saved password cannot be read from Windows Credential Manager.");
const unreached = () => new StoreRefused("Windows Credential Manager could not be reached.");
/** Windows asks the person nothing. What did not answer at all is not asked again by itself, and that is not a failure of the one item. */
const unlessRefused = (error: unknown, instead: Error) => (error instanceof StoreRefused ? error : instead);
const saveError = () => new Error("The password could not be saved in Windows Credential Manager.");
const removeError = () => new Error("The saved password could not be removed from Windows Credential Manager.");
const lockError = () => new Error("The credential index lock is not safe to use.");
const busyError = () => new Error("Windows Credential Manager is busy with another Solum process.");

/** Printable ASCII is kept as `v1:`, anything else as `v2:` base64, so a value comes back exactly as it went in. */
function encodeSecret(value: string): string {
  return /^[\x20-\x7e]*$/.test(value) ? "v1:" + value : "v2:" + Buffer.from(value, "utf8").toString("base64");
}

function decodePlain(stored: string): string | undefined {
  if (stored.startsWith("v1:")) {
    if (!/^[\x20-\x7e]*$/.test(stored.slice(3))) throw badItem();
    return stored.slice(3);
  }
  if (stored.startsWith("v2:")) {
    const text = stored.slice(3);
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0) throw badItem();
    const bytes = Buffer.from(text, "base64");
    if (bytes.toString("base64") !== text) throw badItem();
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw badItem();
    }
  }
  return undefined;
}

/** One item this vault wrote: when, and the generation of that write (the same index format as the Linux keyring). */
interface IndexEntry { createdAt: number; generation?: string }
const sameEntry = (a: IndexEntry, b: IndexEntry) => a.createdAt === b.createdAt && a.generation === b.generation;
const newGeneration = () => randomBytes(12).toString("hex");

const uidNow = () => (typeof process.getuid === "function" ? process.getuid() : undefined);
const safeFolder = (folder: string) => folder.replace(/[^A-Za-z0-9_.-]/g, "_");
const indexDirOf = (workspaceDir: string, folder: string) => join(workspaceDir, INDEX, safeFolder(folder));

/** The index and lock files must be the user's own, real, and private: no symlink and nobody else can write. */
function checkPrivateDirectory(path: string, missingOk: boolean): Stats | undefined {
  let info: Stats;
  try {
    info = lstatSync(path);
  } catch (error) {
    if (missingOk && (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw indexError();
  }
  if (!info.isDirectory() || info.isSymbolicLink()) throw indexError();
  // Windows has no POSIX modes or user ids; there only the folder type is checked (filesystem ACLs are #239).
  if (process.platform !== "win32") {
    const uid = uidNow();
    if ((info.mode & 0o022) !== 0 || (uid !== undefined && info.uid !== uid)) throw indexError();
  }
  return info;
}

/**
 * Whether this workspace and folder ever stored a password in Windows Credential Manager (their index directory
 * exists under `.solum-keyring`, which the Linux Secret Service vault uses for the same purpose). Such a workspace
 * must not quietly fall back to plaintext files because Windows PowerShell could not be reached at one start.
 */
export function hasCredentialManagerIndex(workspaceDir: string, folder: string): boolean {
  // The base folder is checked on its own first: a dangling link or a broken mount would otherwise answer ENOENT
  // for the child and pretend "never used", falling back to plaintext files next to items still in the store.
  const base = join(workspaceDir, INDEX);
  let baseInfo: Stats;
  try {
    baseInfo = lstatSync(base);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
  if (!baseInfo.isDirectory() || baseInfo.isSymbolicLink()) return true;
  if (process.platform !== "win32") {
    const uid = uidNow();
    if ((baseInfo.mode & 0o022) !== 0 || (uid !== undefined && baseInfo.uid !== uid)) return true;
  }
  try {
    lstatSync(indexDirOf(workspaceDir, folder));
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

/**
 * Passwords and tokens in Windows Credential Manager (generic credentials), called through Windows PowerShell and
 * advapi32 (CredReadW, CredWriteW, CredDeleteW). An item's target name is `com.solum.credentials/<account>`, with
 * the same account as the macOS keychain and the Linux Secret Service item (a hash of the physical workspace folder
 * and the folder name, then the secret's name; see `keychainAccount`), stored for this computer only
 * (`CRED_PERSIST_LOCAL_MACHINE`). The value goes as `v1:` + printable ASCII or `v2:` + canonical base64 inside the
 * credential blob; the request travels as JSON on stdin and the fixed script is the only thing on the command line,
 * so a secret is never in process arguments, and a save is read back to confirm it.
 *
 * A generic credential blob holds at most `CRED_MAX_CREDENTIAL_BLOB_SIZE` (2560) bytes, less than the tokens of a
 * sign-in can take. A longer value is encrypted with AES-256-GCM (a new random key, bound to the names of the item
 * and of the file) into `<account>.<version>.sealed` beside the index, and the credential has the key and names the
 * version (`v3:<version>:<key>`). Every save writes a new sealed file before the key, and the file from before goes
 * only after the new key was read back, so at any moment the file that the credential names is there.
 *
 * A small index in the workspace (`<workspace>/.solum-keyring/<folder>/<account>.json`, the same folder and format
 * as the Linux Secret Service vault, one file for each item) lists only when and which generation this workspace
 * wrote, never a secret value. It is written before the credential, so an item left by a crash between the
 * credential write and the database row can be found and removed by `tidy` without listing or reading any other
 * credential. One file for each item means two Solum processes writing different names never overwrite each other's
 * entry. Changes of one item take a per-item lock beside the index (`.lock-<account>`, an open SQLite write
 * transaction, which the operating system releases however the process ends).
 */
export class WindowsCredentialVault implements SecretVault {
  private readonly scope: string;

  constructor(
    private readonly workspaceDir: string,
    private readonly folder: string,
    private readonly run: PowerShellRun = (args, input) => {
      const tool = findPowerShell(process.env);
      if (!tool) throw unreached();
      return powerShell(tool)(args, input);
    },
    private readonly now: () => number = Date.now,
  ) {
    // The first part of the account name is the same hash of the physical workspace and folder that the keychain uses.
    this.scope = keychainAccount(workspaceDir, folder, "scope").slice(0, 24);
  }

  private account(name: string) {
    return keychainAccount(this.workspaceDir, this.folder, name);
  }

  private target(account: string) {
    if (!ACCOUNT.test(account)) throw new Error("Not a name for a password: " + account);
    return CREDENTIAL_TARGET_PREFIX + account;
  }

  private indexDir() {
    return indexDirOf(this.workspaceDir, this.folder);
  }

  private entryFile(account: string) {
    return join(this.indexDir(), `${account}.json`);
  }

  private sealedFile(account: string, version: string) {
    return join(this.indexDir(), `${account}.${version}.sealed`);
  }

  /** One request to the Credential Manager through the fixed PowerShell program. */
  private async call(payload: Record<string, unknown>): Promise<CredentialAnswer> {
    const result = await this.run(PS_ARGS, JSON.stringify(payload));
    // A message on stderr, a failed exit, or an answer that is not Solum's JSON means the outcome is unknown.
    if (result.stderr.trim() !== "") throw new Error("Windows Credential Manager could not be reached.");
    let answer: CredentialAnswer;
    try {
      answer = parseAnswer(result.stdout);
    } catch {
      throw new Error("Windows Credential Manager could not be reached.");
    }
    if (!answer.ok) {
      throw new Error("Windows Credential Manager refused the request" + (typeof answer.code === "number" && answer.code !== 0 ? ` (${answer.code})` : "") + ".");
    }
    if (result.status !== 0) throw new Error("Windows Credential Manager could not be reached.");
    return answer;
  }

  /** The stored text of an item (`v1:`, `v2:` or `v3:`), or undefined when the Credential Manager has none. */
  private async fetch(account: string): Promise<string | undefined> {
    const answer = await this.call({ op: "get", target: this.target(account) });
    if (answer.found === false) return undefined;
    if (answer.found !== true || typeof answer.data !== "string") throw unreadable();
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(answer.data) || answer.data.length % 4 !== 0) throw badItem();
    const bytes = Buffer.from(answer.data, "base64");
    if (bytes.length > MAX_BLOB || bytes.toString("base64") !== answer.data) throw badItem();
    return bytes.toString("utf8");
  }

  private versionsOf(account: string): string[] {
    try {
      return readdirSync(this.indexDir()).map((name) => SEALED.exec(name)).filter((match) => match?.[1] === account).map((match) => match![2]!);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw indexError();
    }
  }

  /** One that cannot be removed now stays for `tidy`, and is of no use without its key. */
  private drop(account: string, version: string) {
    try { rmSync(this.sealedFile(account, version), { force: true }); } catch { /* See above. */ }
  }

  /** Keeps a long value in a new file that only the answer of this opens. No other file is touched. */
  private seal(account: string, version: string, value: string): string {
    const key = randomBytes(32), nonce = randomBytes(NONCE), cipher = createCipheriv("aes-256-gcm", key, nonce).setAAD(Buffer.from(`${account}.${version}`));
    try {
      // On the disk before the credential names it.
      writeFileSync(this.sealedFile(account, version), Buffer.concat([nonce, cipher.update(value, "utf8"), cipher.final(), cipher.getAuthTag()]), { mode: 0o600, flag: "wx", flush: true });
    } catch (error) {
      this.drop(account, version);
      throw error;
    }
    return `v3:${version}:${key.toString("base64")}`;
  }

  private unseal(account: string, stored: string): string {
    const [, version, key] = SEALED_BY.exec(stored) ?? [];
    if (!version) throw badItem();
    try {
      const path = this.sealedFile(account, version), info = lstatSync(path);
      if (!info.isFile() || info.isSymbolicLink() || info.size < NONCE + TAG || info.size > NONCE + MAX_VALUE + TAG) throw badItem();
      const sealed = readFileSync(path);
      const cipher = createDecipheriv("aes-256-gcm", Buffer.from(key!, "base64"), sealed.subarray(0, NONCE), { authTagLength: TAG }).setAAD(Buffer.from(`${account}.${version}`)).setAuthTag(sealed.subarray(-TAG));
      return Buffer.concat([cipher.update(sealed.subarray(NONCE, -TAG)), cipher.final()]).toString("utf8");
    } catch {
      throw badItem();
    }
  }

  /** The file that the credential names now: "" when the item needs none, null without an item, undefined when nobody can say. */
  private async inUse(account: string): Promise<string | null | undefined> {
    try {
      const stored = await this.fetch(account);
      return stored === undefined ? null : SEALED_BY.exec(stored)?.[1] ?? "";
    } catch (error) {
      if (error instanceof StoreRefused) throw error;
      return undefined;
    }
  }

  /** The text the credential holds, decoded; undefined when there is no item. An unreadable answer from the store is a read error, a foreign item is not. */
  private async readStored(account: string): Promise<string | undefined> {
    let stored: string | undefined;
    try {
      stored = await this.fetch(account);
    } catch (error) {
      throw unlessRefused(error, readError());
    }
    if (stored === undefined) return undefined;
    const plain = decodePlain(stored);
    if (plain !== undefined) return plain;
    return this.unseal(account, stored);
  }

  private parseEntry(text: string): IndexEntry | undefined {
    try {
      const value = JSON.parse(text) as unknown;
      if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
      const { createdAt, generation } = value as Partial<IndexEntry>;
      if (typeof createdAt !== "number" || !Number.isFinite(createdAt)) return undefined;
      // Entries written before generations were recorded have none; a damaged one still fails closed.
      if (generation !== undefined && (typeof generation !== "string" || !/^[a-f0-9]{8,64}$/.test(generation))) return undefined;
      return generation === undefined ? { createdAt } : { createdAt, generation };
    } catch {
      return undefined;
    }
  }

  /** The index entry of one item; undefined when it has none. A damaged entry fails closed instead of guessing. */
  private readEntry(account: string): IndexEntry | undefined {
    this.checkIndexDirectories();
    const file = this.entryFile(account);
    let text: string;
    try {
      const info = lstatSync(file);
      if (!info.isFile() || info.isSymbolicLink()) throw indexError();
      text = readFileSync(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw indexError();
    }
    const item = this.parseEntry(text);
    if (item === undefined) throw indexError();
    return item;
  }

  private writeEntry(account: string, item: IndexEntry) {
    const directory = this.indexDir();
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temporary = join(directory, `.${account}.${process.pid}.${randomBytes(4).toString("hex")}.new`);
    try {
      writeFileSync(temporary, JSON.stringify(item) + "\n", { mode: 0o600, flag: "w" });
      try { chmodSync(temporary, 0o600); } catch { /* Checked by the mode above where the drive has modes. */ }
      replaceFileSync(temporary, this.entryFile(account));
    } finally {
      rmSync(temporary, { force: true });
    }
  }

  private removeEntry(account: string) {
    rmSync(this.entryFile(account), { force: true });
  }

  /** Reads may proceed only while the index directory chain is private and owned by this user. */
  private checkIndexDirectories() {
    const basePath = join(this.workspaceDir, INDEX);
    if (!checkPrivateDirectory(basePath, true)) return;
    checkPrivateDirectory(this.indexDir(), true);
  }

  /** Makes the index directory chain private (0700, this user, real folders) or fails closed. */
  private ensureIndexDirectories() {
    const basePath = join(this.workspaceDir, INDEX);
    try { mkdirSync(basePath, { recursive: true, mode: 0o700 }); } catch { throw indexError(); }
    const base = checkPrivateDirectory(basePath, false);
    if (!base) throw indexError();
    const dirPath = this.indexDir();
    try { mkdirSync(dirPath, { mode: 0o700 }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw indexError(); }
    const folder = checkPrivateDirectory(dirPath, false);
    if (!folder) throw indexError();
    let physical: string;
    try { physical = realpathSync(dirPath); } catch { throw indexError(); }
    return { basePath, base, dirPath: physical, folder };
  }

  /**
   * One change of one item at a time, across Solum processes: an open SQLite write transaction on a small file of
   * its own beside the index (`.lock-<account>`), the same way the scheduler's job lock works. The operating system
   * drops the lock when the process ends, however it ends, so no lock is ever taken from a live owner or by age.
   * The index folders and lock path are checked around every step, and a replaced folder or lock fails closed.
   */
  private async withAccountLock<T>(account: string, work: (verify: () => void) => Promise<T>): Promise<T> {
    const dirs = this.ensureIndexDirectories();
    const lockPath = join(dirs.dirPath, `.lock-${account}`);
    const basePath = dirs.basePath, folderPath = dirs.dirPath;
    const baseDev = dirs.base.dev, baseIno = dirs.base.ino, folderDev = dirs.folder.dev, folderIno = dirs.folder.ino;
    const checkDirectories = () => {
      const base = checkPrivateDirectory(basePath, false);
      const folder = checkPrivateDirectory(folderPath, false);
      if (!base || !folder || base.dev !== baseDev || base.ino !== baseIno || folder.dev !== folderDev || folder.ino !== folderIno) throw lockError();
    };
    checkDirectories();
    const lockIdentity = () => {
      let info: Stats | undefined;
      try {
        info = lstatSync(lockPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw lockError();
        info = undefined;
      }
      if (info === undefined) return undefined;
      if (!info.isFile() || info.isSymbolicLink()) throw lockError();
      if (process.platform !== "win32") {
        const uid = uidNow();
        if ((info.mode & 0o077) !== 0 || (uid !== undefined && info.uid !== uid)) throw lockError();
      }
      return info;
    };
    if (lockIdentity() === undefined) {
      try {
        const fd = openSync(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | NO_FOLLOW, 0o600);
        closeSync(fd);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw lockError();
      }
    }
    const opened = lockIdentity();
    if (opened === undefined) throw lockError();
    const lockDev = opened.dev, lockIno = opened.ino;
    const verify = () => {
      const info = lockIdentity();
      if (!info || info.dev !== lockDev || info.ino !== lockIno) throw lockError();
      checkDirectories();
    };
    verify();
    let lock: DatabaseSync;
    try {
      lock = new DatabaseSync(lockPath);
    } catch {
      throw lockError();
    }
    try {
      // SQLite would wait with everything else standing still.
      for (const until = Date.now() + LOCK_WAIT_MS; ;) {
        try {
          lock.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");
          break;
        } catch (error) {
          if ((error as { errcode?: number }).errcode !== SQLITE_BUSY) throw lockError();
          if (Date.now() >= until) throw busyError();
        }
        await sleep(20);
      }
      verify();
      return await work(verify);
    } finally {
      try { lock.close(); } catch { /* The operating system releases it when the process ends. */ }
    }
  }

  private listEntries(): { account: string; item?: IndexEntry }[] | undefined {
    this.checkIndexDirectories();
    let names: string[];
    try {
      names = readdirSync(this.indexDir());
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : undefined;
    }
    const entries: { account: string; item?: IndexEntry }[] = [];
    for (const name of names) {
      if (name.startsWith(".") || !name.endsWith(".json")) continue;
      const account = name.slice(0, -5);
      if (!account.startsWith(this.scope + "-") || !ACCOUNT.test(account)) continue;
      let text: string;
      try {
        const info = lstatSync(join(this.indexDir(), name));
        if (!info.isFile() || info.isSymbolicLink()) { entries.push({ account }); continue; }
        text = readFileSync(join(this.indexDir(), name), "utf8");
      } catch {
        entries.push({ account });
        continue;
      }
      const item = this.parseEntry(text);
      entries.push(item ? { account, item } : { account });
    }
    return entries;
  }

  private isOlder(path: string, cutoff: Date): boolean {
    const found = statSync(path, { throwIfNoEntry: false });
    return !!found && found.mtimeMs < cutoff.getTime();
  }

  async get(name: string): Promise<string | undefined> {
    const account = this.account(name);
    this.readEntry(account);
    return this.readStored(account);
  }

  async set(name: string, value: string): Promise<void> {
    const account = this.account(name);
    if (Buffer.byteLength(value, "utf8") > MAX_VALUE) throw new Error("This password is too long to store in Windows Credential Manager.");
    const encoded = encodeSecret(value);
    // A value that fits in the credential blob is kept as it is; a longer one is sealed and only its key goes there.
    const direct = Buffer.byteLength(encoded, "utf8") <= MAX_BLOB;
    await this.withAccountLock(account, async (verify) => {
      verify();
      const existing = this.readEntry(account);
      verify();
      const before = this.versionsOf(account).length ? await this.inUse(account) : undefined;
      // Remember the item's name before saving it, so a crash before the database row is saved leaves it findable.
      this.writeEntry(account, { createdAt: existing?.createdAt ?? this.now(), generation: newGeneration() });
      verify();
      const version = direct ? undefined : randomBytes(8).toString("hex");
      // When this gives no answer, the key can still have arrived. Then both files stay, and `tidy` sees which one counts.
      const stored = version ? this.seal(account, version, value) : encoded;
      verify();
      let saved = false;
      try {
        await this.call({ op: "set", target: this.target(account), comment: `Solum ${this.folder}: ${name}`.slice(0, 256), data: Buffer.from(stored, "utf8").toString("base64") });
        verify();
        saved = await this.fetch(account) === stored;
      } catch (error) {
        if (error instanceof StoreRefused) throw error;
        saved = false;
      }
      if (!saved) {
        const now = version && await this.inUse(account);
        if (version && now !== undefined && now !== version) this.drop(account, version);
        throw saveError();
      }
      if (before) this.drop(account, before);
      verify();
    });
  }

  async delete(name: string): Promise<void> {
    const account = this.account(name);
    await this.withAccountLock(account, async (verify) => {
      verify();
      const existing = this.readEntry(account);
      verify();
      try {
        await this.call({ op: "delete", target: this.target(account) });
      } catch (error) {
        throw unlessRefused(error, removeError());
      }
      verify();
      // Only a lookup that finds no item proves it is gone: a remaining or unreadable item keeps the index entry.
      let left: string | undefined;
      try {
        left = await this.fetch(account);
      } catch (error) {
        throw unlessRefused(error, removeError());
      }
      if (left !== undefined) throw removeError();
      verify();
      const current = this.readEntry(account);
      verify();
      // Remove the index entry only if it is still the one this delete read: a newer save's entry must stay for tidy.
      if (existing && current && sameEntry(current, existing)) this.removeEntry(account);
      for (const version of this.versionsOf(account)) this.drop(account, version);
    });
  }

  /**
   * Takes away items this vault wrote that are older than `cutoff` and not used, such as one left by a crash between
   * the credential write and the database write. Only entries in this workspace/folder's index are tried; no other
   * credential is listed or read. A failed removal stays in the index and is tried again at the next start.
   */
  async tidy(used: readonly string[], cutoff: Date): Promise<void> {
    const listed = this.listEntries();
    if (listed === undefined || listed.length === 0) return;
    const wanted = new Set(used.map((name) => {
      try { return this.account(name); } catch { return ""; }
    }));
    for (const { account, item } of listed) {
      if (!item || !account.startsWith(this.scope + "-")) continue;
      try {
        await this.withAccountLock(account, async (verify) => {
          verify();
          const current = this.readEntry(account);
          // Only the very entry that was listed (same generation) is acted on; a newer save wrote another one.
          if (!current || !sameEntry(current, item)) return;
          verify();
          if (wanted.has(account) || current.createdAt >= cutoff.getTime()) {
            // Of an item that stays, the old encrypted files go that its key does not open, and only when it says so.
            const old = this.versionsOf(account).filter((version) => this.isOlder(this.sealedFile(account, version), cutoff));
            if (old.length) {
              const inUse = await this.inUse(account);
              if (typeof inUse === "string") for (const version of old) if (version !== inUse) this.drop(account, version);
            }
            return;
          }
          await this.call({ op: "delete", target: this.target(account) });
          verify();
          if (await this.fetch(account) !== undefined) throw removeError();
          verify();
          const after = this.readEntry(account);
          verify();
          if (after && sameEntry(after, current)) this.removeEntry(account);
          for (const version of this.versionsOf(account)) this.drop(account, version);
        });
      } catch (error) {
        // The others would only wait as long again. All of them stay, for the next time.
        if (error instanceof StoreRefused) throw error;
        // An answer that makes no sense, or an entry that cannot be read: keep it and try again next time.
      }
    }
  }
}

