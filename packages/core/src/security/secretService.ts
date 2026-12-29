import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, chmodSync, closeSync, constants, existsSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import type { Stats } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { keychainAccount, type SecretVault } from "./keychain.js";

/** Runs `secret-tool` (libsecret). Injected in tests; it never goes through a shell and is fixed to the tool found on PATH. */
export type SecretToolRun = (args: string[], input?: string) => { status: number; stdout: string; stderr: string };

const TOOL = "secret-tool";
const SERVICE = "com.solum.credentials";
/**
 * `secret-tool store` reads its value from stdin into an 8192-byte buffer (`read_password_stdin` in libsecret's
 * secret-tool.c): a value of 8192 bytes or more prints "password is too long" and is stored cut to 8192 bytes. The
 * encoded value (including the `v1:`/`v2:` prefix) is kept below that so a save can never be silently truncated; a
 * longer value is refused before the index or the keyring is touched. That leaves 8188 bytes of printable ASCII, or
 * 6141 bytes of UTF-8 stored as base64.
 */
const MAX_ENCODED = 8191;
const ACCOUNT = /^[a-z0-9]{24}-[A-Za-z0-9_.-]+$/;
const PROBE_ACCOUNT = "000000000000000000000000-credentials-probe";

function runSecretTool(tool: string, args: string[], input?: string): { status: number; stdout: string; stderr: string } {
  // Both streams are read on every exit, including a successful one: a diagnostic printed on stderr beside exit 0
  // (a fake tool, a warning, a locked keyring) must not be thrown away and read as a quiet, empty answer.
  const result = spawnSync(tool, args, { encoding: "utf8", input: input ?? "", stdio: ["pipe", "pipe", "pipe"], timeout: 15_000, maxBuffer: 1024 * 1024, shell: false });
  const failure = result.error as NodeJS.ErrnoException | undefined;
  if (failure && (typeof result.status !== "number" || failure.code === "ETIMEDOUT" || failure.code === "ENOBUFS")) {
    throw new Error("The system keyring could not be reached.");
  }
  if (typeof result.status !== "number") throw new Error("The system keyring could not be reached.");
  return { status: result.status, stdout: String(result.stdout ?? ""), stderr: String(result.stderr ?? "") };
}

/** The `secret-tool` program on PATH, or undefined when this Linux system has none. */
export function findSecretTool(env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const directory of (env.PATH ?? "").split(delimiter)) {
    if (!directory) continue;
    const path = join(directory, TOOL);
    try {
      if (!statSync(path).isFile()) continue;
      accessSync(path, constants.X_OK);
      return path;
    } catch {
      // Not here, or not runnable.
    }
  }
  return undefined;
}

function hasSessionBus(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.DBUS_SESSION_BUS_ADDRESS) || Boolean(env.XDG_RUNTIME_DIR && existsSync(join(env.XDG_RUNTIME_DIR, "bus")));
}

/**
 * Whether this Linux session has a Secret Service (GNOME Keyring, KWallet, KeePassXC) that `secret-tool` can reach: a
 * session bus, the tool on PATH, and an answer from the service itself. The probe is a lookup for an item Solum never
 * wrote; it reads and changes nothing. `secret-tool` exits 1 with nothing on stderr when no item matched, and prints a
 * message when the service is not there (or no session bus can be found), which is how a headless computer without a
 * keyring is told from a desktop.
 */
export function secretServiceAvailable(env: NodeJS.ProcessEnv = process.env, run?: SecretToolRun): boolean {
  if (!hasSessionBus(env)) return false;
  const tool = findSecretTool(env);
  if (!tool) return false;
  let result: { status: number; stdout: string; stderr: string };
  try {
    result = run ? run(["lookup", "service", SERVICE, "account", PROBE_ACCOUNT]) : runSecretTool(tool, ["lookup", "service", SERVICE, "account", PROBE_ACCOUNT]);
  } catch {
    return false;
  }
  if (result.stderr.trim() !== "") return false;
  return result.status === 0 || result.status === 1;
}

