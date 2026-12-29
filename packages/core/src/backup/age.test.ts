import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AgeError, collect, decrypt, encrypt, encryptPayload, lockTo, lockWithPassphrase, newIdentity, recipientOf, unlockWithIdentity, unlockWithPassphrase, WrongKeyError, type Unlock } from "./age.js";

/**
 * Published: the tests of rage 0.11.2 (docs.rs/crate/age/0.11.2) have this key pair in `src/x25519.rs`, and in `src/encrypted.rs` this
 * key file, which the passphrase "foobar" opens, with the recipient that is in it.
 */
const SECRET = "AGE-SECRET-KEY-1GQ9778VQXMMJVE8SK7J6VT8UJ4HDQAJUVSFCWCM02D8GEWQ72PVQ2Y5J33", PUBLIC = "age1t7rxyev2z3rw82stdlrrepyc39nvn86l5078zqkf5uasdy86jp6svpy7pa";
const LOCKED = `YWdlLWVuY3J5cHRpb24ub3JnL3YxCi0+IHNjcnlwdCBza2I4R0t6L2NLT2s4cGlI
TTRGRjFRIDEwCnVodTdORmZjcCtjRmdnYU54bm8rZEJ5NWlrVHZLY1hyRzZEN2JE
ZVpwWnMKLS0tIEZTcDlSL3oyRC9NQ3JZa3ZvUzNaNlk4bnhBSUdJRTFrMmE4QzMr
UVNETlkK34fdtpwZz+qQaGuirGHEdodVe4JvnSG3ANQpWhkDcsRzoe/+OuHXNdnv
zhBhaKdthstzGXbd2yJbLrTH1A3YbWO+/3zTIZENzKU9XbibLLQ4M/TXwKMzoObY
oiMf5/+8GiQVREtHmm24wsc/479cVwnGVTdH7DL+wANmyf6S9Vc2FYQmXjLDxsJ0
LMF6Cpgcg09C2gg4pcb4TFUWmDuxnZrfggrptOtyzC8O8aRuKPZqCGnzoWNOWl86
fOrxrKTj7xCdNS3+OrCdnBC8Z9cKDxjCGWW3fkjLsYha0Jo=`, LOCKED_RECIPIENT = "age1ysxuaeqlk7xd8uqsh8lsnfwt9jzzjlqf49ruhpjrrj5yatlcuf7qke4pqe";

/**
 * Not published, but made by the program `age` 1.1.1 for the key above, from bytes that count up to 250 again and again: the header with
 * the nonce, and the hash of the whole file. The two long ones end on the border of a piece and in the middle of one.
 */
const MADE_BY_AGE = [
  { bytes: 0, start: "YWdlLWVuY3J5cHRpb24ub3JnL3YxCi0+IFgyNTUxOSA0MTlWK2h0K241VnFGVDdpMFB5S2RpTFduemM0QURaQXZyaGVXN012OHhRCjhhbkJyc01qYlg3LzBOblBOMDhIZHY1MTltNjg0VVdreFlUQWtpZk8xWkkKLS0tIGJidEF2WTZibHI5anBTaVRwRmtNSG94dEd0Lys2MERYZ2R1MEF6ZzNWeFEKk3+JZxaa229F4vIo+p3Vew==", sha256: "b6772f2e383dd5e7c453773da64680c8e15325f92f1fb3882ecc8107788b2ab1" },
  { bytes: 131_072, start: "YWdlLWVuY3J5cHRpb24ub3JnL3YxCi0+IFgyNTUxOSBCa2tjRDhlOUJjMEovQjdURytrQWpsamc0QmZLOTRwQWpIM0FmMTZ3dmxJCjRYbXE5RlFJRitVQW9yaFlRSDFySHJNczFZZUQ0NG1Zdk1NT2R5QW5McGMKLS0tIEZwWUVDVHlKMS9zZkJOSUdibGNZYVJiUXFqTDlvZFI0bUlPMEFzdGNVNWcKWs6odqB0fUjV5xVqsW+vrg==", sha256: "a5828b409b5aadb7e6c41338594945820c7650178cc02854447e9e9db02bf44c" },
  { bytes: 150_000, start: "YWdlLWVuY3J5cHRpb24ub3JnL3YxCi0+IFgyNTUxOSA4Q08vajhZWEdBMzdETXZ5RHN6ZTE0U0xROUpid2UvM2pyYWpFVG1SU0RvCmNGdXpNR0U4bUE3RndmRDZ5NGFtVXRJOE5RQkMvUm1TV2dMR3lnam1sdTQKLS0tIFl2S1lQWW1ZL2M4TU9ZVVlQY3ZCQWI0MzVuZGhCYlNscVBSa2VsOHhwT28K1/HoYi8lL4Ckou1cpn6OoA==", sha256: "bb1e90fa70f831e97955d8e5680d437ddfd89d07034827935a876aeceded7ff5" },
];
/** Published: the vector `scrypt` of the tests for age that C2SP keeps (github.com/C2SP/CCTV), which the passphrase "password" opens. */
const TESTKIT = "YWdlLWVuY3J5cHRpb24ub3JnL3YxCi0+IHNjcnlwdCByRjAvTndibFVISFRwZ1FnUnBlNUNRIDEwCmdVakV5bUZLTVZYUUVLZE1NSEwyNG9ZZXhqRTNUSUMwTzB6R1NxSjJhVVkKLS0tIElPWGlRWVN0a29UMW12WlcydEZPcVpkaFJWdmo1OGVnQUJ4L3NXZlpRYmMKGzXG5ofdANo6w3msn3QsIf0YWhuePe1znRSsappQEk24Ztg=";
const counting = (length: number) => Buffer.from(Uint8Array.from({ length }, (_, i) => i % 251));
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const open = (file: Buffer, unlock: Unlock) => collect(decrypt([file], unlock));
/** In small and uneven parts, as a disk or a network may give them. */
function* inParts(bytes: Buffer) { for (let at = 0, size = 1; at < bytes.length; at += size, size = (size * 7) % 40_009) yield bytes.subarray(at, at + size); }

