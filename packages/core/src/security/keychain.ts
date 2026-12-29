import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

/** Where one folder of saved passwords keeps them, by name. */
export interface SecretVault {
  get(name: string): string | undefined;
  set(name: string, value: string): void;
  delete(name: string): void;
  /** Removes items of this vault that are older than `cutoff` and that the caller no longer uses. */
  tidy?(used: readonly string[], cutoff: Date): void;
}

/** Runs `/usr/bin/security`. Injected in tests; it never goes through a shell and is fixed to the system binary. */
export type SecurityRun = (args: string[], input?: string) => { status: number; stdout: string; stderr: string };

const SECURITY = "/usr/bin/security";
const SERVICE = "com.solum.credentials";
/** `security -i` reads commands from stdin with a fixed 4096-byte line buffer. */
const MAX_LINE = 4096;

function runSecurity(args: string[], input?: string): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(SECURITY, args, { encoding: "utf8", input: input ?? "", stdio: ["pipe", "pipe", "pipe"], timeout: 15_000, maxBuffer: 1024 * 1024 });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    const failure = error as { status?: number | null; stdout?: string | Buffer; stderr?: string | Buffer };
    if (typeof failure.status === "number") return { status: failure.status, stdout: String(failure.stdout ?? ""), stderr: String(failure.stderr ?? "") };
    throw new Error("The macOS keychain could not be reached.");
  }
}

/**
 * The physical folder of a workspace, so a path through a symbolic link and the real one are the same workspace. When the
 * folder does not exist yet, the nearest existing parent is resolved, so the result is the same once the folder is made.
 */
function physicalPath(workspaceDir: string): string {
  const absolute = resolve(workspaceDir);
  const missing: string[] = [];
  let current = absolute;
  for (;;) {
    try {
      return join(realpathSync(current), ...missing);
    } catch {
      const parent = dirname(current);
      if (parent === current) return absolute;
      missing.unshift(basename(current));
      current = parent;
    }
  }
}

function scopeOf(workspaceDir: string, folder: string): string {
  return createHash("sha256").update(physicalPath(workspaceDir)).digest("hex").slice(0, 24) + "-" + folder;
}

/**
 * The keychain item name for one secret: a hash of the physical workspace and the folder plus the secret's name. A
 * workspace's messengers and MCP servers never share an item with another workspace or folder, and names are not shown.
 */
export function keychainAccount(workspaceDir: string, folder: string, name: string): string {
  const account = `${scopeOf(workspaceDir, folder)}-${name}`;
  if (!/^[A-Za-z0-9_.-]+$/.test(account)) throw new Error("Not a name for a password: " + name);
  return account;
}

const badItem = () => new Error("The item in the macOS keychain is not one that Solum saved.");

/**
 * Generic-password items in the user's default keychain, which Solum asks macOS once with `default-keychain -d user`
 * (normally the login keychain) and then passes explicitly to every find, add and delete command. Neither the default
 * keychain nor the search list is changed. A value is stored as printable text (`v1:` + the value when it is printable
 * ASCII, otherwise `v2:` + canonical base64) so `find-generic-password -w` prints it back unchanged. Writes and deletes
 * go through `security -i` on stdin with the stored text hex-encoded (`-X`), so a secret never appears in process
 * arguments, and a save is read back to confirm it.
 *
 * A small index file in the workspace (`<workspace>/.solum-keychain/<folder>.json`) lists only the keychain item names
 * this vault wrote and when, never a secret value. The name is written before the keychain write, so an item left by a
 * crash between the keychain and the database can be found and removed by `tidy` without reading any other keychain item.
 */
export class KeychainVault implements SecretVault {
  private readonly scope: string;
  private path: string | undefined;

  constructor(
    private readonly workspaceDir: string,
    private readonly folder: string,
    private readonly run: SecurityRun = runSecurity,
    private readonly now: () => number = Date.now,
  ) {
    this.scope = scopeOf(workspaceDir, folder);
  }

  private account(name: string) {
    return keychainAccount(this.workspaceDir, this.folder, name);
  }

  /** The user's default keychain, used explicitly for reads, writes and deletes alike. */
  private keychain(): string {
    if (this.path === undefined) {
      const result = this.run(["default-keychain", "-d", "user"]);
      const match = result.status === 0 ? /"([^"]+)"/.exec(result.stdout) : null;
      if (!match || /[\r\n"]|\\/.test(match[1]!)) throw new Error("The macOS keychain could not be reached.");
      this.path = match[1]!;
    }
    return this.path;
  }

  private journalFile() {
    const safe = this.folder.replace(/[^A-Za-z0-9_.-]/g, "_");
    return join(this.workspaceDir, ".solum-keychain", `${safe}.json`);
  }

