import { createHash, createPublicKey, verify } from "node:crypto";
import { TextDecoder } from "node:util";
import { LANGUAGES, type Language } from "../languages.js";

// Check for updates — core rules (#134).
//
// An update feed is a small JSON file with two fields: `payload` (base64 of the release JSON) and `signature` (base64
// Ed25519 signature over the payload bytes). The app holds the owner's Ed25519 public key; nothing is installed from
// a feed, or a file, that this key did not sign. This file verifies the feed, picks the file for this platform and
// says whether an install may run now. `updateFetch.ts` gets the feed and the file, `packages/daemon/src/updates.ts` decides when,
// and `app_update.rs` of the app puts the new one in place.

export const UPDATE_FEED_FORMAT = "solum-update";
// The two last ones have no builds yet. An app that does not know a name refuses the whole feed, so it has to know them before.
export const UPDATE_PLATFORMS = ["darwin-arm64", "darwin-x64", "win32-x64", "linux-x64", "win32-arm64", "linux-arm64"] as const;
export type UpdatePlatform = typeof UPDATE_PLATFORMS[number];
/** Linux has several kinds of package for one platform. `installedPackage` says which one this Solum came in. */
export const LINUX_PACKAGES = ["appimage", "deb", "rpm"] as const;
export type LinuxPackage = typeof LINUX_PACKAGES[number];

export const UPDATE_CHANNELS = ["stable", "beta"] as const;
export type UpdateChannel = typeof UPDATE_CHANNELS[number];

export interface UpdateFile {
  platform: UpdatePlatform;
  /** Only on Linux. Without it nobody knows what the file is, and no installed package is offered it. */
  package?: LinuxPackage;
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
  /** The same in other languages of the app, by their code, such as "ko". One that is missing is shown as `notes`. */
  notesIn?: Partial<Record<Language, string>>;
  /** Which channel the owner signed it for. Without it, it is one of "stable", so nobody can pass a beta off as that. */
  channel?: UpdateChannel;
  /** ISO 8601 date-time when the release was published. */
  publishedAt: string;
  /** HTTPS address of the page about this version. A release with packages for Linux has to have it. */
  page?: string;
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
  /** For a package of Linux, in place of `file`: there is a new version, and this page is all that Solum may open. */
  page?: string;
  reason?: "up-to-date" | "no-file-for-platform";
}

export interface InstallState {
  /** A meeting, live captions or anything else that has the microphone. */
  recording: boolean;
  /** A job of the scheduler, an import, an export or the download of a model. */
  jobRunning: boolean;
  taskRunning: boolean;
  /** An answer is being written. */
  answering: boolean;
  /** Also a backup that waits to take the place of the workspace at the next start. */
  backupRunning: boolean;
  /** A start of Solum would end the session, and only its user does that. */
  incognito: boolean;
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
const MAX_VERSION_CHARS = 100;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const ISO_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-](\d{2}):(\d{2}))$/;
const SHA256_HEX = /^[0-9a-fA-F]{64}$/;
/** What an install waits for, each for the field at the same place of `INSTALL_KEYS`. */
export const INSTALL_BLOCKERS = ["recording", "job", "task", "answer", "backup", "incognito"] as const;
export type InstallBlocker = typeof INSTALL_BLOCKERS[number];
const INSTALL_KEYS = ["recording", "jobRunning", "taskRunning", "answering", "backupRunning", "incognito"] as const satisfies readonly (keyof InstallState)[];
const UTF8 = new TextDecoder("utf-8", { fatal: true });

function decodeBase64(value: unknown, field: string): Buffer {
  if (typeof value !== "string" || value.length === 0 || !BASE64.test(value)) {
    throw new UpdateCheckError(`${field} is not base64.`);
  }
  const decoded = Buffer.from(value, "base64");
  // RFC 4648 canonical form: re-encoding must give exactly the same text (no stray trailing bits or padding).
  if (decoded.toString("base64") !== value) throw new UpdateCheckError(`${field} is not canonical base64.`);
  return decoded;
}

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

