import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AgeError, ageDecrypt, ageEncrypt } from "./age.js";

/** The public C2SP/CCTV age test vector `scrypt` (0BSD / CC0 / Unlicense): passphrase "password", scrypt work factor 10. */
const TESTKIT_SCRYPT = Buffer.from("YWdlLWVuY3J5cHRpb24ub3JnL3YxCi0+IHNjcnlwdCByRjAvTndibFVISFRwZ1FnUnBlNUNRIDEwCmdVakV5bUZLTVZYUUVLZE1NSEwyNG9ZZXhqRTNUSUMwTzB6R1NxSjJhVVkKLS0tIElPWGlRWVN0a29UMW12WlcydEZPcVpkaFJWdmo1OGVnQUJ4L3NXZlpRYmMKGzXG5ofdANo6w3msn3QsIf0YWhuePe1znRSsappQEk24Ztg=", "base64");
const TESTKIT_PAYLOAD_SHA256 = "013f54400c82da08037759ada907a8b864e97de81c088a182062c4b5622fd2ab";

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const headerEnd = (file: Buffer) => file.indexOf("\n", file.indexOf("\n--- ") + 1) + 1;
const headerText = (file: Buffer) => file.subarray(0, headerEnd(file)).toString("latin1");

describe("age v1 passphrase format", () => {
  it("opens the official age test vector", () => {
    const plain = ageDecrypt("password", TESTKIT_SCRYPT);
    expect(plain.toString("ascii")).toBe("age");
    expect(sha256(plain)).toBe(TESTKIT_PAYLOAD_SHA256);
  });

  it("round-trips empty, small and multi-chunk files and writes an age v1 header", () => {
    for (const length of [0, 1, 100, 65_535, 65_536, 65_537, 200_000]) {
      const data = Buffer.alloc(length);
      for (let i = 0; i < Math.min(length, 1024); i++) data[i] = (i * 31 + 7) & 0xff;
      const file = ageEncrypt("synthetic passphrase", data, { workFactor: 10 });
      const text = headerText(file);
      expect(text).toMatch(/^age-encryption\.org\/v1\n-> scrypt [A-Za-z0-9+/]{22} 10\n[A-Za-z0-9+/]{43}\n--- [A-Za-z0-9+/]{43}\n$/);
      expect(ageDecrypt("synthetic passphrase", file).equals(data)).toBe(true);
    }
    // A fresh salt, file key and payload nonce each time.
    expect(ageEncrypt("synthetic passphrase", Buffer.from("same"), { workFactor: 10 }).equals(ageEncrypt("synthetic passphrase", Buffer.from("same"), { workFactor: 10 }))).toBe(false);
  });

  it("fails closed on a wrong passphrase, changed header, changed payload or truncation", () => {
    const file = ageEncrypt("synthetic passphrase", Buffer.from("A".repeat(70_000)), { workFactor: 10 });
    expect(() => ageDecrypt("another passphrase", file)).toThrow(AgeError);
    expect(() => ageDecrypt("another passphrase", file)).toThrow(/Wrong passphrase/);

    const headerChanged = Buffer.from(file);
    const stanzaLine = headerChanged.indexOf("\n--- ") + 5; // inside the base64 MAC
    headerChanged[stanzaLine] = headerChanged[stanzaLine] === 0x41 ? 0x42 : 0x41;
    expect(() => ageDecrypt("synthetic passphrase", headerChanged)).toThrow(/header was changed/);

    const payloadChanged = Buffer.from(file);
    payloadChanged[payloadChanged.length - 40] ^= 0x01;
    expect(() => ageDecrypt("synthetic passphrase", payloadChanged)).toThrow(/payload is damaged/);

    expect(() => ageDecrypt("synthetic passphrase", file.subarray(0, file.length - 5))).toThrow(AgeError);
    expect(() => ageDecrypt("synthetic passphrase", file.subarray(0, file.indexOf("\n--- ") + 10))).toThrow(AgeError);
  });

  it("rejects non-passphrase and malformed scrypt headers before any scrypt work", () => {
    const text = TESTKIT_SCRYPT.toString("latin1");
    const withHeader = (header: string) => Buffer.concat([Buffer.from(header, "latin1"), TESTKIT_SCRYPT.subarray(headerEnd(TESTKIT_SCRYPT))]);
    expect(() => ageDecrypt("password", Buffer.from("not an age file"))).toThrow(/Not an age v1 file/);
    expect(() => ageDecrypt("password", withHeader(text.replace("-> scrypt", "-> X25519")))).toThrow(/not encrypted with a passphrase/);
    // scrypt needs exactly three arguments: an extra one or a missing work factor is a header failure, before any scrypt work.
    expect(() => ageDecrypt("password", withHeader(text.replace(" 10\n", " 10 extra\n")))).toThrow(/exactly three arguments/);
    expect(() => ageDecrypt("password", withHeader(text.replace(/ scrypt rF0\/NwblUHHTpgQgRpe5CQ 10\n/, " scrypt rF0/NwblUHHTpgQgRpe5CQ\n")))).toThrow(/exactly three arguments/);
    expect(() => ageDecrypt("password", withHeader(text.replace(" 10\n", " 23\n")))).toThrow(/too high/);
    expect(() => ageDecrypt("password", withHeader(text.replace(" 10\n", " 010\n")))).toThrow(/Invalid scrypt work factor/);
    expect(() => ageDecrypt("password", withHeader(text.replace(" 10\n", " 0xa\n")))).toThrow(/Invalid scrypt work factor/);
    // scrypt may not share a header with another stanza.
    const stanzas = text.slice(text.indexOf("-> scrypt"), text.indexOf("--- "));
    expect(() => ageDecrypt("password", Buffer.from(`age-encryption.org/v1\n${stanzas}-> scrypt rF0/NwblUHHTpgQgRpe5CQ 10\ngUjEymFKMVXQEKdMMHL24oYexjE3TIC0O0zGSqJ2aUY\n--- IOXiQYStkoT1mvZW2tFOqZdhRVvj58egABx/sWfZQbc\n`, "latin1"))).toThrow(/exactly one/);
    // Padded salt, short salt, unknown stanza and empty passphrase.
    expect(() => ageDecrypt("password", withHeader(text.replace(/rF0\/NwblUHHTpgQgRpe5CQ/, "rF0/NwblUHHTpgQgRpe5CQ==").replace(" 10\n", " 10\n")))).toThrow(/Invalid|Non-canonical|salt/i);
    expect(() => ageDecrypt("password", withHeader(text.replace("rF0/NwblUHHTpgQgRpe5CQ", "rF0/NwblUHHTpgQg")))).toThrow(/salt/i);
    expect(() => ageDecrypt("", TESTKIT_SCRYPT)).toThrow(/passphrase is required/);
    expect(() => ageEncrypt("", Buffer.from("x"))).toThrow(/passphrase is required/);
    expect(() => ageEncrypt("p", Buffer.from("x"), { workFactor: 9 })).toThrow(/between 10 and 22/);
  });
});
