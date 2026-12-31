import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { told } from "../texts.js";
import { replaceFileSync } from "../replaceFile.js";
import { KeychainVault, keychainAccount, type SecretVault } from "./keychain.js";
import { passwordGate, PasswordsLocked, type PasswordGate } from "./passwordGate.js";
import { hasKeyringIndex, SecretServiceVault, secretServiceAvailable, type SecretToolRun } from "./secretService.js";
import { credentialManagerAvailable, hasCredentialManagerIndex, WindowsCredentialVault } from "./windowsCredentialManager.js";

const UNUSED_MS = 60 * 60 * 1000;
/** Where the vaults list what they have saved: on macOS, and on Linux and Windows. */
const INDEXES = [".solum-keychain", ".solum-keyring"];

/** Whether there is a store does not change while Solum runs, and each look starts a program. */
let probed: Promise<boolean> | undefined;
const probe = (env: NodeJS.ProcessEnv, look: () => Promise<boolean>) => (env === process.env ? probed ??= look() : look());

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
export async function systemVault(workspaceDir: string, folder: string, platform: string = process.platform, env: NodeJS.ProcessEnv = process.env, run?: SecretToolRun): Promise<SecretVault | undefined> {
  if (env.SOLUM_CREDENTIALS === "file" || env.NODE_ENV === "test" || env.VITEST) return undefined;
  if (platform === "darwin") return new KeychainVault(workspaceDir, folder);
  if (platform === "linux") {
    if (await probe(env, () => secretServiceAvailable(env, run))) return new SecretServiceVault(workspaceDir, folder, run);
    // The keyring was used for this workspace and folder before (it has the index of what Solum put there), so a
    // probe that fails now (headless start, locked keyring, no session bus yet) must fail closed instead of reading
    // and writing plaintext files next to the items that are still in the keyring. Only a folder that never used the
    // keyring, or the explicit SOLUM_CREDENTIALS=file choice above, keeps password files on a headless system.
    if (hasKeyringIndex(workspaceDir, folder)) return new SecretServiceVault(workspaceDir, folder, run);
  }
  if (platform === "win32") {
    if (await probe(env, () => credentialManagerAvailable(env, run))) return new WindowsCredentialVault(workspaceDir, folder, run);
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
 *
 * The store can wait for the person, so everything that reaches it goes on beside the rest and through the one `PasswordGate`
 * of the workspace. When the store does not answer, each of these fails with `PasswordsLocked`, which never means that there is no
 * password. `saved` says that without asking.
 */
export class Credentials {
  private readonly dir: string;
  private readonly gate: PasswordGate;
  private store: Promise<SecretVault | undefined> | undefined;

  /** Each folder has one owner, because `removeUnused` takes away what its caller does not know. */
  constructor(private readonly workspaceDir: string, private readonly folder = "credentials", vault?: SecretVault) {
    this.dir = join(workspaceDir, folder);
    this.gate = passwordGate(workspaceDir);
    if (vault) this.store = Promise.resolve(vault);
  }

  /** A caller must use the credential namespace of its own workspace and folder. */
  belongsTo(workspaceDir:string, folder:string):boolean { return this.dir === join(workspaceDir,folder); }

  /** Looked for only when a password is needed, because the look starts a program too. */
  private vault() { return this.store ??= systemVault(this.workspaceDir, this.folder); }
  private key(name: string) { return `${this.folder}/${name}`; }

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

  /**
   * Whether there is a password of this name, without reading it: by the file, or by the list beside the keychain or keyring, which has
   * had an entry for each one since the first version that used them. What the store itself has said since Solum started counts for
   * more, because an item can be gone from it, such as on another Mac. Only for a look at the state: who uses a password reads it.
   */
  saved(name: string): boolean {
    if (existsSync(this.path(name))) return true;
    return this.gate.known.get(this.key(name)) ?? INDEXES.some((index) => existsSync(join(this.workspaceDir, index, this.folder, `${keychainAccount(this.workspaceDir, this.folder, name)}.json`)));
  }

  /** Undefined when there is none. `signal` ends only this wait. */
  async get(name: string, signal?: AbortSignal): Promise<string | undefined> {
    this.path(name);
    const vault = await this.vault();
    if (!vault) return this.readFile(name);
    return this.gate.read(this.key(name), async () => {
      const stored = await vault.get(name);
      if (stored !== undefined) return stored;
      // Saved before the keychain was used: move it over on the first read, and keep the file until the save succeeded.
      const legacy = this.readFile(name);
      if (legacy === undefined) return undefined;
      await vault.set(name, legacy);
      rmSync(this.path(name), { force: true });
      return legacy;
    }, () => vault.get(name), signal);
  }

  /** Refuses where other accounts could read the file. With the keychain, nothing is written to the workspace. */
  async add(name: string, value: string): Promise<void> {
    const path = this.path(name), vault = await this.vault();
    if (vault) {
      await this.gate.change(this.key(name), true, async () => {
        await vault.set(name, value);
        rmSync(path, { force: true });
      }, () => vault.get(name));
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

  async delete(name: string): Promise<void> {
    const path = this.path(name), vault = await this.vault();
    if (vault) await this.gate.change(this.key(name), false, () => vault.delete(name), () => vault.get(name));
    rmSync(path, { force: true });
  }

  /**
   * For one that nothing uses any more, such as after a messenger was disconnected. With a locked keychain that is no failure for the
   * person: it goes as soon as the keychain answers, or else with `removeUnused`.
   */
  forget(name: string): Promise<void> {
    return this.gate.soon(() => this.delete(name));
  }

  /** Removes what Solum left behind when it stopped in the middle of a change. A new file may still be about to be used. With a locked keychain, that is for the next time. */
  async removeUnused(used: string[]): Promise<void> {
    const vault = await this.vault(), { tidy } = vault ?? {};
    if (vault && tidy) await this.gate.ask(() => tidy.call(vault, used, new Date(Date.now() - UNUSED_MS)), () => vault.get(used[0] ?? "unused")).catch((error: unknown) => { if (!(error instanceof PasswordsLocked)) throw error; });
    if (!existsSync(this.dir)) return;
    for (const name of readdirSync(this.dir)) {
      const age = Date.now() - (statSync(join(this.dir, name), { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (!used.includes(name) && age > UNUSED_MS) rmSync(join(this.dir, name), { force: true });
    }
  }
}
