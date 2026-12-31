import { LANGUAGES } from "../languages.js";

// Telemetry schema for #170, Slice 1 (client core, preview only).
//
// This is the exact allowlist: a payload may carry only these fields, in this shape. Anything else — any other key,
// any forbidden name, any free text — is refused by `validateTelemetryPayload`, so a field cannot slip into a payload
// without being named here. `TELEMETRY_SCHEMA.fields` is the list the Settings preview and the public "What Solum
// collects" page show; a test fails when the payload keys and that list drift apart.
//
// There is no transport in this build. Nothing here opens a socket or calls fetch: a payload is built only after an
// explicit opt-in (see `consent.ts`), kept for a preview, and that is all.

/** Version of the payload structure itself. Part of every payload as `schema`. */
export const TELEMETRY_SCHEMA_VERSION = 1;
/** Version of the published field list the user consents to. A change asks for a fresh, explicit consent. */
export const TELEMETRY_TERMS_VERSION = 1;

export const TELEMETRY_CHANNELS = ["stable", "beta"] as const;
export const TELEMETRY_PLATFORMS = ["macos", "windows", "linux", "unknown"] as const;
export const TELEMETRY_ARCHS = ["arm64", "x64", "unknown"] as const;

/** How many crash summaries the local telemetry store keeps, and how many one payload may carry. */
export const TELEMETRY_MAX_CRASHES = 20;
/** How many sent payloads the local history keeps. */
export const TELEMETRY_MAX_HISTORY = 50;
/** One crash summary counts at most this many occurrences. */
export const TELEMETRY_MAX_CRASH_COUNT = 1000;

export type TelemetryChannel = typeof TELEMETRY_CHANNELS[number];
export type TelemetryPlatform = typeof TELEMETRY_PLATFORMS[number];
export type TelemetryArch = typeof TELEMETRY_ARCHS[number];

export class TelemetryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TelemetryError";
  }
}

/** The exact top-level fields of a payload, in the order they are written. */
export const TELEMETRY_PAYLOAD_KEYS = [
  "schema", "installId", "version", "channel", "platform", "osVersion", "arch", "language", "locale",
  "firstSeenDay", "lastSeenDay", "crashes",
] as const;

/** The fields of one crash summary. `code` is optional; the rest are always there. */
export const TELEMETRY_CRASH_FIELDS = ["day", "errorType", "code", "where", "count", "fatal", "version"] as const;
export const TELEMETRY_CRASH_KEYS = ["day", "errorType", "where", "count", "fatal", "version"] as const;
export const TELEMETRY_CRASH_OPTIONAL_KEYS = ["code"] as const;

/**
 * What the preview shows, and what the public docs page will list: every field, what it is, and what is never sent.
 * `transport: "none"` is the truth for this build — nothing leaves the computer.
 */
export const TELEMETRY_SCHEMA = {
  schemaVersion: TELEMETRY_SCHEMA_VERSION,
  termsVersion: TELEMETRY_TERMS_VERSION,
  transport: "none",
  sendsNothing: true,
  note: "This build sends nothing over the network. The payload is a local preview only; no sender exists yet (#170, transport is #134).",
  fields: [
    { name: "schema", type: "integer", description: "Payload schema version (1)." },
    { name: "installId", type: "uuid", description: "Random install ID (UUID v4), generated only after opt-in. Not derived from hardware, account, name or disk; reset or deleted when telemetry is turned off." },
    { name: "version", type: "string", description: "Solum version, for example 0.1.0." },
    { name: "channel", type: "enum", description: "Update channel: stable or beta." },
    { name: "platform", type: "enum", description: "OS family: macos, windows, linux (or unknown)." },
    { name: "osVersion", type: "string", description: "Coarse OS version as dotted numbers only (for example 26.1), or unknown." },
    { name: "arch", type: "enum", description: "CPU architecture: arm64 or x64 (or unknown)." },
    { name: "language", type: "enum", description: "App language from the fixed list (en, ko, ja, ...), or unknown." },
    { name: "locale", type: "string", description: "OS locale tag such as ko-KR, or unknown." },
    { name: "firstSeenDay", type: "date", description: "UTC day (YYYY-MM-DD) this install was first seen, rounded to the day." },
    { name: "lastSeenDay", type: "date", description: "UTC day (YYYY-MM-DD) of this check, rounded to the day." },
    { name: "crashes", type: "array", description: "Up to 20 locally stored crash summaries, only while crash sharing is on; empty otherwise." },
  ],
  crashFields: [
    { name: "day", type: "date", description: "UTC day (YYYY-MM-DD) of the crash or error, rounded to the day." },
    { name: "errorType", type: "string", description: "Error class name such as TypeError, or UncleanStop." },
    { name: "code", type: "string", description: "A fixed system or Node.js error code such as ENOENT, when there is one." },
    { name: "where", type: "string", description: "Scrubbed place: a path inside Solum's own code (relative, no user folder), or outside, node or unknown." },
    { name: "count", type: "integer", description: "How many times this error was seen, 1 to 1000." },
    { name: "fatal", type: "boolean", description: "Whether it ended the daemon or the app." },
    { name: "version", type: "string", description: "Solum version that reported it." },
  ],
  neverSent: [
    "names", "emails", "account names", "file names", "notes", "chats", "memory", "recordings", "transcripts",
    "prompts or answers", "CLI account details", "IP addresses", "home folder paths", "user names in stack traces",
  ],
} as const;