  /** Item names and times of this scope, or undefined when the index is unreadable (so nothing is written over or removed). */
  private readJournal(): Record<string, number> | undefined {
    let text: string;
    try {
      text = readFileSync(this.journalFile(), "utf8");
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? {} : undefined;
    }
    try {
      const parsed = JSON.parse(text) as unknown;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
      const items: Record<string, number> = {};
      for (const [account, createdAt] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof createdAt !== "number" || !Number.isFinite(createdAt) || !account.startsWith(this.scope + "-") || !/^[a-z0-9]{24}-[A-Za-z0-9_.-]+$/.test(account)) return undefined;
        items[account] = createdAt;
      }
      return items;
    } catch {
      return undefined;
    }
  }

  private writeJournal(items: Record<string, number>) {
    const directory = dirname(this.journalFile());
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temporary = `${this.journalFile()}.${process.pid}.new`;
    try {
      writeFileSync(temporary, JSON.stringify(items) + "\n", { mode: 0o600, flag: "w" });
      try { chmodSync(temporary, 0o600); } catch { /* Checked by the mode above where the drive has modes. */ }
      renameSync(temporary, this.journalFile());
    } finally {
      rmSync(temporary, { force: true });
    }
  }

  get(name: string): string | undefined {
    const result = this.run(["find-generic-password", "-s", SERVICE, "-a", this.account(name), "-w", this.keychain()]);
    if (result.status === 44) return undefined;
    if (result.status !== 0) throw new Error("The saved password cannot be read from the macOS keychain.");
    const stored = result.stdout.replace(/\r?\n$/, "");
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
    throw badItem();
  }

  set(name: string, value: string): void {
    const account = this.account(name);
    const encoded = /^[\x20-\x7e]*$/.test(value) ? "v1:" + value : "v2:" + Buffer.from(value, "utf8").toString("base64");
    // The hex form doubles the text; reject what cannot fit even in a short keychain path before asking macOS anything.
    if (Buffer.byteLength(encoded, "utf8") * 2 + 256 >= MAX_LINE) throw new Error("This password is too long to store in the macOS keychain.");
    const keychain = this.keychain();
    const hex = Buffer.from(encoded, "utf8").toString("hex");
    const line = `add-generic-password -U -s "${SERVICE}" -a "${account}" -X ${hex} "${keychain}"\n`;
    if (Buffer.byteLength(line) >= MAX_LINE) throw new Error("This password is too long to store in the macOS keychain.");
    // Remember the item name before writing it, so a crash before the database row is saved leaves it findable.
    const journal = this.readJournal();
    if (journal === undefined) throw new Error("The keychain index cannot be read.");
    journal[account] = journal[account] ?? this.now();
    this.writeJournal(journal);
    const result = this.run(["-i"], line);
    if (result.status !== 0) throw new Error("The password could not be saved in the macOS keychain.");
    if (this.get(name) !== value) throw new Error("The password could not be saved in the macOS keychain.");
  }

  delete(name: string): void {
    const account = this.account(name);
    const result = this.run(["delete-generic-password", "-s", SERVICE, "-a", account, this.keychain()]);
    if (result.status !== 0 && result.status !== 44) throw new Error("The saved password could not be removed from the macOS keychain.");
    const journal = this.readJournal();
    if (journal !== undefined && account in journal) {
      delete journal[account];
      this.writeJournal(journal);
    }
  }

  /**
   * Takes away items this vault wrote that are older than `cutoff` and not used, such as one left by a crash between
   * the keychain write and the database write. Only names in this workspace/folder's index are tried; no other keychain
   * item is listed or read. A failed removal stays in the index and is tried again at the next start.
   */
  tidy(used: readonly string[], cutoff: Date): void {
    let journal: Record<string, number> | undefined;
    try {
      journal = this.readJournal();
    } catch {
      return;
    }
    if (journal === undefined || Object.keys(journal).length === 0) return;
    const wanted = new Set(used.map((name) => {
      try { return this.account(name); } catch { return ""; }
    }));
    const kept: Record<string, number> = {};
    let removedAny = false;
    for (const [account, createdAt] of Object.entries(journal)) {
      if (wanted.has(account) || !account.startsWith(this.scope + "-") || createdAt >= cutoff.getTime()) {
        kept[account] = createdAt;
        continue;
      }
      try {
        const removed = this.run(["delete-generic-password", "-s", SERVICE, "-a", account, this.keychain()]);
        if (removed.status === 0 || removed.status === 44) { removedAny = true; continue; }
      } catch {
        // Keychain locked or unreachable: keep the entry and try again next time.
      }
      kept[account] = createdAt;
    }
    if (removedAny) {
      try { this.writeJournal(kept); } catch { /* The next start repeats the delete; a missing item answers 44. */ }
    }
  }
}