const badItem = () => new Error("The item in the system keyring is not one that Solum saved.");
const indexError = () => new Error("The keyring index cannot be read.");
const readError = () => new Error("The saved password cannot be read from the system keyring.");
const saveError = () => new Error("The password could not be saved in the system keyring.");
const removeError = () => new Error("The saved password could not be removed from the system keyring.");

/** Printable ASCII is kept as `v1:`, anything else as `v2:` base64, so a value comes back exactly as it went in. */
function encodeSecret(value: string): string {
  return /^[\x20-\x7e]*$/.test(value) ? "v1:" + value : "v2:" + Buffer.from(value, "utf8").toString("base64");
}

function decodeSecret(stored: string): string {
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

/** One item this vault wrote: when, and the generation of that write. The keyring item is found by its service and account attributes. */
interface KeyringItem { createdAt: number; generation?: string }

/** Same index entry (and same write), not merely one with the same timestamp. */
const sameEntry = (a: KeyringItem, b: KeyringItem) => a.createdAt === b.createdAt && a.generation === b.generation;

const newGeneration = () => randomBytes(12).toString("hex");

/** How long a same-account change waits for another Solum process holding its lock, and the SQLite busy code. */
const LOCK_WAIT_MS = 5_000;
const SQLITE_BUSY = 5;
const LOCK_MAGIC = "solum-keyring-lock-v1";
const NO_FOLLOW = (constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
const sleepCell = new Int32Array(new SharedArrayBuffer(4));
interface LockHolder { depth: number; verify: () => void }
/** Locks held by this process, by lock file path: a reentrant call from a runner hook shares the outer one. */
const heldLocks = new Map<string, LockHolder>();

const sleep = (ms: number) => { Atomics.wait(sleepCell, 0, 0, ms); };
const lockError = () => new Error("The keyring index lock is not safe to use.");
const uidNow = () => (typeof process.getuid === "function" ? process.getuid() : undefined);

/** The index and lock files must be the user's own, real, and private: no symlink and nobody else can write. */
function checkPrivateDirectory(path: string, missingOk: boolean): Stats | undefined {
  let info: Stats;
  try {
    info = lstatSync(path);
  } catch (error) {
    if (missingOk && (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw indexError();
  }
  const uid = uidNow();
  if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o022) !== 0 || (uid !== undefined && info.uid !== uid)) throw indexError();
  return info;
}

/** A publication hard link left by a crash between link() and unlink() of our own temp file; removes only that inode. */
function removePublicationLink(lockPath: string, account: string, dev: number, ino: number) {
  const directory = dirname(lockPath);
  let names: string[];
  try { names = readdirSync(directory); } catch { return; }
  const prefix = `.lock-${account}.`;
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith(".new")) continue;
    try {
      const info = lstatSync(join(directory, name));
      if (info.isFile() && !info.isSymbolicLink() && info.dev === dev && info.ino === ino) rmSync(join(directory, name), { force: true });
    } catch { /* Gone or not ours. */ }
  }
}

const safeFolder = (folder: string) => folder.replace(/[^A-Za-z0-9_.-]/g, "_");
const indexDirOf = (workspaceDir: string, folder: string) => join(workspaceDir, ".solum-keyring", safeFolder(folder));

/**
 * Whether this workspace and folder ever wrote to the Secret Service (their index directory exists). Such a workspace
 * must not quietly fall back to files because the keyring could not be reached at one start.
 */