describe("a file of age", () => {
  it("that rage has published opens with its passphrase, and with no other", async () => {
    const file = Buffer.from(LOCKED, "base64"), text = (await open(file, unlockWithPassphrase("foobar"))).toString();
    expect(recipientOf(text.split("\n").find((line) => line.startsWith("AGE-"))!)).toBe(LOCKED_RECIPIENT);
    await expect(open(file, unlockWithPassphrase("foobaz"))).rejects.toThrow(WrongKeyError);
    await expect(open(file, unlockWithIdentity(SECRET))).rejects.toThrow(WrongKeyError);
  });

  it("from the tests of the format itself opens", async () => {
    expect((await open(Buffer.from(TESTKIT, "base64"), unlockWithPassphrase("password"))).toString()).toBe("age");
  });

  it.each(MADE_BY_AGE)("made by age itself opens, and is made again to the last byte: $bytes bytes", async ({ bytes, start, sha256: hash }) => {
    const head = Buffer.from(start, "base64"), header = head.subarray(0, -16), nonce = head.subarray(-16);
    let fileKey: Buffer | undefined;
    const unlock: Unlock = async (stanzas) => (fileKey = await unlockWithIdentity(SECRET)(stanzas));
    // The header alone tells the key, and then that the rest is missing.
    await expect(open(head, unlock)).rejects.toThrow(AgeError);
    const file = Buffer.concat([header, await collect(encryptPayload(inParts(counting(bytes)), fileKey!, nonce))]);
    expect(sha256(file)).toBe(hash);
    expect(await collect(decrypt(inParts(file), unlockWithIdentity(SECRET)))).toEqual(counting(bytes));
  });

  it("goes there and back in every length around a piece", async () => {
    const identity = newIdentity();
    for (const bytes of [0, 1, 65_535, 65_536, 65_537, 131_072, 131_073]) {
      const file = await collect(encrypt(inParts(counting(bytes)), lockTo(recipientOf(identity))));
      expect(await collect(decrypt(inParts(file), unlockWithIdentity(identity))), String(bytes)).toEqual(counting(bytes));
    }
  });

  it("is refused after any change, with a piece missing, moved or added, or cut off anywhere", async () => {
    const file = await collect(encrypt([counting(150_000)], lockTo(PUBLIC))), unlock = unlockWithIdentity(SECRET), start = file.length - 150_000 - 3 * 16, piece = 65_536 + 16;
    const refused = (bad: Buffer, what: string) => expect(open(bad, unlock), what).rejects.toThrow(AgeError);
    for (let at = 0; at < file.length; at += at < start ? 1 : 9_973) {
      const bad = Buffer.from(file);
      bad[at]! ^= 1;
      await refused(bad, `changed at ${at}`);
    }
    // Also exactly between two pieces, where every piece that is left is a good one.
    for (const end of [0, 1, start - 16, start - 1, start, start + piece, start + 2 * piece, file.length - 1]) await refused(file.subarray(0, end), `cut at ${end}`);
    const at = (n: number) => file.subarray(start + n * piece, start + (n + 1) * piece);
    await refused(Buffer.concat([file.subarray(0, start), at(1), at(0), at(2)]), "moved");
    await refused(Buffer.concat([file.subarray(0, start), at(0), at(2)]), "missing");
    await refused(Buffer.concat([file, Buffer.from("x")]), "added");
  });

  it("is refused with a header that the format does not allow", async () => {
    const good = await collect(encrypt([Buffer.from("x")], await lockWithPassphrase("one"))), unlock = unlockWithPassphrase("one");
    expect((await open(good, unlock)).toString()).toBe("x");
    const change = (from: RegExp | string, to: string) => Buffer.from(good.toString("latin1").replace(from, to), "latin1");
    const [stanza] = /-> scrypt .*\n.*\n/.exec(good.toString("latin1"))!;
    for (const bad of [
      change("/v1", "/v2"), change(" 18\n", " 018\n"), change(" 18\n", " 30\n"), change(" 18\n", " 18 more\n"), change(stanza, stanza + stanza), change(stanza, `${stanza}-> X25519 x\n\n`), change(stanza, ""),
      Buffer.from("no age file"), Buffer.alloc(100_000, "a"),
    ]) {
      const error = await open(bad, unlock).catch((cause: unknown) => cause);
      expect(error).toBeInstanceOf(AgeError);
      expect(error).not.toBeInstanceOf(WrongKeyError);
    }
  });

  it("has keys that are checked", () => {
    expect(recipientOf(SECRET)).toBe(PUBLIC);
    expect(newIdentity()).toMatch(/^AGE-SECRET-KEY-1[A-Z0-9]{58}$/);
    for (const bad of [SECRET.toLowerCase(), SECRET.replace("GQ", "QG"), SECRET.slice(0, -1), PUBLIC, ""]) expect(() => recipientOf(bad)).toThrow(AgeError);
    for (const bad of [PUBLIC.toUpperCase(), PUBLIC.replace("t7", "7t"), SECRET]) expect(() => lockTo(bad)).toThrow(AgeError);
  });
});
