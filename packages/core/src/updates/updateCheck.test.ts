import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  canInstallNow,
  checkForUpdate,
  compareVersions,
  installBlockers,
  sha256Hex,
  UPDATE_FEED_FORMAT,
  UpdateCheckError,
  verifyUpdateFeed,
  verifyUpdateFile,
  type UpdateFile,
  type UpdateRelease,
} from "./updateCheck.js";

// Small helper: calling the exported compare through a deliberately invalid version text reports version-length errors.
function parseVersionOf(version: string): number {
  return compareVersions(version, "0.0.0");
}

const keys = generateKeyPairSync("ed25519");
const otherKeys = generateKeyPairSync("ed25519");
const publicKeyPem = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
const otherPublicKeyPem = otherKeys.publicKey.export({ type: "spki", format: "pem" }).toString();

const fileFor = (platform: string, overrides: Partial<UpdateFile> = {}): UpdateFile => ({
  platform: platform as UpdateFile["platform"],
  url: `https://releases.solum.app/1.4.0/solum-${platform}.dmg`,
  sha256: "a".repeat(64),
  size: 1024,
  ...overrides,
});

const release = (overrides: Partial<UpdateRelease> = {}): UpdateRelease => ({
  version: "1.4.0",
  notes: "Faster search and a fix for backups.",
  publishedAt: "2026-12-28T00:00:00.000Z",
  files: [fileFor("darwin-arm64"), fileFor("darwin-x64"), fileFor("win32-x64"), fileFor("linux-x64")],
  ...overrides,
});

function signPayload(payload: Buffer): string {
  return sign(null, payload, keys.privateKey).toString("base64");
}

function feedFor(value: unknown = release(), signer: (payload: Buffer) => string = signPayload): string {
  const payload = Buffer.from(JSON.stringify(value), "utf8");
  return JSON.stringify({ format: UPDATE_FEED_FORMAT, payload: payload.toString("base64"), signature: signer(payload) });
}