export function hasKeyringIndex(workspaceDir: string, folder: string): boolean {
  // The base folder is checked on its own first: if `.solum-keyring` is gone from its name (a dangling link, a broken
  // mount, an entry that is not our private folder) the child lookup would say ENOENT and pretending "never used"
  // would fall back to plaintext files next to items that are still in the keyring.
  const base = join(workspaceDir, ".solum-keyring");
  let baseInfo: Stats;
  try {
    baseInfo = lstatSync(base);
  } catch (error) {
    // Truly nothing there: this workspace never used the keyring. Any other error is uncertain, so fail closed.
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
  const uid = uidNow();
  if (!baseInfo.isDirectory() || baseInfo.isSymbolicLink() || (baseInfo.mode & 0o022) !== 0 || (uid !== undefined && baseInfo.uid !== uid)) return true;
  try {
    // Anything at the folder path (a directory, or a marker file or link someone left) says this workspace used the
    // keyring; only a valid private base with a genuinely absent folder (a new folder) may start on plain files.
    lstatSync(indexDirOf(workspaceDir, folder));
    return true;
  } catch (error) {
    // An index that cannot be looked at is no reason to fall back to plain files either.
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

/**
 * Passwords and tokens in the Linux Secret Service (GNOME Keyring, KWallet, KeePassXC and others that implement the
 * freedesktop.org Secret Service API), through the `secret-tool` program of libsecret. Items use the same service
 * (`com.solum.credentials`) and the same account name as the macOS keychain (a hash of the physical workspace folder
 * and the folder name, then the secret's name; see `keychainAccount`), so a symbolic link to the same folder is the
 * same workspace and two workspaces or folders never share an item. A value is stored as `v1:` + the value when it is
 * printable ASCII, otherwise `v2:` + canonical base64, and is written on stdin, never in process arguments; a save is
 * read back to confirm it.
 *
 * A small index in the workspace (`<workspace>/.solum-keyring/<folder>/<account>.json`, one file for each item) lists
 * only the item names this workspace wrote and when, never a secret value. The file is written before the keyring
 * write, so an item left by a crash between the keyring and the database can be found and removed by `tidy` without
 * listing or reading any other keyring item. One file for each item means two Solum processes (the daemon and the stdio
 * program) writing different names never overwrite each other's entry.
 */
export class SecretServiceVault implements SecretVault {
  private readonly scope: string;

  constructor(
    private readonly workspaceDir: string,
    private readonly folder: string,
    private readonly run: SecretToolRun = (args, input) => runSecretTool(findSecretTool(process.env) ?? TOOL, args, input),
    private readonly now: () => number = Date.now,
  ) {
    // The first part of the account name is the same hash of the physical workspace and folder that the keychain uses.
    this.scope = keychainAccount(workspaceDir, folder, "scope").slice(0, 24);
  }

  private account(name: string) {
    return keychainAccount(this.workspaceDir, this.folder, name);
  }

  private indexDir() {
    return indexDirOf(this.workspaceDir, this.folder);
  }

  private entryFile(account: string) {
    return join(this.indexDir(), `${account}.json`);
  }

  private parseEntry(text: string): KeyringItem | undefined {
    try {
      const value = JSON.parse(text) as unknown;
      if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
      const { createdAt, generation } = value as Partial<KeyringItem>;
      if (typeof createdAt !== "number" || !Number.isFinite(createdAt)) return undefined;
      // Entries written before generations were recorded have none; a damaged one still fails closed.
      if (generation !== undefined && (typeof generation !== "string" || !/^[a-f0-9]{8,64}$/.test(generation))) return undefined;
      return generation === undefined ? { createdAt } : { createdAt, generation };
    } catch {
      return undefined;
    }
  }

  /** The index entry of one item; undefined when it has none. A damaged entry fails closed instead of guessing. */
  private readEntry(account: string): KeyringItem | undefined {
    this.checkIndexDirectories();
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

  private writeEntry(account: string, item: KeyringItem) {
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

  private removeEntry(account: string) {
    rmSync(this.entryFile(account), { force: true });
  }

  /** Makes the index directory chain private (0700, this user, real folders) or fails closed. */
  private ensureIndexDirectories() {
    const basePath = join(this.workspaceDir, ".solum-keyring");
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

  /** Reads may proceed only while the index directory chain is private and owned by this user. */
  private checkIndexDirectories() {
    const basePath = join(this.workspaceDir, ".solum-keyring");
    if (!checkPrivateDirectory(basePath, true)) return;
    checkPrivateDirectory(this.indexDir(), true);
  }

  /**
   * Builds a lock database in a private, uniquely named file made with O_EXCL and publishes it to the lock pathname
   * with link() (atomic; fails when a lock file is already there). The marker is never created or written through the
   * shared pathname, so a pathname swapped for a symlink or another database before our open can only be read, and the
   * identity check refuses it before any transaction is used.
   */
  private initializeLockFile(lockPath: string, account: string) {
    const directory = dirname(lockPath);
    const temporary = join(directory, `.lock-${account}.${process.pid}.${randomBytes(8).toString("hex")}.new`);
    try {
      const fd = openSync(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | NO_FOLLOW, 0o600);
      closeSync(fd);
      const db = new DatabaseSync(temporary);
      try {
        db.exec(`CREATE TABLE IF NOT EXISTS solum_keyring_lock (id INTEGER PRIMARY KEY CHECK (id = 1), magic TEXT NOT NULL); INSERT OR IGNORE INTO solum_keyring_lock (id, magic) VALUES (1, '${LOCK_MAGIC}')`);
      } finally { db.close(); }
      try {
        linkSync(temporary, lockPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw lockError();
      }
    } catch (error) {
      if (error instanceof Error && error.message === lockError().message) throw error;
      throw lockError();
    } finally {
      try { rmSync(temporary, { force: true }); } catch { /* A publication link is cleaned when next seen. */ }
    }
  }

  /**
   * One change of one item at a time, across Solum processes: an open SQLite write transaction on a small file of its
   * own beside the index (`.lock-<account>`), the same way the scheduler's job lock works. The operating system drops
   * the lock when the process ends, however it ends, so no lock is ever taken from a live owner or by age.
   *
   * Identity is checked without opening a second raw descriptor on the locked inode (closing any descriptor of the
   * inode drops the process-wide POSIX lock): the index folders and lock path are checked with lstat before opening
   * SQLite, the marker is read before taking the transaction, and path/folder dev+ino are checked again after BEGIN
   * IMMEDIATE and around every journal/keyring step. The lock database is published from a private temp file (never
   * written through the shared pathname), must be a regular private file of this user with one link (no symlink), and
   * must carry the Solum lock marker. A lock path that disappears while its journal exists, a replaced lock or index
   * folder, or any other uncertainty fails closed; files are never removed, restored or chmodded. A lock still held
   * after LOCK_WAIT_MS fails the operation without touching the lock or journal. Held locks are keyed by the physical
   * index folder, so a symlink alias of the same workspace shares the outer lock (and its generation check) instead of
   * taking a second transaction in this process.
   */
  private withAccountLock<T>(account: string, work: (verify: () => void) => T): T {
    const dirs = this.ensureIndexDirectories();
    const lockPath = join(dirs.dirPath, `.lock-${account}`);
    const held = heldLocks.get(lockPath);
    if (held) {
      held.depth++;
      try { return work(held.verify); } finally { held.depth--; }
    }
    const basePath = dirs.basePath, folderPath = dirs.dirPath;
    const baseDev = dirs.base.dev, baseIno = dirs.base.ino, folderDev = dirs.folder.dev, folderIno = dirs.folder.ino;
    const checkDirectories = () => {
      const base = checkPrivateDirectory(basePath, false);
      const folder = checkPrivateDirectory(folderPath, false);
      if (!base || !folder || base.dev !== baseDev || base.ino !== baseIno || folder.dev !== folderDev || folder.ino !== folderIno) throw lockError();
    };
    checkDirectories();
    const deadline = Date.now() + LOCK_WAIT_MS;
    const busy = () => new Error("The system keyring is busy with another Solum process.");
    let lock: DatabaseSync | undefined;
    let lockDev = 0, lockIno = 0;
    for (;;) {
      let info: Stats | undefined;
      try {
        info = lstatSync(lockPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw lockError();
      }
      if (!info) {
        // A journal can only exist after its lock file was published. Its lock file missing means the live lock path
        // was moved or removed: fail closed instead of publishing a second lock over a journal that is still there.
        if (existsSync(this.entryFile(account))) throw lockError();
        this.initializeLockFile(lockPath, account);
        checkDirectories();
        continue;
      }
      if (info.nlink === 2) {
        removePublicationLink(lockPath, account, info.dev, info.ino);
        try { info = lstatSync(lockPath); } catch { continue; }
      }
      const uid = uidNow();
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || (info.mode & 0o077) !== 0 || (uid !== undefined && info.uid !== uid)) throw lockError();
      lockDev = info.dev; lockIno = info.ino;
      const candidate = new DatabaseSync(lockPath);
      try {
        // Read-only check first: an unrelated database is refused without any write or schema change.
        const row = candidate.prepare("SELECT magic FROM solum_keyring_lock WHERE id = 1").get() as { magic?: unknown } | undefined;
        if (row?.magic !== LOCK_MAGIC) throw lockError();
        candidate.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");
      } catch (error) {
        try { candidate.close(); } catch { /* Already closed. */ }
        if ((error as { errcode?: number }).errcode === SQLITE_BUSY) {
          if (Date.now() >= deadline) throw busy();
          sleep(15);
          continue;
        }
        if (error instanceof Error && error.message === lockError().message) throw error;
        throw lockError();
      }
      // After the transaction starts, the path and the index folders must still be the very ones validated above.
      let after: Stats | undefined;
      try { after = lstatSync(lockPath); } catch { after = undefined; }
      const uidAfter = uidNow();
      const same = after && after.dev === lockDev && after.ino === lockIno && after.isFile() && after.nlink === 1 && (after.mode & 0o077) === 0 && (uidAfter === undefined || after.uid === uidAfter);
      if (!same) {
        try { candidate.close(); } catch { /* Closed. */ }
        throw lockError();
      }
      try { checkDirectories(); } catch (error) {
        try { candidate.close(); } catch { /* Closed. */ }
        throw error;
      }
      lock = candidate;
      break;
    }
    const verify = () => {
      let info: Stats | undefined;
      try { info = lstatSync(lockPath); } catch { info = undefined; }
      const uid = uidNow();
      if (!info || info.dev !== lockDev || info.ino !== lockIno || !info.isFile() || info.nlink !== 1 || (info.mode & 0o077) !== 0 || (uid !== undefined && info.uid !== uid)) throw lockError();
      checkDirectories();
    };
    heldLocks.set(lockPath, { depth: 1, verify });
    try {
      return work(verify);
    } finally {
      heldLocks.delete(lockPath);
      try { lock.close(); } catch { /* The operating system releases it when the process ends. */ }
    }
  }

  /**
   * All index files of this workspace and folder. Entries that cannot be read or are malformed are listed without an
   * item so that `tidy` leaves them alone; other files and temporary files are not looked at.
   */
  private listEntries(): { account: string; item?: KeyringItem }[] | undefined {
    this.checkIndexDirectories();
    let names: string[];
    try {
      names = readdirSync(this.indexDir());
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : undefined;
    }
    const entries: { account: string; item?: KeyringItem }[] = [];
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

  /**
   * How many keyring items match this exact service and account. `secret-tool search --all` lists matching items
   * whether their keyring is locked or not (a locked item is listed without its secret), unlike `lookup`, which
   * reports a locked item exactly like a missing one. A search that fails says nothing either way (`unknown`).
   */
  private searchItems(account: string): number {
    const result = this.run(["search", "--all", "service", SERVICE, "account", account]);
    // Only a silent, successful, empty answer means "no such item". A failed search, or one with an error on stderr
    // (a locked item is reported there), or an answer that is not a listing is "unknown": never "absent".
    if (result.status !== 0) throw new Error("The keyring could not be searched.");
    if (result.stderr.trim() !== "") throw new Error("The keyring could not be searched.");
    const lines = result.stdout.split("\n").filter((line) => line.trim() !== "");
    if (!lines.length) return 0;
    // A listing is blocks that start with a bracketed path, each with attribute/secret/label lines (`name = value`).
    const headers = lines.filter((line) => line.startsWith("[")).length;
    const labels = lines.filter((line) => line.startsWith("label = ")).length;
    const expected = lines.every((line) => line.startsWith("[") || /^[A-Za-z][A-Za-z0-9_.-]* = /.test(line));
    if (!headers || labels !== headers || !expected) throw new Error("The keyring gave an answer that cannot be read.");
    return headers;
  }

  get(name: string): string | undefined {
    const account = this.account(name);
    this.readEntry(account);
    const result = this.run(["lookup", "service", SERVICE, "account", account]);
    // `secret-tool lookup` exits 1 with nothing on stderr when no item matched, and also when the item is in a locked
    // keyring that could not be unlocked. Only a search finding no item proves it is absent; a locked item (found but
    // unreadable) or a search that fails is an error, never "no password".
    if (result.status === 1 && result.stderr.trim() === "") {
      let found: number;
      try { found = this.searchItems(account); } catch { throw readError(); }
      if (found > 0) throw readError();
      return undefined;
    }
    if (result.status !== 0 || result.stderr.trim() !== "") throw readError();
    return decodeSecret(result.stdout);
  }

  set(name: string, value: string): void {
    const account = this.account(name);
    const encoded = encodeSecret(value);
    // Checked before the index or the keyring is changed: a value secret-tool would cut short must not replace a good one.
    if (Buffer.byteLength(encoded, "utf8") > MAX_ENCODED) throw new Error("This password is too long to store in the system keyring.");
    this.withAccountLock(account, (verify) => {
      verify();
      const existing = this.readEntry(account);
      verify();
      // Remember the item's name before saving it, so a crash before the database row is saved leaves it findable. Each
      // save is a new generation, so a delete that read an earlier entry never removes this one's journal.
      this.writeEntry(account, { createdAt: existing?.createdAt ?? this.now(), generation: newGeneration() });
      verify();
      const result = this.run(["store", `--label=Solum ${this.folder}: ${name}`, "service", SERVICE, "account", account], encoded);
      verify();
      if (result.status !== 0 || result.stderr.trim() !== "") throw saveError();
      if (this.get(name) !== value) throw saveError();
      verify();
    });
  }

  /**
   * Removes the item and confirms with a lookup that it is gone. `secret-tool clear` skips items of a locked keyring
   * and still succeeds, so a successful clear alone does not prove anything was removed.
   */
  private clearStored(account: string, verify: () => void) {
    verify();
    const result = this.run(["clear", "service", SERVICE, "account", account]);
    // `clear` exits 1 with nothing on stderr when nothing matched, which is already the state we want. Any message on
    // stderr makes the outcome unknown, even beside exit 0.
    if (result.stderr.trim() !== "" || !(result.status === 0 || result.status === 1)) throw removeError();
    // `clear` skips items of a locked keyring and still succeeds, and `lookup` cannot tell a locked item from an
    // absent one. A search lists exact-attribute matches including locked items: only none found proves it is gone.
    let left: number;
    verify();
    try { left = this.searchItems(account); } catch { throw removeError(); }
    if (left > 0) throw removeError();
  }

  delete(name: string): void {
    const account = this.account(name);
    this.withAccountLock(account, (verify) => {
      verify();
      const existing = this.readEntry(account);
      verify();
      this.clearStored(account, verify);
      if (!existing) return;
      verify();
      const current = this.readEntry(account);
      // Remove the index entry only if it is still the one this delete read: a same-name save that happened meanwhile
      // (another process, or a reentrant call in this one) wrote a new generation, which must stay for tidy to find.
      verify();
      if (current && sameEntry(current, existing)) this.removeEntry(account);
    });
  }

  /**
   * Takes away items this vault wrote that are older than `cutoff` and not used, such as one left by a crash between
   * the keyring write and the database write. Only entries in this workspace/folder's index are tried; no other
   * keyring item is listed or read. A failed removal stays in the index and is tried again at the next start. One item
   * at a time, so a write of another name alongside cannot be lost.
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
        this.withAccountLock(account, (verify) => {
          verify();
          const current = this.readEntry(account);
          // Only the very entry that was listed (same generation), still old and unused, is removed.
          if (!current || !sameEntry(current, item) || wanted.has(account) || current.createdAt >= cutoff.getTime()) return;
          verify();
          this.clearStored(account, verify);
          verify();
          const after = this.readEntry(account);
          verify();
          if (after && sameEntry(after, current)) this.removeEntry(account);
        });
      } catch {
        // Keyring locked or unreachable: keep the entry and try again next time.
      }
    }
  }
}