/** An actual ISO 8601 date-time with an offset or Z: the date must exist and the time and offset must be in range. */
function isIsoDateTime(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 40) return false;
  const match = ISO_DATE_TIME.exec(value);
  if (!match) return false;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const days = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!;
  if (day > days) return false;
  if (Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6]) > 59) return false;
  if (match[7] !== "Z" && (Number(match[8]) > 23 || Number(match[9]) > 59)) return false;
  return !Number.isNaN(Date.parse(value));
}

/**
 * Rejects a JSON object that repeats a key: `JSON.parse` silently keeps the last one, which would let a signed feed
 * carry two values for the same release field. The text must already be valid JSON.
 */
function assertNoDuplicateKeys(text: string): void {
  type Frame = { kind: "object"; keys: Set<string>; expectKey: boolean } | { kind: "array" };
  const stack: Frame[] = [];
  let i = 0;
  const n = text.length;
  const readString = (): string => {
    i += 1; // opening quote
    let raw = "";
    while (i < n) {
      const ch = text[i]!;
      if (ch === "\\") { raw += ch + (text[i + 1] ?? ""); i += 2; continue; }
      if (ch === '"') { i += 1; return JSON.parse(`"${raw}"`) as string; }
      raw += ch;
      i += 1;
    }
    throw new UpdateCheckError("The JSON text is not valid.");
  };
  while (i < n) {
    const ch = text[i]!;
    if (/\s/.test(ch)) { i += 1; continue; }
    const top = stack[stack.length - 1];
    if (ch === "{") { stack.push({ kind: "object", keys: new Set(), expectKey: true }); i += 1; continue; }
    if (ch === "[") { stack.push({ kind: "array" }); i += 1; continue; }
    if (ch === "}" || ch === "]") { stack.pop(); i += 1; continue; }
    if (ch === ",") { if (top?.kind === "object") top.expectKey = true; i += 1; continue; }
    if (ch === ":") { i += 1; continue; }
    if (ch === '"') {
      const value = readString();
      if (top?.kind === "object" && top.expectKey) {
        if (top.keys.has(value)) throw new UpdateCheckError(`The update JSON repeats the key "${value}".`);
        top.keys.add(value);
        top.expectKey = false;
      }
      continue;
    }
    while (i < n && !/[,\]}\s]/.test(text[i]!)) i += 1;
  }
}

/** Compares two `major.minor.patch` versions with exact integer comparison (BigInt): negative when `a` is older. */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a), right = parseVersion(b);
  for (let index = 0; index < 3; index += 1) {
    if (left[index]! !== right[index]!) return left[index]! > right[index]! ? 1 : -1;
  }
  return 0;
}

function parseVersion(version: string): [bigint, bigint, bigint] {
  if (typeof version !== "string") throw new UpdateCheckError("A version must be text like 1.2.3.");
  if (version.length > MAX_VERSION_CHARS) throw new UpdateCheckError(`A version must be at most ${MAX_VERSION_CHARS} characters.`);
  const match = VERSION.exec(version);
  if (!match) throw new UpdateCheckError(`"${version}" is not a version like 1.2.3.`);
  return [BigInt(match[1]!), BigInt(match[2]!), BigInt(match[3]!)];
}

function onlyKeys(record: Record<string, unknown>, allowed: readonly string[], field: string): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) throw new UpdateCheckError(`Unknown ${field}: ${key}.`);
  }
}

function httpsAddress(value: unknown, field: string): string {
  if (typeof value !== "string") throw new UpdateCheckError(`${field} must be text.`);
  let url: URL;
  try { url = new URL(value); } catch { throw new UpdateCheckError(`${field} is not a valid address.`); }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new UpdateCheckError(`${field} must be an https address without a user name.`);
  }
  return url.toString();
}