describe("update check", () => {
  it("verifies a signed feed and returns the release", () => {
    const verified = verifyUpdateFeed(feedFor(), publicKeyPem);
    expect(verified.release).toEqual(release());
    expect(verified.payloadBytes).toBeGreaterThan(0);
    // SHA-256 is kept lower-case.
    const upper = release({ files: [fileFor("darwin-arm64", { sha256: "A".repeat(64) })] });
    expect(verifyUpdateFeed(feedFor(upper), publicKeyPem).release.files[0]!.sha256).toBe("a".repeat(64));
  });

  it("rejects a changed payload, a changed signature, another key and a malformed feed", () => {
    const payload = Buffer.from(JSON.stringify(release()), "utf8");
    const good = JSON.parse(feedFor());
    // Payload changed after signing.
    const tampered = { ...good, payload: Buffer.from(JSON.stringify(release({ version: "9.9.9" })), "utf8").toString("base64") };
    expect(() => verifyUpdateFeed(JSON.stringify(tampered), publicKeyPem)).toThrow(/signature is not valid/);
    // Signature from another key.
    expect(() => verifyUpdateFeed(feedFor(release(), (bytes) => sign(null, bytes, otherKeys.privateKey).toString("base64")), publicKeyPem))
      .toThrow(/signature is not valid/);
    // Wrong public key.
    expect(() => verifyUpdateFeed(feedFor(), otherPublicKeyPem)).toThrow(/signature is not valid/);
    // Broken signature bytes.
    const badSig = { ...good, signature: Buffer.alloc(64).toString("base64") };
    expect(() => verifyUpdateFeed(JSON.stringify(badSig), publicKeyPem)).toThrow(/signature is not valid/);
    expect(() => verifyUpdateFeed(JSON.stringify({ ...good, signature: "not base64!" }), publicKeyPem)).toThrow(/not base64/);
    expect(() => verifyUpdateFeed(JSON.stringify({ ...good, signature: payload.toString("base64") }), publicKeyPem)).toThrow(/64 bytes/);
    // Not a feed / not JSON / extra field / oversize.
    expect(() => verifyUpdateFeed("{}", publicKeyPem)).toThrow(/not a Solum update feed/);
    expect(() => verifyUpdateFeed("nope", publicKeyPem)).toThrow(/not valid JSON/);
    expect(() => verifyUpdateFeed(JSON.stringify({ ...good, extra: 1 }), publicKeyPem)).toThrow(/Unknown update feed field/);
    expect(() => verifyUpdateFeed("x".repeat(256 * 1024 + 1), publicKeyPem)).toThrow(/larger than 256 KB/);
    // A non-Ed25519 key is refused.
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ type: "spki", format: "pem" }).toString();
    expect(() => verifyUpdateFeed(feedFor(), rsa)).toThrow(/Ed25519/);
    expect(() => verifyUpdateFeed(feedFor(), "not a key")).toThrow(/not a valid public key/);
  });

  it("rejects invalid release fields inside a correctly signed payload", () => {
    const signed = (value: unknown) => () => verifyUpdateFeed(feedFor(value), publicKeyPem);
    expect(signed(release({ version: "1.4" }))).toThrow(/not a version/);
    expect(signed(release({ version: "v1.4.0" }))).toThrow(/not a version/);
    expect(signed(release({ notes: 5 as never }))).toThrow(/notes must be text/);
    expect(signed(release({ notes: "x".repeat(50_001) }))).toThrow(/at most 50000/);
    expect(signed(release({ publishedAt: "yesterday" }))).toThrow(/publishedAt/);
    expect(signed(release({ files: [] }))).toThrow(/at least one file/);
    expect(signed(release({ files: [fileFor("darwin-arm64", { url: "http://releases.solum.app/a.dmg" })] }))).toThrow(/https/);
    expect(signed(release({ files: [fileFor("darwin-arm64", { url: "https://user:pw@releases.solum.app/a.dmg" })] }))).toThrow(/https/);
    expect(signed(release({ files: [fileFor("darwin-arm64", { sha256: "abc" })] }))).toThrow(/64 hexadecimal/);
    expect(signed(release({ files: [fileFor("darwin-arm64", { size: 0 })] }))).toThrow(/positive whole number/);
    expect(signed(release({ files: [fileFor("plan9-mips")] }))).toThrow(/platform must be one of/);
    expect(signed(release({ files: [fileFor("darwin-arm64"), fileFor("darwin-arm64")] }))).toThrow(/more than once/);
    expect(signed({ ...release(), extra: true })).toThrow(/Unknown update release field/);
    expect(signed({ ...release(), channel: "nightly" })).toThrow(/channel must be one of/);
    expect(signed({ ...release(), notesIn: { xx: "?" } })).toThrow(/does not have: xx/);
    expect(signed({ ...release(), notesIn: { ko: 5 } })).toThrow(/notesIn.ko/);
    expect(signed({ ...release(), notesIn: "ko" })).toThrow(/must be an object/);
    expect(verifyUpdateFeed(feedFor(release({ channel: "beta", notesIn: { ko: "더 빠른 검색" } })), publicKeyPem).release).toMatchObject({ channel: "beta", notesIn: { ko: "더 빠른 검색" } });
  });

  it("compares versions", () => {
    expect(compareVersions("1.4.0", "1.4.0")).toBe(0);
    expect(compareVersions("1.4.0", "1.3.9")).toBeGreaterThan(0);
    expect(compareVersions("1.10.0", "1.9.9")).toBeGreaterThan(0);
    expect(compareVersions("2.0.0", "10.0.0")).toBeLessThan(0);
    expect(() => compareVersions("1.4", "1.4.0")).toThrow(UpdateCheckError);
    expect(() => compareVersions("1.04.0", "1.4.0")).toThrow(/not a version/);
  });

  it("offers an update only when the signed release is newer and has a file for this platform", () => {
    const update = checkForUpdate({ currentVersion: "1.3.2", feedText: feedFor(), publicKeyPem, platform: "darwin-arm64" });
    expect(update.available).toBe(true);
    expect(update.release.version).toBe("1.4.0");
    expect(update.file).toEqual(fileFor("darwin-arm64"));

    const same = checkForUpdate({ currentVersion: "1.4.0", feedText: feedFor(), publicKeyPem, platform: "darwin-arm64" });
    expect(same).toMatchObject({ available: false, reason: "up-to-date" });
    const newer = checkForUpdate({ currentVersion: "2.0.0", feedText: feedFor(), publicKeyPem, platform: "darwin-arm64" });
    expect(newer).toMatchObject({ available: false, reason: "up-to-date" });

    const macOnly = feedFor(release({ files: [fileFor("darwin-arm64")] }));
    const noFile = checkForUpdate({ currentVersion: "1.3.2", feedText: macOnly, publicKeyPem, platform: "linux-x64" });
    expect(noFile).toMatchObject({ available: false, reason: "no-file-for-platform" });
    expect(noFile.file).toBeUndefined();

    expect(() => checkForUpdate({ currentVersion: "bad", feedText: feedFor(), publicKeyPem, platform: "darwin-arm64" }))
      .toThrow(/not a version/);
    expect(() => checkForUpdate({ currentVersion: "1.3.2", feedText: feedFor(), publicKeyPem, platform: "ios" as never }))
      .toThrow(/Unsupported platform/);
  });

  describe("the packages of Linux", () => {
    const page = "https://releases.solum.app/1.4.0/";
    const pack = (kind: string, platform = "linux-x64", overrides: Partial<UpdateFile> = {}) =>
      fileFor(platform, { package: kind as UpdateFile["package"], url: `https://releases.solum.app/1.4.0/solum.${kind}`, ...overrides });
    const check = (files: UpdateFile[], kind?: string, more: { platform?: string; currentVersion?: string } = {}) => checkForUpdate({
      currentVersion: more.currentVersion ?? "1.3.0", feedText: feedFor(release({ page, files })), publicKeyPem,
      platform: (more.platform ?? "linux-x64") as "linux-x64", ...(kind && { package: kind as "deb" }),
    });
    const all = [fileFor("darwin-arm64"), pack("appimage"), pack("deb"), pack("rpm")];

    it("says that there is a new version and opens only the page", () => {
      for (const kind of ["appimage", "deb", "rpm"]) {
        const found = check(all, kind);
        expect(found).toMatchObject({ available: true, page });
        // Nothing that anybody could download and put in the place of the installed one.
        expect(found.file).toBeUndefined();
        expect(check(all, kind, { currentVersion: "1.4.0" })).toMatchObject({ available: false, reason: "up-to-date" });
      }
    });

    it("never offers another kind of package, or one that does not say what it is", () => {
      for (const [kind, others] of [["deb", ["appimage", "rpm"]], ["rpm", ["appimage", "deb"]], ["appimage", ["deb", "rpm"]]] as const) {
        const found = check([fileFor("linux-x64"), ...others.map((other) => pack(other)), pack(kind, "linux-arm64")], kind);
        expect(found).toMatchObject({ available: false, reason: "no-file-for-platform" });
        expect(found.page ?? found.file).toBeUndefined();
      }
      // The other way round: whoever does not know its kind gets none of the three.
      expect(check(all)).toMatchObject({ available: false, reason: "no-file-for-platform" });
    });

    it("still reads a feed in the form from before, and knows the names for ARM", () => {
      const before = checkForUpdate({ currentVersion: "1.3.0", feedText: feedFor(), publicKeyPem, platform: "linux-x64" });
      expect(before).toMatchObject({ available: true, file: fileFor("linux-x64") });
      expect(before.release).toEqual(release());
      expect(check([pack("deb", "linux-arm64"), fileFor("win32-arm64")], "deb", { platform: "linux-arm64" }).available).toBe(true);
      expect(check([pack("deb", "linux-arm64"), fileFor("win32-arm64")], undefined, { platform: "win32-arm64" }).file).toEqual(fileFor("win32-arm64"));
    });

    it("refuses a release whose packages are not clear", () => {
      const wrong = (value: Partial<UpdateRelease>) => () => verifyUpdateFeed(feedFor(release({ page, ...value })), publicKeyPem);
      expect(wrong({ files: [pack("deb"), pack("deb")] })).toThrow(/linux-x64 as deb more than once/);
      expect(wrong({ files: [pack("snap")] })).toThrow(/must be one of: appimage, deb, rpm/);
      expect(wrong({ files: [pack("deb", "darwin-arm64")] })).toThrow(/only for Linux/);
      expect(wrong({ files: [pack("deb")], page: undefined })).toThrow(/needs a page/);
      for (const bad of ["http://releases.solum.app/", "https://a:b@releases.solum.app/", "file:///etc", ""]) expect(wrong({ page: bad })).toThrow(/page of the release/);
      expect(() => check(all, "snap")).toThrow(/Unsupported package/);
      expect(() => check(all, "deb", { platform: "darwin-arm64" })).toThrow(/Unsupported package/);
    });
  });

  it("waits for a recording, a running job and a backup, requiring every blocker to be explicitly true or false", () => {
    const idle = { recording: false, jobRunning: false, taskRunning: false, answering: false, backupRunning: false, incognito: false };
    expect(installBlockers(idle)).toEqual([]);
    expect(canInstallNow(idle)).toBe(true);
    expect(installBlockers({ incognito: true, backupRunning: true, answering: true, taskRunning: true, recording: true, jobRunning: true })).toEqual(["recording", "job", "task", "answer", "backup", "incognito"]);
    expect(installBlockers({ ...idle, jobRunning: true })).toEqual(["job"]);
    expect(canInstallNow({ ...idle, recording: true })).toBe(false);
    expect(canInstallNow({ ...idle, backupRunning: true })).toBe(false);
    // Missing, partial, non-boolean or unknown state is refused rather than read as "not running".
    expect(() => canInstallNow({} as never)).toThrow(/own true or false value for recording/);
    expect(() => installBlockers({ recording: false } as never)).toThrow(/own true or false value for jobRunning/);
    expect(() => installBlockers({ ...idle, recording: 0 } as never)).toThrow(/own true or false value for recording/);
    expect(() => installBlockers({ ...idle, other: true } as never)).toThrow(/Unknown install state field/);
    expect(() => installBlockers(null as never)).toThrow(/must be an object/);
    // Inherited booleans are not verified state; getters cannot return one value for validation and another for the decision.
    const inherited = Object.create(idle);
    expect(() => installBlockers(inherited)).toThrow(/plain object|own true or false value for recording/);
    let reads = 0;
    const { recording: _, ...others } = idle;
    const tricky = { ...others, get recording() { reads += 1; return reads === 1 ? false : true; } };
    expect(() => installBlockers(tricky as never)).toThrow(/own true or false value for recording/);
    expect(reads).toBe(0);
    class State { recording = false; jobRunning = false; taskRunning = false; answering = false; backupRunning = false; incognito = false; }
    expect(() => installBlockers(new State())).toThrow(/plain object/);
    const frozen = Object.freeze({ ...idle, jobRunning: true });
    expect(installBlockers(frozen)).toEqual(["job"]);
  });

  it("requires an actual ISO date-time with a real calendar date and a valid offset", () => {
    const feedWith = (publishedAt: string) => feedFor(release({ publishedAt }));
    expect(verifyUpdateFeed(feedWith("2026-12-28T12:30:00+09:00"), publicKeyPem).release.publishedAt).toBe("2026-12-28T12:30:00+09:00");
    expect(verifyUpdateFeed(feedWith("2026-12-28T12:30:00.123Z"), publicKeyPem).release.publishedAt).toContain(".123Z");
    for (const bad of [
      "2026-02-30T00:00:00Z",
      "2026-13-01T00:00:00Z",
      "2026-12-28",
      "2026-12-28 12:00:00Z",
      "2026-12-28T24:00:00Z",
      "2026-12-28T12:60:00Z",
      "2026-12-28T12:00:00+24:00",
      "2026-12-28T12:00:00+09:60",
      "Dec 28 2026",
      "yesterday",
    ]) {
      expect(() => verifyUpdateFeed(feedWith(bad), publicKeyPem)).toThrow(/ISO 8601/);
    }
    // Leap day is allowed only in a leap year.
    expect(verifyUpdateFeed(feedWith("2024-02-29T00:00:00Z"), publicKeyPem).release.publishedAt).toBe("2024-02-29T00:00:00Z");
    expect(() => verifyUpdateFeed(feedWith("2026-02-29T00:00:00Z"), publicKeyPem)).toThrow(/ISO 8601/);
  });

  it("compares oversized version components exactly and bounds the version text", () => {
    expect(compareVersions("100000000000000000000000000000.0.0", "99999999999999999999999999999.0.0")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "1.0.1")).toBeLessThan(0);
    expect(compareVersions("1.2.3", "1.2.3")).toBe(0);
    expect(() => parseVersionOf(`1.${'0'.repeat(100)}.0`)).toThrow(/at most 100/);
    expect(() => verifyUpdateFeed(feedFor(release({ version: `1.${'0'.repeat(100)}.0` })), publicKeyPem)).toThrow(/at most 100/);
  });

  it("rejects non-canonical base64, invalid UTF-8 and repeated JSON keys", () => {
    // Canonical base64 of {} is e30=; e31= decodes to the same bytes but is not canonical.
    const good = JSON.parse(feedFor());
    expect(Buffer.from(good.payload, "base64").toString("utf8")).toBe(JSON.stringify(release()));
    expect(() => verifyUpdateFeed(JSON.stringify({ ...good, payload: "e31=" }), publicKeyPem)).toThrow(/canonical base64/);
    expect(() => verifyUpdateFeed(JSON.stringify({ ...good, payload: `${good.payload}\n` }), publicKeyPem)).toThrow(/not base64/);
    expect(() => verifyUpdateFeed(JSON.stringify({ ...good, signature: `${good.signature}\n` }), publicKeyPem)).toThrow(/not base64/);

    // Signed payload that is not valid UTF-8.
    const badBytes = Buffer.from([0xff, 0xfe, 0x7b, 0x7d]);
    const badUtf8 = JSON.stringify({ format: UPDATE_FEED_FORMAT, payload: badBytes.toString("base64"), signature: signPayload(badBytes) });
    expect(() => verifyUpdateFeed(badUtf8, publicKeyPem)).toThrow(/UTF-8/);

    // A signed payload with the same key twice is refused rather than letting the last value win.
    const duplicated = `{"version":"1.4.0","version":"9.9.9","notes":"x","publishedAt":"2026-12-28T00:00:00.000Z","files":[${JSON.stringify(fileFor("darwin-arm64"))}]}`;
    const dupBytes = Buffer.from(duplicated, "utf8");
    const dupFeed = JSON.stringify({ format: UPDATE_FEED_FORMAT, payload: dupBytes.toString("base64"), signature: signPayload(dupBytes) });
    expect(() => verifyUpdateFeed(dupFeed, publicKeyPem)).toThrow(/repeats the key "version"/);

    // The feed envelope with a repeated field is refused too.
    const envelope = JSON.parse(feedFor());
    const dupEnvelope = `{"format":"solum-update","format":"solum-update","payload":"${envelope.payload}","signature":"${envelope.signature}"}`;
    expect(() => verifyUpdateFeed(dupEnvelope, publicKeyPem)).toThrow(/repeats the key "format"/);
  });

  it("checks a downloaded file against the size and SHA-256 of the signed release", () => {
    const bytes = Buffer.from("installer bytes");
    const file = fileFor("darwin-arm64", { sha256: sha256Hex(bytes), size: bytes.byteLength });
    expect(verifyUpdateFile(bytes, file)).toBe(true);
    expect(() => verifyUpdateFile(Buffer.concat([bytes, Buffer.from("!")]), file)).toThrow(/different size/);
    const sameSize = Buffer.from("installer bytez");
    expect(() => verifyUpdateFile(sameSize, file)).toThrow(/does not match the SHA-256/);
  });
});
