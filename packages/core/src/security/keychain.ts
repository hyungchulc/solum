import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { physicalPath } from "../paths.js";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { ANSWER_MS, askProgram, StoreRefused, type StoreRun } from "./passwordGate.js";

/** Where one folder of saved passwords keeps them, by name. */
export interface SecretVault {
  /** Undefined only when there surely is none. When the store does not say, this fails with `StoreRefused`. */
  get(name: string): Promise<string | undefined>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
  /** Removes items of this vault that are older than `cutoff` and that the caller no longer uses. */
  tidy?(used: readonly string[], cutoff: Date): Promise<void>;
}

/** Runs `/usr/bin/security`. Injected in tests; it never goes through a shell and is fixed to the system binary. */
export type SecurityRun = StoreRun;

const SECURITY = "/usr/bin/security";
/** What the items are called in Keychain Access. */
export const KEYCHAIN_SERVICE = "com.solum.credentials";
const SERVICE = KEYCHAIN_SERVICE;
const INDEX = ".solum-keychain";
/** `security -i` reads commands from stdin with a fixed 4096-byte line buffer. */
const MAX_LINE = 4096;
/** The tokens of a sign-in can take some 16 KB each. Nothing that Solum saves is longer than this. */
const MAX_VALUE = 256 * 1024;
/** A nonce of 12 bytes goes before what is encrypted, and a tag of 16 after it. */
const NONCE = 12, TAG = 16;
const SEALED = /^(.+)\.([0-9a-f]{16})\.sealed$/, SEALED_BY = /^v3:([0-9a-f]{16}):([A-Za-z0-9+/]{43}=)$/;
const LOCK = ".lock";
/** An entry of the index has a time and a path. */
const MAX_ENTRY = 64 * 1024;
const ACCOUNT = /^[a-z0-9]{24}-[A-Za-z0-9_.-]+$/;

/** `errSecItemNotFound`. */
const NOT_FOUND = 44;
/** `errSecNoSuchKeychain`: the file of the keychain with this one item is away, and nobody was asked. */
const NO_SUCH_KEYCHAIN = 50;
/**
 * `security` ends with the last byte of the `OSStatus`. These are the ones that say that the person was not asked, said no or wrote a
 * wrong password: `errSecInteractionRequired` (-25315), `errSecInteractionNotAllowed` (-25308), `errSecAuthFailed` (-25293),
 * `errSecNotAvailable` (-25291), `errSecUserCanceled` (-128), and of Authorization Services denied, canceled and interaction not
 * allowed (-60005 to -60007).
 */
const REFUSED: ReadonlySet<number> = new Set([-25315, -25308, -25293, -25291, -128, -60005, -60006, -60007].map((status) => status & 0xff));

const runSecurity: SecurityRun = (args, input) => askProgram(SECURITY, args, input, "The macOS keychain could not be reached.");

const isMine = (uid: bigint) => !process.getuid || uid === BigInt(process.getuid());

