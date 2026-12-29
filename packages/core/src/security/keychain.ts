import { execFileSync } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { chmodSync, closeSync, constants, fstatSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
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
/** A nonce of 12 bytes goes before what is encrypted, and a tag of 16 after it. */
const NONCE = 12, TAG = 16;
const SEALED = /^(.+)\.([0-9a-f]{16})\.sealed$/, SEALED_BY = /^v3:([0-9a-f]{16}):([A-Za-z0-9+/]{43}=)$/;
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
/** `save` tells two saves apart that were in the same moment. */
interface JournalItem { createdAt: number; keychain: string; save?: string }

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
 * (AES-256-GCM, bound to the names of the item and of the file). The keychain has the key and says which file it opens
 * (`v3:<version>:<key>`), and `<account>.<version>.sealed` next to the index has the rest, which nobody can read without
 * the keychain. Every save writes a file of its own before the key, and the one from before goes only after the new key was
 * read back. So at any moment the file that the keychain names is there, whichever step fails. What a crash or two saves at
 * once leave behind goes with `tidy`.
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
      const { createdAt, keychain, save } = value as Partial<JournalItem>;
      if (typeof createdAt !== "number" || !Number.isFinite(createdAt) || typeof keychain !== "string" || !keychain || /[\r\n"]|\\/.test(keychain)) return undefined;
      return { createdAt, keychain, ...(typeof save === "string" && { save }) };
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

  private sealedFile(account: string, version: string) {
    return join(this.indexDir(), `${account}.${version}.sealed`);
  }

  /** The versions of the files that one item has here: the one in use, and what was left behind or is being saved. */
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
      // On the disk before the keychain names it.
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
    let file: number | undefined;
    try {
      // Whatever lies there now, no more is read than Solum could have written, and nothing is waited for.
      file = openSync(this.sealedFile(account, version), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const found = fstatSync(file);
      if (!found.isFile() || found.size < NONCE + TAG || found.size > NONCE + MAX_VALUE + TAG) throw badItem();
      const sealed = Buffer.alloc(found.size);
      for (let at = 0, read; at < sealed.length; at += read) if (!(read = readSync(file, sealed, at, sealed.length - at, at))) throw badItem();
      const cipher = createDecipheriv("aes-256-gcm", Buffer.from(key!, "base64"), sealed.subarray(0, NONCE), { authTagLength: TAG }).setAAD(Buffer.from(`${account}.${version}`)).setAuthTag(sealed.subarray(-TAG));
      return Buffer.concat([cipher.update(sealed.subarray(NONCE, -TAG)), cipher.final()]).toString("utf8");
    } catch {
      throw badItem();
    } finally {
      if (file !== undefined) closeSync(file);
    }
  }

  /** The items of this workspace and folder that have an index file. Other files are not looked at. */
  private listAccounts(): string[] {
    return readdirSync(this.indexDir()).filter((name) => !name.startsWith(".") && name.endsWith(".json")).map((name) => name.slice(0, -5))
      .filter((account) => account.startsWith(this.scope + "-") && ACCOUNT.test(account));
  }

  /** Where an item lives: the keychain recorded with it, so changing the default keychain never hides or forgets it. */
  private whereOf(account: string): string {
    return this.readEntry(account)?.keychain ?? this.defaultKeychain();
  }

  /** What the keychain has for an item, as it was written there. */
  private find(account: string, keychain: string): string | undefined {
    const result = this.run(["find-generic-password", "-s", SERVICE, "-a", account, "-w", keychain]);
    if (result.status === 44) return undefined;
    if (result.status !== 0) throw new Error("The saved password cannot be read from the macOS keychain.");
    return result.stdout.replace(/\r?\n$/, "");
  }

  /** The file that the keychain names now: "" when the item needs none, null without an item, undefined when nobody can say. */
  private inUse(account: string, keychain: string): string | null | undefined {
    try {
      const stored = this.find(account, keychain);
      return stored === undefined ? null : SEALED_BY.exec(stored)?.[1] ?? "";
    } catch {
      return undefined;
    }
  }

  get(name: string): string | undefined {
    const account = this.account(name);
    return this.read(account, this.whereOf(account));
  }

  private read(account: string, keychain: string, before?: string): string | undefined {
    const stored = this.find(account, keychain);
    if (stored === undefined) return undefined;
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
    try {
      return this.unseal(account, stored);
    } catch (error) {
      // Another process can have replaced it, and taken the file away, since the keychain was asked.
      if (stored === before) throw error;
      return this.read(account, keychain, stored);
    }
  }

  set(name: string, value: string): void {
    const account = this.account(name);
    const encoded = /^[\x20-\x7e]*$/.test(value) ? "v1:" + value : "v2:" + Buffer.from(value, "utf8").toString("base64");
    if (Buffer.byteLength(value) > MAX_VALUE) throw new Error("This password is too long to store in the macOS keychain.");
    const keychain = this.whereOf(account), item: JournalItem = { createdAt: this.now(), keychain, save: randomBytes(8).toString("hex") };
    // The hex form doubles the text.
    const lineOf = (stored: string) => `add-generic-password -U -s "${SERVICE}" -a "${account}" -X ${Buffer.from(stored, "utf8").toString("hex")} "${keychain}"\n`;
    const version = Buffer.byteLength(lineOf(encoded)) >= MAX_LINE ? randomBytes(8).toString("hex") : undefined;
    if (version && Buffer.byteLength(lineOf(`v3:${version}:${"x".repeat(44)}`)) >= MAX_LINE) throw new Error("The macOS keychain could not be reached.");
    const before = this.versionsOf(account).length ? this.inUse(account, keychain) : undefined;
    // Remember the item's keychain and name before writing it, so a crash before the database row is saved leaves it findable.
    this.writeEntry(account, item);
    // When this gives no answer, the key can still have arrived. Then both files stay, and `tidy` sees which one counts.
    const result = this.run(["-i"], lineOf(version ? this.seal(account, version, value) : encoded));
    // A removal alongside takes the entry away.
    if (result.status === 0 && !this.readEntry(account)) this.writeEntry(account, item);
    if (result.status !== 0 || this.read(account, keychain) !== value) {
      const now = version && this.inUse(account, keychain);
      if (version && now !== undefined && now !== version) this.drop(account, version);
      throw new Error("The password could not be saved in the macOS keychain.");
    }
    if (before) this.drop(account, before);
  }

  delete(name: string): void {
    const account = this.account(name), item = this.readEntry(account);
    if (!this.remove(account, item?.keychain ?? this.defaultKeychain())) throw new Error("The saved password could not be removed from the macOS keychain.");
    if (item) this.forget(account, item);
  }

  /** The item and the file that it names. Another file can belong to a save that is going on. */
  private remove(account: string, keychain: string): boolean {
    const version = this.versionsOf(account).length ? this.inUse(account, keychain) : undefined;
    const { status } = this.run(["delete-generic-password", "-s", SERVICE, "-a", account, keychain]);
    if (status !== 0 && status !== 44) return false;
    if (version) this.drop(account, version);
    return true;
  }

  /** The entry goes last, because it is what tells `tidy` about the other files. One that a save has written since stays. */
  private forget(account: string, item: JournalItem) {
    const isSame = (found?: JournalItem) => found?.createdAt === item.createdAt && found.save === item.save;
    if (this.versionsOf(account).length || !isSame(this.readEntry(account))) return;
    // A save can write a new one between a look and a removal. So it is moved away in one step, and only then looked at.
    const aside = join(this.indexDir(), `.${account}.${randomBytes(4).toString("hex")}.aside`);
    try {
      renameSync(this.entryFile(account), aside);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw indexError();
    }
    if (isSame(this.parseEntry(readFileSync(aside, "utf8")))) rmSync(aside, { force: true });
    else this.putBack(account, aside);
  }

  /** Unless there is one again, which is newer. */
  private putBack(account: string, aside: string) {
    try {
      linkSync(aside, this.entryFile(account));
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      // Gone means that another process has put it back.
      if (code === "ENOENT") return;
      // Not every drive has links.
      if (code !== "EEXIST" && !statSync(this.entryFile(account), { throwIfNoEntry: false })) return renameSync(aside, this.entryFile(account));
    }
    rmSync(aside, { force: true });
  }

  /** Entries that a crash has left half written go. One that was moved away counts again, so that its item is not lost. */
  private dropTemporaries(cutoff: Date) {
    try {
      for (const name of readdirSync(this.indexDir())) {
        const path = join(this.indexDir(), name), account = /^\.(.+)\.[0-9a-f]{8}\.aside$/.exec(name)?.[1];
        if (account?.startsWith(`${this.scope}-`)) this.putBack(account, path);
        if (name.startsWith(`.${this.scope}-`) && name.endsWith(".new") && this.isOlder(path, cutoff)) rmSync(path, { force: true });
      }
    } catch { /* For the next time. */ }
  }

  private isOlder(path: string, cutoff: Date): boolean {
    const found = statSync(path, { throwIfNoEntry: false });
    return !!found && found.mtimeMs < cutoff.getTime();
  }

  /**
   * Takes away items this vault wrote that are older than `cutoff` and not used, such as one left by a crash between
   * the keychain write and the database write. Only entries in this workspace/folder's index are tried, each against the
   * explicit keychain path it was written to; no other keychain item is listed or read. A failed removal stays in the
   * index and is tried again at the next start. One item at a time, so a write of another name alongside cannot be lost.
   *
   * Of an item that stays, the old encrypted files go that its key does not open, and only when the keychain says so.
   */
  tidy(used: readonly string[], cutoff: Date): void {
    let accounts: string[];
    this.dropTemporaries(cutoff);
    try { accounts = this.listAccounts(); } catch { return; /* There is no folder yet, or it is for the next time. */ }
    const wanted = new Set(used.map((name) => {
      try { return this.account(name); } catch { return ""; }
    }));
    for (const account of accounts) {
      try {
        // Read only now, because a save alongside makes it new again.
        const item = this.readEntry(account);
        if (!item) continue;
        const old = this.versionsOf(account).filter((version) => this.isOlder(this.sealedFile(account, version), cutoff));
        if (wanted.has(account) || item.createdAt >= cutoff.getTime()) {
          const used = old.length ? this.inUse(account, item.keychain) : undefined;
          // Without an item nobody knows, for example because the keychain is about to be restored.
          if (typeof used === "string") for (const version of old) if (version !== used) this.drop(account, version);
        } else if (this.remove(account, item.keychain)) {
          for (const version of old) this.drop(account, version);
          this.forget(account, item);
        }
      } catch {
        // Keychain locked or unreachable, or an entry that cannot be read: keep it and try again next time.
      }
    }
  }
}
