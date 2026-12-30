import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBackup } from "../backup/backup.js";
import { applyRestore, prepareRestore } from "../backup/restore.js";
import { OneDb } from "../db/oneDb.js";
import { NOT_SYNCED, SYNCED } from "../sync/contents.js";
import { EXPORTED, LEFT_TABLES } from "../transfer/exportTables.js";
import {
  cliCapabilityFingerprint,
} from "./cliPermissionProbe.js";
import {
  CLI_BYPASS_TERMS_VERSION, CLI_PERMISSION_CLIS, CLI_PERMISSION_MAP, UNATTENDED_CLI_PATHS, bypassCapabilityFingerprint,
  type CliPermissionCapabilities, type CliPermissionCli, type CliPermissionPreset, type CliPresetMapping,
} from "./cliPermissions.js";
import {
  clearRestoredCliPermissions, CLI_BYPASS_AUDIT_LIMITS, CLI_BYPASS_AUDIT_PRUNE_LIMITS, CLI_PERMISSION_PROBES_LIMITS,
  CLI_PERMISSION_PROBES_PRUNE_LIMITS, CliPermissionStore, listProbeHistory, type AcceptBypassInput, type CliBypassAuditEntry,
} from "./cliPermissionStore.js";

let dir: string, workspace: string, db: OneDb, store: CliPermissionStore;
const now = { at: new Date("2026-12-30T01:00:00.000Z") };
const clock = () => now.at;

beforeEach(() => {
  now.at = new Date("2026-12-30T01:00:00.000Z");
  dir = mkdtempSync(join(tmpdir(), "solum-cli-permissions-"));
  workspace = join(dir, "workspace");
  db = new OneDb({ workspaceDir: workspace });
  store = new CliPermissionStore(db, clock);
});
afterEach(() => {
  try { db.close(); } catch { /* Closed by the test. */ }
  rmSync(dir, { recursive: true, force: true });
});

const bypassArgs = (cli: CliPermissionCli): readonly string[] => {
  const mapping = CLI_PERMISSION_MAP[cli].bypass;
  if (!mapping.supported) throw new Error(`${cli} has no Bypass mapping`);
  return (mapping as Extract<CliPresetMapping, { supported: true }>).args;
};
const fingerprint = (cli: CliPermissionCli, version: string) => bypassCapabilityFingerprint(cli, version, bypassArgs(cli));
/** The minimal capability probe that verifies exactly what a supported preset requires. */
function verified(cli: CliPermissionCli, preset: CliPermissionPreset, version = "1.2.3"): CliPermissionCapabilities {
  const mapping = CLI_PERMISSION_MAP[cli][preset];
  if (!mapping.supported) throw new Error(`${cli}/${preset} is unsupported`);
  const requires = (mapping as Extract<CliPresetMapping, { supported: true }>).requires;
  return { version, flags: [...(requires?.flags ?? [])], accepts: [...(requires?.accepts ?? [])] };
}
const consentInput = (cli: CliPermissionCli, version: string, more: Partial<AcceptBypassInput> = {}): AcceptBypassInput => ({
  cli, cliVersion: version, capabilityFingerprint: fingerprint(cli, version), termsVersion: CLI_BYPASS_TERMS_VERSION, affirmative: true, ...more,
});
const auditInput = (more: Partial<Parameters<CliPermissionStore["recordBypassAudit"]>[0]> = {}) => ({
  cli: "claude", cliVersion: "2.1.300", args: bypassArgs("claude"), cwd: "/Users/me/project", path: "chat",
  startedAt: "2026-12-30T01:00:00.000Z", endedAt: "2026-12-30T01:00:02.500Z", outcome: "answered" as const, exitCode: 0, ...more,
});

describe("CLI permission presets", () => {
  it("defaults every CLI to Manual, and stores a Manual or Auto choice for one CLI", () => {
    for (const cli of CLI_PERMISSION_CLIS) expect(store.getPreset(cli)).toBe("manual");
    expect(store.listPresets()).toEqual(CLI_PERMISSION_CLIS.map((cli) => ({ cli, preset: "manual", updatedAt: null })));

    expect(store.setPreset("claude", "auto")).toBe("auto");
    expect(store.getPreset("claude")).toBe("auto");
    expect(store.listPresets()).toContainEqual({ cli: "claude", preset: "auto", updatedAt: "2026-12-30T01:00:00.000Z" });
    expect(store.getPreset("codex")).toBe("manual");

    now.at = new Date("2026-12-30T02:00:00.000Z");
    store.setPreset("claude", "manual");
    expect(store.getPreset("claude")).toBe("manual");
    expect(store.listPresets().find(({ cli }) => cli === "claude")).toEqual({ cli: "claude", preset: "manual", updatedAt: "2026-12-30T02:00:00.000Z" });
  });

  it("refuses an unknown CLI or preset, and refuses to select Bypass without the warning consent", () => {
    expect(() => store.getPreset("mystery")).toThrow(TypeError);
    expect(() => store.getPreset("constructor")).toThrow(TypeError);
    expect(() => store.setPreset("claude", "yolo" as CliPermissionPreset)).toThrow(TypeError);
    expect(() => store.setPreset("claude", null as unknown as CliPermissionPreset)).toThrow(TypeError);
    expect(() => store.setPreset("claude", "bypass")).toThrow(/acceptBypass/);
    expect(store.getPreset("claude")).toBe("manual");
    expect(() => store.setPreset("claude", "auto", new Date("not a date"))).toThrow(RangeError);
  });

  it("resolves Auto on the chat path with verified capabilities, and still lowers every unattended path to Manual", () => {
    store.setPreset("codex", "auto");
    const caps = verified("codex", "auto", "0.163.0");
    expect(store.resolve({ cli: "codex", path: "chat", capabilities: caps })).toMatchObject({
      ok: true, requested: "auto", effective: "auto", downgraded: false, args: ["--approve-for-me"],
    });
    for (const path of ["background", "scheduler", "messenger", "external_agent", undefined, "unknown"]) {
      expect(store.resolve({ cli: "codex", path, capabilities: caps }), String(path)).toMatchObject({
        ok: true, requested: "auto", effective: "manual", downgraded: true, downgradeReason: "unattended_path", args: CLI_PERMISSION_MAP.codex.manual.args,
      });
    }
    // Without the verified capability the Auto preset stays Manual as well.
    expect(store.resolve({ cli: "codex", path: "chat", capabilities: { version: "0.163.0", flags: [], accepts: [] } })).toMatchObject({
      effective: "manual", downgradeReason: "capability_unverified",
    });
    expect(store.resolve({ cli: "mystery", path: "chat" })).toEqual({ ok: false, cli: "mystery", requested: "manual", reason: "unknown_cli" });
  });
});

