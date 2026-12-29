import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { resolve } from "node:path";

/** Where one folder of saved passwords keeps them, by name. */
export interface SecretVault {
  get(name: string): string | undefined;
  set(name: string, value: string): void;
  delete(name: string): void;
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
 * The keychain item name for one secret: a hash of the workspace and the folder plus the secret's name. A workspace's
 * messengers and MCP servers never share an item with another workspace or folder, and names are not shown in the item.
 */
export function keychainAccount(workspaceDir: string, folder: string, name: string): string {
  const scope = createHash("sha256").update(resolve(workspaceDir)).digest("hex").slice(0, 24);
  const account = `${scope}-${folder}-${name}`;
  if (!/^[A-Za-z0-9_.-]+$/.test(account)) throw new Error("Not a name for a password: " + name);
  return account;
}

/**
 * A macOS login-keychain generic-password item per secret. The value is stored as printable text (`v1:` + the value when
 * it is printable ASCII, otherwise `v2:` + base64) so `find-generic-password -w` prints it back unchanged; writes and
 * deletes go through `security -i` on stdin and the value is hex-encoded there (`-X`), so a secret never appears in
 * process arguments. A save is read back to confirm, because `security -i` does not report a failed line reliably.
 */
export class KeychainVault implements SecretVault {
  constructor(private readonly workspaceDir: string, private readonly folder: string, private readonly run: SecurityRun = runSecurity) {}

  private account(name: string) {
    return keychainAccount(this.workspaceDir, this.folder, name);
  }

  get(name: string): string | undefined {
    const result = this.run(["find-generic-password", "-s", SERVICE, "-a", this.account(name), "-w"]);
    if (result.status === 44) return undefined;
    if (result.status !== 0) throw new Error("The saved password cannot be read from the macOS keychain.");
    const stored = result.stdout.replace(/\r?\n$/, "");
    if (stored.startsWith("v1:")) return stored.slice(3);
    if (stored.startsWith("v2:")) return Buffer.from(stored.slice(3), "base64").toString("utf8");
    throw new Error("The item in the macOS keychain is not one that Solum saved.");
  }

  set(name: string, value: string): void {
    const account = this.account(name);
    const encoded = /^[\x20-\x7e]*$/.test(value) ? "v1:" + value : "v2:" + Buffer.from(value, "utf8").toString("base64");
    const hex = Buffer.from(encoded, "utf8").toString("hex");
    const line = `add-generic-password -U -s "${SERVICE}" -a "${account}" -X ${hex}\n`;
    if (Buffer.byteLength(line) >= MAX_LINE) throw new Error("This password is too long to store in the macOS keychain.");
    const result = this.run(["-i"], line);
    if (result.status !== 0) throw new Error("The password could not be saved in the macOS keychain.");
    if (this.get(name) !== value) throw new Error("The password could not be saved in the macOS keychain.");
  }

  delete(name: string): void {
    const result = this.run(["delete-generic-password", "-s", SERVICE, "-a", this.account(name)]);
    if (result.status !== 0 && result.status !== 44) throw new Error("The saved password could not be removed from the macOS keychain.");
  }
}
