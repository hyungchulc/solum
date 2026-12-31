import os from "node:os";
import { readFileSync } from "node:fs";
import {
  chooseTelemetry, getSettings, LANGUAGES, languageFor, normalizeTelemetryMeta, resetTelemetryInstallId, TelemetryError,
  telemetryPreview, type TelemetryMeta,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError } from "./refuse.js";
import { InputError, type Input } from "./validate.js";
import { VERSION } from "./version.js";

// Local telemetry API for #170, Slice 1: the read-only preview, the explicit local consent, and the install ID reset.
//
// Nothing here sends anything: this build has no transport (#134) and no server (#172). `GET /api/telemetry` returns
// the gate, the exact allowlisted field list and — only while the user has opted in — the exact payload that a sender
// would carry, beside the last payload and send history (both empty until a transport exists). `PUT
// /api/telemetry/consent` is the only way to give or revoke the explicit consent; it needs the app's
// `X-Solum-Request: 1` header, and a yes needs `termsVersion` equal to the field list the user saw. The consent record
// is `telemetry.consent` and the switch is `privacy.telemetryShare`; turning the switch off ends the consent at once
// and the next off call deletes the install ID, crash summaries and history. `privacy.telemetryCollectionAuthorized`
// stays staged and refused while there is no transport.

interface TelemetryCall {
  ctx: SolumContext;
  body: Input;
  /** The request has the `X-Solum-Request: 1` header of the user's app. */
  asked: boolean;
}

type TelemetryRoute = readonly ["GET" | "POST" | "PUT" | "DELETE", string, (call: TelemetryCall) => unknown];

/** The OS locale tag, or empty when the runtime cannot say. The core narrows it to the allowlist. */
function systemLocale(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale ?? "";
  } catch {
    return "";
  }
}

/** What this computer says about itself, narrowed to the allowlisted coarse values before it reaches a payload. */
export function telemetryMetaFor(ctx: SolumContext): TelemetryMeta {
  const locale = systemLocale();
  const setting = getSettings(ctx.db).general.language;
  const language = setting !== "system" && (LANGUAGES as readonly string[]).includes(setting) ? setting : languageFor(locale) ?? "en";
  return normalizeTelemetryMeta({
    version: VERSION, channel: "stable", platform: process.platform, release: osReleaseOf(), arch: process.arch, language, locale,
  });
}

const MAC_VERSION_PLIST = "/System/Library/CoreServices/SystemVersion.plist";
/**
 * The version of the operating system as people say it: on a Mac the product version from macOS itself (for example
 * 26.1), because `os.release()` there is the Darwin kernel version (25.x). Everywhere else `os.release()`. When the
 * plist cannot be read, the release is kept and the schema turns whatever it cannot use into `unknown`.
 */
export function osReleaseOf(
  platform: NodeJS.Platform = process.platform,
  release: string = os.release(),
  read: (path: string) => string = (path) => readFileSync(path, "utf8"),
): string {
  if (platform !== "darwin") return release;
  try {
    const found = /<key>ProductVersion<\/key>\s*<string>([0-9]+(?:\.[0-9]+){0,2})<\/string>/.exec(read(MAC_VERSION_PLIST));
    if (found) return found[1]!;
  } catch { /* No plist: the release stands, and is narrowed like any other. */ }
  return release;
}

function previewOf(ctx: SolumContext) {
  return telemetryPreview({ db: ctx.db, meta: telemetryMetaFor(ctx), now: new Date() });
}

/** `GET /api/telemetry`: read-only preview. Creates no file and sends nothing. */
export function readTelemetry({ ctx }: TelemetryCall) {
  return previewOf(ctx);
}

const CHOICE_KEYS = ["share", "crash", "termsVersion"];

/**
 * `PUT /api/telemetry/consent`: the user's explicit opt-in ({ share: true, crash, termsVersion }) or its revocation
 * ({ share: false }). Local only. Needs `X-Solum-Request: 1`; refuses unknown fields and a wrong terms version (400).
 */
export function saveTelemetryConsent({ ctx, body, asked }: TelemetryCall) {
  if (!asked) throw new HttpError(403, "Changing telemetry consent needs the header X-Solum-Request: 1.");
  if (Object.keys(body).some((key) => !CHOICE_KEYS.includes(key))) throw new InputError("A telemetry consent takes only share, crash and termsVersion.");
  const { share, crash, termsVersion } = body;
  if (typeof share !== "boolean") throw new InputError("share must be true or false.");
  if (crash !== undefined && typeof crash !== "boolean") throw new InputError("crash must be true or false.");
  if (termsVersion !== undefined && (typeof termsVersion !== "number" || !Number.isSafeInteger(termsVersion))) {
    throw new InputError("termsVersion must be a whole number.");
  }
  try {
    chooseTelemetry(ctx.db, { share, ...(crash !== undefined && { crash }), ...(termsVersion !== undefined && { termsVersion }) }, new Date());
  } catch (error) {
    if (error instanceof TelemetryError) throw new InputError(error.message);
    throw error;
  }
  return previewOf(ctx);
}

/** `POST /api/telemetry/install-id/reset`: a new random install ID while consent is on. Local only; needs the header. */
export function resetTelemetryId({ ctx, asked }: TelemetryCall) {
  if (!asked) throw new HttpError(403, "Resetting the telemetry install ID needs the header X-Solum-Request: 1.");
  resetTelemetryInstallId(ctx.db, new Date());
  return previewOf(ctx);
}

/** Registered by `app.ts` beside `/api/privacy-overview` (the daemon-app hot file gets only this spread). */
export const TELEMETRY_ROUTES: readonly TelemetryRoute[] = [
  ["GET", "/api/telemetry", readTelemetry],
  ["PUT", "/api/telemetry/consent", saveTelemetryConsent],
  ["POST", "/api/telemetry/install-id/reset", resetTelemetryId],
];