describe("Bypass consent", () => {
  it("selects Bypass only through an explicit affirmative of the current terms and the installed Bypass plan", () => {
    expect(store.acceptBypass(consentInput("claude", "2.1.300", { affirmative: false }))).toBeNull();
    expect(store.acceptBypass(consentInput("claude", "2.1.300", { termsVersion: CLI_BYPASS_TERMS_VERSION + 1 }))).toBeNull();
    expect(store.acceptBypass(consentInput("claude", "2.1.300", { cliVersion: "" }))).toBeNull();
    // A fingerprint of another CLI version or another plan is not the dialog that was shown for this one.
    expect(store.acceptBypass(consentInput("claude", "2.1.300", { capabilityFingerprint: fingerprint("claude", "2.1.301") }))).toBeNull();
    expect(store.acceptBypass(consentInput("claude", "2.1.300", { capabilityFingerprint: "0000000000000000" }))).toBeNull();
    // OpenCode documents no Bypass, so there is nothing to consent to.
    expect(store.acceptBypass({ cli: "opencode", cliVersion: "2.2.6", capabilityFingerprint: "0000000000000000", termsVersion: CLI_BYPASS_TERMS_VERSION, affirmative: true })).toBeNull();
    expect(() => store.acceptBypass(consentInput("mystery" as CliPermissionCli, "1.0.0"))).toThrow(TypeError);
    expect(store.getPreset("claude")).toBe("manual");
    expect(store.getConsent("claude")).toBeUndefined();
    expect(store.listConsents()).toEqual([]);

    const consent = store.acceptBypass(consentInput("claude", "2.1.300"))!;
    expect(consent).toEqual({
      cli: "claude", cliVersion: "2.1.300", termsVersion: CLI_BYPASS_TERMS_VERSION,
      acceptedAt: "2026-12-30T01:00:00.000Z", capabilityFingerprint: fingerprint("claude", "2.1.300"),
    });
    expect(store.getPreset("claude")).toBe("bypass");
    expect(store.getConsent("claude")).toEqual(consent);
    expect(store.listConsents()).toEqual([consent]);

    const caps = verified("claude", "bypass", "2.1.300");
    expect(store.resolve({ cli: "claude", path: "chat", capabilities: caps })).toMatchObject({
      ok: true, requested: "bypass", effective: "bypass", downgraded: false, args: ["--permission-mode", "bypassPermissions"],
      bypassConsent: { ok: true, status: "ok" }, bypassFingerprint: fingerprint("claude", "2.1.300"),
    });
    // Bypass too is lowered to Manual outside the direct chat path.
    expect(store.resolve({ cli: "claude", path: "scheduler", capabilities: caps })).toMatchObject({
      ok: true, requested: "bypass", effective: "manual", downgraded: true, downgradeReason: "unattended_path", args: CLI_PERMISSION_MAP.claude.manual.args,
    });
    expect(store.bypassConsentStatus("claude", caps)).toEqual({ ok: true, status: "ok" });
    expect(store.bypassConsentStatus("codex", verified("codex", "bypass", "0.163.0"))).toEqual({ ok: false, status: "missing" });
  });

  it("keeps Bypass off when the capability probe misses a required flag, even with a stored consent", () => {
    store.acceptBypass(consentInput("grok", "1.0.116"));
    const result = store.resolve({ cli: "grok", path: "chat", capabilities: { version: "1.0.116", flags: ["--sandbox"], accepts: ["off", "bypassPermissions"] } });
    expect(result).toMatchObject({ ok: true, requested: "bypass", effective: "manual", downgraded: true, downgradeReason: "capability_unverified" });
    // The consent was not invalidated by an incomplete probe: the CLI itself did not change.
    expect(store.getConsent("grok")).not.toHaveProperty("invalidatedAt");
    expect(store.resolve({ cli: "grok", path: "chat", capabilities: verified("grok", "bypass", "1.0.116") })).toMatchObject({ effective: "bypass" });
  });

  it("expires the consent by itself when the installed CLI version changes, and asks again", () => {
    store.acceptBypass(consentInput("claude", "2.1.300"));
    now.at = new Date("2026-12-30T03:00:00.000Z");

    const newer = verified("claude", "bypass", "2.1.301");
    expect(store.resolve({ cli: "claude", path: "chat", capabilities: newer })).toMatchObject({
      ok: true, requested: "bypass", effective: "manual", downgraded: true, downgradeReason: "bypass_consent_required",
      args: CLI_PERMISSION_MAP.claude.manual.args, bypassConsent: { ok: false, status: "version_changed" },
    });
    expect(store.getConsent("claude")).toMatchObject({
      cliVersion: "2.1.300", acceptedAt: "2026-12-30T01:00:00.000Z",
      invalidatedAt: "2026-12-30T03:00:00.000Z", invalidatedReason: "version_changed",
    });
    expect(store.getConsent("claude")).not.toHaveProperty("revokedAt");
    expect(store.bypassConsentStatus("claude", newer)).toEqual({ ok: false, status: "version_changed" });

    // An invalidated consent never counts again — not even when the old CLI version comes back.
    expect(store.resolve({ cli: "claude", path: "chat", capabilities: verified("claude", "bypass", "2.1.300") })).toMatchObject({
      effective: "manual", downgradeReason: "bypass_consent_required", bypassConsent: { ok: false, status: "version_changed" },
    });

    // Re-consenting for the installed version replaces the invalidated record and turns Bypass on again.
    now.at = new Date("2026-12-30T04:00:00.000Z");
    const again = store.acceptBypass(consentInput("claude", "2.1.301"))!;
    expect(again.cliVersion).toBe("2.1.301");
    expect(again).not.toHaveProperty("invalidatedAt");
    expect(again).not.toHaveProperty("revokedAt");
    expect(store.resolve({ cli: "claude", path: "chat", capabilities: newer })).toMatchObject({
      effective: "bypass", bypassConsent: { ok: true, status: "ok" },
    });
  });

  it("expires the consent when the Bypass plan or the terms it was given for differ", () => {
    // The Bypass plan of the app changed after an update: the stored fingerprint no longer matches the current flags.
    store.acceptBypass(consentInput("claude", "2.1.300"));
    db.sqlite.prepare("UPDATE cli_bypass_consents SET capability_fingerprint = '0000000000000000' WHERE cli = 'claude'").run();
    const caps = verified("claude", "bypass", "2.1.300");
    expect(store.resolve({ cli: "claude", path: "chat", capabilities: caps })).toMatchObject({
      effective: "manual", downgradeReason: "bypass_consent_required", bypassConsent: { ok: false, status: "capability_changed" },
    });
    expect(store.getConsent("claude")).toMatchObject({ invalidatedReason: "capability_changed", invalidatedAt: "2026-12-30T01:00:00.000Z" });

    // Terms the user agreed to are no longer the current terms.
    store.acceptBypass(consentInput("codex", "0.163.0"));
    db.sqlite.prepare("UPDATE cli_bypass_consents SET terms_version = ? WHERE cli = 'codex'").run(CLI_BYPASS_TERMS_VERSION - 1);
    expect(store.bypassConsentStatus("codex", verified("codex", "bypass", "0.163.0"))).toEqual({ ok: false, status: "terms_changed" });
    expect(store.getConsent("codex")).toMatchObject({ invalidatedReason: "terms_changed" });

    // A probe without a readable version cannot be compared and leaves the stored consent as it is.
    store.acceptBypass(consentInput("grok", "1.0.116"));
    expect(store.bypassConsentStatus("grok", { flags: ["--sandbox"], accepts: ["off"] })).toEqual({ ok: false, status: "invalid" });
    expect(store.getConsent("grok")).not.toHaveProperty("invalidatedAt");
  });

  it("revokes Bypass at once: the CLI goes back to Manual and the consent never counts again", () => {
    store.acceptBypass(consentInput("claude", "2.1.300"));
    const caps = verified("claude", "bypass", "2.1.300");
    expect(store.resolve({ cli: "claude", path: "chat", capabilities: caps })).toMatchObject({ effective: "bypass" });

    now.at = new Date("2026-12-30T05:00:00.000Z");
    expect(store.revokeBypass("claude")).toBe(true);
    expect(store.getPreset("claude")).toBe("manual");
    expect(store.getConsent("claude")).toMatchObject({ revokedAt: "2026-12-30T05:00:00.000Z" });
    expect(store.bypassConsentStatus("claude", caps)).toEqual({ ok: false, status: "revoked" });
    expect(store.resolve({ cli: "claude", path: "chat", capabilities: caps })).toMatchObject({
      ok: true, requested: "manual", effective: "manual", downgraded: false, args: CLI_PERMISSION_MAP.claude.manual.args,
    });
    expect(store.revokeBypass("claude")).toBe(false);

    // Consenting again after a revoke is a new, explicit yes.
    const again = store.acceptBypass(consentInput("claude", "2.1.300"))!;
    expect(again).not.toHaveProperty("revokedAt");
    expect(store.resolve({ cli: "claude", path: "chat", capabilities: caps })).toMatchObject({ effective: "bypass" });

    // Choosing another preset also drops the Bypass consent, so picking Bypass again asks again.
    now.at = new Date("2026-12-30T06:00:00.000Z");
    store.setPreset("claude", "auto");
    expect(store.getConsent("claude")).toMatchObject({ revokedAt: "2026-12-30T06:00:00.000Z" });
    expect(store.bypassConsentStatus("claude", caps)).toEqual({ ok: false, status: "revoked" });
    expect(store.resolve({ cli: "claude", path: "chat", capabilities: verified("claude", "auto", "2.1.300") })).toMatchObject({
      requested: "auto", effective: "auto", args: ["--permission-mode", "auto"],
    });
    expect(() => store.setPreset("claude", "bypass")).toThrow(/acceptBypass/);
  });
});

