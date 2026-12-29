import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, chmodSync, closeSync, constants, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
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

/** How long a same-account change waits for another Solum process holding its lock, and when an abandoned lock is stale. */
const LOCK_WAIT_MS = 10_000;
const LOCK_STALE_MS = 120_000;
const sleepCell = new Int32Array(new SharedArrayBuffer(4));
interface LockHolder { depth: number; token: string }
/** Locks held by this process, by lock file path: a reentrant call from a runner hook shares the outer one. */
const heldLocks = new Map<string, LockHolder>();

const sleep = (ms: number) => { Atomics.wait(sleepCell, 0, 0, ms); };

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function readLock(lockPath: string): { pid?: number; at?: number; token?: string } | undefined {
  try {
    const value = JSON.parse(readFileSync(lockPath, "utf8")) as unknown;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    const { pid, at, token } = value as Partial<{ pid: number; at: number; token: string }>;
    return typeof pid === "number" || typeof at === "number" || typeof token === "string"
      ? { ...(typeof pid === "number" && { pid }), ...(typeof at === "number" && { at }), ...(typeof token === "string" && { token }) }
      : undefined;
  } catch {
    return undefined;
  }
}

const safeFolder = (folder: string) => folder.replace(/[^A-Za-z0-9_.-]/g, "_");
const indexDirOf = (workspaceDir: string, folder: string) => join(workspaceDir, ".solum-keyring", safeFolder(folder));

/**
 * Whether this workspace and folder ever wrote to the Secret Service (their index directory exists). Such a workspace
 * must not quietly fall back to files because the keyring could not be reached at one start.
 */
export function hasKeyringIndex(workspaceDir: string, folder: string): boolean {
  try {
    // Anything at that path (a directory, or a marker file or link someone left) says this workspace used the keyring:
    // only when nothing is there at all may it start on plain files.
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

  /**
   * One change of one item at a time, across Solum processes: a lock file beside the index (`.lock-<account>`) is
   * created with O_EXCL, so a delete and a same-name save cannot interleave around the journal entry. Reentrant calls
   * in this process (from a runner hook in tests) share the outer lock; the generation check in delete/tidy makes sure
   * such a nested save's new journal entry is never removed by the outer call. A lock left by a process that is gone,
   * or older than LOCK_STALE_MS, is broken; a lock still held past LOCK_WAIT_MS fails closed instead of waiting forever.
   */
  private withAccountLock<T>(account: string, work: () => T): T {
    const directory = this.indexDir();
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const lockPath = join(directory, `.lock-${account}`);
    const held = heldLocks.get(lockPath);
    if (held) {
      held.depth++;
      try { return work(); } finally { held.depth--; }
    }
    const token = randomBytes(12).toString("hex");
    const deadline = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      try {
        const fd = openSync(lockPath, "wx", 0o600);
        try { writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now(), token }) + "\n"); } finally { closeSync(fd); }
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      const owner = readLock(lockPath);
      let stale = false;
      if (owner) {
        if (typeof owner.pid === "number" && owner.pid !== process.pid && !pidAlive(owner.pid)) stale = true;
        if (typeof owner.at === "number" && Date.now() - owner.at > LOCK_STALE_MS) stale = true;
      } else {
        try {
          if (Date.now() - statSync(lockPath).mtimeMs > LOCK_STALE_MS) stale = true;
        } catch {
          // Released between the open and the read; try again straight away.
          if (Date.now() >= deadline) throw new Error("The system keyring is busy with another Solum process.");
          continue;
        }
      }
      if (stale) {
        // Move the stale lock aside atomically; if what was moved turns out to be a fresh lock another process just
        // took (another breaker won the race), put it back instead of dropping it.
        const aside = `${lockPath}.${randomBytes(4).toString("hex")}.stale`;
        try {
          renameSync(lockPath, aside);
          const moved = readLock(aside);
          if ((moved?.token ?? null) === (owner?.token ?? null)) rmSync(aside, { force: true });
          else {
            try { renameSync(aside, lockPath); } catch { rmSync(aside, { force: true }); }
          }
        } catch { /* Someone else released or broke it; retry. */ }
        continue;
      }
      if (Date.now() >= deadline) throw new Error("The system keyring is busy with another Solum process.");
      sleep(15);
    }
    heldLocks.set(lockPath, { depth: 1, token });
    try {
      return work();
    } finally {
      heldLocks.delete(lockPath);
      try {
        if (readLock(lockPath)?.token === token) rmSync(lockPath, { force: true });
      } catch { /* An abandoned lock is broken by the next user. */ }
    }
  }

  /**
   * All index files of this workspace and folder. Entries that cannot be read or are malformed are listed without an
   * item so that `tidy` leaves them alone; other files and temporary files are not looked at.
   */
  private listEntries(): { account: string; item?: KeyringItem }[] | undefined {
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
    this.withAccountLock(account, () => {
      const existing = this.readEntry(account);
      // Remember the item's name before saving it, so a crash before the database row is saved leaves it findable. Each
      // save is a new generation, so a delete that read an earlier entry never removes this one's journal.
      this.writeEntry(account, { createdAt: existing?.createdAt ?? this.now(), generation: newGeneration() });
      const result = this.run(["store", `--label=Solum ${this.folder}: ${name}`, "service", SERVICE, "account", account], encoded);
      if (result.status !== 0 || result.stderr.trim() !== "") throw saveError();
      if (this.get(name) !== value) throw saveError();
    });
  }

  /**
   * Removes the item and confirms with a lookup that it is gone. `secret-tool clear` skips items of a locked keyring
   * and still succeeds, so a successful clear alone does not prove anything was removed.
   */
  private clearStored(account: string) {
    const result = this.run(["clear", "service", SERVICE, "account", account]);
    // `clear` exits 1 with nothing on stderr when nothing matched, which is already the state we want. Any message on
    // stderr makes the outcome unknown, even beside exit 0.
    if (result.stderr.trim() !== "" || !(result.status === 0 || result.status === 1)) throw removeError();
    // `clear` skips items of a locked keyring and still succeeds, and `lookup` cannot tell a locked item from an
    // absent one. A search lists exact-attribute matches including locked items: only none found proves it is gone.
    let left: number;
    try { left = this.searchItems(account); } catch { throw removeError(); }
    if (left > 0) throw removeError();
  }

  delete(name: string): void {
    const account = this.account(name);
    this.withAccountLock(account, () => {
      const existing = this.readEntry(account);
      this.clearStored(account);
      if (!existing) return;
      const current = this.readEntry(account);
      // Remove the index entry only if it is still the one this delete read: a same-name save that happened meanwhile
      // (another process, or a reentrant call in this one) wrote a new generation, which must stay for tidy to find.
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
        this.withAccountLock(account, () => {
          const current = this.readEntry(account);
          // Only the very entry that was listed (same generation), still old and unused, is removed.
          if (!current || !sameEntry(current, item) || wanted.has(account) || current.createdAt >= cutoff.getTime()) return;
          this.clearStored(account);
          const after = this.readEntry(account);
          if (after && sameEntry(after, current)) this.removeEntry(account);
        });
      } catch {
        // Keyring locked or unreachable: keep the entry and try again next time.
      }
    }
  }
}
