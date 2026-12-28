import { createCipheriv, createHash, createHmac, hkdfSync, pbkdf2Sync, randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

/** Only for tests: a library as Reprise and SQLCipher 4 write it, after their documentation and not with their code. */

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function recoveryKeyOf(key: Buffer): string {
  const payload = Buffer.concat([key, createHash("sha256").update(key).digest().subarray(0, 2)]);
  const bits = [...payload].map((byte) => byte.toString(2).padStart(8, "0")).join("");
  const letters = (bits.match(/.{1,5}/g) ?? []).map((part) => ALPHABET[parseInt(part.padEnd(5, "0"), 2)]).join("");
  return ["R1", ...letters.match(/.{1,5}/g)!].join("-");
}

/** A picture or a recording as Reprise encrypts it. */
export function sealFile(content: Buffer, master: Buffer, piece = 1 << 16): Buffer {
  const header = Buffer.concat([Buffer.from("RPV1\x01\0\0\0", "latin1"), Buffer.alloc(8), randomBytes(16)]);
  header.writeUInt32LE(piece, 8);
  const key = Buffer.from(hkdfSync("sha256", Buffer.from(hkdfSync("sha256", master, "Reprise vault", "media", 32)), header.subarray(16), "Reprise file", 32));
  const count = Math.max(1, Math.ceil(content.length / piece)), out = [header];
  for (let index = 0; index < count; index++) {
    const nonce = Buffer.alloc(12);
    nonce.writeBigUInt64BE(BigInt(index));
    nonce[11] = Number(index === count - 1);
    const cipher = createCipheriv("aes-256-gcm", key, nonce).setAAD(header);
    out.push(cipher.update(content.subarray(index * piece, (index + 1) * piece)), cipher.final(), cipher.getAuthTag());
  }
  return Buffer.concat(out);
}

/** SQLCipher keeps 80 bytes of every page for itself, which only a new database can be told. */
function plainWithRoom(path: string, sql: string) {
  rmSync(path, { force: true });
  const first = new DatabaseSync(path);
  first.exec("PRAGMA page_size = 4096; PRAGMA user_version = 1;");
  first.close();
  const page = readFileSync(path);
  page[20] = 80;
  page.writeUInt16BE(4096 - 80, 105);
  writeFileSync(path, page);
  const db = new DatabaseSync(path);
  db.exec(sql);
  if (db.prepare("PRAGMA integrity_check").get()!.integrity_check !== "ok") throw new Error("The test database is damaged.");
  db.close();
}

export function writeEncryptedLibrary(path: string, master: Buffer, sql: string): void {
  plainWithRoom(path, sql);
  const plain = readFileSync(path);
  const key = Buffer.from(hkdfSync("sha256", master, "Reprise vault", "database", 32));
  const salt = randomBytes(16);
  const macKey = pbkdf2Sync(key, salt.map((byte) => byte ^ 0x3a), 2, 32, "sha512");
  const pages: Buffer[] = [];
  for (let at = 0; at < plain.length; at += 4096) {
    const start = at ? 0 : 16, iv = randomBytes(16), place = Buffer.alloc(4);
    place.writeUInt32LE(at / 4096 + 1);
    const cipher = createCipheriv("aes-256-cbc", key, iv).setAutoPadding(false);
    const sealed = Buffer.concat([cipher.update(plain.subarray(at + start, at + 4096 - 80)), cipher.final(), iv]);
    pages.push(...(at ? [] : [salt]), sealed, createHmac("sha512", macKey).update(sealed).update(place).digest());
  }
  writeFileSync(path, Buffer.concat(pages));
}

export const MOMENTS = `CREATE TABLE moments (
  id TEXT PRIMARY KEY, timestamp REAL NOT NULL, app_name TEXT NOT NULL, bundle_id TEXT NOT NULL, window_title TEXT NOT NULL, text TEXT NOT NULL,
  image_path TEXT NOT NULL, thumbnail_path TEXT NOT NULL, video_path TEXT, video_offset REAL, bookmarked INTEGER NOT NULL, kind TEXT NOT NULL,
  byte_count INTEGER NOT NULL, url TEXT, text_revision INTEGER);`;