function validateRelease(input: unknown): UpdateRelease {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new UpdateCheckError("The update payload must be an object.");
  const record = input as Record<string, unknown>;
  onlyKeys(record, ["version", "notes", "notesIn", "channel", "publishedAt", "page", "files"], "update release field");
  if (typeof record.version !== "string") throw new UpdateCheckError("The release needs a version.");
  parseVersion(record.version);
  if (typeof record.notes !== "string") throw new UpdateCheckError("The release notes must be text.");
  if (record.notes.length > MAX_NOTES) throw new UpdateCheckError(`The release notes must be at most ${MAX_NOTES} characters.`);
  const notesIn = record.notesIn === undefined ? undefined : checkNotesIn(record.notesIn);
  if (record.channel !== undefined && !UPDATE_CHANNELS.includes(record.channel as UpdateChannel)) throw new UpdateCheckError(`channel must be one of: ${UPDATE_CHANNELS.join(", ")}.`);
  if (!isIsoDateTime(record.publishedAt)) {
    throw new UpdateCheckError("The release needs a publishedAt date-time in ISO 8601 form with Z or an offset.");
  }
  const page = record.page === undefined ? undefined : httpsAddress(record.page, "The page of the release");
  if (!Array.isArray(record.files) || record.files.length === 0) throw new UpdateCheckError("The release needs at least one file.");
  if (record.files.length > MAX_FILES) throw new UpdateCheckError(`The release can have at most ${MAX_FILES} files.`);
  const seen = new Set<string>();
  const files: UpdateFile[] = record.files.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new UpdateCheckError(`files[${index}] must be an object.`);
    const file = item as Record<string, unknown>;
    onlyKeys(file, ["platform", "package", "url", "sha256", "size"], "update file field");
    if (!UPDATE_PLATFORMS.includes(file.platform as UpdatePlatform)) {
      throw new UpdateCheckError(`files[${index}].platform must be one of: ${UPDATE_PLATFORMS.join(", ")}.`);
    }
    const platform = file.platform as UpdatePlatform;
    const kind = file.package as LinuxPackage | undefined;
    if (kind !== undefined) {
      if (!platform.startsWith("linux-")) throw new UpdateCheckError(`files[${index}].package is only for Linux.`);
      if (!LINUX_PACKAGES.includes(kind)) throw new UpdateCheckError(`files[${index}].package must be one of: ${LINUX_PACKAGES.join(", ")}.`);
      if (!page) throw new UpdateCheckError("A release with packages for Linux needs a page.");
    }
    const name = kind ? `${platform} as ${kind}` : platform;
    if (seen.has(name)) throw new UpdateCheckError(`The release lists ${name} more than once.`);
    seen.add(name);
    const url = httpsAddress(file.url, `files[${index}].url`);
    if (typeof file.sha256 !== "string" || !SHA256_HEX.test(file.sha256)) {
      throw new UpdateCheckError(`files[${index}].sha256 must be 64 hexadecimal characters.`);
    }
    if (typeof file.size !== "number" || !Number.isInteger(file.size) || file.size <= 0 || file.size > MAX_FILE_SIZE) {
      throw new UpdateCheckError(`files[${index}].size must be a positive whole number of bytes.`);
    }
    return { platform, ...(kind && { package: kind }), url, sha256: file.sha256.toLowerCase(), size: file.size };
  });
  return {
    version: record.version, notes: record.notes, ...(notesIn && { notesIn }), ...(record.channel !== undefined && { channel: record.channel as UpdateChannel }),
    publishedAt: record.publishedAt, ...(page && { page }), files,
  };
}

