import { describe, expect, it } from "vitest";
import {
  assertNoForbiddenKeys, normalizeTelemetryMeta, scrubCrashLocation, isScrubbedCrashLocation, TELEMETRY_CRASH_FIELDS, TELEMETRY_PAYLOAD_KEYS,
  TELEMETRY_SCHEMA, TelemetryError, telemetryJson, validateTelemetryCrash, validateTelemetryPayload,
} from "./index.js";

const valid = () => ({
  schema: 1,
  installId: "3f2a1b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b",
  version: "0.1.0",
  channel: "stable",
  platform: "macos",
  osVersion: "25.2.0",
  arch: "arm64",
  language: "ko",
  locale: "ko-KR",
  firstSeenDay: "2026-12-30",
  lastSeenDay: "2026-12-31",
  crashes: [] as unknown[],
});

const crash = (extra: Record<string, unknown> = {}) => ({
  day: "2026-12-31", errorType: "TypeError", code: "ERR_X", where: "core/src/telemetry/payload.ts:12:3", count: 2, fatal: false, version: "0.1.0", ...extra,
});

describe("telemetry schema", () => {
  it("names exactly the allowlisted fields, and the field list and the payload cannot drift apart", () => {
    const payload = valid();
    expect(TELEMETRY_SCHEMA.fields.map(({ name }) => name)).toEqual([...TELEMETRY_PAYLOAD_KEYS]);
    // A new field added to a payload fails here until it is named in TELEMETRY_PAYLOAD_KEYS and TELEMETRY_SCHEMA.fields.
    expect([...TELEMETRY_PAYLOAD_KEYS].sort()).toEqual(Object.keys(payload).sort());
    expect(TELEMETRY_SCHEMA.crashFields.map(({ name }) => name)).toEqual([...TELEMETRY_CRASH_FIELDS]);
    expect([...TELEMETRY_CRASH_FIELDS].sort()).toEqual(Object.keys(crash()).sort());
    expect(TELEMETRY_SCHEMA.transport).toBe("none");
    expect(TELEMETRY_SCHEMA.sendsNothing).toBe(true);
    expect(TELEMETRY_SCHEMA.fields.every(({ description }) => description.length > 0)).toBe(true);
    expect(TELEMETRY_SCHEMA.neverSent).toEqual(expect.arrayContaining(["emails", "names", "home folder paths", "prompts or answers"]));
  });

  it("accepts the exact allowlisted payload with scrubbed crash summaries and refuses everything else", () => {
    const payload = { ...valid(), crashes: [crash()] };
    expect(validateTelemetryPayload(payload)).toEqual(payload);
    expect(validateTelemetryPayload(JSON.parse(telemetryJson(payload)))).toEqual(payload);
    const t = (changed: Record<string, unknown>) => () => validateTelemetryPayload({ ...payload, ...changed });
    expect(t({ country: "KR" })).toThrow(/Unknown telemetry field: country/);
    expect(() => validateTelemetryPayload({ ...payload, extra: 1 })).toThrow(TelemetryError);
    const missing = valid() as Record<string, unknown>;
    delete missing.locale;
    expect(() => validateTelemetryPayload(missing)).toThrow(/Missing telemetry field: locale/);
    expect(t({ installId: "not-a-uuid" })).toThrow(/installId/);
    expect(t({ installId: "3F2A1B4C-5D6E-4F70-8A9B-0C1D2E3F4A5B" })).toThrow(/installId/);
    expect(t({ installId: "3f2a1b4c-5d6e-1f70-8a9b-0c1d2e3f4a5b" })).toThrow(/installId/);
    expect(t({ schema: 2 })).toThrow(/schema/);
    expect(t({ version: "0.1.0 Ada" })).toThrow(/version/);
    expect(t({ channel: "nightly" })).toThrow(/channel/);
    expect(t({ platform: "freebsd" })).toThrow(/platform/);
    expect(t({ osVersion: "15.2 (Ada's MacBook)" })).toThrow(/osVersion/);
    expect(t({ arch: "ia32" })).toThrow(/arch/);
    expect(t({ language: "xx" })).toThrow(/language/);
    expect(t({ locale: "ko KR" })).toThrow(/locale/);
    expect(t({ locale: "ada@example.com" })).toThrow(/locale/);
    expect(t({ firstSeenDay: "2026-02-30" })).toThrow(/firstSeenDay/);
    expect(t({ lastSeenDay: "2026-12-29" })).toThrow(/lastSeenDay/);
    expect(t({ crashes: Array.from({ length: 21 }, () => crash()) })).toThrow(/at most 20/);
    expect(t({ crashes: [{ ...crash(), where: "/Users/Ada Example/Library/Solum/x.ts:1:2" }] })).toThrow(/where/);
    expect(t({ crashes: [{ ...crash(), errorType: "ada@example.com" }] })).toThrow(/errorType/);
    expect(t({ crashes: [{ ...crash(), code: "not a code" }] })).toThrow(/code/);
    expect(t({ crashes: [{ ...crash(), count: 0 }] })).toThrow(/count/);
    expect(t({ crashes: [{ ...crash(), count: 1001 }] })).toThrow(/count/);
    expect(t({ crashes: [{ ...crash(), fatal: "no" }] })).toThrow(/fatal/);
    expect(t({ crashes: [{ ...crash(), day: "2026-13-01" }] })).toThrow(/day/);
    expect(t({ crashes: [{ ...crash(), version: "0.1.0 ada@example.com" }] })).toThrow(/version/);
    expect(t({ crashes: [{ ...crash(), stack: "at /Users/Ada/x.ts:1:1" }] })).toThrow(TelemetryError);
    expect(t({ crashes: [{ ...crash(), fileName: "taxes.pdf" }] })).toThrow(/Forbidden telemetry field/);
  });

  it("refuses a forbidden field name anywhere in a value, and a field that is not on the allowlist", () => {
    expect(() => assertNoForbiddenKeys({ crashes: [{ ...crash(), homeDir: "/Users/Ada" }] })).toThrow(/Forbidden telemetry field: telemetry.crashes\[0\].homeDir/);
    expect(() => assertNoForbiddenKeys({ payload: [{ email: "ada@example.com" }] })).toThrow(/email/);
    expect(() => assertNoForbiddenKeys({ prompt: "what I wrote" })).toThrow(/prompt/);
    expect(() => assertNoForbiddenKeys({ ok: { version: "0.1.0" } })).not.toThrow();
    expect(() => validateTelemetryPayload({ ...valid(), email: "ada@example.com" })).toThrow(/Forbidden telemetry field: payload.email/);
  });

  it("keeps an optional code out when there is none and rejects an unknown crash field", () => {
    const { code: _, ...withoutCode } = crash();
    expect(validateTelemetryCrash(withoutCode)).toEqual(withoutCode);
    expect("code" in validateTelemetryCrash(withoutCode)).toBe(false);
    expect(() => validateTelemetryCrash({ ...withoutCode, message: "boom" })).toThrow(TelemetryError);
  });
});

