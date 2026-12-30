import { describe, expect, it } from "vitest";
import {
  CLI_BYPASS_AUDIT_OUTCOMES, CLI_BYPASS_TERMS_VERSION, CLI_PERMISSION_CLIS, CLI_PERMISSION_MAP, CLI_PERMISSION_PATHS,
  CLI_PERMISSION_PRESETS, DEFAULT_CLI_PERMISSION_PRESET, UNATTENDED_CLI_PATHS, acceptBypassTerms,
  buildCliBypassAuditRecord, bypassCapabilityFingerprint, canUseBypass, checkBypassConsent, cliPermissionMapping,
  effectiveCliPermissionPreset, isCliPermissionCli, isUnattendedPath, normalizeCliPermissionPreset, resolveCliPermission,
  revokeBypassConsent, type CliBypassConsent, type CliPermissionCapabilities, type CliPermissionCli, type CliPermissionPreset,
  type CliPresetMapping,
} from "./cliPermissions.js";

const at = new Date("2026-12-30T01:00:00.000Z");
const supported = (cli: CliPermissionCli, preset: CliPermissionPreset) => {
  const mapping = CLI_PERMISSION_MAP[cli][preset];
  if (!mapping.supported) throw new Error(`${cli}/${preset} is unsupported`);
  return mapping as Extract<CliPresetMapping, { supported: true }>;
};

/** The minimal capability probe that verifies exactly what a supported mapping requires. */
function verified(cli: CliPermissionCli, preset: CliPermissionPreset, version = "1.2.3"): CliPermissionCapabilities {
  const mapping = supported(cli, preset);
  return { version, flags: [...(mapping.requires?.flags ?? [])], accepts: [...(mapping.requires?.accepts ?? [])] };
}

function bypassConsent(cli: CliPermissionCli, version = "1.2.3") {
  const args = supported(cli, "bypass").args;
  const fingerprint = bypassCapabilityFingerprint(cli, version, args);
  const consent = acceptBypassTerms({
    cli, cliVersion: version, capabilityFingerprint: fingerprint, termsVersion: CLI_BYPASS_TERMS_VERSION, affirmative: true, now: at,
  });
  if (!consent) throw new Error("consent not accepted");
  return { consent, fingerprint, version };
}

