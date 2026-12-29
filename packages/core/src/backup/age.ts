import { createCipheriv, createDecipheriv, createHmac, createPrivateKey, createPublicKey, diffieHellman, hkdfSync, randomBytes, scrypt, timingSafeEqual, type KeyObject } from "node:crypto";

/**
 * The age v1 file format (https://c2sp.org/age), as far as Solum needs it: one X25519 recipient or one passphrase, no armor. What
 * this writes opens with `age` and `rage`, so a backup never depends on Solum. All of the cryptography is Node's own.
 */
const VERSION = "age-encryption.org/v1";
const CHUNK = 64 * 1024, TAG = 16, FILE_KEY = 16, NONCE = 16;
/** scrypt takes 2^18 rounds, as `age` does: 256 MB and most of a second for every guess. More is refused, or a changed file could ask for any amount of memory. */
const WORK = 18;
/** One recipient takes 200 bytes. This only stops a file that is something else. */
export const HEADER_LIMIT = 16 * 1024;

/** It is no age file, or not a whole and unchanged one. */
export class AgeError extends Error {}
/** The header is well formed, and this key or passphrase does not open it. */
export class WrongKeyError extends AgeError {}

type Bytes = AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
interface Stanza { args: string[]; body: Buffer }
/** What a header is made of for one recipient. */
export interface Lock { fileKey: Buffer; stanza: Stanza }
/** Finds the key of a file in its header, or nothing when it does not fit. */
export type Unlock = (stanzas: Stanza[]) => Promise<Buffer | undefined>;

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64").replace(/=+$/, "");
/** Only the one way to write these bytes, so that nothing in a header can be changed without a trace. */
function fromBase64(text: string, length?: number): Buffer {
  const bytes = Buffer.from(text, "base64");
  if (base64(bytes) !== text || (length !== undefined && bytes.length !== length)) throw new AgeError("This age header is not valid.");
  return bytes;
}

const hkdf = (secret: Uint8Array, salt: Uint8Array | string, info: string) => Buffer.from(hkdfSync("sha256", secret, salt, info, 32));