describe("Bypass audit log", () => {
  it("writes one structured row per Bypass invocation and lists the recent ones newest first", () => {
    expect(store.listBypassAudit()).toEqual([]);
    const first = store.recordBypassAudit(auditInput());
    expect(first).toEqual({
      id: 1, recordedAt: "2026-12-30T01:00:00.000Z",
      kind: "cli_permission_bypass", termsVersion: CLI_BYPASS_TERMS_VERSION,
      cli: "claude", cliVersion: "2.1.300", preset: "bypass", args: ["--permission-mode", "bypassPermissions"],
      cwd: "/Users/me/project", path: "chat", startedAt: "2026-12-30T01:00:00.000Z", endedAt: "2026-12-30T01:00:02.500Z",
      durationMs: 2500, outcome: "answered", exitCode: 0,
    });
    now.at = new Date("2026-12-30T01:05:00.000Z");
    const second = store.recordBypassAudit(auditInput({ cli: "codex", cliVersion: "0.163.0", args: bypassArgs("codex"), outcome: "failed", exitCode: 1, endedAt: null }));
    const third = store.recordBypassAudit(auditInput({ startedAt: "2026-12-30T01:06:00.000Z", endedAt: "2026-12-30T01:06:01.000Z", outcome: "timeout", exitCode: null }));
    expect([second.id, third.id]).toEqual([2, 3]);
    expect(second).toMatchObject({ cli: "codex", outcome: "failed", endedAt: null, durationMs: null, exitCode: 1, recordedAt: "2026-12-30T01:05:00.000Z" });
    expect(third).toMatchObject({ outcome: "timeout", exitCode: null, durationMs: 1000 });

    expect(store.listBypassAudit().map(({ id }) => id)).toEqual([3, 2, 1]);
    expect(store.listBypassAudit({ limit: 2 }).map(({ id }) => id)).toEqual([3, 2]);
    expect(store.listBypassAudit({ cli: "codex" }).map(({ id }) => id)).toEqual([2]);
    expect(store.listBypassAudit({ limit: 0 }).map(({ id }) => id)).toEqual([3]);
    expect(store.listBypassAudit({ limit: 10_000 })).toHaveLength(3);
    expect(CLI_BYPASS_AUDIT_LIMITS).toEqual({ default: 50, max: 500 });
    expect(() => store.listBypassAudit({ cli: "mystery" })).toThrow(TypeError);
  });

  it("keeps no prompt, token or anything else beside the whitelisted fields, and masks keys in cwd and arguments", () => {
    const skToken = "sk-abcdefghijklmnopqrstuvwxyz0123456789";
    const extra = { prompt: "my secret prompt", reply: "my secret reply", token: skToken, notes: "private note", env: { API_TOKEN: skToken } };
    const entry: CliBypassAuditEntry = store.recordBypassAudit({
      ...auditInput({
        args: ["--permission-mode", "bypassPermissions", "--api-key", skToken],
        cwd: `/Users/me/${skToken}/project`,
        outcome: "stopped", exitCode: null, endedAt: null,
      }),
      ...extra,
    } as Parameters<CliPermissionStore["recordBypassAudit"]>[0]);

    expect(Object.keys(entry).sort()).toEqual([
      "args", "cli", "cliVersion", "cwd", "durationMs", "endedAt", "exitCode", "id", "kind", "outcome", "path", "preset", "recordedAt", "startedAt", "termsVersion",
    ]);
    expect(entry.args).toEqual(["--permission-mode", "bypassPermissions", "--api-key", "[redacted]"]);
    expect(entry.cwd).toBe("/Users/me/[redacted]/project");
    expect(JSON.stringify(entry)).not.toContain(skToken);
    expect(JSON.stringify(entry)).not.toMatch(/secret|private note/);
    expect(store.listBypassAudit()).toEqual([entry]);
    const rows = db.sqlite.prepare("SELECT * FROM cli_bypass_audit").all();
    expect(JSON.stringify(rows)).not.toContain(skToken);
    expect(JSON.stringify(rows)).not.toMatch(/secret|private note/);
  });

  it("refuses to log an unattended path, an unknown CLI or outcome, or impossible times, and writes nothing", () => {
    expect(() => store.recordBypassAudit(auditInput({ path: "scheduler" }))).toThrow(RangeError);
    expect(() => store.recordBypassAudit(auditInput({ path: "background" }))).toThrow(RangeError);
    expect(() => store.recordBypassAudit(auditInput({ cli: "mystery" }))).toThrow(TypeError);
    expect(() => store.recordBypassAudit(auditInput({ outcome: "weird" as never }))).toThrow(RangeError);
    expect(() => store.recordBypassAudit(auditInput({ startedAt: "not a time" }))).toThrow(RangeError);
    expect(() => store.recordBypassAudit(auditInput({ endedAt: "2026-12-30T00:00:00.000Z" }))).toThrow(RangeError);
    expect(() => store.recordBypassAudit(auditInput({ cliVersion: "" }))).toThrow(RangeError);
    expect(() => store.recordBypassAudit(auditInput(), new Date("not a time"))).toThrow(RangeError);
    expect(store.listBypassAudit()).toEqual([]);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM cli_bypass_audit").get()).toEqual({ n: 0 });
  });
});

describe("restore, export and sync", () => {
  it("drops every consent and puts every CLI back to Manual when a backup is restored, and keeps the audit log", () => {
    store.acceptBypass(consentInput("claude", "2.1.300"));
    store.setPreset("codex", "auto");
    store.applyProbe({ cli: "codex", status: "ok", capabilities: verified("codex", "auto", "0.163.0") });
    expect(store.getProbeSnapshot("codex")).toBeDefined();
    const audited = store.recordBypassAudit(auditInput());
    clearRestoredCliPermissions(db.sqlite);
    expect(store.getConsent("claude")).toBeUndefined();
    expect(store.listConsents()).toEqual([]);
    expect(store.getProbeSnapshot("codex")).toBeUndefined();
    expect(store.listPresets()).toEqual(CLI_PERMISSION_CLIS.map((cli) => ({ cli, preset: "manual", updatedAt: null })));
    expect(store.bypassConsentStatus("claude", verified("claude", "bypass", "2.1.300"))).toEqual({ ok: false, status: "missing" });
    expect(store.resolve({ cli: "claude", path: "chat", capabilities: verified("claude", "bypass", "2.1.300") })).toMatchObject({
      ok: true, requested: "manual", effective: "manual", downgraded: false,
    });
    expect(store.listBypassAudit()).toEqual([audited]);
    db.sqlite.exec("DROP TABLE cli_bypass_consents; DROP TABLE cli_permission_presets; DROP TABLE cli_permission_probes");
    expect(() => clearRestoredCliPermissions(db.sqlite)).not.toThrow();
  });

  it("does not let a restored backup bring Bypass back: the real restore path clears it too", async () => {
    const backups = join(dir, "backups");
    store.acceptBypass(consentInput("claude", "2.1.300"));
    expect(store.getPreset("claude")).toBe("bypass");
    const { name } = await createBackup(db, backups);
    // The user revokes after the backup was made; the backup still holds the consent and the bypass preset.
    store.revokeBypass("claude");
    await prepareRestore(db, backups, name);
    db.close();
    expect(await applyRestore(workspace)).toMatchObject({ done: true });
    db = new OneDb({ workspaceDir: workspace });
    store = new CliPermissionStore(db, clock);
    expect(store.getConsent("claude")).toBeUndefined();
    expect(store.getPreset("claude")).toBe("manual");
    expect(store.resolve({ cli: "claude", path: "chat", capabilities: verified("claude", "bypass", "2.1.300") })).toMatchObject({
      ok: true, requested: "manual", effective: "manual", downgraded: false,
    });
  });

  it("stays on this device: never synced, never exported, and all four tables are decided", () => {
    for (const table of ["cli_permission_presets", "cli_bypass_consents", "cli_bypass_audit", "cli_permission_probes"]) {
      expect(NOT_SYNCED.has(table), table).toBe(true);
      expect(Object.hasOwn(SYNCED, table), table).toBe(false);
      expect(LEFT_TABLES.has(table), table).toBe(true);
      expect(Object.hasOwn(EXPORTED, table), table).toBe(false);
    }
    const tables = db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'cli_%' ORDER BY name").all().map(({ name }) => name as string);
    expect(tables).toEqual(["cli_bypass_audit", "cli_bypass_consents", "cli_permission_presets", "cli_permission_probes"]);
  });
});

