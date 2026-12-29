import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

/**
 * The age v1 file format with the passphrase (scrypt) recipient, per https://age-encryption.org/v1. Files written here open with
 * standard age/rage tools and the other way round. Only passphrase files are read: X25519 and hardware keys are not supported.
 *
 * File layout: a text header (`age-encryption.org/v1`, one `-> scrypt <salt> <logN>` stanza, `--- <MAC>`) and a payload of
 * 64 KiB ChaCha20-Poly1305 chunks under a key derived from a random 16-byte file key. The file key is wrapped by a scrypt key
 * made from the passphrase and `"age-encryption.org/v1/scrypt" || salt`; the header MAC is HMAC-SHA-256 under
 * HKDF-SHA-256(file key, salt = "", info = "header").
 */

const VERSION = "age-encryption.org/v1";
const SCRYPT_LABEL = Buffer.from("age-encryption.org/v1/scrypt", "ascii");
const CHUNK = 64 * 1024;
const FILE_KEY_BYTES = 16, SALT_BYTES = 16, NONCE_BYTES = 16, TAG_BYTES = 16;
/** age implementations refuse a higher scrypt work factor because it would take too long and too much memory (see the C2SP testkit). */
export const AGE_WORK_FACTOR_MAX = 22;
/** log2 of the scrypt work factor used unless the caller gives one: 18, the age default. Uses about 256 MiB while working. */
export const AGE_WORK_FACTOR_DEFAULT = 18;

export class AgeError extends Error {}

const raw64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64").replace(/=+$/, "");

/** Raw (unpadded) standard base64, canonical only: what age writes and accepts. */
function parse64(text: string): Buffer {
  if (!/^[A-Za-z0-9+/]*$/.test(text) || text.length % 4 === 1) throw new AgeError("Invalid base64 in the age header.");
  const bytes = Buffer.from(text + "=".repeat((4 - (text.length % 4)) % 4), "base64");
  if (raw64(bytes) !== text) throw new AgeError("Non-canonical base64 in the age header.");
  return bytes;
}

function aeadEncrypt(key: Uint8Array, nonce: Uint8Array, plain: Uint8Array): Buffer {
  const cipher = createCipheriv("chacha20-poly1305", key, nonce, { authTagLength: TAG_BYTES });
  return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

function aeadDecrypt(key: Uint8Array, nonce: Uint8Array, data: Uint8Array, message: string): Buffer {
  if (data.length < TAG_BYTES) throw new AgeError(message);
  const decipher = createDecipheriv("chacha20-poly1305", key, nonce, { authTagLength: TAG_BYTES });
  decipher.setAuthTag(data.subarray(data.length - TAG_BYTES));
  try {
    return Buffer.concat([decipher.update(data.subarray(0, data.length - TAG_BYTES)), decipher.final()]);
  } catch {
    throw new AgeError(message);
  }
}

function hkdf(ikm: Uint8Array, salt: Uint8Array, info: string): Buffer {
  return Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from(info, "ascii"), 32));
}

function scryptKey(passphrase: string, salt: Uint8Array, workFactor: number): Buffer {
  const N = 2 ** workFactor;
  // 128 * N * r bytes with r = 8; Node's default maxmem is too small for age's factors.
  return scryptSync(Buffer.from(passphrase, "utf8"), Buffer.concat([SCRYPT_LABEL, salt]), 32, { N, r: 8, p: 1, maxmem: 2048 * N });
}

/** The 12-byte chunk nonce: an 11-byte big-endian counter, then 0x01 for the final chunk and 0x00 before it. */
function chunkNonce(counter: number, last: boolean): Buffer {
  const value = (BigInt(counter) << 8n) | BigInt(last ? 1 : 0), nonce = Buffer.alloc(12);
  nonce.writeBigUInt64BE(value >> 32n, 0);
  nonce.writeUInt32BE(Number(value & 0xffffffffn), 8);
  return nonce;
}

/** Encrypts bytes to an age v1 passphrase file. `workFactor` is log2 of the scrypt cost (10 to 22; 18 unless given). */
export function ageEncrypt(passphrase: string, plaintext: Uint8Array, { workFactor = AGE_WORK_FACTOR_DEFAULT }: { workFactor?: number } = {}): Buffer {
  if (typeof passphrase !== "string" || !passphrase) throw new AgeError("A passphrase is required.");
  if (!Number.isInteger(workFactor) || workFactor < 10 || workFactor > AGE_WORK_FACTOR_MAX) throw new AgeError("The scrypt work factor must be between 10 and 22.");
  const data = Buffer.from(plaintext), fileKey = randomBytes(FILE_KEY_BYTES), salt = randomBytes(SALT_BYTES);
  const wrapKey = scryptKey(passphrase, salt, workFactor);
  const stanzaHeader = `-> scrypt ${raw64(salt)} ${workFactor}\n${raw64(aeadEncrypt(wrapKey, Buffer.alloc(12), fileKey))}\n`;
  const signed = Buffer.from(`${VERSION}\n${stanzaHeader}---`, "latin1");
  const mac = createHmac("sha256", hkdf(fileKey, Buffer.alloc(0), "header")).update(signed).digest();
  const header = Buffer.concat([signed, Buffer.from(` ${raw64(mac)}\n`, "latin1")]);

  const nonce = randomBytes(NONCE_BYTES), payloadKey = hkdf(fileKey, nonce, "payload");
  const chunks = Math.max(1, Math.ceil(data.length / CHUNK));
  const parts: Uint8Array[] = [header, nonce];
  for (let index = 0; index < chunks; index++) {
    const last = index === chunks - 1;
    const part = data.subarray(index * CHUNK, Math.min((index + 1) * CHUNK, data.length));
    parts.push(aeadEncrypt(payloadKey, chunkNonce(index, last), part));
  }
  return Buffer.concat(parts);
}

