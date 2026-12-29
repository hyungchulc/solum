import { createHash, createPublicKey, verify } from "node:crypto";

// Check for updates — core rules (#134).
//
// An update feed is a small JSON file with two fields: `payload` (base64 of the release JSON) and `signature` (base64
// Ed25519 signature over the payload bytes). The app holds the owner's Ed25519 public key; nothing is installed from
// a feed, or a file, that this key did not sign. This file verifies the feed, picks the file for this platform and
// says whether an install may run now. Fetching the feed, the built-in key, downloading and replacing the app (#20,
// #127) are later work.

export const UPDATE_FEED_FORMAT = "solum-update";
export const UPDATE_PLATFORMS = ["darwin-arm64", "darwin-x64", "win32-x64", "linux-x64"] as const;
export type UpdatePlatform = typeof UPDATE_PLATFORMS[number];

export interface UpdateFile {
  platform: UpdatePlatform;
  /** HTTPS address of the installer or archive. */
  url: string;
  /** Lower-case hex SHA-256 of the file (64 characters). */
  sha256: string;
  /** Size in bytes. */
  size: number;
}

export interface UpdateRelease {
  /** `major.minor.patch`, without a leading `v`. */
  version: string;
  /** What is new, in plain text or Markdown. */
  notes: string;
  /** ISO 8601 date-time when the release was published. */
  publishedAt: string;
  files: UpdateFile[];
}

export interface VerifiedUpdate {
  release: UpdateRelease;
  /** Number of bytes of the signed payload. */
  payloadBytes: number;
}

export interface UpdateCheckResult {
  available: boolean;
  currentVersion: string;
  release: UpdateRelease;
  /** The file for the requested platform, when the release has one. */
  file?: UpdateFile;
  reason?: "up-to-date" | "no-file-for-platform";
}

export interface InstallState {
  recording?: boolean;
  jobRunning?: boolean;
  backupRunning?: boolean;
}

export class UpdateCheckError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UpdateCheckError";
  }
}

const MAX_FEED_BYTES = 256 * 1024;
const MAX_PAYLOAD_BYTES = 128 * 1024;
const MAX_NOTES = 50_000;
const MAX_FILES = 50;
const MAX_FILE_SIZE = 4 * 1024 * 1024 * 1024;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SHA256_HEX = /^[0-9a-fA-F]{64}$/;

function decodeBase64(value: unknown, field: string): Buffer {
  if (typeof value !== "string" || value.length === 0 || !BASE64.test(value)) {
    throw new UpdateCheckError(`${field} is not base64.`);
  }
  return Buffer.from(value, "base64");
}

/** Compares two `major.minor.patch` versions: negative when `a` is older, positive when newer, 0 when equal. */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a), right = parseVersion(b);
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

function parseVersion(version: string): [number, number, number] {
  if (typeof version !== "string") throw new UpdateCheckError("A version must be text like 1.2.3.");
  const match = VERSION.exec(version);
  if (!match) throw new UpdateCheckError(`"${version}" is not a version like 1.2.3.`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function onlyKeys(record: Record<string, unknown>, allowed: readonly string[], field: string): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) throw new UpdateCheckError(`Unknown ${field}: ${key}.`);
  }
}

function validateRelease(input: unknown): UpdateRelease {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new UpdateCheckError("The update payload must be an object.");
  const record = input as Record<string, unknown>;
  onlyKeys(record, ["version", "notes", "publishedAt", "files"], "update release field");
  if (typeof record.version !== "string") throw new UpdateCheckError("The release needs a version.");
  parseVersion(record.version);
  if (typeof record.notes !== "string") throw new UpdateCheckError("The release notes must be text.");
  if (record.notes.length > MAX_NOTES) throw new UpdateCheckError(`The release notes must be at most ${MAX_NOTES} characters.`);
  if (typeof record.publishedAt !== "string" || !record.publishedAt.trim() || Number.isNaN(Date.parse(record.publishedAt))) {
    throw new UpdateCheckError("The release needs a publishedAt date.");
  }
  if (!Array.isArray(record.files) || record.files.length === 0) throw new UpdateCheckError("The release needs at least one file.");
  if (record.files.length > MAX_FILES) throw new UpdateCheckError(`The release can have at most ${MAX_FILES} files.`);
  const seen = new Set<string>();
  const files: UpdateFile[] = record.files.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new UpdateCheckError(`files[${index}] must be an object.`);
    const file = item as Record<string, unknown>;
    onlyKeys(file, ["platform", "url", "sha256", "size"], "update file field");
    if (!UPDATE_PLATFORMS.includes(file.platform as UpdatePlatform)) {
      throw new UpdateCheckError(`files[${index}].platform must be one of: ${UPDATE_PLATFORMS.join(", ")}.`);
    }
    const platform = file.platform as UpdatePlatform;
    if (seen.has(platform)) throw new UpdateCheckError(`The release lists ${platform} more than once.`);
    seen.add(platform);
    if (typeof file.url !== "string") throw new UpdateCheckError(`files[${index}].url must be text.`);
    let url: URL;
    try { url = new URL(file.url); } catch { throw new UpdateCheckError(`files[${index}].url is not a valid address.`); }
    if (url.protocol !== "https:" || url.username || url.password) {
      throw new UpdateCheckError(`files[${index}].url must be an https address without a user name.`);
    }
    if (typeof file.sha256 !== "string" || !SHA256_HEX.test(file.sha256)) {
      throw new UpdateCheckError(`files[${index}].sha256 must be 64 hexadecimal characters.`);
    }
    if (typeof file.size !== "number" || !Number.isInteger(file.size) || file.size <= 0 || file.size > MAX_FILE_SIZE) {
      throw new UpdateCheckError(`files[${index}].size must be a positive whole number of bytes.`);
    }
    return { platform, url: url.toString(), sha256: file.sha256.toLowerCase(), size: file.size };
  });
  return { version: record.version, notes: record.notes, publishedAt: record.publishedAt, files };
}