describe("what the computer says about itself is narrowed before it can reach a payload", () => {
  it("keeps only coarse, fixed values and drops names, email addresses and junk", () => {
    const meta = normalizeTelemetryMeta({
      version: "0.1.0", channel: "stable", platform: "darwin", release: "25.2.0 (Ada's MacBook Pro; ada@example.com)",
      arch: "arm64", language: "ko", locale: "ko-KR",
    });
    expect(meta).toEqual({ version: "0.1.0", channel: "stable", platform: "macos", osVersion: "25.2.0", arch: "arm64", language: "ko", locale: "ko-KR" });
    expect(JSON.stringify(meta)).not.toMatch(/Ada|example\.com|MacBook/);
    expect(normalizeTelemetryMeta({ version: "0.1.0", platform: "win32", release: "10.0.22631", arch: "x64", language: "en", locale: "en-US" }))
      .toMatchObject({ platform: "windows", osVersion: "10.0.22631", arch: "x64", locale: "en-US" });
    expect(normalizeTelemetryMeta({ version: "0.1.0", platform: "linux", release: "6.8.0-45-generic", arch: "arm64", language: "ja", locale: "ja-JP" }))
      .toMatchObject({ platform: "linux", osVersion: "6.8.0", arch: "arm64", language: "ja" });
    expect(normalizeTelemetryMeta({ version: "0.1.0-ada@example.com", channel: "nightly", platform: "freebsd", release: "Darwin Ada", arch: "ia32", language: "xx", locale: "ko-KR Ada@example.com" }))
      .toEqual({ version: "unknown", channel: "stable", platform: "unknown", osVersion: "unknown", arch: "unknown", language: "unknown", locale: "unknown" });
    expect(normalizeTelemetryMeta({ version: " 0.1.0 ", platform: "macos", release: " 26.1 ", arch: "x64", language: "en", locale: " en-GB " }))
      .toMatchObject({ version: "0.1.0", platform: "macos", osVersion: "26.1", locale: "en-GB" });
    expect(normalizeTelemetryMeta({ version: "0.1.0-beta.1", platform: "darwin", release: "25.2", arch: "arm64", language: "en" }).channel).toBe("stable");
    expect(normalizeTelemetryMeta({ version: "0.1.0", channel: "beta", platform: "darwin", release: "25.2", arch: "arm64", language: "en" }).channel).toBe("beta");
  });
});

