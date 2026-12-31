import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

/**
 * The certificate for the way in from the network at home. Solum makes it itself, because no authority gives one for an address such as
 * 192.168.1.23, and Node has no maker of certificates. A device does not look at who has signed it, at its names or its dates: it knows the
 * public key, by the SHA-256 that was in the code for pairing. So only the private key is kept, and the certificate around it is made anew at
 * each start. It has no name of a person, of this computer or of Solum in it, and always the same dates, which say nothing either.
 */

/** One value in DER: what it is, how long, and the bytes. */
function der(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts), size: number[] = [];
  for (let left = body.length; left > 0; left >>>= 8) size.unshift(left & 255);
  return Buffer.concat([Buffer.from([tag, ...(body.length < 128 ? [body.length] : [128 | size.length, ...size])]), body]);
}
const sequence = (...parts: Buffer[]) => der(0x30, ...parts), text = (tag: number, value: string) => der(tag, Buffer.from(value, "ascii")), TRUE = der(1, Buffer.from([255]));
/** The numbers of X.509, as they stand in a certificate. */
const id = (hex: string) => der(6, Buffer.from(hex, "hex"));
const COMMON_NAME = id("550403"), ECDSA_SHA256 = sequence(id("2a8648ce3d040302"));
const BASIC_CONSTRAINTS = id("551d13"), KEY_USAGE = id("551d0f"), EXTENDED_KEY_USAGE = id("551d25"), ALT_NAME = id("551d11"), SERVER_AUTH = id("2b06010505070301");
/** Nobody can own a name that ends with .invalid (RFC 2606). */
const NAME = "home.invalid";

const extension = (which: Buffer, value: Buffer, critical = false) => sequence(which, ...(critical ? [TRUE] : []), der(4, value));

/** A new private key as text, for the place where passwords are. */
export const newHomeKey = (): string => generateKeyPairSync("ec", { namedCurve: "prime256v1", privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } }).privateKey;

/** By this a device knows the computer again: the SHA-256 of its public key (SubjectPublicKeyInfo), in Base64url. */
export function homeCertificate(key: string): { cert: string; key: string; pin: string } {
  const secret: KeyObject = createPrivateKey(key), spki = createPublicKey(secret).export({ type: "spki", format: "der" });
  if (secret.asymmetricKeyType !== "ec") throw new TypeError("This is not a key of Solum.");
  // A positive number that is never 0: without the highest bit, and with the next one.
  const serial = randomBytes(16); serial[0] = (serial[0]! & 0x7f) | 0x40;
  const who = sequence(der(0x31, sequence(COMMON_NAME, text(0x0c, NAME))));
  const about = sequence(
    der(0xa0, der(2, Buffer.from([2]))), der(2, serial), ECDSA_SHA256, who,
    // RFC 5280 has this last date for a certificate without an end.
    sequence(text(0x17, "200101000000Z"), text(0x18, "99991231235959Z")), who, spki,
    der(0xa3, sequence(
      extension(BASIC_CONSTRAINTS, sequence(), true),
      // digitalSignature, and nothing else.
      extension(KEY_USAGE, der(3, Buffer.from([7, 0x80])), true),
      extension(EXTENDED_KEY_USAGE, sequence(SERVER_AUTH)), extension(ALT_NAME, sequence(text(0x82, NAME))),
    )),
  );
  const whole = sequence(about, ECDSA_SHA256, der(3, Buffer.from([0]), sign("sha256", about, secret)));
  return { cert: `-----BEGIN CERTIFICATE-----\n${whole.toString("base64").replace(/.{1,64}/g, "$&\n")}-----END CERTIFICATE-----\n`, key, pin: createHash("sha256").update(spki).digest("base64url") };
}
