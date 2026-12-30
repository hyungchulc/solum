import { createHash } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";
import { told } from "../texts.js";
import { AgeError, collect, decrypt, encrypt, lockWithPassphrase, newIdentity, recipientOf, sizeInside, unlockWithPassphrase, WrongKeyError } from "./age.js";
import { BackupError, StaleBackupError } from "./errors.js";
import { isLongEnough, normalPassphrase, PASSPHRASE_LEAST } from "./passphrase.js";

/**
 * Backups are locked to a key pair of their own. The workspace has the public half, so a scheduled backup asks nobody for anything,
 * and the secret half only as an age file that the passphrase opens. That file is in every backup too. The passphrase itself is
 * kept nowhere. (An age file for a passphrase takes no other recipient, so the passphrase locks the key and the key the files.)
 */
export interface BackupKey {
  recipient: string;
  /** `key.age` in base64. `age -d` makes an identity file of it. */
  locked: string;
  /** Of the two, from when the passphrase had just opened the one and it fitted the other. Without the passphrase, only this tells that they still do. */
  sum: string;
}
/** Off after it was on is kept apart from never on: only a workspace without an answer takes over the one of a backup. */
export type BackupEncryption = ({ on: true } & BackupKey) | { on: false };

export const ENCRYPTION_KEY = "backup.encryption";

const sumOf = (recipient: string, locked: string) => createHash("sha256").update(JSON.stringify([recipient, locked])).digest("hex");

/** What the passphrase opens. Always of one length, so a `key.age` that has lost or gained a byte shows that without the passphrase. */
const keyText = (recipient: string, identity: string) => `# Solum backups\n# public key: ${recipient}\n${identity}\n`;
const KEY_BYTES = keyText("-".repeat(62), "-".repeat(74)).length;

/** Whether a passphrase could open it. What this refuses, no passphrase opens. */
export function isLockedKey(file: Buffer): boolean {
  try {
    return sizeInside(file, file.length, "scrypt") === KEY_BYTES;
  } catch {
    return false;
  }
}

export const isKey = (value: unknown): value is { on: true } & BackupKey => {
  const { on, recipient, locked, sum } = (value ?? {}) as Partial<{ on: unknown } & BackupKey>;
  return on === true && typeof recipient === "string" && typeof locked === "string" && sum === sumOf(recipient, locked) && isLockedKey(Buffer.from(locked, "base64"));
};

/** What new backups are locked with, if they are. A setting that cannot be read stops them, instead of making plain ones. */
export function backupKey(db: OneDb): BackupKey | undefined {
  const stored = db.getSetting<BackupEncryption>(ENCRYPTION_KEY);
  if (stored === null || stored.on === false) return undefined;
  if (!isKey(stored)) throw told(BackupError, "Solum cannot read how backups are encrypted, so it makes none. Set the passphrase again.");
  return { recipient: stored.recipient, locked: stored.locked, sum: stored.sum };
}

const idOf = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);
/** Stands for the one passphrase that is set, without telling anything about it. Nothing when backups are not encrypted. */
export function encryptionId(db: OneDb): string | null {
  const stored = db.getSetting<BackupEncryption>(ENCRYPTION_KEY);
  return stored === null || stored.on === false ? null : idOf(stored);
}

function requireSeen(db: OneDb, seen: string | null): void {
  if (encryptionId(db) !== seen) throw told(StaleBackupError, "The encryption of backups has changed since you looked at it. Nothing was done. Look at it again.");
}

/** One that the user has just thought of. An old one is only tried. */
export function newPassphrase(passphrase: string): string {
  const words = normalPassphrase(passphrase);
  // `age` reads one line.
  if (/[\0-\x1f\x7f]/.test(words)) throw told(BackupError, "A passphrase cannot have line breaks or control characters.");
  if (!isLongEnough(words)) throw told(BackupError, "The passphrase needs at least {count} characters. Several words that do not belong together are best.", { count: PASSPHRASE_LEAST });
  return words;
}

/** New backups are encrypted from now on, with this passphrase. The ones from before stay as they are, and keep theirs. */
export async function encryptBackups(db: OneDb, passphrase: string, seen: string | null): Promise<string> {
  requireSeen(db, seen);
  const words = newPassphrase(passphrase);
  const identity = newIdentity(), recipient = recipientOf(identity);
  const file = await collect(encrypt([Buffer.from(keyText(recipient, identity))], await lockWithPassphrase(words)));
  // Before anything depends on it.
  if (await openKey(file, words) !== identity) throw new Error("The new key does not open.");
  requireSeen(db, seen);
  const locked = file.toString("base64");
  db.setSetting(ENCRYPTION_KEY, { on: true, recipient, locked, sum: sumOf(recipient, locked) } satisfies BackupEncryption);
  return encryptionId(db)!;
}

export function stopEncryptingBackups(db: OneDb, seen: string): void {
  requireSeen(db, seen);
  db.setSetting(ENCRYPTION_KEY, { on: false } satisfies BackupEncryption);
}

/** The secret key in a `key.age`. It is only ever in memory. */
export async function openKey(file: Buffer, passphrase: string): Promise<string> {
  let text: string;
  try {
    text = (await collect(decrypt([file], unlockWithPassphrase(normalPassphrase(passphrase))))).toString("utf8");
  } catch (error) {
    if (error instanceof WrongKeyError) throw told(BackupError, "This passphrase does not open this backup. Nothing was changed.");
    throw error;
  }
  const identity = text.split("\n").find((line) => line.startsWith("AGE-SECRET-KEY-"));
  if (!identity) throw new AgeError("This age file has no key.");
  return identity;
}