describe("CLI permission mode presets (#525, Slice 1)", () => {
  it("defaults to Manual, and missing, null, malformed or unknown values stay Manual", () => {
    expect(DEFAULT_CLI_PERMISSION_PRESET).toBe("manual");
    expect(CLI_PERMISSION_PRESETS).toEqual(["manual", "auto", "bypass"]);
    expect(CLI_PERMISSION_CLIS).toEqual(["claude", "codex", "grok", "agy", "opencode"]);
    expect(CLI_PERMISSION_PATHS).toEqual(["chat", "background", "scheduler", "messenger", "external_agent"]);
    for (const value of [undefined, null, "", "yolo", "AUTO", " bypas ", 0, {}]) {
      expect(normalizeCliPermissionPreset(value)).toBe("manual");
    }
    for (const preset of CLI_PERMISSION_PRESETS) expect(normalizeCliPermissionPreset(preset)).toBe(preset);

    // No preset at all resolves to the exact Manual flags, without needing a probe, consent or attended path.
    const result = resolveCliPermission({ cli: "claude" });
    expect(result).toMatchObject({ ok: true, requested: "manual", effective: "manual", downgraded: false, args: CLI_PERMISSION_MAP.claude.manual.args });
    expect(result).not.toHaveProperty("downgradeReason");
    // A malformed preset never becomes Auto or Bypass.
    expect(resolveCliPermission({ cli: "claude", preset: "bypass!", path: "chat" })).toMatchObject({ requested: "manual", effective: "manual" });
  });

  it("covers all five CLIs and all three presets, with honest unsupported entries instead of invented flags", () => {
    const unsupported: string[] = [];
    for (const cli of CLI_PERMISSION_CLIS) {
      for (const preset of CLI_PERMISSION_PRESETS) {
        const mapping = CLI_PERMISSION_MAP[cli][preset];
        expect(mapping, `${cli}/${preset}`).toBeDefined();
        if (mapping.supported) {
          expect(Array.isArray(mapping.args), `${cli}/${preset} args`).toBe(true);
          expect(mapping.args.every((arg) => typeof arg === "string"), `${cli}/${preset} args`).toBe(true);
          expect(mapping.source.length, `${cli}/${preset} source`).toBeGreaterThan(0);
          expect(typeof mapping.allows.tools).toBe("boolean");
          expect(typeof mapping.allows.fileWrites).toBe("boolean");
          expect(typeof mapping.allows.shell).toBe("boolean");
          expect(typeof mapping.allows.network).toBe("boolean");
          expect(["ask", "classifier", "none", "deny"]).toContain(mapping.allows.prompts);
        } else {
          unsupported.push(`${cli}/${preset}`);
          expect(mapping.reason.length, `${cli}/${preset} reason`).toBeGreaterThan(0);
          expect(mapping).not.toHaveProperty("args");
        }
      }
    }
    expect(unsupported).toEqual(["opencode/bypass"]);
    // Every supported non-OpenCode-Manual entry carries at least one documented flag token.
    for (const cli of ["claude", "codex", "grok", "agy"] as const) {
      for (const preset of CLI_PERMISSION_PRESETS) expect(supported(cli, preset).args.length, `${cli}/${preset}`).toBeGreaterThan(0);
    }
  });

  it("resolves the exact documented argument set for Claude", () => {
    expect(supported("claude", "manual").args).toEqual(["--permission-mode", "dontAsk", "--tools", ""]);
    expect(supported("claude", "auto").args).toEqual(["--permission-mode", "auto"]);
    expect(supported("claude", "bypass").args).toEqual(["--permission-mode", "bypassPermissions"]);
    expect(supported("claude", "manual").allows).toEqual({ tools: false, fileWrites: false, shell: false, network: false, prompts: "deny" });
  });

  it("resolves the exact documented argument set for Codex", () => {
    expect(supported("codex", "manual").args).toEqual(["--sandbox", "read-only"]);
    expect(supported("codex", "auto").args).toEqual(["--approve-for-me"]);
    expect(supported("codex", "bypass").args).toEqual(["--dangerously-bypass-approvals-and-sandbox"]);
    expect(supported("codex", "auto").note).toContain("conflicts with --sandbox");
  });

  it("resolves the exact documented argument set for Grok", () => {
    expect(supported("grok", "manual").args).toEqual(["--sandbox", "read-only", "--permission-mode", "default"]);
    expect(supported("grok", "auto").args).toEqual(["--sandbox", "workspace", "--permission-mode", "auto"]);
    expect(supported("grok", "bypass").args).toEqual(["--sandbox", "off", "--permission-mode", "bypassPermissions"]);
  });

  it("resolves the exact documented arguments and settings for Antigravity / Gemini (agy)", () => {
    const manual = supported("agy", "manual").args;
    expect(manual.slice(0, 2)).toEqual(["--sandbox", "--settings"]);
    expect(JSON.parse(manual[2]!)).toEqual({
      agentMode: "", toolPermission: "strict",
      permissions: { deny: ["command(*)", "read_file(*)", "write_file(*)", "mcp(*)", "read_url(*)", "execute_url(*)", "download_url(*)"] },
    });
    const auto = supported("agy", "auto").args;
    expect(auto.slice(0, 2)).toEqual(["--sandbox", "--settings"]);
    expect(JSON.parse(auto[2]!)).toEqual({ agentMode: "auto", toolPermission: "proceed-in-sandbox", enableTerminalSandbox: true });
    expect(supported("agy", "bypass").args).toEqual(["--dangerously-skip-permissions"]);
    expect(supported("agy", "bypass").note).toContain("--sandbox");
  });

  it("maps OpenCode Manual and Auto to its documented run behavior, and leaves Bypass unsupported", () => {
    expect(supported("opencode", "manual").args).toEqual([]);
    expect(supported("opencode", "auto").args).toEqual(["--auto"]);
    const bypass = CLI_PERMISSION_MAP.opencode.bypass;
    expect(bypass.supported).toBe(false);
    if (!bypass.supported) expect(bypass.reason).toMatch(/--auto/);
  });

  it("keeps Manual as today's baseline without a probe, consent or chat path", () => {
    for (const cli of CLI_PERMISSION_CLIS) {
      const result = resolveCliPermission({ cli, preset: "manual", path: "scheduler" });
      expect(result).toMatchObject({ ok: true, cli, requested: "manual", effective: "manual", downgraded: false, args: CLI_PERMISSION_MAP[cli].manual.args });
      expect(result).not.toHaveProperty("downgradeReason");
    }
  });

  it("resolves Auto to each CLI's documented approve-for-me mode once the installed CLI is verified", () => {
    for (const cli of CLI_PERMISSION_CLIS) {
      const result = resolveCliPermission({ cli, preset: "auto", path: "chat", capabilities: verified(cli, "auto") });
      const mapping = supported(cli, "auto");
      expect(result).toMatchObject({
        ok: true, cli, requested: "auto", effective: "auto", downgraded: false, args: mapping.args, allows: mapping.allows,
      });
      expect(result).not.toHaveProperty("downgradeReason");
      expect(result).not.toHaveProperty("bypassConsent");
      if (mapping.note) expect(result).toMatchObject({ note: mapping.note });
    }
  });

  it("fails closed to Manual for Auto when the capability probe is missing, missing a flag or missing a value", () => {
    const manual = CLI_PERMISSION_MAP.claude.manual;
    const noProbe = resolveCliPermission({ cli: "claude", preset: "auto", path: "chat" });
    expect(noProbe).toMatchObject({
      ok: true, requested: "auto", effective: "manual", downgraded: true, downgradeReason: "capability_unverified",
      args: manual.args, capabilityProblems: ["No capability probe was given for the installed CLI."],
    });

    const noValue = resolveCliPermission({
      cli: "claude", preset: "auto", path: "chat", capabilities: { version: "2.1.300", flags: ["--permission-mode"], accepts: [] },
    });
    expect(noValue).toMatchObject({ effective: "manual", downgradeReason: "capability_unverified" });
    if (noValue.ok) expect(noValue.capabilityProblems).toEqual(['The installed CLI does not confirm "auto".']);

    const noFlag = resolveCliPermission({ cli: "codex", preset: "auto", path: "chat", capabilities: { version: "1.0", flags: [], accepts: [] } });
    if (noFlag.ok) expect(noFlag.capabilityProblems).toEqual(["The installed CLI does not advertise --approve-for-me."]);

    const missingOne = resolveCliPermission({
      cli: "grok", preset: "auto", path: "chat", capabilities: { version: "0.2", flags: ["--permission-mode"], accepts: ["workspace", "auto"] },
    });
    if (missingOne.ok) expect(missingOne.capabilityProblems).toEqual(["The installed CLI does not advertise --sandbox."]);

    const nullFields = resolveCliPermission({ cli: "grok", preset: "auto", path: "chat", capabilities: { version: "0.2", flags: null, accepts: null } });
    expect(nullFields).toMatchObject({ effective: "manual", downgradeReason: "capability_unverified" });
  });

  it("always lowers Auto and Bypass to Manual on unattended or unknown paths, even with verified capabilities and valid consent", () => {
    expect(isUnattendedPath("chat")).toBe(false);
    for (const path of UNATTENDED_CLI_PATHS) expect(isUnattendedPath(path)).toBe(true);
    for (const path of [undefined, null, "", "external-agent", "unknown"] as const) expect(isUnattendedPath(path)).toBe(true);

    expect(effectiveCliPermissionPreset("bypass", "chat")).toBe("bypass");
    expect(effectiveCliPermissionPreset("auto", "chat")).toBe("auto");
    expect(effectiveCliPermissionPreset("bypass", "scheduler")).toBe("manual");
    expect(effectiveCliPermissionPreset("junk", "chat")).toBe("manual");

    const { consent } = bypassConsent("grok");
    for (const path of [...UNATTENDED_CLI_PATHS, undefined, "something-else"]) {
      const auto = resolveCliPermission({ cli: "grok", preset: "auto", path, capabilities: verified("grok", "auto") });
      expect(auto).toMatchObject({
        ok: true, requested: "auto", effective: "manual", downgraded: true, downgradeReason: "unattended_path",
        args: CLI_PERMISSION_MAP.grok.manual.args,
      });
      expect(auto).not.toHaveProperty("bypassConsent");
      const bypass = resolveCliPermission({ cli: "grok", preset: "bypass", path, capabilities: verified("grok", "bypass"), consent });
      expect(bypass).toMatchObject({
        ok: true, requested: "bypass", effective: "manual", downgraded: true, downgradeReason: "unattended_path",
        args: CLI_PERMISSION_MAP.grok.manual.args,
      });
      expect(bypass).not.toHaveProperty("bypassConsent");
    }
  });

  it("refuses an unknown CLI instead of guessing or reading a prototype key", () => {
    for (const cli of ["", "cursor-agent", "gemini", "toString", "__proto__", "constructor"]) {
      expect(isCliPermissionCli(cli)).toBe(false);
      expect(cliPermissionMapping(cli, "manual")).toBeUndefined();
      expect(resolveCliPermission({ cli, preset: "bypass", path: "chat" })).toMatchObject({ ok: false, cli, requested: "bypass", reason: "unknown_cli" });
    }
    for (const cli of CLI_PERMISSION_CLIS) {
      expect(isCliPermissionCli(cli)).toBe(true);
      expect(cliPermissionMapping(cli, "manual")).toBe(CLI_PERMISSION_MAP[cli].manual);
    }
  });

  it("keeps an unsupported preset at Manual and never falls forward to Bypass", () => {
    const result = resolveCliPermission({
      cli: "opencode", preset: "bypass", path: "chat",
      capabilities: { version: "2.6.7", flags: ["--auto"], accepts: ["--auto"] },
    });
    expect(result).toMatchObject({
      ok: true, cli: "opencode", requested: "bypass", effective: "manual", downgraded: true, downgradeReason: "unsupported",
      args: [], allows: CLI_PERMISSION_MAP.opencode.manual.allows,
    });
    expect(result).not.toHaveProperty("bypassConsent");
  });

  it("runs Bypass only with a verified probe and an explicit versioned consent for this CLI, version and plan", () => {
    for (const cli of ["claude", "codex", "grok", "agy"] as const) {
      const { consent, fingerprint, version } = bypassConsent(cli);
      const mapping = supported(cli, "bypass");
      const result = resolveCliPermission({
        cli, preset: "bypass", path: "chat", capabilities: verified(cli, "bypass", version), consent,
      });
      expect(result).toMatchObject({
        ok: true, cli, requested: "bypass", effective: "bypass", downgraded: false, args: mapping.args, allows: mapping.allows,
        bypassConsent: { ok: true, status: "ok" }, bypassFingerprint: fingerprint,
      });
      expect(result).not.toHaveProperty("downgradeReason");
    }
  });

  it("downgrades Bypass to Manual whenever consent is missing, stale, mismatched, revoked or malformed", () => {
    const version = "2.1.300";
    const caps = verified("claude", "bypass", version);
    const { consent, fingerprint } = bypassConsent("claude", version);
    const manualArgs = CLI_PERMISSION_MAP.claude.manual.args;

    const withoutConsent = resolveCliPermission({ cli: "claude", preset: "bypass", path: "chat", capabilities: caps });
    expect(withoutConsent).toMatchObject({
      ok: true, requested: "bypass", effective: "manual", downgraded: true, downgradeReason: "bypass_consent_required",
      args: manualArgs, bypassConsent: { ok: false, status: "missing" }, bypassFingerprint: fingerprint,
    });

    const cases: [string, unknown, string][] = [
      ["revoked", revokeBypassConsent(consent, at), "revoked"],
      ["old terms", { ...consent, termsVersion: CLI_BYPASS_TERMS_VERSION - 1 }, "terms_changed"],
      ["other cli", { ...consent, cli: "codex" }, "cli_mismatch"],
      ["other version", { ...consent, cliVersion: "2.1.299" }, "version_changed"],
      ["other plan", { ...consent, capabilityFingerprint: bypassCapabilityFingerprint("claude", version, ["--permission-mode", "default"]) }, "capability_changed"],
      ["malformed", { ...consent, acceptedAt: "yesterday" }, "invalid"],
      ["not an object", "yes", "invalid"],
    ];
    for (const [label, wrong, status] of cases) {
      const result = resolveCliPermission({ cli: "claude", preset: "bypass", path: "chat", capabilities: caps, consent: wrong as CliBypassConsent });
      expect(result, label).toMatchObject({
        ok: true, requested: "bypass", effective: "manual", downgraded: true, downgradeReason: "bypass_consent_required",
        args: manualArgs, bypassConsent: { ok: false, status },
      });
    }

    // A new installed CLI version invalidates the old consent and also changes the expected fingerprint.
    const newerCaps = verified("claude", "bypass", "2.1.301");
    const newer = resolveCliPermission({ cli: "claude", preset: "bypass", path: "chat", capabilities: newerCaps, consent });
    expect(newer).toMatchObject({ effective: "manual", downgradeReason: "bypass_consent_required", bypassConsent: { ok: false, status: "version_changed" } });

    // A consent accepted for one CLI cannot unlock another.
    const codex = resolveCliPermission({ cli: "codex", preset: "bypass", path: "chat", capabilities: verified("codex", "bypass", version), consent });
    expect(codex).toMatchObject({ effective: "manual", bypassConsent: { ok: false, status: "cli_mismatch" } });
  });

  it("fails closed for Bypass when the capability probe lacks the CLI version or a required flag", () => {
    const noVersion = resolveCliPermission({
      cli: "claude", preset: "bypass", path: "chat", capabilities: { flags: ["--permission-mode"], accepts: ["bypassPermissions"] },
    });
    expect(noVersion).toMatchObject({ effective: "manual", downgradeReason: "capability_unverified" });
    if (noVersion.ok) expect(noVersion.capabilityProblems).toEqual(["The installed CLI version is unknown."]);

    const noFlag = resolveCliPermission({
      cli: "agy", preset: "bypass", path: "chat", capabilities: { version: "1.0.0", flags: ["--sandbox"], accepts: [] },
    });
    expect(noFlag).toMatchObject({ effective: "manual", downgradeReason: "capability_unverified" });
    if (noFlag.ok) expect(noFlag.capabilityProblems).toEqual(["The installed CLI does not advertise --dangerously-skip-permissions."]);
  });

  it("accepts Bypass terms only for an explicit affirmative of the current terms version", () => {
    const fingerprint = bypassCapabilityFingerprint("claude", "2.1.300", supported("claude", "bypass").args);
    const input = {
      cli: "claude", cliVersion: "2.1.300", capabilityFingerprint: fingerprint,
      termsVersion: CLI_BYPASS_TERMS_VERSION, affirmative: true, now: at,
    };
    expect(acceptBypassTerms(input)).toEqual({
      cli: "claude", cliVersion: "2.1.300", termsVersion: CLI_BYPASS_TERMS_VERSION,
      acceptedAt: "2026-12-30T01:00:00.000Z", capabilityFingerprint: fingerprint,
    });
    expect(acceptBypassTerms({ ...input, affirmative: false })).toBeNull();
    expect(acceptBypassTerms({ ...input, termsVersion: CLI_BYPASS_TERMS_VERSION + 1 })).toBeNull();
    expect(acceptBypassTerms({ ...input, cli: "  " })).toBeNull();
    expect(acceptBypassTerms({ ...input, cliVersion: "" })).toBeNull();
    expect(acceptBypassTerms({ ...input, capabilityFingerprint: "" })).toBeNull();
    expect(acceptBypassTerms({ ...input, cli: "claude", cliVersion: " 2.1.300 " })).toMatchObject({ cliVersion: "2.1.300" });
    expect(() => acceptBypassTerms({ ...input, now: new Date("not a date") })).toThrow(RangeError);
    expect(CLI_BYPASS_TERMS_VERSION).toBe(1);
  });

  it("checks consent fail-closed: missing, invalid, revoked, changed terms, other CLI, version or plan", () => {
    const { consent, fingerprint, version } = bypassConsent("codex");
    const expected = { cli: "codex", cliVersion: version, capabilityFingerprint: fingerprint };
    expect(canUseBypass(consent, expected)).toBe(true);
    expect(checkBypassConsent(consent, expected)).toEqual({ ok: true, status: "ok" });
    expect(canUseBypass(null, expected)).toBe(false);
    expect(checkBypassConsent(undefined, expected)).toEqual({ ok: false, status: "missing" });
    for (const bad of ["yes", 42, [], {}, { ...consent, acceptedAt: "nope" }, { ...consent, termsVersion: "1" }, { ...consent, cli: "" }, { ...consent, revokedAt: "nope" }]) {
      expect(canUseBypass(bad, expected)).toBe(false);
      expect(checkBypassConsent(bad, expected)).toEqual({ ok: false, status: "invalid" });
    }
    expect(checkBypassConsent(revokeBypassConsent(consent, at), expected)).toEqual({ ok: false, status: "revoked" });
    expect(checkBypassConsent({ ...consent, termsVersion: 999 }, expected)).toEqual({ ok: false, status: "terms_changed" });
    expect(checkBypassConsent(consent, { ...expected, cli: "claude" })).toEqual({ ok: false, status: "cli_mismatch" });
    expect(checkBypassConsent(consent, { ...expected, cliVersion: "" })).toEqual({ ok: false, status: "version_changed" });
    expect(checkBypassConsent(consent, { ...expected, cliVersion: "9.9.9" })).toEqual({ ok: false, status: "version_changed" });
    expect(checkBypassConsent(consent, { ...expected, capabilityFingerprint: "0000000000000000" })).toEqual({ ok: false, status: "capability_changed" });
  });

  it("revokes Bypass without mutating the stored consent, and refuses an invalid time", () => {
    const { consent, fingerprint, version } = bypassConsent("claude");
    const expected = { cli: "claude", cliVersion: version, capabilityFingerprint: fingerprint };
    const revoked = revokeBypassConsent(consent, at);
    expect(revoked).toEqual({ ...consent, revokedAt: "2026-12-30T01:00:00.000Z" });
    expect(consent).not.toHaveProperty("revokedAt");
    expect(canUseBypass(consent, expected)).toBe(true);
    expect(canUseBypass(revoked, expected)).toBe(false);
    expect(() => revokeBypassConsent(consent, new Date(NaN))).toThrow(RangeError);
  });

  it("fingerprints the Bypass plan stably and changes it with the CLI, version or arguments", () => {
    const args = supported("claude", "bypass").args;
    const fingerprint = bypassCapabilityFingerprint("claude", "2.1.300", args);
    expect(fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(bypassCapabilityFingerprint("claude", "2.1.300", [...args])).toBe(fingerprint);
    expect(bypassCapabilityFingerprint("codex", "2.1.300", args)).not.toBe(fingerprint);
    expect(bypassCapabilityFingerprint("claude", "2.1.301", args)).not.toBe(fingerprint);
    expect(bypassCapabilityFingerprint("claude", "2.1.300", ["--permission-mode", "dontAsk"])).not.toBe(fingerprint);
  });

  it("builds a structured audit record with only whitelisted fields and the run's duration", () => {
    const extra = { prompt: "my secret prompt", token: "sk-secret", notes: "private note" };
    const record = buildCliBypassAuditRecord({
      cli: "claude", cliVersion: "2.1.300", args: supported("claude", "bypass").args,
      cwd: "/tmp/solum-model-abc123", path: "chat",
      startedAt: "2026-12-30T01:00:00.000Z", endedAt: new Date("2026-12-30T01:00:02.500Z"),
      outcome: "answered", exitCode: 0, ...extra,
    } as Parameters<typeof buildCliBypassAuditRecord>[0]);
    expect(record).toEqual({
      kind: "cli_permission_bypass", termsVersion: CLI_BYPASS_TERMS_VERSION,
      cli: "claude", cliVersion: "2.1.300", preset: "bypass", args: ["--permission-mode", "bypassPermissions"],
      cwd: "/tmp/solum-model-abc123", path: "chat",
      startedAt: "2026-12-30T01:00:00.000Z", endedAt: "2026-12-30T01:00:02.500Z", durationMs: 2500,
      outcome: "answered", exitCode: 0,
    });
    const serialized = JSON.stringify(record);
    expect(serialized).not.toContain("secret");
    expect(serialized).not.toContain("private note");
    expect(Object.keys(record).sort()).toEqual([
      "args", "cli", "cliVersion", "cwd", "durationMs", "endedAt", "exitCode", "kind", "outcome", "path", "preset", "startedAt", "termsVersion",
    ]);
  });

  it("builds an audit record for an invocation that has not ended yet", () => {
    const record = buildCliBypassAuditRecord({
      cli: "codex", cliVersion: "0.50.0", args: supported("codex", "bypass").args,
      cwd: "/workspace/project", path: "chat", startedAt: at, outcome: "failed",
    });
    expect(record).toMatchObject({
      endedAt: null, durationMs: null, exitCode: null, outcome: "failed", startedAt: "2026-12-30T01:00:00.000Z",
    });
    expect(CLI_BYPASS_AUDIT_OUTCOMES).toEqual(["answered", "failed", "limit", "timeout", "stopped", "offline"]);
  });

  it("clips and cleans audit text, and caps the number of recorded arguments", () => {
    const longCwd = `line1\nline2\t${"x".repeat(2000)}`;
    const record = buildCliBypassAuditRecord({
      cli: " grok ", cliVersion: " 0.2.0 ", args: Array.from({ length: 100 }, (_, index) => `--arg${index}\n${"y".repeat(500)}`),
      cwd: longCwd, path: "chat", startedAt: at, endedAt: at, outcome: "limit", exitCode: 1,
    });
    expect(record.cli).toBe("grok");
    expect(record.cliVersion).toBe("0.2.0");
    expect(record.cwd.length).toBe(1024);
    expect(record.cwd).not.toMatch(/[\n\t]/);
    expect(record.args).toHaveLength(64);
    expect(record.args.every((arg) => arg.length <= 300 && !arg.includes("\n"))).toBe(true);
    expect(record.durationMs).toBe(0);
  });

  it("refuses to log Bypass for an unattended path, an unknown outcome or impossible times", () => {
    const base = {
      cli: "claude", cliVersion: "2.1.300", args: supported("claude", "bypass").args,
      cwd: "/tmp/x", path: "chat", startedAt: at, endedAt: at, outcome: "answered" as const,
    };
    expect(() => buildCliBypassAuditRecord({ ...base, path: "scheduler" })).toThrow(RangeError);
    expect(() => buildCliBypassAuditRecord({ ...base, path: "background" })).toThrow(RangeError);
    expect(() => buildCliBypassAuditRecord({ ...base, outcome: "weird" as never })).toThrow(RangeError);
    expect(() => buildCliBypassAuditRecord({ ...base, startedAt: "nope" })).toThrow(RangeError);
    expect(() => buildCliBypassAuditRecord({ ...base, endedAt: "nope" })).toThrow(RangeError);
    expect(() => buildCliBypassAuditRecord({ ...base, endedAt: new Date("2026-12-30T00:59:59.000Z") })).toThrow(RangeError);
    expect(() => buildCliBypassAuditRecord({ ...base, exitCode: 1.5 })).toThrow(RangeError);
    expect(() => buildCliBypassAuditRecord({ ...base, cli: "" })).toThrow(RangeError);
  });

  it("never exposes a faked flag in any supported mapping", () => {
    // Each supported mapping names only documented option tokens or documented settings JSON.
    const fakeLike = /--(allow-all|no-prompt|yolo-please|dangerously-allow-everything)/;
    for (const cli of CLI_PERMISSION_CLIS) {
      for (const preset of CLI_PERMISSION_PRESETS) {
        const mapping = CLI_PERMISSION_MAP[cli][preset];
        if (!mapping.supported) continue;
        for (const arg of mapping.args) expect(arg, `${cli}/${preset}`).not.toMatch(fakeLike);
      }
    }
    // The documented Bypass flags are used only for Bypass, never for Manual or Auto.
    const bypassOnly = ["--dangerously-bypass-approvals-and-sandbox", "--dangerously-skip-permissions", "bypassPermissions"];
    for (const cli of CLI_PERMISSION_CLIS) {
      for (const preset of ["manual", "auto"] as const) {
        const mapping = CLI_PERMISSION_MAP[cli][preset];
        if (!mapping.supported) continue;
        for (const arg of mapping.args) expect(bypassOnly, `${cli}/${preset}`).not.toContain(arg);
      }
    }
  });
});