function seal(key: Buffer, nonce: Buffer, bytes: Uint8Array): Buffer {
  const cipher = createCipheriv("chacha20-poly1305", key, nonce, { authTagLength: TAG });
  return Buffer.concat([cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
}
/** Nothing when the bytes were changed or the key is another one. */
function unseal(key: Buffer, nonce: Buffer, bytes: Buffer): Buffer | undefined {
  if (bytes.length < TAG) return undefined;
  const cipher = createDecipheriv("chacha20-poly1305", key, nonce, { authTagLength: TAG }).setAuthTag(bytes.subarray(-TAG));
  const text = cipher.update(bytes.subarray(0, -TAG));
  try {
    return Buffer.concat([text, cipher.final()]);
  } catch {
    return undefined;
  }
}
/** Allowed only because a wrapping key is used once. */
const zeroNonce = () => Buffer.alloc(12);

// Bech32 (BIP 173), without its limit on the length.
const LETTERS = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
function checksum(values: number[]): number {
  let sum = 1;
  for (const value of values) {
    const top = sum >>> 25;
    sum = ((sum & 0x1ffffff) << 5) ^ value;
    [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3].forEach((part, i) => { if ((top >>> i) & 1) sum ^= part; });
  }
  return sum >>> 0;
}
const spread = (prefix: string) => [...[...prefix].map((c) => c.charCodeAt(0) >> 5), 0, ...[...prefix].map((c) => c.charCodeAt(0) & 31)];
function regroup(values: Iterable<number>, from: number, to: number): { groups: number[]; rest: number; bits: number } {
  const groups: number[] = [];
  let rest = 0, bits = 0;
  for (const value of values) {
    rest = (rest << from) | value;
    bits += from;
    while (bits >= to) { bits -= to; groups.push((rest >>> bits) & ((1 << to) - 1)); }
    rest &= (1 << bits) - 1;
  }
  return { groups, rest, bits };
}
function toBech32(prefix: string, bytes: Uint8Array): string {
  const { groups, rest, bits } = regroup(bytes, 8, 5);
  if (bits) groups.push((rest << (5 - bits)) & 31);
  const sum = checksum([...spread(prefix), ...groups, 0, 0, 0, 0, 0, 0]) ^ 1;
  return `${prefix}1${[...groups, ...[25, 20, 15, 10, 5, 0].map((shift) => (sum >>> shift) & 31)].map((value) => LETTERS[value]).join("")}`;
}
function fromBech32(prefix: string, text: string): Buffer {
  const values = text.startsWith(`${prefix}1`) ? [...text.slice(prefix.length + 1)].map((letter) => LETTERS.indexOf(letter)) : [];
  if (values.length > 6 && !values.includes(-1) && checksum([...spread(prefix), ...values]) === 1) {
    const { groups, rest, bits } = regroup(values.slice(0, -6), 5, 8);
    if (groups.length === 32 && !rest && bits < 5) return Buffer.from(groups);
  }
  throw new AgeError("This is not a key of age.");
}

/** Node takes raw X25519 keys only in the wrapping of RFC 8410. */
const PRIVATE_DER = Buffer.from("302e020100300506032b656e04220420", "hex"), PUBLIC_DER = Buffer.from("302a300506032b656e032100", "hex");
const privateKey = (raw: Buffer) => createPrivateKey({ key: Buffer.concat([PRIVATE_DER, raw]), format: "der", type: "pkcs8" });
const publicKey = (raw: Buffer) => createPublicKey({ key: Buffer.concat([PUBLIC_DER, raw]), format: "der", type: "spki" });
const rawPublic = (key: KeyObject) => createPublicKey(key).export({ format: "der", type: "spki" }).subarray(PUBLIC_DER.length);
function shared(secret: KeyObject, other: Buffer): Buffer {
  let point: Buffer;
  try {
    point = diffieHellman({ privateKey: secret, publicKey: publicKey(other) });
  } catch {
    throw new AgeError("This age header is not valid.");
  }
  // A share that gives the same secret for every key.
  if (point.every((byte) => !byte)) throw new AgeError("This age header is not valid.");
  return point;
}

const recipientOfRaw = (raw: Buffer) => toBech32("age", rawPublic(privateKey(raw)));
const rawIdentity = (identity: string) => {
  if (identity !== identity.toUpperCase()) throw new AgeError("This is not a key of age.");
  return fromBech32("age-secret-key-", identity.toLowerCase());
};
/** The public half, which can only lock. */
export const recipientOf = (identity: string): string => recipientOfRaw(rawIdentity(identity));
/** A new secret key, in the words of `age-keygen`. */
export const newIdentity = (): string => toBech32("age-secret-key-", randomBytes(32)).toUpperCase();

const wrapKey = (secret: Buffer, share: Buffer, to: Buffer) => hkdf(secret, Buffer.concat([share, to]), `${VERSION}/X25519`);

/** For whoever has the identity of this recipient. */
export function lockTo(recipient: string): Lock {
  const to = fromBech32("age", recipient), once = privateKey(randomBytes(32)), share = rawPublic(once), fileKey = randomBytes(FILE_KEY);
  return { fileKey, stanza: { args: ["X25519", base64(share)], body: seal(wrapKey(shared(once, to), share, to), zeroNonce(), fileKey) } };
}

/** What the sender adds to a stanza for a key pair. */
function shareOf({ args: [, share, ...more], body }: Stanza): Buffer {
  if (share === undefined || more.length || body.length !== FILE_KEY + TAG) throw new AgeError("This age header is not valid.");
  return fromBase64(share, 32);
}

export function unlockWithIdentity(identity: string): Unlock {
  const secret = privateKey(rawIdentity(identity)), own = rawPublic(secret);
  return async (stanzas) => {
    for (const { args, body } of stanzas) {
      if (args[0] !== "X25519") continue;
      const from = shareOf({ args, body }), key = unseal(wrapKey(shared(secret, from), from, own), zeroNonce(), body);
      if (key) return key;
    }
    return undefined;
  };
}

let stretching: Promise<unknown> = Promise.resolve();
/** One after the other, because each takes 256 MB while it runs. */
function stretch(passphrase: string, salt: Buffer, work: number): Promise<Buffer> {
  const N = 2 ** work, r = 8;
  const mine = stretching.then(() => new Promise<Buffer>((resolve, reject) => {
    scrypt(passphrase, Buffer.concat([Buffer.from(`${VERSION}/scrypt`), salt]), 32, { N, r, p: 1, maxmem: 256 * (N + 2) * r }, (error, key) => (error ? reject(error) : resolve(key)));
  }));
  stretching = mine.catch(() => undefined);
  return mine;
}

export async function lockWithPassphrase(passphrase: string): Promise<Lock> {
  const salt = randomBytes(16), fileKey = randomBytes(FILE_KEY);
  return { fileKey, stanza: { args: ["scrypt", base64(salt), String(WORK)], body: seal(await stretch(passphrase, salt, WORK), zeroNonce(), fileKey) } };
}

/** What every guess of a passphrase needs. */
function guessOf(stanzas: Stanza[]): { salt: Buffer; work: number; body: Buffer } {
  const [type, salt, work, ...more] = stanzas[0]!.args, { body } = stanzas[0]!;
  // Next to a passphrase nothing else may stand: the file would also open for someone who does not know it.
  if (stanzas.length > 1 || type !== "scrypt" || !salt || !work || more.length || !/^[1-9]\d?$/.test(work) || Number(work) > WORK || body.length !== FILE_KEY + TAG) throw new AgeError("This age header is not valid.");
  return { salt: fromBase64(salt, 16), work: Number(work), body };
}

export function unlockWithPassphrase(passphrase: string): Unlock {
  return async (stanzas) => {
    if (!stanzas.some(({ args }) => args[0] === "scrypt")) return undefined;
    const { salt, work, body } = guessOf(stanzas);
    return unseal(await stretch(passphrase, salt, work), zeroNonce(), body);
  };
}

/** The part of a header that its MAC is about. */
const headerText = ({ args, body }: Stanza) => {
  const lines: string[] = base64(body).match(/.{1,64}/g) ?? [];
  // The last line of a body is always a short one, even if that makes it empty.
  if (!lines.length || lines.at(-1)!.length === 64) lines.push("");
  return `${VERSION}\n-> ${args.join(" ")}\n${lines.join("\n")}\n---`;
};
const macOf = (fileKey: Buffer, text: string | Buffer) => createHmac("sha256", hkdf(fileKey, "", "header")).update(text).digest();

/** Cuts a stream into pieces of one size. The last one can be shorter, and is there also when there is nothing at all. */
async function* pieces(source: Bytes, size: number): AsyncGenerator<{ piece: Buffer; last: boolean }> {
  let rest = Buffer.alloc(0) as Buffer;
  for await (const part of source) {
    rest = Buffer.concat([rest, part]);
    for (; rest.length > size; rest = rest.subarray(size)) yield { piece: rest.subarray(0, size), last: false };
  }
  yield { piece: rest, last: true };
}

/** Eleven bytes that count, and one that says that it is the end. So no piece can go missing, also not the last ones. */
const pieceNonce = (n: number, last: boolean) => {
  const nonce = Buffer.alloc(12);
  nonce.writeBigUInt64BE(BigInt(n), 3);
  nonce[11] = last ? 1 : 0;
  return nonce;
};

/** The payload after the header. Apart from it, so that it can be compared with what `age` makes from the same key and nonce. */
export async function* encryptPayload(source: Bytes, fileKey: Buffer, nonce: Buffer): AsyncGenerator<Buffer> {
  yield nonce;
  const key = hkdf(fileKey, nonce, "payload");
  let n = 0;
  for await (const { piece, last } of pieces(source, CHUNK)) yield seal(key, pieceNonce(n++, last), piece);
}

/** Encrypts a stream of any length, of which only a few pieces are in memory at a time. */
export async function* encrypt(source: Bytes, { fileKey, stanza }: Lock): AsyncGenerator<Buffer> {
  const text = headerText(stanza);
  yield Buffer.from(`${text} ${base64(macOf(fileKey, text))}\n`);
  yield* encryptPayload(source, fileKey, randomBytes(NONCE));
}

function parseHeader(header: Buffer): { stanzas: Stanza[]; signed: Buffer; mac: Buffer } {
  const bad = () => new AgeError("This age header is not valid.");
  const lines = header.toString("latin1").split("\n"), stanzas: Stanza[] = [];
  if (lines.shift() !== VERSION) throw bad();
  // The text ends with a line break, and before it stands the MAC.
  const end = /^--- ([A-Za-z0-9+/]{43})$/.exec(lines.splice(-2).join("\n").replace(/\n$/, ""));
  if (!end) throw bad();
  while (lines.length) {
    const args = lines.shift()!.split(" ");
    if (args.shift() !== "->" || !args.length || args.some((arg) => !/^[!-~]+$/.test(arg))) throw bad();
    let text = "", line: string | undefined;
    do {
      line = lines.shift();
      if (line === undefined || line.length > 64) throw bad();
      text += line;
    } while (line.length === 64);
    stanzas.push({ args, body: fromBase64(text) });
  }
  if (!stanzas.length) throw bad();
  return { stanzas, signed: header.subarray(0, header.length - 45), mac: fromBase64(end[1]!, 32) };
}

/** How long the header is, or 0 when these bytes do not have all of one. */
function headerEnd(start: Buffer): number {
  const head = start.subarray(0, HEADER_LIMIT), mark = head.indexOf("\n--- ");
  return mark < 0 ? 0 : head.indexOf("\n", mark + 1) + 1;
}

const PIECE = CHUNK + TAG;
/**
 * How many bytes are encrypted in a file of this size for one passphrase ("scrypt") or one key ("X25519"). Needs only its start.
 * Refuses all that `decrypt` would refuse whatever the key is, with the very functions that `decrypt` uses for the header. It proves
 * nothing about who has the key, or whether the encrypted bytes are as they were.
 */
export function sizeInside(start: Buffer, size: number, type: "scrypt" | "X25519"): number {
  const end = headerEnd(start);
  if (!end) throw new AgeError("This is not an age file.");
  const { stanzas } = parseHeader(start.subarray(0, end));
  if (stanzas.length !== 1 || stanzas[0]!.args[0] !== type) throw new AgeError("This age file is locked in another way.");
  if (type === "scrypt") guessOf(stanzas);
  // A share that fits no key at all fits none that is made up here.
  else shared(privateKey(randomBytes(32)), shareOf(stanzas[0]!));
  // Every piece has a tag, and only a file without content has a piece without content.
  const payload = size - end - NONCE, last = payload % PIECE;
  if (payload < TAG || (last > 0 && last < TAG) || (last === TAG && payload > TAG)) throw new AgeError("This age file is cut off.");
  return payload - Math.ceil(payload / PIECE) * TAG;
}

/** Takes the header off a stream. What follows it stays in `payload`. */
async function readHeader(source: Bytes): Promise<{ header: Buffer; payload: AsyncGenerator<Uint8Array> }> {
  const parts = (async function* () { yield* source; })();
  let start = Buffer.alloc(0) as Buffer;
  for (;;) {
    const end = headerEnd(start);
    if (end) {
      const rest = start.subarray(end);
      return { header: start.subarray(0, end), payload: (async function* () { yield rest; yield* parts; })() };
    }
    const next = start.length >= HEADER_LIMIT ? undefined : await parts.next();
    if (!next || next.done) {
      await parts.return(undefined);
      throw new AgeError("This is not an age file.");
    }
    start = Buffer.concat([start, next.value]);
  }
}

/**
 * Decrypts a stream. Every piece is checked before it comes out, but only the end tells that nothing is missing: what came out
 * before an error is not the whole, and must not be used.
 */
export async function* decrypt(source: Bytes, unlock: Unlock): AsyncGenerator<Buffer> {
  const { header, payload } = await readHeader(source);
  try {
    const { stanzas, signed, mac } = parseHeader(header), fileKey = await unlock(stanzas);
    if (!fileKey) throw new WrongKeyError("This key does not open the file.");
    if (!timingSafeEqual(macOf(fileKey, signed), mac)) throw new AgeError("This age header was changed.");
    let start = Buffer.alloc(0) as Buffer;
    while (start.length < NONCE) {
      const next = await payload.next();
      if (next.done) throw new AgeError("This age file is cut off.");
      start = Buffer.concat([start, next.value]);
    }
    const key = hkdf(fileKey, start.subarray(0, NONCE), "payload"), rest = start.subarray(NONCE);
    let n = 0;
    for await (const { piece, last } of pieces((async function* () { yield rest; yield* payload; })(), PIECE)) {
      const text = unseal(key, pieceNonce(n, last), piece);
      if (!text || (last && n && !text.length)) throw new AgeError("This age file was changed or cut off.");
      n++;
      yield text;
    }
  } finally {
    await payload.return(undefined);
  }
}

export async function collect(source: Bytes): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  for await (const part of source) parts.push(part);
  return Buffer.concat(parts);
}
