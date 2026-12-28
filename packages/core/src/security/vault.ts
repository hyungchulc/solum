import {
  createCipheriv, createDecipheriv, randomBytes, scryptSync, timingSafeEqual,
} from "node:crypto";
import {
  chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";

/**
 * Optional encryption of the local workspace at rest (#16).
 *
 * A random data key encrypts the database and the attachments with AES-256-GCM. The data key itself is wrapped with a key
 * that scrypt makes from the passphrase, so a new passphrase only wraps the same data key again. The passphrase is never
 * stored.
 *
 * Node's built-in SQLite cannot open a SQLCipher database, so the database is encrypted as a whole file. While Solum runs
 * with the vault unlocked, SQLite works on the plain file, and the file is sealed again when the vault is locked or Solum
 * stops. Attachments are encrypted whenever they are written while the vault is on.
 */

const VAULT_DIR = "vault";
const CONFIG = "vault.json";
const SEALED_DB = "solum.db.enc";
const FILE_MAGIC = Buffer.from("SOLUMVAULT1\n", "latin1");
const DB_MAGIC = Buffer.from("SOLUMVAULTDB1\n", "latin1");
const SQLITE_MAGIC = Buffer.from("SQLite format 3\0", "latin1");
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };
export const MIN_PASSPHRASE = 8;
const MAX_PASSPHRASE = 1024;

export class VaultError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

interface Sealed {
  iv: string;
  tag: string;
  data: string;
}

interface VaultConfig {
  version: 1;
  kdf: "scrypt";
  n: number;
  r: number;
  p: number;
  salt: string;
  wrappedKey: Sealed;
  sealOnStop: boolean;
  createdAt: string;
}

export interface VaultStatus {
  enabled: boolean;
  /** On, but the key is not in memory, so encrypted files cannot be read. */
  locked: boolean;
  /** The database is only on disk as its encrypted copy. */
  databaseSealed: boolean;
  sealOnStop: boolean;
  cipher: "AES-256-GCM";
  kdf: "scrypt";
  attachments: { encrypted: number; plain: number };
  createdAt?: string;
}

const b64 = (bytes: Buffer) => bytes.toString("base64");

function seal(key: Buffer, plain: Buffer, magic: Buffer): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(magic);
  const data = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([magic, iv, cipher.getAuthTag(), data]);
}

function unseal(key: Buffer, blob: Buffer, magic: Buffer): Buffer {
  if (!blob.subarray(0, magic.length).equals(magic) || blob.length < magic.length + IV_BYTES + TAG_BYTES) {
    throw new VaultError("This file is not one that the vault sealed.", 500);
  }
  const iv = blob.subarray(magic.length, magic.length + IV_BYTES);
  const tag = blob.subarray(magic.length + IV_BYTES, magic.length + IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(magic);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(blob.subarray(magic.length + IV_BYTES + TAG_BYTES)), decipher.final()]);
  } catch {
    throw new VaultError("The encrypted file was changed or damaged, so it was not opened.", 500);
  }
}

export const isSealedFile = (bytes: Buffer) => bytes.subarray(0, FILE_MAGIC.length).equals(FILE_MAGIC);

function derive(passphrase: string, salt: Buffer, config: { n: number; r: number; p: number }): Buffer {
  return scryptSync(passphrase.normalize("NFKC"), salt, KEY_BYTES, { N: config.n, r: config.r, p: config.p, maxmem: SCRYPT.maxmem });
}

function checkPassphrase(value: unknown): string {
  if (typeof value !== "string") throw new VaultError("Enter a passphrase.");
  if (value.length < MIN_PASSPHRASE) throw new VaultError(`Use a passphrase of at least ${MIN_PASSPHRASE} characters.`);
  if (value.length > MAX_PASSPHRASE) throw new VaultError(`Use a passphrase of at most ${MAX_PASSPHRASE} characters.`);
  return value;
}