describe("re-probing the installed CLI (#525, Slice 5)", () => {
  it("records the first probe of a Manual CLI as its snapshot and keeps it Manual", () => {
    now.at = new Date("2026-12-30T03:00:00.000Z");
    const caps = verified("claude", "bypass", "2.1.197");
    const applied = store.applyProbe({ cli: "claude", status: "ok", capabilities: caps });
    expect(applied).toEqual({
      cli: "claude", status: "ok", version: "2.1.197", capabilities: { flags: ["--permission-mode"], accepts: ["bypassPermissions"] },
      invalidated: false, previousMode: "manual", currentMode: "manual",
    });
    expect(store.getPreset("claude")).toBe("manual");
    expect(store.getProbeSnapshot("claude")).toEqual({
      cli: "claude", cliVersion: "2.1.197", capabilityFingerprint: cliCapabilityFingerprint("claude", caps), probedAt: "2026-12-30T03:00:00.000Z",
    });
    expect(store.getProbeSnapshot("codex")).toBeUndefined();
  });

  it("invalidates Auto when the CLI version changes, and never comes back on the old version", () => {
    store.setPreset("codex", "auto");
    const v1 = verified("codex", "auto", "0.163.0");
    expect(store.applyProbe({ cli: "codex", status: "ok", capabilities: v1 })).toMatchObject({ invalidated: false, previousMode: "auto", currentMode: "auto", status: "ok" });
    expect(store.getPreset("codex")).toBe("auto");
    // Same version and capabilities again: still Auto.
    expect(store.applyProbe({ cli: "codex", status: "ok", capabilities: v1 })).toMatchObject({ invalidated: false, currentMode: "auto" });
    // The installed CLI was updated: Auto falls to Manual.
    now.at = new Date("2026-12-30T04:00:00.000Z");
    const changed = store.applyProbe({ cli: "codex", status: "ok", capabilities: verified("codex", "auto", "0.164.0") });
    expect(changed).toEqual({
      cli: "codex", status: "ok", version: "0.164.0", capabilities: { flags: ["--approve-for-me"], accepts: [] },
      invalidated: true, previousMode: "auto", currentMode: "manual", reason: "version_changed",
    });
    expect(store.getPreset("codex")).toBe("manual");
    expect(store.getProbeSnapshot("codex")).toMatchObject({ cliVersion: "0.164.0", probedAt: "2026-12-30T04:00:00.000Z" });
    // Going back to the old version does not restore Auto: the user chooses again.
    expect(store.applyProbe({ cli: "codex", status: "ok", capabilities: v1 })).toMatchObject({ invalidated: false, previousMode: "manual", currentMode: "manual" });
    expect(store.getPreset("codex")).toBe("manual");
  });

  it("invalidates Auto when the capability set changes at the same version", () => {
    store.setPreset("claude", "auto");
    store.applyProbe({ cli: "claude", status: "ok", capabilities: { version: "2.1.197", flags: ["--permission-mode"], accepts: ["auto"] } });
    const changed = store.applyProbe({ cli: "claude", status: "ok", capabilities: { version: "2.1.197", flags: ["--permission-mode"], accepts: ["auto", "plan"] } });
    expect(changed).toMatchObject({ invalidated: true, previousMode: "auto", currentMode: "manual", reason: "capability_changed", version: "2.1.197" });
    expect(store.getPreset("claude")).toBe("manual");
  });

  it("lowers an Auto choice to Manual when the first probe cannot verify Auto", () => {
    store.setPreset("claude", "auto");
    const partial = { version: "2.1.197", flags: [], accepts: [] };
    expect(store.applyProbe({ cli: "claude", status: "ok", capabilities: partial })).toMatchObject({
      invalidated: true, previousMode: "auto", currentMode: "manual", reason: "capability_unverified",
    });
    expect(store.getPreset("claude")).toBe("manual");
    expect(store.resolve({ cli: "claude", path: "chat", capabilities: verified("claude", "auto", "2.1.197") })).toMatchObject({ effective: "manual" });
  });

  it("invalidates a Bypass consent when the CLI version changes, and never counts again", () => {
    store.acceptBypass(consentInput("claude", "2.1.197"));
    expect(store.getPreset("claude")).toBe("bypass");
    // First probe after consenting: same version and plan.
    expect(store.applyProbe({ cli: "claude", status: "ok", capabilities: verified("claude", "bypass", "2.1.197") }))
      .toMatchObject({ invalidated: false, previousMode: "bypass", currentMode: "bypass" });
    expect(store.getPreset("claude")).toBe("bypass");
    expect(store.bypassConsentStatus("claude", verified("claude", "bypass", "2.1.197"))).toEqual({ ok: true, status: "ok" });

    // The installed CLI is updated: the consent is expired (never usable again) and the preset falls to Manual.
    expect(store.applyProbe({ cli: "claude", status: "ok", capabilities: verified("claude", "bypass", "2.1.198") }))
      .toMatchObject({ invalidated: true, previousMode: "bypass", currentMode: "manual", reason: "version_changed" });
    expect(store.getPreset("claude")).toBe("manual");
    expect(store.getConsent("claude")).toMatchObject({ invalidatedReason: "version_changed", invalidatedAt: expect.any(String) });
    expect(store.bypassConsentStatus("claude", verified("claude", "bypass", "2.1.197"))).toEqual({ ok: false, status: "version_changed" });
    expect(store.resolve({ cli: "claude", path: "chat", capabilities: verified("claude", "bypass", "2.1.198") })).toMatchObject({ effective: "manual" });
  });

  it("compares a Bypass consent with the probe even before a snapshot exists, and catches a capability change", () => {
    store.acceptBypass(consentInput("codex", "0.163.0"));
    expect(store.applyProbe({ cli: "codex", status: "ok", capabilities: verified("codex", "bypass", "0.164.0") }))
      .toMatchObject({ invalidated: true, previousMode: "bypass", currentMode: "manual", reason: "version_changed" });
    expect(store.getPreset("codex")).toBe("manual");
    expect(store.getConsent("codex")).toMatchObject({ invalidatedReason: "version_changed" });

    store.acceptBypass(consentInput("grok", "1.0.116"));
    store.applyProbe({ cli: "grok", status: "ok", capabilities: verified("grok", "bypass", "1.0.116") });
    expect(store.applyProbe({ cli: "grok", status: "ok", capabilities: { version: "1.0.116", flags: [], accepts: [] } }))
      .toMatchObject({ invalidated: true, previousMode: "bypass", currentMode: "manual", reason: "capability_changed" });
    expect(store.getConsent("grok")).toMatchObject({ invalidatedReason: "capability_changed" });
  });

  it("fails closed to Manual on a missing CLI or a failed probe, leaving a Manual CLI Manual", () => {
    store.setPreset("codex", "auto");
    expect(store.applyProbe({ cli: "codex", status: "missing" })).toEqual({
      cli: "codex", status: "missing", version: null, capabilities: { flags: [], accepts: [] },
      invalidated: true, previousMode: "auto", currentMode: "manual", reason: "missing",
    });
    expect(store.getPreset("codex")).toBe("manual");
    expect(store.getProbeSnapshot("codex")).toBeUndefined();

    expect(store.applyProbe({ cli: "codex", status: "probe_failed" })).toEqual({
      cli: "codex", status: "probe_failed", version: null, capabilities: { flags: [], accepts: [] },
      invalidated: false, previousMode: "manual", currentMode: "manual",
    });
    // An `ok` answer without a readable version verifies nothing either.
    expect(store.applyProbe({ cli: "codex", status: "ok", capabilities: { version: null, flags: ["--approve-for-me"], accepts: [] } }))
      .toMatchObject({ status: "probe_failed", invalidated: false, currentMode: "manual" });
    expect(store.getProbeSnapshot("codex")).toBeUndefined();

    // A Bypass CLI whose binary vanished loses both the preset and its consent, so it must consent again.
    store.acceptBypass(consentInput("claude", "2.1.197"));
    expect(store.applyProbe({ cli: "claude", status: "probe_failed" })).toMatchObject({ invalidated: true, previousMode: "bypass", currentMode: "manual", reason: "probe_failed" });
    expect(store.getConsent("claude")).toMatchObject({ revokedAt: expect.any(String) });
    expect(store.getPreset("claude")).toBe("manual");
    expect(() => store.applyProbe({ cli: "mystery", status: "ok" })).toThrow(TypeError);
  });
});

