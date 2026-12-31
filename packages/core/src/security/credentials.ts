import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { told } from "../texts.js";
import { replaceFileSync } from "../replaceFile.js";
import { KeychainVault, type SecretVault } from "./keychain.js";
import { hasKeyringIndex, SecretServiceVault, secretServiceAvailable, type SecretToolRun } from "./secretService.js";
import { credentialManagerAvailable, hasCredentialManagerIndex, WindowsCredentialVault } from "./windowsCredentialManager.js";

const UNUSED_MS = 60 * 60 * 1000;

/**
 * The user's default keychain (usually the login keychain) is used by the app on macOS, chosen through
 * `security default-keychain -d user` without changing it. On Linux a desktop Secret Service (GNOME Keyring, KWallet,
 * KeePassXC) is used when `secret-tool` is on PATH, a session bus exists and the service answers; a headless system
 * without one keeps the private files. On Windows the Credential Manager is used when Windows PowerShell can reach
 * it (the probe compiles its P/Invoke helper and asks for nothing); a computer without it keeps the private files.
 * A workspace and folder that already used the OS store (its `.solum-keychain` or `.solum-keyring` index exists)
 * stays on it even if the probe fails at a later start, failing closed rather than writing the password as a file.
 * Tests and development (NODE_ENV=test / VITEST), `SOLUM_CREDENTIALS=file` and other systems keep the files as
 * before.
 */
export function systemVault(workspaceDir: string, folder: string, platform: string = process.platform, env: NodeJS.ProcessEnv = process.env, run?: SecretToolRun): SecretVault | undefined {
  if (env.SOLUM_CREDENTIALS === "file" || env.NODE_ENV === "test" || env.VITEST) return undefined;
  if (platform === "darwin") return new KeychainVault(workspaceDir, folder);
  if (platform === "linux") {
    if (secretServiceAvailable(env, run)) return new SecretServiceVault(workspaceDir, folder, run);
    // The keyring was used for this workspace and folder before (it has the index of what Solum put there), so a
    // probe that fails now (headless start, locked keyring, no session bus yet) must fail closed instead of reading
    // and writing plaintext files next to the items that are still in the keyring. Only a folder that never used the
    // keyring, or the explicit SOLUM_CREDENTIALS=file choice above, keeps password files on a headless system.
    if (hasKeyringIndex(workspaceDir, folder)) return new SecretServiceVault(workspaceDir, folder, run);
  }
  if (platform === "win32") {
    if (credentialManagerAvailable(env, run)) return new WindowsCredentialVault(workspaceDir, folder, run);
    // As on Linux: a workspace and folder that already stored passwords in the Credential Manager stay on it even
    // when Windows PowerShell cannot be reached at a later start, instead of writing plaintext files next to items
    // that are still in the store. Only a folder that never used it, or SOLUM_CREDENTIALS=file, keeps files.
    if (hasCredentialManagerIndex(workspaceDir, folder)) return new WindowsCredentialVault(workspaceDir, folder, run);
  }
  return undefined;
}

/**
 * Passwords and tokens for the services that the user connects. On macOS in the app they are generic-password items in
 * the default keychain (usually the login keychain), on Linux desktops items of the Secret Service, and on Windows
 * generic credentials in the Credential Manager; elsewhere (and in tests) each is a file of its own that only this
 * account can read. They never go into the settings or the database, and no request answers with one. A name is used
 * once and never gets another value, so what one process saves or removes cannot touch what another one uses. A
 * password saved as a file before is moved into the OS store on its first read.
 */
export class Credentials {
  private readonly dir: string;

  /** Each folder has one owner, because `removeUnused` takes away what its caller does not know. */
  constructor(workspaceDir: string, folder = "credentials", private readonly vault: SecretVault | undefined = systemVault(workspaceDir, folder)) {
    this.dir = join(workspaceDir, folder);
  }

  /** A caller must use the credential namespace of its own workspace and folder. */
  belongsTo(workspaceDir:string, folder:string):boolean { return this.dir === join(workspaceDir,folder); }

  private path(name: string) {
    if (!/^[\w-]+$/.test(name)) throw new Error("Not a name for a password: " + name);
    return join(this.dir, name);
  }

  private readFile(name: string): string | undefined {
    try {
      return readFileSync(this.path(name), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw told(Error, "The file with a saved password cannot be read.");
    }
  }

  get(name: string): string | undefined {
    if (!this.vault) return this.readFile(name);
    const stored = this.vault.get(name);
    if (stored !== undefined) return stored;
    // Saved before the keychain was used: move it over on the first read, and keep the file until the save succeeded.
    const legacy = this.readFile(name);
    if (legacy === undefined) return undefined;
    this.vault.set(name, legacy);
    rmSync(this.path(name), { force: true });
    return legacy;
  }

  /** Refuses where other accounts could read the file. With the keychain, nothing is written to the workspace. */
  add(name: string, value: string) {
    const path = this.path(name);
    if (this.vault) {
      this.vault.set(name, value);
      rmSync(path, { force: true });
      return;
    }
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const temporary = path + ".new";
    try {
      writeFileSync(temporary, "", { mode: 0o600, flag: "wx" });
      // Some drives refuse it, or accept it without effect. What counts is the mode that the file has then.
      try { chmodSync(temporary, 0o600); } catch { /* Checked below. */ }
      // Windows has no such modes.
      if (process.platform !== "win32" && statSync(temporary).mode & 0o077) {
        throw told(Error, "Solum saves no password here, because the drive of this workspace lets other accounts read it.");
      }
      writeFileSync(temporary, value);
      replaceFileSync(temporary, path);
    } finally {
      rmSync(temporary, { force: true });
    }
  }

  delete(name: string) {
    const path = this.path(name);
    this.vault?.delete(name);
    rmSync(path, { force: true });
  }

  /** Removes what Solum left behind when it stopped in the middle of a change. A new file may still be about to be used. */
  removeUnused(used: string[]) {
    this.vault?.tidy?.(used, new Date(Date.now() - UNUSED_MS));
    if (!existsSync(this.dir)) return;
    for (const name of readdirSync(this.dir)) {
      const age = Date.now() - (statSync(join(this.dir, name), { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (!used.includes(name) && age > UNUSED_MS) rmSync(join(this.dir, name), { force: true });
    }
  }
}
