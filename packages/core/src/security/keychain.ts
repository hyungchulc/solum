import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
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
    const stdout = execFileSync(SECURITY, args, { encoding: "utf8", input: input ?? "", stdio: ["pipe", "pipe", "pipe"], timeout: 15_000, maxBuffer: 8 * 1024 * 1024 });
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
 * (normally the login keychain) and then passes explicitly to every find, add, delete and dump command. Neither the
 * default keychain nor the search list is changed. A value is stored as printable text (`v1:` + the value when it is
 * printable ASCII, otherwise `v2:` + canonical base64) so `find-generic-password -w` prints it back unchanged. Writes
 * and deletes go through `security -i` on stdin with the stored text hex-encoded (`-X`), so a secret never appears in
 * process arguments, and a save is read back to confirm it.
 */
export class KeychainVault implements SecretVault {
  private readonly scope: string;
  private path: string | undefined;

  constructor(private readonly workspaceDir: string, private readonly folder: string, private readonly run: SecurityRun = runSecurity) {
    this.scope = scopeOf(workspaceDir, folder);
  }

  private account(name: string) {
    return keychainAccount(this.workspaceDir, this.folder, name);
  }

  /** The user's default keychain, used explicitly for reads, writes, deletes and the dump alike. */
  private keychain(): string {
    if (this.path === undefined) {
      const result = this.run(["default-keychain", "-d", "user"]);
      const match = result.status === 0 ? /"([^"]+)"/.exec(result.stdout) : null;
      if (!match || /[\r\n"]|\\/.test(match[1]!)) throw new Error("The macOS keychain could not be reached.");
      this.path = match[1]!;
    }
    return this.path;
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
    const result = this.run(["-i"], line);
    if (result.status !== 0) throw new Error("The password could not be saved in the macOS keychain.");
    if (this.get(name) !== value) throw new Error("The password could not be saved in the macOS keychain.");
  }

  delete(name: string): void {
    const result = this.run(["delete-generic-password", "-s", SERVICE, "-a", this.account(name), this.keychain()]);
    if (result.status !== 0 && result.status !== 44) throw new Error("The saved password could not be removed from the macOS keychain.");
  }

  /**
   * Takes away Solum items of this workspace and folder that are older than `cutoff` and not used, such as one left by a
   * crash between the keychain write and the database write. Only items with this service and this scope's account prefix
   * are looked at; nothing else in the keychain is read, changed or deleted.
   */
  tidy(used: readonly string[], cutoff: Date): void {
    const result = this.run(["dump-keychain", this.keychain()]);
    if (result.status !== 0) throw new Error("The saved passwords cannot be read from the macOS keychain.");
    const wanted = new Set(used.map((name) => {
      try { return this.account(name); } catch { return ""; }
    }));
    // `dump-keychain` prints metadata (never values) as one block per item, starting with `class:`. A `keychain:` line
    // may come once or before each item; either way a new `class:` line starts the next item.
    let item: { kind: string; service?: string; account?: string; created?: number } | undefined;
    const items: { kind: string; service?: string; account?: string; created?: number }[] = [];
    for (const line of result.stdout.split(/\r?\n/)) {
      const kind = /^class: "([^"]*)"/.exec(line)?.[1];
      if (kind !== undefined) {
        item = { kind };
        items.push(item);
        continue;
      }
      if (!item) continue;
      const service = /^\s*"svce"<blob>="([^"]*)"/.exec(line);
      if (service) { item.service = service[1]; continue; }
      const account = /^\s*"acct"<blob>="([^"]*)"/.exec(line);
      if (account) { item.account = account[1]; continue; }
      const stamp = /^\s*"cdat"<timedate>[^"]*"(\d{14})Z/.exec(line);
      if (stamp) {
        const s = stamp[1]!;
        const created = Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12), +s.slice(12, 14));
        if (Number.isFinite(created)) item.created = created;
      }
    }
    for (const candidate of items) {
      if (candidate.kind !== "genp" || candidate.service !== SERVICE) continue;
      const account = candidate.account;
      if (!account || !account.startsWith(this.scope + "-") || wanted.has(account)) continue;
      if (candidate.created === undefined || candidate.created >= cutoff.getTime()) continue;
      const removed = this.run(["delete-generic-password", "-s", SERVICE, "-a", account, this.keychain()]);
      if (removed.status !== 0 && removed.status !== 44) throw new Error("The saved password could not be removed from the macOS keychain.");
    }
  }
}