describe("crash locations are scrubbed", () => {
  it("keeps only relative places inside Solum's own code and the fixed words", () => {
    expect(scrubCrashLocation("core/src/telemetry/payload.ts:12:3")).toBe("core/src/telemetry/payload.ts:12:3");
    expect(scrubCrashLocation("daemon/src/app.ts:100:5")).toBe("daemon/src/app.ts:100:5");
    expect(scrubCrashLocation("apps/desktop/src/App.tsx:1:1")).toBe("apps/desktop/src/App.tsx:1:1");
    expect(scrubCrashLocation("native/src/lib.rs")).toBe("native/src/lib.rs");
    expect(scrubCrashLocation("outside")).toBe("outside");
    expect(scrubCrashLocation("node")).toBe("node");
    expect(scrubCrashLocation("unknown")).toBe("unknown");
    expect(isScrubbedCrashLocation("core/src/a.ts:1:2")).toBe(true);
    expect(isScrubbedCrashLocation("/Users/Ada/x.ts:1:2")).toBe(false);
  });

  it("drops anything with a home folder, a user name, an email address, a drive or a way out", () => {
    const fakeHome = [
      "/Users/Ada Example/Library/Application Support/Solum/plugin.ts:10:2",
      "/Users/ada@example.com/solum/core/src/a.ts:1:1",
      "C:\\Users\\Ada Example\\AppData\\Roaming\\Solum\\x.ts:1:2",
      "file:///Users/ada/notes.md:3:1",
      "core/../../etc/passwd:1:1",
      "core/src/x.ts with Ada",
      "at fn (/Users/Ada Example/x.ts:1:2)",
      "./core/src/a.ts:1:1",
      "~/.solum/x.ts:1:1",
    ];
    for (const raw of fakeHome) {
      const scrubbed = scrubCrashLocation(raw);
      expect(scrubbed, raw).toBe("outside");
      expect(scrubbed, raw).not.toMatch(/Ada|example\.com|Users|home|notes|passwd/i);
    }
    expect(scrubCrashLocation(null)).toBe("outside");
    expect(scrubCrashLocation(undefined)).toBe("outside");
    expect(scrubCrashLocation(42)).toBe("outside");
    expect(scrubCrashLocation("")).toBe("outside");
    expect(scrubCrashLocation("core/src/a.ts:" + "1".repeat(2000))).toBe("outside");
  });
});