describe("Bypass audit pagination, pruning and the unattended boundary (#525, Slice 6)", () => {
  const DAY = 86_400_000;
  const seed = (rows: { cli: CliPermissionCli; at: Date }[]) => rows.map(({ cli, at }) => store.recordBypassAudit(auditInput({
    cli, cliVersion: cli === "claude" ? "2.1.300" : "0.163.0", args: bypassArgs(cli),
    startedAt: at.toISOString(), endedAt: new Date(at.getTime() + 1000).toISOString(),
  }), at));

  it("pages the audit log by row id, filters by CLI and refuses a bad cursor", () => {
    const base = new Date("2026-12-30T02:00:00.000Z").getTime();
    const seeded = seed([
      { cli: "claude", at: new Date(base) },
      { cli: "codex", at: new Date(base + 1000) },
      { cli: "claude", at: new Date(base + 2000) },
      { cli: "claude", at: new Date(base + 3000) },
      { cli: "codex", at: new Date(base + 4000) },
    ]);
    expect(seeded.map(({ id }) => id)).toEqual([1, 2, 3, 4, 5]);

    const first = store.listAudit({ limit: 2 });
    expect(first.entries.map(({ id }) => id)).toEqual([5, 4]);
    expect(first.nextBefore).toBe(4);
    const second = store.listAudit({ limit: 2, before: first.nextBefore });
    expect(second.entries.map(({ id }) => id)).toEqual([3, 2]);
    expect(second.nextBefore).toBe(2);
    const last = store.listAudit({ limit: 2, before: second.nextBefore });
    expect(last.entries.map(({ id }) => id)).toEqual([1]);
    expect(last).not.toHaveProperty("nextBefore");
    // A cursor at or below the oldest row is a valid empty page.
    expect(store.listAudit({ before: 1 })).toEqual({ entries: [] });
    expect(store.listAudit({ before: 0 })).toEqual({ entries: [] });

    // The cli filter combines with the cursor, and the limit keeps its clamps.
    const claude = store.listAudit({ cli: "claude", limit: 2 });
    expect(claude.entries.map(({ id }) => id)).toEqual([4, 3]);
    expect(claude.nextBefore).toBe(3);
    const olderClaude = store.listAudit({ cli: "claude", limit: 2, before: claude.nextBefore });
    expect(olderClaude.entries.map(({ id }) => id)).toEqual([1]);
    expect(olderClaude).not.toHaveProperty("nextBefore");
    expect(store.listAudit({ cli: "grok" })).toEqual({ entries: [] });
    expect(store.listAudit({ limit: 0 }).entries.map(({ id }) => id)).toEqual([5]);
    expect(store.listAudit({ limit: 10_000 }).entries).toHaveLength(5);
    expect(CLI_BYPASS_AUDIT_LIMITS).toEqual({ default: 50, max: 500 });

    // A row recorded while paging gets a higher id and never shifts an older page.
    store.recordBypassAudit(auditInput({ startedAt: "2026-12-30T03:00:00.000Z", endedAt: "2026-12-30T03:00:01.000Z" }));
    expect(store.listAudit({ limit: 2, before: second.nextBefore }).entries.map(({ id }) => id)).toEqual([1]);
    expect(store.listAudit({ limit: 2 }).entries.map(({ id }) => id)).toEqual([6, 5]);

    for (const before of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, "3" as never, null as never]) {
      expect(() => store.listAudit({ before }), String(before)).toThrow(TypeError);
    }
    expect(() => store.listAudit({ cli: "mystery" })).toThrow(TypeError);
  });

  it("prunes only audit rows by age and row count within safe clamps, keeping presets, consents and probes", () => {
    store.acceptBypass(consentInput("claude", "2.1.300"));
    store.applyProbe({ cli: "claude", status: "ok", capabilities: verified("claude", "bypass", "2.1.300") });
    const at = (daysAgo: number) => new Date(now.at.getTime() - daysAgo * DAY);
    // now.at is 2026-12-30T01:00:00.000Z. The 90-day cutoff is strict: a row recorded exactly at it is kept.
    const rows = seed([
      { cli: "claude", at: at(100) },
      { cli: "claude", at: at(91) },
      { cli: "codex", at: at(90) },
      { cli: "claude", at: at(10) },
    ]);
    expect(CLI_BYPASS_AUDIT_PRUNE_LIMITS).toEqual({ maxAgeDays: { default: 90, min: 1, max: 36_500 }, maxRows: { default: 10_000, min: 100, max: 1_000_000 } });

    expect(store.pruneAudit()).toEqual({ deleted: 2 });
    expect(store.listAudit().entries.map(({ id }) => id)).toEqual([rows[3]!.id, rows[2]!.id]);
    expect(store.pruneAudit()).toEqual({ deleted: 0 });

    // Start the clamp cases from an empty audit table.
    db.sqlite.exec("DELETE FROM cli_bypass_audit");
    // Lower age clamp (1 day): a two-hour-old row is never deleted, and NaN falls back to the 90-day default.
    const twoHours = new Date(now.at.getTime() - 7_200_000);
    const recent = store.recordBypassAudit(auditInput({ startedAt: twoHours.toISOString(), endedAt: null }), twoHours);
    expect(store.pruneAudit({ maxAgeDays: 0 })).toEqual({ deleted: 0 });
    expect(store.pruneAudit({ maxAgeDays: -10 })).toEqual({ deleted: 0 });
    expect(store.pruneAudit({ maxAgeDays: Number.NaN })).toEqual({ deleted: 0 });
    expect(store.listAudit().entries.map(({ id }) => id)).toContain(recent.id);
    // An explicit 1-day bound removes a row recorded 25 hours ago.
    const day25 = new Date(now.at.getTime() - 25 * 3_600_000);
    const old25 = store.recordBypassAudit(auditInput({ startedAt: day25.toISOString(), endedAt: null }), day25);
    expect(store.pruneAudit({ maxAgeDays: 1 })).toEqual({ deleted: 1 });
    expect(store.listAudit().entries.map(({ id }) => id)).not.toContain(old25.id);

    // Upper age clamp (36,500 days): 98 years old is kept, 106 years old goes even with a huge bound.
    const old98 = store.recordBypassAudit(auditInput({ startedAt: "1928-01-01T00:00:00.000Z", endedAt: null }), new Date("1928-01-01T00:00:00.000Z"));
    const old106 = store.recordBypassAudit(auditInput({ startedAt: "1920-01-01T00:00:00.000Z", endedAt: null }), new Date("1920-01-01T00:00:00.000Z"));
    expect(store.pruneAudit({ maxAgeDays: 1_000_000 })).toEqual({ deleted: 1 });
    const afterHuge = store.listAudit().entries.map(({ id }) => id);
    expect(afterHuge).toContain(old98.id);
    expect(afterHuge).not.toContain(old106.id);

    // A bad clock is refused before anything is deleted.
    expect(() => store.pruneAudit({ now: "never" })).toThrow(/valid time/);
    expect(() => store.pruneAudit({ now: new Date("not a time") })).toThrow(/valid time/);
    expect(store.listAudit().entries.map(({ id }) => id)).toEqual(afterHuge);

    // Pruning touches only the audit log: the preset, the Bypass consent and the probe snapshot are intact.
    expect(store.getPreset("claude")).toBe("bypass");
    expect(store.getConsent("claude")).toMatchObject({ cliVersion: "2.1.300" });
    expect(store.getConsent("claude")).not.toHaveProperty("invalidatedAt");
    expect(store.getProbeSnapshot("claude")).toMatchObject({ cliVersion: "2.1.300" });
    expect(store.resolve({ cli: "claude", path: "chat", capabilities: verified("claude", "bypass", "2.1.300") })).toMatchObject({ effective: "bypass" });
  });

  it("keeps the newest 100 rows at the row-count lower clamp and prunes the rest", () => {
    const recordMany = (count: number) => {
      for (let index = 0; index < count; index++) {
        store.recordBypassAudit(auditInput({ startedAt: "2026-12-29T00:00:00.000Z", endedAt: null }));
      }
    };
    recordMany(150);
    // maxRows 0 clamps to the minimum of 100 rows kept: the newest 100 stay, the oldest 50 go.
    expect(store.pruneAudit({ maxRows: 0 })).toEqual({ deleted: 50 });
    expect(store.listAudit({ limit: 500 }).entries.map(({ id }) => id)).toEqual(Array.from({ length: 100 }, (_, index) => 150 - index));
    expect(store.pruneAudit({ maxRows: 0 })).toEqual({ deleted: 0 });

    // An explicit larger row bound keeps that many of the newest rows (101 of 150 -> 49 deleted).
    db.sqlite.exec("DELETE FROM cli_bypass_audit");
    recordMany(150);
    expect(store.pruneAudit({ maxRows: 101, maxAgeDays: 36_500 })).toEqual({ deleted: 49 });
    expect(store.listAudit({ limit: 500 }).entries).toHaveLength(101);
    expect(store.listAudit({ limit: 500 }).entries.at(-1)!.id).toBe(50);
    // A huge row bound clamps to 1,000,000 and deletes nothing here.
    expect(store.pruneAudit({ maxRows: 1_000_000_000 })).toEqual({ deleted: 0 });
  });

  it("never lets an unattended path read or expire a stored Bypass consent, and always resolves it to Manual", () => {
    store.acceptBypass(consentInput("claude", "2.1.300"));
    const accepted = store.getConsent("claude");
    const newer = verified("claude", "bypass", "2.1.301");
    for (const path of [...UNATTENDED_CLI_PATHS, "unknown", "", null, undefined]) {
      expect(store.resolve({ cli: "claude", path, capabilities: newer }), String(path)).toMatchObject({
        ok: true, requested: "bypass", effective: "manual", downgraded: true, downgradeReason: "unattended_path",
        args: CLI_PERMISSION_MAP.claude.manual.args,
      });
    }
    // A background caller offering a different CLI version does not invalidate the user's consent or preset.
    expect(store.getConsent("claude")).toEqual(accepted);
    expect(store.getPreset("claude")).toBe("bypass");
    expect(store.bypassConsentStatus("claude", verified("claude", "bypass", "2.1.300"))).toEqual({ ok: true, status: "ok" });
    expect(store.resolve({ cli: "claude", path: "chat", capabilities: verified("claude", "bypass", "2.1.300") })).toMatchObject({ effective: "bypass" });

    // Auto is lowered the same way on every unattended path and leaves the stored preset alone.
    store.setPreset("codex", "auto");
    for (const path of UNATTENDED_CLI_PATHS) {
      expect(store.resolve({ cli: "codex", path, capabilities: verified("codex", "auto", "0.163.0") })).toMatchObject({
        ok: true, requested: "auto", effective: "manual", downgraded: true, downgradeReason: "unattended_path",
      });
    }
    expect(store.getPreset("codex")).toBe("auto");

    // Only a direct chat resolve compares the stored consent with the installed CLI and expires it.
    expect(store.resolve({ cli: "claude", path: "chat", capabilities: newer })).toMatchObject({
      effective: "manual", downgradeReason: "bypass_consent_required", bypassConsent: { ok: false, status: "version_changed" },
    });
    expect(store.getConsent("claude")).toMatchObject({ invalidatedReason: "version_changed" });
    for (const path of UNATTENDED_CLI_PATHS) {
      expect(store.resolve({ cli: "claude", path, capabilities: verified("claude", "bypass", "2.1.300") })).toMatchObject({
        effective: "manual", downgradeReason: "unattended_path",
      });
    }
  });
});

