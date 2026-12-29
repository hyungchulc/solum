import { execFileSync } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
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
/** The tokens of a sign-in can take some 16 KB each. Nothing that Solum saves is longer than this. */
const MAX_VALUE = 256 * 1024;
const ACCOUNT = /^[a-z0-9]{24}-[A-Za-z0-9_.-]+$/;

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

/** One item this vault wrote: when, and the explicit keychain path it went to. */
interface JournalItem { createdAt: number; keychain: string }

const badItem = () => new Error("The item in the macOS keychain is not one that Solum saved.");
const indexError = () => new Error("The keychain index cannot be read.");

/**
 * Generic-password items in the user's default keychain, which Solum asks macOS once with `default-keychain -d user`
 * (normally the login keychain) and then passes explicitly to every find, add and delete command; items already in the
 * index use the explicit keychain path recorded with them instead of the current default. Neither the default keychain
 * nor the search list is changed. A value is stored as printable text (`v1:` + the value when it is printable
 * ASCII, otherwise `v2:` + canonical base64) so `find-generic-password -w` prints it back unchanged. Writes and deletes
 * go through `security -i` on stdin with the stored text hex-encoded (`-X`), so a secret never appears in process
 * arguments, and a save is read back to confirm it.
 *
 * A value that does not fit into such a line, such as the tokens of a sign-in, is encrypted with a new random key
 * (AES-256-GCM, bound to the name of the item). The keychain has the key (`v3:`), and `<account>.sealed` next to the index
 * has the rest, which nobody can read without the keychain. It is written before the key and goes with the index file.
 *
 * A small index in the workspace (`<workspace>/.solum-keychain/<folder>/<account>.json`, one file for each item) lists
 * only the keychain item name, when and which explicit keychain path it was written to, never a secret value. One file
 * for each item means two Solum processes (the daemon and the stdio program) writing different names never overwrite each
 * other's index. The file is written before the keychain write, so an item left by a crash between the keychain and the
 * database can be found and removed by `tidy` without reading any other keychain item. Each item stays bound to its
 * recorded keychain if the user later changes the default.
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

  /** The user's default keychain now, asked once and used explicitly for new items. */
  private defaultKeychain(): string {
    if (this.path === undefined) {
      const result = this.run(["default-keychain", "-d", "user"]);
      const match = result.status === 0 ? /"([^"]+)"/.exec(result.stdout) : null;
      if (!match || /[\r\n"]|\\/.test(match[1]!)) throw new Error("The macOS keychain could not be reached.");
      this.path = match[1]!;
    }
    return this.path;
  }

  private indexDir() {
    const safe = this.folder.replace(/[^A-Za-z0-9_.-]/g, "_");
    return join(this.workspaceDir, ".solum-keychain", safe);
  }

  private entryFile(account: string) {
    return join(this.indexDir(), `${account}.json`);
  }

  private parseEntry(text: string): JournalItem | undefined {
    try {
      const value = JSON.parse(text) as unknown;
      if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
      const { createdAt, keychain } = value as Partial<JournalItem>;
      if (typeof createdAt !== "number" || !Number.isFinite(createdAt) || typeof keychain !== "string" || !keychain || /[\r\n"]|\\/.test(keychain)) return undefined;
      return { createdAt, keychain };
    } catch {
      return undefined;
    }
  }

  /** The index entry of one item; undefined when it has none. A damaged entry fails closed instead of guessing where it was. */
  private readEntry(account: string): JournalItem | undefined {
    let text: string;
    try {
      text = readFileSync(this.entryFile(account), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw indexError();
    }
    const item = this.parseEntry(text);
    if (item === undefined) throw indexError();
    return item;
  }

  private writeEntry(account: string, item: JournalItem) {
    const directory = this.indexDir();
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temporary = join(directory, `.${account}.${process.pid}.${randomBytes(4).toString("hex")}.new`);
    try {
      writeFileSync(temporary, JSON.stringify(item) + "\n", { mode: 0o600, flag: "w" });
      try { chmodSync(temporary, 0o600); } catch { /* Checked by the mode above where the drive has modes. */ }
      renameSync(temporary, this.entryFile(account));
    } finally {
      rmSync(temporary, { force: true });
    }
  }

  /** The entry goes last, because it is what tells about the other file. */
  private removeEntry(account: string) {
    rmSync(this.sealedFile(account), { force: true });
    rmSync(this.entryFile(account), { force: true });
  }

  private sealedFile(account: string) {
    return join(this.indexDir(), `${account}.sealed`);
  }

  /** Keeps a long value in a file that only the answer of this opens. */
  private seal(account: string, value: string): string {
    const key = randomBytes(32), nonce = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, nonce).setAAD(Buffer.from(account));
    const sealed = Buffer.concat([nonce, cipher.update(value, "utf8"), cipher.final(), cipher.getAuthTag()]);
    const temporary = join(this.indexDir(), `.${account}.${process.pid}.${randomBytes(4).toString("hex")}.new`);
    try {
      writeFileSync(temporary, sealed, { mode: 0o600, flag: "wx" });
      renameSync(temporary, this.sealedFile(account));
    } finally {
      rmSync(temporary, { force: true });
    }
    return "v3:" + key.toString("base64");
  }

  private unseal(account: string, key: string): string {
    try {
      const sealed = readFileSync(this.sealedFile(account));
      const cipher = createDecipheriv("aes-256-gcm", Buffer.from(key, "base64"), sealed.subarray(0, 12), { authTagLength: 16 }).setAAD(Buffer.from(account)).setAuthTag(sealed.subarray(-16));
      return Buffer.concat([cipher.update(sealed.subarray(12, -16)), cipher.final()]).toString("utf8");
    } catch {
      throw badItem();
    }
  }

  /**
   * All index files of this workspace and folder. Entries that cannot be read or are malformed are listed without an item
   * so that `tidy` leaves them alone; other files and temporary files are not looked at.
   */
  private listEntries(): { account: string; item?: JournalItem }[] | undefined {
    let names: string[];
    try {
      names = readdirSync(this.indexDir());
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : undefined;
    }
    const entries: { account: string; item?: JournalItem }[] = [];
    for (const name of names) {
      if (name.startsWith(".") || !name.endsWith(".json")) continue;
      const account = name.slice(0, -5);
      if (!account.startsWith(this.scope + "-") || !ACCOUNT.test(account)) continue;
      let text: string;
      try {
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

  /** Where an item lives: the keychain recorded with it, so changing the default keychain never hides or forgets it. */
  private whereOf(account: string): string {
    return this.readEntry(account)?.keychain ?? this.defaultKeychain();
  }

  get(name: string): string | undefined {
    const account = this.account(name);
    const result = this.run(["find-generic-password", "-s", SERVICE, "-a", account, "-w", this.whereOf(account)]);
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
    if (stored.startsWith("v3:")) return this.unseal(account, stored.slice(3));
    throw badItem();
  }

  set(name: string, value: string): void {
    const account = this.account(name);
    const encoded = /^[\x20-\x7e]*$/.test(value) ? "v1:" + value : "v2:" + Buffer.from(value, "utf8").toString("base64");
    if (Buffer.byteLength(value) > MAX_VALUE) throw new Error("This password is too long to store in the macOS keychain.");
    const existing = this.readEntry(account);
    const keychain = existing?.keychain ?? this.defaultKeychain();
    // The hex form doubles the text.
    const lineOf = (stored: string) => `add-generic-password -U -s "${SERVICE}" -a "${account}" -X ${Buffer.from(stored, "utf8").toString("hex")} "${keychain}"\n`;
    const isLong = Buffer.byteLength(lineOf(encoded)) >= MAX_LINE;
    if (isLong && Buffer.byteLength(lineOf("v3:" + "x".repeat(44))) >= MAX_LINE) throw new Error("The macOS keychain could not be reached.");
    // Remember the item's keychain and name before writing it, so a crash before the database row is saved leaves it findable.
    this.writeEntry(account, { createdAt: existing?.createdAt ?? this.now(), keychain });
    const result = this.run(["-i"], lineOf(isLong ? this.seal(account, value) : encoded));
    if (result.status !== 0) throw new Error("The password could not be saved in the macOS keychain.");
    if (this.get(name) !== value) throw new Error("The password could not be saved in the macOS keychain.");
    if (!isLong) rmSync(this.sealedFile(account), { force: true });
  }

  delete(name: string): void {
    const account = this.account(name), existing = this.readEntry(account);
    const result = this.run(["delete-generic-password", "-s", SERVICE, "-a", account, existing?.keychain ?? this.defaultKeychain()]);
    if (result.status !== 0 && result.status !== 44) throw new Error("The saved password could not be removed from the macOS keychain.");
    if (existing) this.removeEntry(account);
  }

  /**
   * Takes away items this vault wrote that are older than `cutoff` and not used, such as one left by a crash between
   * the keychain write and the database write. Only entries in this workspace/folder's index are tried, each against the
   * explicit keychain path it was written to; no other keychain item is listed or read. A failed removal stays in the
   * index and is tried again at the next start. One item at a time, so a write of another name alongside cannot be lost.
   */
  tidy(used: readonly string[], cutoff: Date): void {
    const listed = this.listEntries();
    if (listed === undefined || listed.length === 0) return;
    const wanted = new Set(used.map((name) => {
      try { return this.account(name); } catch { return ""; }
    }));
    for (const { account, item } of listed) {
      if (!item || wanted.has(account) || !account.startsWith(this.scope + "-") || item.createdAt >= cutoff.getTime()) continue;
      try {
        const removed = this.run(["delete-generic-password", "-s", SERVICE, "-a", account, item.keychain]);
        if (removed.status === 0 || removed.status === 44) {
          try { this.removeEntry(account); } catch { /* The next start sees the missing item (44) and removes the file again. */ }
        }
      } catch {
        // Keychain locked or unreachable: keep the entry and try again next time.
      }
    }
  }
}