/** Keys that must never appear anywhere in a telemetry payload or a stored telemetry record. */
export const FORBIDDEN_TELEMETRY_KEYS = [
  "name", "userName", "username", "user", "email", "emailAddress", "account", "accountName", "cliAccount",
  "file", "fileName", "filename", "path", "filePath", "homeDir", "home", "host", "hostname", "ip", "address",
  "prompt", "answer", "message", "text", "content", "title", "note", "notes", "chat", "memory", "recording",
  "transcript", "record", "token", "key", "secret", "password", "hardware", "serial", "mac", "stack",
] as const;
const FORBIDDEN = new Set<string>(FORBIDDEN_TELEMETRY_KEYS.map((key) => key.toLowerCase()));

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const VERSION_TEXT = /^(?:unknown|\d{1,4}\.\d{1,4}\.\d{1,4}(?:[-+][0-9A-Za-z.-]{1,20})?)$/;
const OS_VERSION_TEXT = /^(?:unknown|\d{1,4}(?:\.\d{1,5}){0,3})$/;
const LOCALE_TEXT = /^(?:unknown|[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3})$/;
const DAY_TEXT = /^\d{4}-\d{2}-\d{2}$/;
const ERROR_TYPE = /^[A-Z][A-Za-z0-9]{0,59}$/;
const ERROR_CODE = /^[A-Z][A-Z0-9_]{1,59}$/;
const WHERE_TEXT = /^(?:outside|node|unknown|(?:core|daemon|desktop|native|scripts|apps)(?:\/[A-Za-z0-9_.-]{1,80}){1,12}(?::\d{1,7}){0,2})$/;

export interface TelemetryCrashSummary {
  /** UTC day, YYYY-MM-DD. */
  day: string;
  /** Error class name, or UncleanStop. */
  errorType: string;
  /** A fixed error code, when there is one. */
  code?: string;
  /** Scrubbed place: a relative path inside Solum's own code, or outside / node / unknown. */
  where: string;
  /** 1 to TELEMETRY_MAX_CRASH_COUNT. */
  count: number;
  fatal: boolean;
  version: string;
}

export interface TelemetryPayload {
  schema: number;
  installId: string;
  version: string;
  channel: TelemetryChannel;
  platform: TelemetryPlatform;
  osVersion: string;
  arch: TelemetryArch;
  language: string;
  locale: string;
  firstSeenDay: string;
  lastSeenDay: string;
  crashes: TelemetryCrashSummary[];
}

/** What the computer says about itself before it is narrowed to the allowlisted, coarse values. */
export interface TelemetryMetaInput {
  version: string;
  channel?: string;
  /** As `process.platform` names it: darwin, win32, linux; a normalized name is accepted too. */
  platform: string;
  /** The OS version as the computer reports it (macOS its product version such as 26.1, others `os.release()`): anything not dotted numbers is dropped. */
  release: string;
  /** As `process.arch` names it: arm64, x64, ... */
  arch: string;
  /** App language from the fixed list. */
  language: string;
  /** OS locale tag such as ko-KR. */
  locale?: string;
}

/** The normalized meta after narrowing: only fixed or pattern-checked values reach a payload. */
export interface TelemetryMeta {
  version: string;
  channel: TelemetryChannel;
  platform: TelemetryPlatform;
  osVersion: string;
  arch: TelemetryArch;
  language: string;
  locale: string;
}

const isPlain = (value: unknown): value is Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/** Walks any value and refuses a forbidden field name at any depth, before any other check. */
export function assertNoForbiddenKeys(value: unknown, where = "telemetry"): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoForbiddenKeys(item, `${where}[${index}]`));
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const key of Object.keys(value)) {
    if (FORBIDDEN.has(key.toLowerCase())) throw new TelemetryError(`Forbidden telemetry field: ${where}.${key}.`);
    assertNoForbiddenKeys((value as Record<string, unknown>)[key], `${where}.${key}`);
  }
}