interface Header {
  /** The scrypt stanza is the only one, so it is somewhere in the list. */
  salt: string;
  workFactor: string;
  body: string;
  mac: string;
  /** The header through the `---` mark, which the MAC covers. */
  signed: Buffer;
  /** Where the binary payload starts. */
  payloadAt: number;
}

function parseHeader(data: Buffer): Header {
  const first = data.indexOf(0x0a);
  if (first < 0 || data.subarray(0, first).toString("latin1") !== VERSION) throw new AgeError("Not an age v1 file.");
  const stanzas: { args: string[]; body: string }[] = [];
  let offset = first + 1;
  for (;;) {
    const end = data.indexOf(0x0a, offset);
    if (end < 0) throw new AgeError("Incomplete age header.");
    const line = data.subarray(offset, end).toString("latin1");
    if (line.startsWith("--- ")) {
      if (line.length !== 47) throw new AgeError("Invalid header MAC line.");
      if (stanzas.length !== 1) throw new AgeError(stanzas.length ? "Passphrase files have exactly one recipient stanza." : "The age file has no recipient stanza.");
      if (stanzas[0]!.args.length !== 3) throw new AgeError("An scrypt stanza has exactly three arguments.");
      const [kind, salt, workFactor] = stanzas[0]!.args;
      if (kind !== "scrypt") throw new AgeError("This age file is not encrypted with a passphrase (only scrypt is supported).");
      return { salt: salt!, workFactor: workFactor!, body: stanzas[0]!.body, mac: line.slice(4), signed: data.subarray(0, offset + 3), payloadAt: end + 1 };
    }
    if (!line.startsWith("-> ")) throw new AgeError("Invalid line in the age header.");
    const args = line.slice(3).split(" ");
    if (args.some((arg) => !arg)) throw new AgeError("Invalid recipient stanza arguments.");
    offset = end + 1;
    let body = "";
    for (;;) {
      const next = data.indexOf(0x0a, offset);
      if (next < 0) throw new AgeError("Incomplete age header.");
      const part = data.subarray(offset, next).toString("latin1");
      if (!/^[A-Za-z0-9+/]*$/.test(part) || part.length > 64) throw new AgeError("Invalid base64 in a recipient stanza.");
      offset = next + 1;
      body += part;
      // A stanza body ends with a line shorter than 64 columns (which may be empty).
      if (part.length < 64) break;
    }
    stanzas.push({ args, body });
  }
}

/**
 * Decrypts an age v1 passphrase file made here or by age/rage. Anything malformed, a wrong passphrase, a changed header and a
 * changed payload all fail with `AgeError`; nothing partial is returned.
 */
export function ageDecrypt(passphrase: string, input: Uint8Array): Buffer {
  if (typeof passphrase !== "string" || !passphrase) throw new AgeError("A passphrase is required.");
  const data = Buffer.from(input), header = parseHeader(data);
  if (!/^[1-9][0-9]*$/.test(header.workFactor)) throw new AgeError("Invalid scrypt work factor.");
  const workFactor = Number(header.workFactor);
  if (workFactor > AGE_WORK_FACTOR_MAX) throw new AgeError("The scrypt work factor of this file is too high.");
  const salt = parse64(header.salt), wrapped = parse64(header.body), mac = parse64(header.mac);
  if (salt.length !== SALT_BYTES) throw new AgeError("Invalid scrypt salt.");
  if (wrapped.length !== FILE_KEY_BYTES + TAG_BYTES) throw new AgeError("Invalid scrypt stanza body.");
  if (mac.length !== 32) throw new AgeError("Invalid header MAC.");

  const wrapKey = scryptKey(passphrase, salt, workFactor);
  const fileKey = aeadDecrypt(wrapKey, Buffer.alloc(12), wrapped, "Wrong passphrase, or the age file is damaged.");
  if (fileKey.length !== FILE_KEY_BYTES) throw new AgeError("Invalid file key.");
  const expected = createHmac("sha256", hkdf(fileKey, Buffer.alloc(0), "header")).update(header.signed).digest();
  if (!timingSafeEqual(mac, expected)) throw new AgeError("The age header was changed.");

  let offset = header.payloadAt;
  if (data.length - offset < NONCE_BYTES + TAG_BYTES) throw new AgeError("Incomplete age payload.");
  const nonce = data.subarray(offset, offset + NONCE_BYTES);
  offset += NONCE_BYTES;
  const payloadKey = hkdf(fileKey, nonce, "payload");
  const plain: Buffer[] = [];
  for (let counter = 0; ; counter++) {
    const remaining = data.length - offset;
    const last = remaining <= CHUNK + TAG_BYTES;
    const size = last ? remaining : CHUNK + TAG_BYTES;
    const part = aeadDecrypt(payloadKey, chunkNonce(counter, last), data.subarray(offset, offset + size), "The age payload is damaged or was changed.");
    if (last && part.length === 0 && counter > 0) throw new AgeError("Invalid final chunk in the age payload.");
    plain.push(part);
    offset += size;
    if (last) return Buffer.concat(plain);
  }
}