/** Whatever lies there now, no more is read than Solum could have written, no link is followed and nothing is waited for. */
function readOwn(path: string, min: number, max: number): Buffer {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const found = fstatSync(file);
    if (!found.isFile() || found.size < min || found.size > max) throw badItem();
    const bytes = Buffer.alloc(found.size);
    for (let at = 0, read; at < bytes.length; at += read) if (!(read = readSync(file, bytes, at, bytes.length - at, at))) throw badItem();
    return bytes;
  } finally {
    closeSync(file);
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
const movedError = () => new Error("The folder with the list of saved passwords was replaced in the middle of a change. Try again.");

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
 * read back. So at any moment the file that the keychain names is there, whichever step fails. What a crash leaves
 * behind goes with `tidy`. Changes go one after the other, also those of two processes (see `alone`).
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
  /** Which folders and which lock this change has, while it goes on. */
  private held: string | undefined;

  constructor(
    private readonly workspaceDir: string,
    private readonly folder: string,
    private readonly run: SecurityRun = runSecurity,
    private readonly now: () => number = Date.now,
    /** How long a change waits for one of another Solum. Longer than one answer of the keychain can take. */
    private readonly waitMs = ANSWER_MS + 5_000,
  ) {
    this.scope = scopeOf(workspaceDir, folder);
  }

  private account(name: string) {
    return keychainAccount(this.workspaceDir, this.folder, name);
  }

  /** One question. Whatever keeps an answer from coming is no answer about the item. */
  private async ask(args: string[], input?: string): Promise<{ status: number; stdout: string }> {
    try {
      return await this.run(args, input);
    } catch (error) {
      throw error instanceof StoreRefused ? error : new StoreRefused((error as Error).message);
    }
  }

  /** The user's default keychain now, asked once and used explicitly for new items. */
  private async defaultKeychain(): Promise<string> {
    if (this.path === undefined) {
      const result = await this.ask(["default-keychain", "-d", "user"]);
      const match = result.status === 0 ? /"([^"]+)"/.exec(result.stdout) : null;
      if (!match || /[\r\n"]|\\/.test(match[1]!)) throw new Error("The macOS keychain could not be reached.");
      this.path = match[1]!;
    }
    return this.path;
  }

  private indexDir() {
    const safe = this.folder.replace(/[^A-Za-z0-9_.-]/g, "_");
    return join(this.workspaceDir, INDEX, safe);
  }

  private entryFile(account: string) {
    return join(this.indexDir(), `${account}.json`);
  }

  /**
   * Which folders these are, by what they are and not by name; undefined when there is none yet. The way to the workspace can
   * go through a link. In it, everything is a folder of its own that belongs to this user, so nobody is led elsewhere.
   */
  private folders(): string | undefined {
    const found = [dirname(this.indexDir()), this.indexDir()].map((path) => {
      let stat = lstatSync(path, { throwIfNoEntry: false, bigint: true });
      if (!stat) return undefined;
      if (!stat.isDirectory() || !isMine(stat.uid)) throw indexError();
      if (stat.mode & 0o077n) {
        chmodSync(path, 0o700);
        stat = lstatSync(path, { bigint: true });
        if (!stat.isDirectory() || stat.mode & 0o022n) throw indexError();
      }
      return `${stat.dev}:${stat.ino}`;
    });
    return found.includes(undefined) ? undefined : found.join(" ");
  }

  /** The same with the lock in there. It is only looked at: closing it here would end a lock that another vault of this process has on it. */
  private place(): string | undefined {
    const folders = this.folders(), lock = lstatSync(join(this.indexDir(), LOCK), { throwIfNoEntry: false, bigint: true });
    if (!folders || !lock) return undefined;
    if (!lock.isFile() || lock.nlink !== 1n || !isMine(lock.uid)) throw indexError();
    return `${folders} ${lock.dev}:${lock.ino}`;
  }

  /**
   * Before every step of a change. When the folder was moved away and another one is there now, for example by a restore, another
   * Solum can be working in that one with a lock of its own. What it has is newer, so this change ends and leaves it alone.
   */
  private still() {
    if (this.held === undefined || this.place() !== this.held) throw movedError();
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
    if (!this.folders()) return undefined;
    let text: Buffer | undefined;
    try {
      text = readOwn(this.entryFile(account), 0, MAX_ENTRY);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    }
    const item = text && this.parseEntry(text.toString("utf8"));
    if (item === undefined) throw indexError();
    return item;
  }

  private writeEntry(account: string, item: JournalItem) {
    this.still();
    const temporary = join(this.indexDir(), `.${account}.${process.pid}.${randomBytes(4).toString("hex")}.new`);
    try {
      writeFileSync(temporary, JSON.stringify(item) + "\n", { mode: 0o600, flag: "w" });
      try { chmodSync(temporary, 0o600); } catch { /* Checked by the mode above where the drive has modes. */ }
      this.still();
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
    try { this.still(); rmSync(this.sealedFile(account, version), { force: true }); } catch { /* See above. */ }
  }

  /** Keeps a long value in a new file that only the answer of this opens. No other file is touched. */
  private seal(account: string, version: string, value: string): string {
    this.still();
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
    try {
      const sealed = readOwn(this.sealedFile(account, version), NONCE + TAG, NONCE + MAX_VALUE + TAG);
      const cipher = createDecipheriv("aes-256-gcm", Buffer.from(key!, "base64"), sealed.subarray(0, NONCE), { authTagLength: TAG }).setAAD(Buffer.from(`${account}.${version}`)).setAuthTag(sealed.subarray(-TAG));
      return Buffer.concat([cipher.update(sealed.subarray(NONCE, -TAG)), cipher.final()]).toString("utf8");
    } catch {
      throw badItem();
    }
  }

  /** The items of this workspace and folder that have an index file. Other files are not looked at. */
  private listAccounts(): string[] {
    if (!this.folders()) return [];
    return readdirSync(this.indexDir()).filter((name) => !name.startsWith(".") && name.endsWith(".json")).map((name) => name.slice(0, -5))
      .filter((account) => account.startsWith(this.scope + "-") && ACCOUNT.test(account));
  }

  /** Where an item lives: the keychain recorded with it, so changing the default keychain never hides or forgets it. */
  private async whereOf(account: string): Promise<string> {
    return this.readEntry(account)?.keychain ?? await this.defaultKeychain();
  }

  /**
   * What the keychain has for an item, as it was written there. Only one code says that there is none. A code that nobody knows is taken
   * for a refusal, so that Solum neither forgets a password nor goes on asking.
   */
  private async find(account: string, keychain: string): Promise<string | undefined> {
    const result = await this.ask(["find-generic-password", "-s", SERVICE, "-a", account, "-w", keychain]);
    if (result.status === NOT_FOUND) return undefined;
    if (result.status === NO_SUCH_KEYCHAIN) throw new Error("The saved password cannot be read, because the keychain that it is in is not there.");
    if (result.status !== 0) throw new StoreRefused(`The saved password cannot be read from the macOS keychain (${result.status}).`);
    return result.stdout.replace(/\r?\n$/, "");
  }

  /** The file that the keychain names now: "" when the item needs none, null without an item, undefined when nobody can say. */
  private async inUse(account: string, keychain: string): Promise<string | null | undefined> {
    try {
      const stored = await this.find(account, keychain);
      return stored === undefined ? null : SEALED_BY.exec(stored)?.[1] ?? "";
    } catch (error) {
      if (error instanceof StoreRefused) throw error;
      return undefined;
    }
  }

  async get(name: string): Promise<string | undefined> {
    const account = this.account(name);
    return this.read(account, await this.whereOf(account));
  }

  private async read(account: string, keychain: string, before?: string): Promise<string | undefined> {
    const stored = await this.find(account, keychain);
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

  async set(name: string, value: string): Promise<void> {
    const account = this.account(name);
    const encoded = /^[\x20-\x7e]*$/.test(value) ? "v1:" + value : "v2:" + Buffer.from(value, "utf8").toString("base64");
    if (Buffer.byteLength(value) > MAX_VALUE) throw new Error("This password is too long to store in the macOS keychain.");
    await this.alone(() => this.save(account, value, encoded));
  }

  private async save(account: string, value: string, encoded: string) {
    const keychain = await this.whereOf(account);
    // The hex form doubles the text.
    const lineOf = (stored: string) => `add-generic-password -U -s "${SERVICE}" -a "${account}" -X ${Buffer.from(stored, "utf8").toString("hex")} "${keychain}"\n`;
    const version = Buffer.byteLength(lineOf(encoded)) >= MAX_LINE ? randomBytes(8).toString("hex") : undefined;
    if (version && Buffer.byteLength(lineOf(`v3:${version}:${"x".repeat(44)}`)) >= MAX_LINE) throw new Error("The macOS keychain could not be reached.");
    const before = this.versionsOf(account).length ? await this.inUse(account, keychain) : undefined;
    // Remember the item's keychain and name before writing it, so a crash before the database row is saved leaves it findable.
    this.writeEntry(account, { createdAt: this.now(), keychain });
    // When this gives no answer, now or when it is read back, the key can still have arrived. Then both files stay, and `tidy` sees which one counts.
    const line = lineOf(version ? this.seal(account, version, value) : encoded);
    this.still();
    const result = await this.ask(["-i"], line);
    // The folder that is here now may not say that this item exists, so nobody is told that it is saved.
    this.still();
    if (REFUSED.has(result.status)) throw new StoreRefused(`The password could not be saved in the macOS keychain (${result.status}).`);
    const readBack = result.status === 0 && await this.read(account, keychain) === value;
    // The folder and its lock can have been replaced, for example by a restore, while the keychain answered or was read
    // back: then nothing here is the one that saved it, so neither success nor cleanup is reported for the old folder.
    this.still();
    if (!readBack) {
      const now = version && await this.inUse(account, keychain);
      if (version && now !== undefined && now !== version) this.drop(account, version);
      throw new Error("The password could not be saved in the macOS keychain.");
    }
    if (before) this.drop(account, before);
  }

  async delete(name: string): Promise<void> {
    const account = this.account(name);
    await this.alone(async () => {
      const item = this.readEntry(account);
      if (!await this.remove(account, item?.keychain ?? await this.defaultKeychain())) throw new Error("The saved password could not be removed from the macOS keychain.");
      if (item) this.forget(account, item);
    });
  }

  /** The item and the file that it names. */
  private async remove(account: string, keychain: string): Promise<boolean> {
    const version = this.versionsOf(account).length ? await this.inUse(account, keychain) : undefined;
    this.still();
    const { status } = await this.ask(["delete-generic-password", "-s", SERVICE, "-a", account, keychain]);
    // Also with no entry to forget afterwards: a folder that was replaced while the keychain answered is not this change's.
    this.still();
    if (REFUSED.has(status)) throw new StoreRefused(`The saved password could not be removed from the macOS keychain (${status}).`);
    if (status !== 0 && status !== NOT_FOUND) return false;
    if (version) this.drop(account, version);
    return true;
  }

  /** The entry goes last, because it is what tells `tidy` about the other files. Only the one that was read, never a newer one. */
  private forget(account: string, item: JournalItem) {
    this.still();
    if (this.versionsOf(account).length) return;
    const now = this.readEntry(account);
    this.still();
    if (now?.createdAt === item.createdAt && now.keychain === item.keychain) rmSync(this.entryFile(account), { force: true });
  }

  /** Entries that a crash has left half written. */
  private dropTemporaries(cutoff: Date) {
    try {
      if (!this.folders()) return;
      for (const name of readdirSync(this.indexDir())) {
        const path = join(this.indexDir(), name);
        if (name.startsWith(`.${this.scope}-`) && name.endsWith(".new") && this.isOlder(path, cutoff)) rmSync(path, { force: true });
      }
    } catch { /* For the next time. */ }
  }

  /**
   * Runs one change alone, also next to another Solum on this workspace: an item, its entry and its file go together, and only
   * the entry says in which keychain the item is. As in `lockJob`, the lock is an open write transaction on a file of its own,
   * which the system ends with the process, so a crash leaves none behind. It counts for the folder that it is in, see `still`.
   */
  private async alone<T>(work: () => Promise<T>): Promise<T> {
    const path = join(this.indexDir(), LOCK);
    let place: string | undefined, lock: DatabaseSync;
    this.folders();
    mkdirSync(this.indexDir(), { recursive: true, mode: 0o700 });
    try {
      // Nothing is opened when something is there, whatever it is.
      if (this.folders()) writeFileSync(path, "", { mode: 0o600, flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (!(place = this.place())) throw movedError();
    try {
      lock = new DatabaseSync(path);
    } catch {
      throw indexError();
    }
    try {
      // SQLite would wait with everything else standing still.
      lock.exec("PRAGMA busy_timeout = 0");
      for (const until = performance.now() + this.waitMs; ;) {
        try {
          lock.exec("BEGIN IMMEDIATE");
          break;
        } catch {
          if (this.place() !== place) throw movedError();
          if (performance.now() >= until) throw new Error("The saved passwords are being changed by another Solum. Try again.");
        }
        await sleep(20);
      }
      // It can have been replaced while this waited.
      this.held = place;
      this.still();
      return await work();
    } finally {
      this.held = undefined;
      lock.close();
    }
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
  async tidy(used: readonly string[], cutoff: Date): Promise<void> {
    let accounts: string[];
    this.dropTemporaries(cutoff);
    try { accounts = this.listAccounts(); } catch { return; /* There is no folder yet, or it is for the next time. */ }
    const wanted = new Set(used.map((name) => {
      try { return this.account(name); } catch { return ""; }
    }));
    for (const account of accounts) {
      try {
        await this.alone(async () => {
          // Read only now, because a save can have made it new again.
          const item = this.readEntry(account);
          if (!item) return;
          const old = this.versionsOf(account).filter((version) => this.isOlder(this.sealedFile(account, version), cutoff));
          if (wanted.has(account) || item.createdAt >= cutoff.getTime()) {
            const used = old.length ? await this.inUse(account, item.keychain) : undefined;
            // Without an item nobody knows, for example because the keychain is about to be restored.
            if (typeof used === "string") for (const version of old) if (version !== used) this.drop(account, version);
          } else if (await this.remove(account, item.keychain)) {
            for (const version of old) this.drop(account, version);
            this.forget(account, item);
          }
        });
      } catch (error) {
        // The others would only bring the same question again. All of them stay, for the next time.
        if (error instanceof StoreRefused) throw error;
        // An entry that cannot be read: keep it and try again next time.
      }
    }
  }
}

/** Every keychain in which this workspace has saved passwords, with how many, by its index and without asking macOS. */
export function keychainsOf(workspaceDir: string): Map<string, number> {
  const found = new Map<string, number>(), root = join(workspaceDir, INDEX);
  const namesIn = (dir: string) => { try { return readdirSync(dir); } catch { return []; } };
  for (const folder of namesIn(root)) {
    for (const name of namesIn(join(root, folder))) {
      if (name.startsWith(".") || !name.endsWith(".json")) continue;
      try {
        const { keychain } = JSON.parse(readFileSync(join(root, folder, name), "utf8")) as Partial<JournalItem>;
        if (typeof keychain === "string" && keychain) found.set(keychain, (found.get(keychain) ?? 0) + 1);
      } catch { /* A damaged entry does not say where its item is. */ }
    }
  }
  return found;
}