function writePrivate(path: string, bytes: Buffer | string) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomBytes(6).toString("hex")}.new`;
  try {
    writeFileSync(temporary, bytes, { mode: 0o600, flag: "wx" });
    try { chmodSync(temporary, 0o600); } catch { /* Some drives have no modes. */ }
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function wrapKey(passphrase: string, dataKey: Buffer) {
  const salt = randomBytes(16);
  const kek = derive(passphrase, salt, { n: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  const blob = seal(kek, dataKey, FILE_MAGIC);
  kek.fill(0);
  const start = FILE_MAGIC.length;
  return {
    salt: b64(salt),
    wrappedKey: {
      iv: b64(blob.subarray(start, start + IV_BYTES)),
      tag: b64(blob.subarray(start + IV_BYTES, start + IV_BYTES + TAG_BYTES)),
      data: b64(blob.subarray(start + IV_BYTES + TAG_BYTES)),
    },
  };
}

export class Vault {
  readonly dir: string;
  private key: Buffer | undefined;

  constructor(readonly workspaceDir: string) {
    this.dir = join(workspaceDir, VAULT_DIR);
  }

  private get configPath() {
    return join(this.dir, CONFIG);
  }

  get sealedDbPath() {
    return join(this.dir, SEALED_DB);
  }

  private readConfig(): VaultConfig | undefined {
    let text: string;
    try {
      text = readFileSync(this.configPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    const config = JSON.parse(text) as VaultConfig;
    if (config.version !== 1 || config.kdf !== "scrypt") throw new VaultError("The vault settings were written by another version of Solum.", 500);
    return config;
  }

  private writeConfig(config: VaultConfig) {
    writePrivate(this.configPath, JSON.stringify(config, null, 2) + "\n");
  }

  get enabled() {
    return existsSync(this.configPath);
  }

  get unlocked() {
    return this.key !== undefined;
  }

  /** The database is sealed and no plain copy is there, so it has to be opened with the passphrase first. */
  databaseSealed(dbPath = join(this.workspaceDir, "solum.db")) {
    return existsSync(this.sealedDbPath) && !existsSync(dbPath);
  }

  /** True when Solum must not open the workspace before the passphrase is given. */
  needsUnlock(dbPath?: string) {
    return this.enabled && (!this.key || this.databaseSealed(dbPath));
  }

  private unwrap(passphrase: unknown): Buffer {
    const config = this.readConfig();
    if (!config) throw new VaultError("The vault is off.", 409);
    if (typeof passphrase !== "string" || !passphrase || passphrase.length > MAX_PASSPHRASE) throw new VaultError("Enter the passphrase.", 401);
    const kek = derive(passphrase, Buffer.from(config.salt, "base64"), config);
    const blob = Buffer.concat([
      FILE_MAGIC,
      Buffer.from(config.wrappedKey.iv, "base64"),
      Buffer.from(config.wrappedKey.tag, "base64"),
      Buffer.from(config.wrappedKey.data, "base64"),
    ]);
    try {
      return unseal(kek, blob, FILE_MAGIC);
    } catch {
      throw new VaultError("That passphrase does not open the vault.", 401);
    } finally {
      kek.fill(0);
    }
  }

  /** Checks the passphrase and keeps the data key in memory. */
  unlock(passphrase: unknown): void {
    const key = this.unwrap(passphrase);
    this.key?.fill(0);
    this.key = key;
  }

  /** Forgets the data key. */
  forget() {
    this.key?.fill(0);
    this.key = undefined;
  }

  private requireKey(): Buffer {
    if (!this.key) throw new VaultError("The vault is locked. Unlock it with its passphrase.", 423);
    return this.key;
  }

  // Attachments

  /** What goes on disk for an attachment: encrypted while the vault is on. */
  protectFile(bytes: Uint8Array): Buffer {
    const plain = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (!this.enabled) return plain;
    return seal(this.requireKey(), plain, FILE_MAGIC);
  }

  /** What an attachment holds, from what is on disk. */
  revealFile(bytes: Buffer): Buffer {
    if (!isSealedFile(bytes)) return bytes;
    return unseal(this.requireKey(), bytes, FILE_MAGIC);
  }

  private attachmentFiles(): string[] {
    const uploads = join(this.workspaceDir, "uploads");
    if (!existsSync(uploads)) return [];
    return readdirSync(uploads, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(uploads, entry.name));
  }

  private countAttachments() {
    let encrypted = 0;
    let plain = 0;
    for (const file of this.attachmentFiles()) {
      try {
        if (isSealedFile(readFileSync(file).subarray(0, FILE_MAGIC.length))) encrypted++;
        else plain++;
      } catch { /* Removed meanwhile. */ }
    }
    return { encrypted, plain };
  }

  /** Rewrites every attachment, encrypted or plain. Files already in the wanted form stay as they are. */
  private rewriteAttachments(encrypt: boolean) {
    const key = this.requireKey();
    for (const file of this.attachmentFiles()) {
      const bytes = readFileSync(file);
      const sealed = isSealedFile(bytes);
      if (sealed === encrypt) continue;
      writePrivate(file, encrypt ? seal(key, bytes, FILE_MAGIC) : unseal(key, bytes, FILE_MAGIC));
    }
  }

  // Database

  /** Writes the encrypted copy of the database as it is now. The database stays open. */
  sealDatabase(sqlite: DatabaseSync) {
    if (!this.enabled) return;
    const key = this.requireKey();
    // A copy of its own, so that the snapshot is whole even while the database is in WAL mode.
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const copy = join(this.dir, "snapshot-" + randomBytes(6).toString("hex") + ".db");
    let snapshot: Buffer;
    try {
      sqlite.prepare("VACUUM INTO ?").run(copy);
      snapshot = readFileSync(copy);
    } finally {
      rmSync(copy, { force: true });
    }
    writePrivate(this.sealedDbPath, seal(key, snapshot, DB_MAGIC));
    snapshot.fill(0);
  }

  /**
   * Puts the plain database back from its encrypted copy when it is missing. When a plain copy is there, Solum stopped
   * before it could seal it, and that copy is the newer one, so it stays.
   */
  unsealDatabase(dbPath = join(this.workspaceDir, "solum.db")) {
    if (!existsSync(this.sealedDbPath) || existsSync(dbPath)) return;
    const plain = unseal(this.requireKey(), readFileSync(this.sealedDbPath), DB_MAGIC);
    if (!plain.subarray(0, SQLITE_MAGIC.length).equals(SQLITE_MAGIC)) throw new VaultError("The sealed database is not a SQLite database.", 500);
    writePrivate(dbPath, plain);
    plain.fill(0);
  }

  /** Removes the plain database and its WAL files after it was closed and sealed. */
  removePlainDatabase(dbPath = join(this.workspaceDir, "solum.db")) {
    if (!existsSync(this.sealedDbPath)) throw new VaultError("The database was not sealed.", 500);
    for (const suffix of ["-wal", "-shm", "-journal", ""]) rmSync(dbPath + suffix, { force: true });
  }

  // Changes

  enable(passphrase: unknown, sqlite: DatabaseSync) {
    if (this.enabled) throw new VaultError("The vault is already on.", 409);
    const checked = checkPassphrase(passphrase);
    const dataKey = randomBytes(KEY_BYTES);
    const wrapped = wrapKey(checked, dataKey);
    this.writeConfig({
      version: 1, kdf: "scrypt", n: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, ...wrapped, sealOnStop: true, createdAt: new Date().toISOString(),
    });
    this.key = dataKey;
    this.rewriteAttachments(true);
    this.sealDatabase(sqlite);
  }

  disable(passphrase: unknown, sqlite: DatabaseSync) {
    const key = this.unwrap(passphrase);
    if (!this.key || !timingSafeEqual(key, this.key)) {
      this.key?.fill(0);
      this.key = key;
    }
    this.rewriteAttachments(false);
    sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    rmSync(this.dir, { recursive: true, force: true });
    this.forget();
  }

  changePassphrase(current: unknown, next: unknown) {
    const key = this.unwrap(current);
    try {
      const checked = checkPassphrase(next);
      const config = this.readConfig()!;
      this.writeConfig({ ...config, ...wrapKey(checked, key) });
    } finally {
      key.fill(0);
    }
  }

  setSealOnStop(value: unknown) {
    if (typeof value !== "boolean") throw new VaultError("sealOnStop must be true or false.");
    const config = this.readConfig();
    if (!config) throw new VaultError("The vault is off.", 409);
    this.writeConfig({ ...config, sealOnStop: value });
  }

  status(): VaultStatus {
    const config = this.readConfig();
    return {
      enabled: !!config,
      locked: !!config && !this.key,
      databaseSealed: this.databaseSealed(),
      sealOnStop: config?.sealOnStop ?? false,
      cipher: "AES-256-GCM",
      kdf: "scrypt",
      attachments: config && this.key ? this.countAttachments() : { encrypted: 0, plain: 0 },
      ...(config && { createdAt: config.createdAt }),
    };
  }

  /** Size of the sealed database, for checks. */
  sealedSize() {
    return statSync(this.sealedDbPath, { throwIfNoEntry: false })?.size ?? 0;
  }
}

const vaults = new Map<string, Vault>();

/** The one vault of a workspace, shared by the database and the daemon in this process. */
export function vaultFor(workspaceDir: string): Vault {
  const key = resolve(workspaceDir);
  let vault = vaults.get(key);
  if (!vault) {
    vault = new Vault(key);
    vaults.set(key, vault);
  }
  return vault;
}