/**
 * Verifies a signed update feed with the owner's Ed25519 public key (PEM) and returns the release inside it.
 * Throws `UpdateCheckError` for a malformed feed, a bad signature or an invalid release.
 */
export function verifyUpdateFeed(feedText: string, publicKeyPem: string): VerifiedUpdate {
  if (typeof feedText !== "string") throw new UpdateCheckError("The update feed must be text.");
  if (Buffer.byteLength(feedText, "utf8") > MAX_FEED_BYTES) throw new UpdateCheckError("The update feed is larger than 256 KB.");
  let parsed: unknown;
  try { parsed = JSON.parse(feedText); } catch { throw new UpdateCheckError("The update feed is not valid JSON."); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new UpdateCheckError("The update feed must be a JSON object.");
  const record = parsed as Record<string, unknown>;
  if (record.format !== UPDATE_FEED_FORMAT) throw new UpdateCheckError("The file is not a Solum update feed.");
  onlyKeys(record, ["format", "payload", "signature"], "update feed field");
  const payload = decodeBase64(record.payload, "The feed payload");
  if (payload.length === 0 || payload.length > MAX_PAYLOAD_BYTES) throw new UpdateCheckError("The feed payload has an invalid size.");
  const signature = decodeBase64(record.signature, "The feed signature");
  if (signature.length !== 64) throw new UpdateCheckError("The feed signature must be 64 bytes.");
  let key;
  try { key = createPublicKey(publicKeyPem); } catch { throw new UpdateCheckError("The update key is not a valid public key."); }
  if (key.asymmetricKeyType !== "ed25519") throw new UpdateCheckError("The update key must be an Ed25519 public key.");
  let valid = false;
  try { valid = verify(null, payload, key, signature); } catch { valid = false; }
  if (!valid) throw new UpdateCheckError("The update feed signature is not valid.");
  let releaseJson: unknown;
  try { releaseJson = JSON.parse(payload.toString("utf8")); } catch { throw new UpdateCheckError("The signed update payload is not valid JSON."); }
  return { release: validateRelease(releaseJson), payloadBytes: payload.length };
}

/**
 * Checks a feed against the version that is running. `available` is true only when the signed release is newer and
 * has a file for this platform; nothing is downloaded here.
 */
export function checkForUpdate(input: {
  currentVersion: string;
  feedText: string;
  publicKeyPem: string;
  platform: UpdatePlatform;
}): UpdateCheckResult {
  parseVersion(input.currentVersion);
  if (!UPDATE_PLATFORMS.includes(input.platform)) throw new UpdateCheckError(`Unsupported platform: ${String(input.platform)}.`);
  const { release } = verifyUpdateFeed(input.feedText, input.publicKeyPem);
  const file = release.files.find((item) => item.platform === input.platform);
  if (compareVersions(release.version, input.currentVersion) <= 0) {
    return { available: false, currentVersion: input.currentVersion, release, reason: "up-to-date", ...(file && { file }) };
  }
  if (!file) return { available: false, currentVersion: input.currentVersion, release, reason: "no-file-for-platform" };
  return { available: true, currentVersion: input.currentVersion, release, file };
}

/** What is running now that must finish before the app is replaced. Fixed keys, in this order. */
export function installBlockers(state: InstallState): ("recording" | "job" | "backup")[] {
  const blockers: ("recording" | "job" | "backup")[] = [];
  if (state.recording) blockers.push("recording");
  if (state.jobRunning) blockers.push("job");
  if (state.backupRunning) blockers.push("backup");
  return blockers;
}

/** True when a recording, a running job and a backup are all done, so the daemon can stop cleanly. */
export function canInstallNow(state: InstallState): boolean {
  return installBlockers(state).length === 0;
}

/** SHA-256 of downloaded bytes, as lower-case hex. */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Checks a downloaded file against the size and SHA-256 the signed release names. Throws on any difference. */
export function verifyUpdateFile(bytes: Uint8Array, file: UpdateFile): true {
  if (bytes.byteLength !== file.size) throw new UpdateCheckError("The downloaded update has a different size than the release names.");
  if (sha256Hex(bytes) !== file.sha256) throw new UpdateCheckError("The downloaded update does not match the SHA-256 of the release.");
  return true;
}