/** A real calendar day written as YYYY-MM-DD (UTC). */
export function isTelemetryDay(value: unknown): value is string {
  if (typeof value !== "string" || !DAY_TEXT.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** The UTC day of a moment, as YYYY-MM-DD. Times are rounded to the day on purpose. */
export const utcDay = (at: Date): string => at.toISOString().slice(0, 10);

const isUuidV4 = (value: unknown): value is string => typeof value === "string" && UUID_V4.test(value);
export const isTelemetryVersion = (value: unknown): value is string => typeof value === "string" && VERSION_TEXT.test(value);

/** Strict check of one crash summary: only its own fields, each of a fixed form. Returns a clean copy. */
export function validateTelemetryCrash(input: unknown, where = "crashes"): TelemetryCrashSummary {
  assertNoForbiddenKeys(input, where);
  if (!isPlain(input)) throw new TelemetryError(`${where} must be an object.`);
  const allowed = new Set<string>([...TELEMETRY_CRASH_KEYS, ...TELEMETRY_CRASH_OPTIONAL_KEYS]);
  for (const key of Object.keys(input)) if (!allowed.has(key)) throw new TelemetryError(`Unknown telemetry crash field: ${key}.`);
  const { day, errorType, code, where: place, count, fatal, version } = input;
  if (!isTelemetryDay(day)) throw new TelemetryError(`${where}.day must be a YYYY-MM-DD day.`);
  if (typeof errorType !== "string" || !ERROR_TYPE.test(errorType)) throw new TelemetryError(`${where}.errorType must be an error class name.`);
  if (code !== undefined && (typeof code !== "string" || !ERROR_CODE.test(code))) throw new TelemetryError(`${where}.code must be a fixed error code.`);
  if (typeof place !== "string" || !WHERE_TEXT.test(place)) throw new TelemetryError(`${where}.where must be a scrubbed Solum place or outside, node or unknown.`);
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 1 || count > TELEMETRY_MAX_CRASH_COUNT) {
    throw new TelemetryError(`${where}.count must be a whole number from 1 to ${TELEMETRY_MAX_CRASH_COUNT}.`);
  }
  if (typeof fatal !== "boolean") throw new TelemetryError(`${where}.fatal must be true or false.`);
  if (!isTelemetryVersion(version)) throw new TelemetryError(`${where}.version must be a Solum version.`);
  return { day, errorType, ...(code !== undefined && { code }), where: place, count, fatal, version };
}

/**
 * Strict check of a whole payload: exactly the allowlisted fields, each of a fixed form, no forbidden name anywhere.
 * Returns a clean copy in field order. Throws `TelemetryError` on the first thing that is not allowed.
 */
export function validateTelemetryPayload(input: unknown): TelemetryPayload {
  assertNoForbiddenKeys(input, "payload");
  if (!isPlain(input)) throw new TelemetryError("The telemetry payload must be an object.");
  const known = new Set<string>(TELEMETRY_PAYLOAD_KEYS);
  for (const key of Object.keys(input)) if (!known.has(key)) throw new TelemetryError(`Unknown telemetry field: ${key}.`);
  for (const key of TELEMETRY_PAYLOAD_KEYS) if (!Object.hasOwn(input, key)) throw new TelemetryError(`Missing telemetry field: ${key}.`);
  const { schema, installId, version, channel, platform, osVersion, arch, language, locale, firstSeenDay, lastSeenDay, crashes } = input;
  if (schema !== TELEMETRY_SCHEMA_VERSION) throw new TelemetryError(`schema must be ${TELEMETRY_SCHEMA_VERSION}.`);
  if (!isUuidV4(installId)) throw new TelemetryError("installId must be a random UUID v4.");
  if (!isTelemetryVersion(version)) throw new TelemetryError("version must be a Solum version.");
  if (!(TELEMETRY_CHANNELS as readonly unknown[]).includes(channel)) throw new TelemetryError(`channel must be one of: ${TELEMETRY_CHANNELS.join(", ")}.`);
  if (!(TELEMETRY_PLATFORMS as readonly unknown[]).includes(platform)) throw new TelemetryError(`platform must be one of: ${TELEMETRY_PLATFORMS.join(", ")}.`);
  if (typeof osVersion !== "string" || !OS_VERSION_TEXT.test(osVersion)) throw new TelemetryError("osVersion must be dotted numbers only, or unknown.");
  if (!(TELEMETRY_ARCHS as readonly unknown[]).includes(arch)) throw new TelemetryError(`arch must be one of: ${TELEMETRY_ARCHS.join(", ")}.`);
  if (typeof language !== "string" || (language !== "unknown" && !(LANGUAGES as readonly string[]).includes(language))) {
    throw new TelemetryError("language must be one of the app languages, or unknown.");
  }
  if (typeof locale !== "string" || !LOCALE_TEXT.test(locale) || locale.length > 35) throw new TelemetryError("locale must be a locale tag such as ko-KR, or unknown.");
  if (!isTelemetryDay(firstSeenDay)) throw new TelemetryError("firstSeenDay must be a YYYY-MM-DD day.");
  if (!isTelemetryDay(lastSeenDay)) throw new TelemetryError("lastSeenDay must be a YYYY-MM-DD day.");
  if (lastSeenDay < firstSeenDay) throw new TelemetryError("lastSeenDay must not be before firstSeenDay.");
  if (!Array.isArray(crashes) || crashes.length > TELEMETRY_MAX_CRASHES) throw new TelemetryError(`crashes must be a list of at most ${TELEMETRY_MAX_CRASHES} summaries.`);
  const clean = crashes.map((item, index) => validateTelemetryCrash(item, `crashes[${index}]`));
  return {
    schema: TELEMETRY_SCHEMA_VERSION,
    installId,
    version,
    channel: channel as TelemetryChannel,
    platform: platform as TelemetryPlatform,
    osVersion,
    arch: arch as TelemetryArch,
    language,
    locale,
    firstSeenDay,
    lastSeenDay,
    crashes: clean,
  };
}

/** The payload as the JSON text the preview shows. Refuses an invalid payload instead of printing it. */
export const telemetryJson = (payload: unknown): string => JSON.stringify(validateTelemetryPayload(payload), null, 2);

/** Strict check of already-normalized meta (the builder's input). */
export function validateTelemetryMeta(input: unknown): TelemetryMeta {
  assertNoForbiddenKeys(input, "meta");
  if (!isPlain(input)) throw new TelemetryError("The telemetry meta must be an object.");
  const { version, channel, platform, osVersion, arch, language, locale } = input;
  if (!isTelemetryVersion(version)) throw new TelemetryError("meta.version must be a Solum version.");
  if (!(TELEMETRY_CHANNELS as readonly unknown[]).includes(channel)) throw new TelemetryError("meta.channel is not an update channel.");
  if (!(TELEMETRY_PLATFORMS as readonly unknown[]).includes(platform)) throw new TelemetryError("meta.platform is not a known platform.");
  if (typeof osVersion !== "string" || !OS_VERSION_TEXT.test(osVersion)) throw new TelemetryError("meta.osVersion is not a coarse version.");
  if (!(TELEMETRY_ARCHS as readonly unknown[]).includes(arch)) throw new TelemetryError("meta.arch is not a known architecture.");
  if (typeof language !== "string" || (language !== "unknown" && !(LANGUAGES as readonly string[]).includes(language))) throw new TelemetryError("meta.language is not an app language.");
  if (typeof locale !== "string" || !LOCALE_TEXT.test(locale) || locale.length > 35) throw new TelemetryError("meta.locale is not a locale tag.");
  return { version, channel: channel as TelemetryChannel, platform: platform as TelemetryPlatform, osVersion, arch: arch as TelemetryArch, language, locale };
}

/**
 * Narrows what the computer says about itself to the allowlisted, coarse values. Anything unreadable becomes
 * `unknown`; nothing of a user name, home folder or machine name survives this step.
 */
export function normalizeTelemetryMeta(raw: TelemetryMetaInput): TelemetryMeta {
  const platformOf = (value: unknown): TelemetryPlatform => {
    if (value === "darwin" || value === "macos") return "macos";
    if (value === "win32" || value === "windows") return "windows";
    if (value === "linux") return "linux";
    return "unknown";
  };
  const archOf = (value: unknown): TelemetryArch => (value === "arm64" || value === "x64" ? value : "unknown");
  const version = typeof raw?.version === "string" && VERSION_TEXT.test(raw.version.trim()) ? raw.version.trim() : "unknown";
  const channel: TelemetryChannel = raw?.channel === "beta" ? "beta" : "stable";
  const release = typeof raw?.release === "string" ? /^\d{1,4}(?:\.\d{1,5}){0,3}/.exec(raw.release.trim())?.[0] : undefined;
  const osVersion = release && OS_VERSION_TEXT.test(release) ? release : "unknown";
  const languageRaw = typeof raw?.language === "string" ? raw.language.trim() : "";
  const language = (LANGUAGES as readonly string[]).includes(languageRaw) ? languageRaw : "unknown";
  const localeRaw = typeof raw?.locale === "string" ? raw.locale.trim() : "";
  const locale = localeRaw.length <= 35 && LOCALE_TEXT.test(localeRaw) ? localeRaw : "unknown";
  return validateTelemetryMeta({ version, channel, platform: platformOf(raw?.platform), osVersion, arch: archOf(raw?.arch), language, locale });
}

/** True when a value holds what looks like a home folder path or an email address — used by tests, not by the builder. */
export const looksLikePersonalText = (value: string): boolean => /(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\|@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/.test(value);