function checkNotesIn(input: unknown): Partial<Record<Language, string>> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new UpdateCheckError("notesIn must be an object.");
  return Object.fromEntries(Object.entries(input).map(([language, notes]) => {
    if (!LANGUAGES.includes(language as Language)) throw new UpdateCheckError(`notesIn has a language that Solum does not have: ${language}.`);
    if (typeof notes !== "string" || notes.length > MAX_NOTES) throw new UpdateCheckError(`notesIn.${language} must be text of at most ${MAX_NOTES} characters.`);
    return [language, notes];
  }));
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
  assertNoDuplicateKeys(feedText);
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
  let payloadText: string;
  try { payloadText = UTF8.decode(payload); } catch { throw new UpdateCheckError("The signed update payload is not valid UTF-8."); }
  let releaseJson: unknown;
  try { releaseJson = JSON.parse(payloadText); } catch { throw new UpdateCheckError("The signed update payload is not valid JSON."); }
  assertNoDuplicateKeys(payloadText);
  return { release: validateRelease(releaseJson), payloadBytes: payload.length };
}

/**
 * Checks a feed against the version that is running. `available` is true only when the signed release is newer and
 * has a file for this platform; nothing is downloaded here.
 *
 * With `package` only a file of exactly this kind counts, so a computer with a .deb never hears of an AppImage. The answer
 * then has the page and not the file: the files of a .deb and a .rpm belong to the package manager, and nothing in the app
 * can replace an AppImage yet.
 */
export function checkForUpdate(input: {
  currentVersion: string;
  feedText: string;
  publicKeyPem: string;
  platform: UpdatePlatform;
  package?: LinuxPackage;
}): UpdateCheckResult {
  parseVersion(input.currentVersion);
  if (!UPDATE_PLATFORMS.includes(input.platform)) throw new UpdateCheckError(`Unsupported platform: ${String(input.platform)}.`);
  if (input.package !== undefined && (!input.platform.startsWith("linux-") || !LINUX_PACKAGES.includes(input.package))) {
    throw new UpdateCheckError(`Unsupported package: ${String(input.package)} on ${input.platform}.`);
  }
  const { release } = verifyUpdateFeed(input.feedText, input.publicKeyPem);
  const found = release.files.find((item) => item.platform === input.platform && item.package === input.package);
  const file = input.package ? undefined : found;
  if (compareVersions(release.version, input.currentVersion) <= 0) {
    return { available: false, currentVersion: input.currentVersion, release, reason: "up-to-date", ...(file && { file }) };
  }
  if (!found) return { available: false, currentVersion: input.currentVersion, release, reason: "no-file-for-platform" };
  return { available: true, currentVersion: input.currentVersion, release, ...(file ? { file } : { page: release.page }) };
}

/**
 * What is running now that must finish before the app is replaced. The state must be a plain object with its own
 * data property `true` or `false` for every blocker — inherited values, getters, missing, partial, non-boolean or
 * unknown fields throw instead of being read as "not running". Each blocker is read once into an immutable snapshot.
 * Fixed keys, in the order of `INSTALL_BLOCKERS`.
 */
export function installBlockers(state: InstallState): InstallBlocker[] {
  if (!state || typeof state !== "object" || Array.isArray(state)) throw new UpdateCheckError("The install state must be an object.");
  const prototype = Object.getPrototypeOf(state);
  if (prototype !== Object.prototype && prototype !== null) throw new UpdateCheckError("The install state must be a plain object.");
  const record = state as unknown as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(record)) {
    if (!(INSTALL_KEYS as readonly string[]).includes(key)) throw new UpdateCheckError(`Unknown install state field: ${key}.`);
  }
  const snapshot: InstallState = { recording: false, jobRunning: false, taskRunning: false, answering: false, backupRunning: false, incognito: false };
  for (const key of INSTALL_KEYS) {
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (!descriptor || !("value" in descriptor) || typeof descriptor.value !== "boolean") {
      throw new UpdateCheckError(`The install state must have its own true or false value for ${key}.`);
    }
    snapshot[key] = descriptor.value;
  }
  return INSTALL_BLOCKERS.filter((_, index) => snapshot[INSTALL_KEYS[index]!]);
}

/** True only when every blocker is explicitly false, so the daemon can stop cleanly. The installer must call this again at install ownership. */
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