describe("probe history listing and pruning (#525, Slice 7)", () => {
  const DAY = 86_400_000;
  const probe = (cli: CliPermissionCli, version: string, at: Date, flags: string[] = [], accepts: string[] = []) =>
    store.applyProbe({ cli, status: "ok", capabilities: { version, flags, accepts } }, at);

  it("keeps every readable probe as history newest first, filters by CLI, clamps the limit and stores no raw output", () => {
    const base = new Date("2026-12-30T01:00:00.000Z").getTime();
    // An unreadable probe writes no history row.
    store.applyProbe({ cli: "claude", status: "missing" }, new Date(base));
    store.applyProbe({ cli: "codex", status: "probe_failed" }, new Date(base));
    probe("claude", "2.1.197", new Date(base + 1000), ["--permission-mode"], ["bypassPermissions"]);
    probe("grok", "1.0.116", new Date(base + 2000), ["--sandbox"]);
    probe("claude", "2.1.198", new Date(base + 3000), ["--permission-mode"], ["bypassPermissions", "auto"]);

    expect(CLI_PERMISSION_PROBES_LIMITS).toEqual({ default: 50, max: 500 });
    const all = store.listProbes();
    expect(all.map(({ id }) => id)).toEqual([3, 2, 1]);
    expect(all.map(({ cli, cliVersion }) => `${cli}@${cliVersion}`)).toEqual(["claude@2.1.198", "grok@1.0.116", "claude@2.1.197"]);
    expect(all[0]).toEqual({
      id: 3, cli: "claude", cliVersion: "2.1.198", capabilityFingerprint: cliCapabilityFingerprint("claude",
        { version: "2.1.198", flags: ["--permission-mode"], accepts: ["bypassPermissions", "auto"] }), probedAt: "2026-12-30T01:00:03.000Z",
    });
    expect(Object.keys(all[0]!).sort()).toEqual(["capabilityFingerprint", "cli", "cliVersion", "id", "probedAt"]);
    // The newest row is still the snapshot the next probe compares against.
    expect(store.getProbeSnapshot("claude")).toEqual({
      cli: "claude", cliVersion: "2.1.198", capabilityFingerprint: all[0]!.capabilityFingerprint, probedAt: "2026-12-30T01:00:03.000Z",
    });

    expect(store.listProbes({ cli: "claude" }).map(({ cliVersion }) => cliVersion)).toEqual(["2.1.198", "2.1.197"]);
    expect(store.listProbes({ cli: "agy" })).toEqual([]);
    expect(store.listProbes({ limit: 1 }).map(({ id }) => id)).toEqual([3]);
    expect(store.listProbes({ limit: 0 }).map(({ id }) => id)).toEqual([3]);
    expect(store.listProbes({ limit: 999_999 })).toHaveLength(3);
    expect(store.listProbes({ limit: Number.NaN })).toHaveLength(3);
    expect(() => store.listProbes({ cli: "mystery" })).toThrow(TypeError);

    // A probe answer carrying raw output, stderr or environment beside its capabilities leaves none of it in history.
    store.applyProbe({
      cli: "claude", status: "ok",
      capabilities: { version: "2.1.199", flags: [], accepts: [], stdout: "RAW-STDOUT-SECRET", stderr: "RAW-STDERR-SECRET", env: { API_TOKEN: "ENV-TOKEN-SECRET" } },
    } as never, new Date(base + 4000));
    const listed = JSON.stringify(store.listProbes({ limit: 500 }));
    expect(listed).not.toContain("RAW-STDOUT-SECRET");
    expect(listed).not.toContain("RAW-STDERR-SECRET");
    expect(listed).not.toContain("ENV-TOKEN-SECRET");
    expect(Object.keys(store.listProbes({ limit: 1 })[0]!).sort()).toEqual(["capabilityFingerprint", "cli", "cliVersion", "id", "probedAt"]);
  });

  it("prunes old probe history rows but always keeps the newest row of each CLI, so the next re-probe still compares", () => {
    const at = (daysAgo: number) => new Date(now.at.getTime() - daysAgo * DAY);
    // claude: three readable probes (only the two older than 90 days may go). codex: one 300-day-old probe — its newest, so kept.
    probe("claude", "2.1.190", at(200));
    probe("claude", "2.1.192", at(100));
    probe("claude", "2.1.197", at(10));
    probe("codex", "0.163.0", at(300));
    probe("grok", "1.0.116", new Date(now.at.getTime() - 7_200_000));
    expect(CLI_PERMISSION_PROBES_PRUNE_LIMITS).toEqual({
      maxAgeDays: { default: 90, min: 1, max: 36_500 }, maxRows: { default: 10_000, min: 100, max: 1_000_000 },
    });

    expect(store.pruneProbes()).toEqual({ deleted: 2 });
    expect(store.listProbes().map(({ cli, cliVersion }) => `${cli}@${cliVersion}`)).toEqual([
      "grok@1.0.116", "codex@0.163.0", "claude@2.1.197",
    ]);
    expect(store.pruneProbes()).toEqual({ deleted: 0 });

    // The kept codex row is still the snapshot the re-probe compares against: a changed version invalidates Auto.
    store.setPreset("codex", "auto");
    expect(store.applyProbe({ cli: "codex", status: "ok", capabilities: verified("codex", "auto", "0.164.0") }))
      .toMatchObject({ invalidated: true, previousMode: "auto", currentMode: "manual", reason: "version_changed" });
  });

  it("clamps the age bound, keeps a row exactly at the cutoff, and refuses a bad clock", () => {
    const at = (daysAgo: number) => new Date(now.at.getTime() - daysAgo * DAY);
    const cutoff = at(90);
    probe("claude", "2.1.194", new Date(cutoff.getTime() - 1));
    probe("claude", "2.1.195", cutoff);
    probe("claude", "2.1.196", at(91));
    probe("claude", "2.1.197", at(10));
    // The default 90-day cutoff is strict: the row exactly at it stays, the two older ones go.
    expect(store.pruneProbes()).toEqual({ deleted: 2 });
    expect(store.listProbes().map(({ cliVersion }) => cliVersion)).toEqual(["2.1.197", "2.1.195"]);

    // A bad clock is refused before anything is deleted.
    expect(() => store.pruneProbes({ now: "never" })).toThrow(/valid time/);
    expect(() => store.pruneProbes({ now: new Date("not a time") })).toThrow(/valid time/);
    expect(store.listProbes()).toHaveLength(2);

    db.sqlite.exec("DELETE FROM cli_permission_probes");
    const twoHours = new Date(now.at.getTime() - 7_200_000), day25 = new Date(now.at.getTime() - 25 * 3_600_000);
    probe("claude", "2.1.180", day25);
    probe("claude", "2.1.181", twoHours);
    probe("claude", "2.1.197", now.at);
    // Lower age clamp (1 day): 0 and -10 clamp up to a day, so the 2-hour-old row stays and the 25-hour-old row goes; NaN falls back to 90 days.
    expect(store.pruneProbes({ maxAgeDays: -10 })).toEqual({ deleted: 1 });
    expect(store.listProbes().map(({ cliVersion }) => cliVersion)).toEqual(["2.1.197", "2.1.181"]);
    expect(store.pruneProbes({ maxAgeDays: Number.NaN })).toEqual({ deleted: 0 });

    db.sqlite.exec("DELETE FROM cli_permission_probes");
    probe("claude", "0.0.1", new Date("1920-01-01T00:00:00.000Z"));
    probe("claude", "0.0.2", new Date("1928-01-01T00:00:00.000Z"));
    probe("claude", "2.1.197", now.at);
    // Upper age clamp (36,500 days): 98 years old stays, 106 years old goes even with a huge bound.
    expect(store.pruneProbes({ maxAgeDays: 1_000_000 })).toEqual({ deleted: 1 });
    expect(store.listProbes().map(({ cliVersion }) => cliVersion)).toEqual(["2.1.197", "0.0.2"]);
  });

  it("keeps the newest 100 rows at the row-count lower clamp, and never prunes a CLI's latest row", () => {
    // claude has one old row — its only, newest snapshot — and codex has 150 recent rows.
    probe("claude", "2.1.197", new Date(now.at.getTime() - 400 * DAY));
    for (let index = 0; index < 150; index++) probe("codex", "0.163.0", new Date(now.at.getTime() - (150 - index) * 1000));
    // maxRows 0 clamps to the minimum of 100 rows kept: 50 of codex's oldest go, claude's latest row stays.
    expect(store.pruneProbes({ maxAgeDays: 36_500, maxRows: 0 })).toEqual({ deleted: 50 });
    expect(store.listProbes({ limit: 500 })).toHaveLength(101);
    expect(store.listProbes({ cli: "claude" })).toHaveLength(1);
    expect(store.getProbeSnapshot("claude")).toMatchObject({ cliVersion: "2.1.197" });
    expect(store.listProbes({ cli: "codex", limit: 500 })).toHaveLength(100);
    expect(store.pruneProbes({ maxAgeDays: 36_500, maxRows: 0 })).toEqual({ deleted: 0 });

    db.sqlite.exec("DELETE FROM cli_permission_probes");
    for (let index = 0; index < 150; index++) probe("codex", "0.163.0", new Date(now.at.getTime() - (150 - index) * 1000));
    // An explicit larger row bound keeps that many of the newest rows (101 of 150 -> 49 deleted).
    expect(store.pruneProbes({ maxAgeDays: 36_500, maxRows: 101 })).toEqual({ deleted: 49 });
    expect(store.listProbes({ limit: 500 })).toHaveLength(101);
    expect(store.listProbes({ limit: 500 }).at(-1)!.id).toBe(50);
    // A huge row bound clamps to 1,000,000 and deletes nothing here.
    expect(store.pruneProbes({ maxAgeDays: 36_500, maxRows: 1_000_000_000 })).toEqual({ deleted: 0 });
  });

  it("migrates a pre-Slice-7 one-row-per-CLI probe table into the history without losing the snapshot", () => {
    db.sqlite.exec("DROP TABLE cli_permission_probes");
    db.sqlite.exec(`CREATE TABLE cli_permission_probes (
      cli TEXT PRIMARY KEY, cli_version TEXT NOT NULL, capability_fingerprint TEXT NOT NULL, probed_at TEXT NOT NULL
    )`);
    db.sqlite.prepare("INSERT INTO cli_permission_probes VALUES (?, ?, ?, ?)")
      .run("codex", "0.163.0", "legacy-fingerprint", "2026-12-29T00:00:00.000Z");

    const migrated = new CliPermissionStore(db, clock);
    expect(migrated.getProbeSnapshot("codex")).toEqual({
      cli: "codex", cliVersion: "0.163.0", capabilityFingerprint: "legacy-fingerprint", probedAt: "2026-12-29T00:00:00.000Z",
    });
    expect(migrated.listProbes()).toEqual([{
      id: 1, cli: "codex", cliVersion: "0.163.0", capabilityFingerprint: "legacy-fingerprint", probedAt: "2026-12-29T00:00:00.000Z",
    }]);
    // The migrated row still drives the re-probe comparison.
    migrated.setPreset("codex", "auto");
    expect(migrated.applyProbe({ cli: "codex", status: "ok", capabilities: verified("codex", "auto", "0.164.0") }))
      .toMatchObject({ invalidated: true, reason: "version_changed" });
  });

  it("recovers an interrupted migration at every boundary atomically and keeps the re-probe guard", () => {
    const legacyTable = (name: string) => `CREATE TABLE ${name} (
      cli TEXT PRIMARY KEY, cli_version TEXT NOT NULL, capability_fingerprint TEXT NOT NULL, probed_at TEXT NOT NULL
    )`;
    const insertLegacy = (table: string, cli: string, version: string, at: string) =>
      db.sqlite.prepare(`INSERT INTO ${table} VALUES (?, ?, ?, ?)`).run(cli, version, `fp-${version}`, at);
    const reset = () => db.sqlite.exec("DROP TABLE IF EXISTS cli_permission_probes; DROP TABLE IF EXISTS cli_permission_probes_snapshot;");
    const tables = () => (db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'cli_permission_probes%' ORDER BY name").all() as { name: string }[]).map(({ name }) => name);

    // Stopped right after the old migration renamed the table: only the orphan snapshot table exists.
    reset();
    db.sqlite.exec(legacyTable("cli_permission_probes_snapshot"));
    insertLegacy("cli_permission_probes_snapshot", "codex", "0.163.0", "2026-12-29T00:00:00.000Z");
    const afterRename = new CliPermissionStore(db, clock);
    expect(afterRename.getProbeSnapshot("codex")).toEqual({
      cli: "codex", cliVersion: "0.163.0", capabilityFingerprint: "fp-0.163.0", probedAt: "2026-12-29T00:00:00.000Z",
    });
    expect(afterRename.listProbes()).toHaveLength(1);
    expect(tables()).toEqual(["cli_permission_probes"]);
    afterRename.setPreset("codex", "auto");
    expect(afterRename.applyProbe({ cli: "codex", status: "ok", capabilities: verified("codex", "auto", "0.164.0") }))
      .toMatchObject({ invalidated: true, previousMode: "auto", currentMode: "manual", reason: "version_changed" });

    // Stopped after the new-shaped table was created but before the orphan was copied: the empty main table must not hide the orphan.
    reset();
    db.sqlite.exec(legacyTable("cli_permission_probes_snapshot"));
    insertLegacy("cli_permission_probes_snapshot", "claude", "2.1.197", "2026-12-28T00:00:00.000Z");
    db.sqlite.exec("CREATE TABLE cli_permission_probes (id INTEGER PRIMARY KEY, cli TEXT NOT NULL, cli_version TEXT NOT NULL, capability_fingerprint TEXT NOT NULL, probed_at TEXT NOT NULL)");
    const afterCreate = new CliPermissionStore(db, clock);
    expect(afterCreate.listProbes()).toEqual([{
      id: 1, cli: "claude", cliVersion: "2.1.197", capabilityFingerprint: "fp-2.1.197", probedAt: "2026-12-28T00:00:00.000Z",
    }]);
    expect(tables()).toEqual(["cli_permission_probes"]);
    afterCreate.setPreset("claude", "auto");
    expect(afterCreate.applyProbe({ cli: "claude", status: "ok", capabilities: verified("claude", "auto", "2.1.198") }))
      .toMatchObject({ invalidated: true, currentMode: "manual", reason: "version_changed" });

    // Stopped after the copy but before dropping the orphan: the duplicate is kept once and another CLI's row is merged.
    reset();
    db.sqlite.exec("CREATE TABLE cli_permission_probes (id INTEGER PRIMARY KEY, cli TEXT NOT NULL, cli_version TEXT NOT NULL, capability_fingerprint TEXT NOT NULL, probed_at TEXT NOT NULL)");
    db.sqlite.prepare("INSERT INTO cli_permission_probes (cli, cli_version, capability_fingerprint, probed_at) VALUES (?, ?, ?, ?)")
      .run("codex", "0.163.0", "fp-0.163.0", "2026-12-29T00:00:00.000Z");
    db.sqlite.exec(legacyTable("cli_permission_probes_snapshot"));
    insertLegacy("cli_permission_probes_snapshot", "codex", "0.163.0", "2026-12-29T00:00:00.000Z");
    insertLegacy("cli_permission_probes_snapshot", "claude", "2.1.197", "2026-12-29T01:00:00.000Z");
    const afterCopy = new CliPermissionStore(db, clock);
    expect(afterCopy.listProbes().map(({ cli, cliVersion }) => `${cli}@${cliVersion}`)).toEqual(["codex@0.163.0", "claude@2.1.197"]);
    expect(afterCopy.getProbeSnapshot("codex")).toMatchObject({ cliVersion: "0.163.0" });
    expect(tables()).toEqual(["cli_permission_probes"]);
    afterCopy.setPreset("codex", "auto");
    expect(afterCopy.applyProbe({ cli: "codex", status: "ok", capabilities: verified("codex", "auto", "0.164.0") }))
      .toMatchObject({ invalidated: true, currentMode: "manual", reason: "version_changed" });

    // A failure inside the migration rolls back to the legacy table and its row, leaves no orphan, and a retry succeeds.
    reset();
    db.sqlite.exec(legacyTable("cli_permission_probes"));
    insertLegacy("cli_permission_probes", "grok", "1.0.116", "2026-12-27T00:00:00.000Z");
    db.sqlite.exec("CREATE TABLE cli_permission_probes_cli_id (x)");
    expect(() => new CliPermissionStore(db, clock)).toThrow();
    const columns = db.sqlite.prepare("PRAGMA table_info(cli_permission_probes)").all() as { name: string }[];
    expect(columns.map(({ name }) => name)).toEqual(["cli", "cli_version", "capability_fingerprint", "probed_at"]);
    expect((db.sqlite.prepare("SELECT cli FROM cli_permission_probes").all() as { cli: string }[]).map(({ cli }) => cli)).toEqual(["grok"]);
    expect(tables()).toEqual(["cli_permission_probes", "cli_permission_probes_cli_id"]);
    db.sqlite.exec("DROP TABLE cli_permission_probes_cli_id");
    const retried = new CliPermissionStore(db, clock);
    expect(retried.getProbeSnapshot("grok")).toMatchObject({ cliVersion: "1.0.116", capabilityFingerprint: "fp-1.0.116" });
    expect(tables()).toEqual(["cli_permission_probes"]);

    // The main history's insertion order decides the latest snapshot, not wall-clock time: a main row stamped before
    // the orphan's row is still the newest because it was inserted later.
    reset();
    db.sqlite.exec("CREATE TABLE cli_permission_probes (id INTEGER PRIMARY KEY, cli TEXT NOT NULL, cli_version TEXT NOT NULL, capability_fingerprint TEXT NOT NULL, probed_at TEXT NOT NULL)");
    db.sqlite.prepare("INSERT INTO cli_permission_probes (cli, cli_version, capability_fingerprint, probed_at) VALUES (?, ?, ?, ?)")
      .run("claude", "2.1.199", "fp-2.1.199", "2026-12-20T00:00:00.000Z");
    db.sqlite.exec(legacyTable("cli_permission_probes_snapshot"));
    insertLegacy("cli_permission_probes_snapshot", "claude", "2.1.197", "2026-12-29T00:00:00.000Z");
    const clockBack = new CliPermissionStore(db, clock);
    expect(clockBack.getProbeSnapshot("claude")).toMatchObject({ cliVersion: "2.1.199", probedAt: "2026-12-20T00:00:00.000Z" });
    expect(clockBack.listProbes().map(({ cliVersion }) => cliVersion)).toEqual(["2.1.199", "2.1.197"]);
    clockBack.setPreset("claude", "auto");
    expect(clockBack.applyProbe({ cli: "claude", status: "ok", capabilities: verified("claude", "auto", "2.1.200") }))
      .toMatchObject({ invalidated: true, currentMode: "manual", reason: "version_changed" });

    // A main history that legitimately repeats an earlier tuple (A → B → A at the same times) keeps every main row and
    // only drops the orphan copy that equals one of them, so the last A — not B — stays the baseline.
    reset();
    db.sqlite.exec("CREATE TABLE cli_permission_probes (id INTEGER PRIMARY KEY, cli TEXT NOT NULL, cli_version TEXT NOT NULL, capability_fingerprint TEXT NOT NULL, probed_at TEXT NOT NULL)");
    const insertMain = db.sqlite.prepare("INSERT INTO cli_permission_probes (cli, cli_version, capability_fingerprint, probed_at) VALUES (?, ?, ?, ?)");
    insertMain.run("claude", "2.1.197", "fp-2.1.197", "2026-12-29T00:00:00.000Z");
    insertMain.run("claude", "2.1.198", "fp-2.1.198", "2026-12-29T01:00:00.000Z");
    insertMain.run("claude", "2.1.197", "fp-2.1.197", "2026-12-29T00:00:00.000Z");
    db.sqlite.exec(legacyTable("cli_permission_probes_snapshot"));
    insertLegacy("cli_permission_probes_snapshot", "claude", "2.1.197", "2026-12-29T00:00:00.000Z");
    const repeats = new CliPermissionStore(db, clock);
    expect(repeats.listProbes().map(({ cliVersion }) => cliVersion)).toEqual(["2.1.197", "2.1.198", "2.1.197"]);
    expect(repeats.getProbeSnapshot("claude")).toMatchObject({ cliVersion: "2.1.197", probedAt: "2026-12-29T00:00:00.000Z" });
    repeats.setPreset("claude", "auto");
    expect(repeats.applyProbe({ cli: "claude", status: "ok", capabilities: verified("claude", "auto", "2.1.198") }))
      .toMatchObject({ invalidated: true, currentMode: "manual", reason: "version_changed" });

    // The read-only listing shows the merged order even when the main table is empty next to the orphan, and writes nothing.
    reset();
    db.sqlite.exec("CREATE TABLE cli_permission_probes (id INTEGER PRIMARY KEY, cli TEXT NOT NULL, cli_version TEXT NOT NULL, capability_fingerprint TEXT NOT NULL, probed_at TEXT NOT NULL)");
    db.sqlite.exec(legacyTable("cli_permission_probes_snapshot"));
    insertLegacy("cli_permission_probes_snapshot", "codex", "0.163.0", "2026-12-29T00:00:00.000Z");
    insertLegacy("cli_permission_probes_snapshot", "claude", "2.1.197", "2026-12-29T01:00:00.000Z");
    expect(listProbeHistory(db)).toEqual([
      { id: 2, cli: "claude", cliVersion: "2.1.197", capabilityFingerprint: "fp-2.1.197", probedAt: "2026-12-29T01:00:00.000Z" },
      { id: 1, cli: "codex", cliVersion: "0.163.0", capabilityFingerprint: "fp-0.163.0", probedAt: "2026-12-29T00:00:00.000Z" },
    ]);
    expect(listProbeHistory(db, { cli: "codex", limit: 1 })).toEqual([
      { id: 1, cli: "codex", cliVersion: "0.163.0", capabilityFingerprint: "fp-0.163.0", probedAt: "2026-12-29T00:00:00.000Z" },
    ]);
    expect(tables()).toEqual(["cli_permission_probes", "cli_permission_probes_snapshot"]);
    expect(Number((db.sqlite.prepare("SELECT COUNT(*) AS count FROM cli_permission_probes").get() as { count: number }).count)).toBe(0);
    expect(Number((db.sqlite.prepare("SELECT COUNT(*) AS count FROM cli_permission_probes_snapshot").get() as { count: number }).count)).toBe(2);
  });
});
