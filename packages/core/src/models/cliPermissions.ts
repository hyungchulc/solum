import { createHash } from "node:crypto";

/**
 * CLI permission mode presets (#525, Slice 1 — pure core).
 *
 * One choice — Manual, Auto (approve for me) or Bypass permissions — mapped onto each CLI's own documented flags.
 * Nothing in this module starts a CLI, changes a provider or writes settings: it only resolves a preset to the exact
 * documented argument tokens and enforces the bypass safety contract.
 *
 * - Manual is the fail-closed default. A missing, malformed or unknown preset is Manual.
 * - Auto and Bypass take effect only on a direct user chat path. Background jobs, the scheduler, messengers and
 *   external agents ALWAYS resolve to Manual, whatever preset was asked for or saved.
 * - A preset that the CLI does not document, or that the installed CLI cannot be verified to accept, falls back to
 *   Manual. No flag is invented here.
 * - Bypass needs an explicit, versioned consent for that CLI, CLI version and capability fingerprint, and every
 *   bypass invocation has a structured audit record builder (never holding prompt contents or secrets).
 */

/** The CLI programs covered by the unified mapping. `agy` is Antigravity / Gemini. */
export const CLI_PERMISSION_CLIS = ["claude", "codex", "grok", "agy", "opencode"] as const;
export type CliPermissionCli = typeof CLI_PERMISSION_CLIS[number];

export const CLI_PERMISSION_PRESETS = ["manual", "auto", "bypass"] as const;
export type CliPermissionPreset = typeof CLI_PERMISSION_PRESETS[number];

/** Fail-closed default: nothing selected, unknown or malformed runs in Manual. */
export const DEFAULT_CLI_PERMISSION_PRESET: CliPermissionPreset = "manual";

/**
 * Where an invocation comes from. Only a direct request from the user in chat ("chat") may carry Auto or Bypass;
 * every other value — including a missing or unknown one — is treated as unattended and runs Manual.
 */
export const CLI_PERMISSION_PATHS = ["chat", "background", "scheduler", "messenger", "external_agent"] as const;
export type CliPermissionPath = typeof CLI_PERMISSION_PATHS[number];
export const UNATTENDED_CLI_PATHS: readonly CliPermissionPath[] = ["background", "scheduler", "messenger", "external_agent"];

/** Version of the Bypass warning/terms the user explicitly consents to. Bump it when the warning or what it turns off changes. */
export const CLI_BYPASS_TERMS_VERSION = 1;

/** What a preset allows with the CLI's own tools, in structured form for the Settings text and the warning dialog. */
export interface CliPermissionEffects {
  /** The CLI's built-in tools (file reads and edits, search, MCP tools, …). */
  tools: boolean;
  /** Writes to files. */
  fileWrites: boolean;
  /** Runs shell commands. */
  shell: boolean;
  /** Network access (web fetch / search). */
  network: boolean;
  /**
   * How an action that needs permission is handled:
   * "ask" — prompts the user (headless runs cannot answer); "classifier" — automatic review instead of the user;
   * "none" — no approval prompts, everything allowed; "deny" — prompting calls are denied.
   */
  prompts: "ask" | "classifier" | "none" | "deny";
}

/** What the installed CLI must be verified to accept (from its own `--help` / version probe) before a preset may run. */
export interface CliPermissionRequirement {
  /** Long option names the installed CLI must advertise, such as `--permission-mode`. */
  flags?: readonly string[];
  /** Permission-mode / sandbox-profile / setting values the installed CLI must document as accepted. */
  accepts?: readonly string[];
}

export type CliPresetMapping =
  | {
      supported: true;
      /** Exact documented CLI arguments this preset contributes (the permission overlay for the invocation). */
      args: readonly string[];
      /** Capability requirements the installed CLI must satisfy. Checked for Auto and Bypass; Manual is the baseline. */
      requires?: CliPermissionRequirement;
      allows: CliPermissionEffects;
      /** Where the flags/modes come from, for honesty. */
      source: string;
      /** Caveat or wiring note, when there is one. */
      note?: string;
    }
  | {
      supported: false;
      /** Why this CLI has no equivalent for this preset. Never a made-up flag. */
      reason: string;
    };

export type CliPermissionMap = Record<CliPermissionCli, Record<CliPermissionPreset, CliPresetMapping>>;

/** Antigravity's no-tools settings file, the same as today's hardcoded `AGY_NO_TOOLS` in providers.ts. */
const AGY_MANUAL_SETTINGS = JSON.stringify({
  agentMode: "",
  toolPermission: "strict",
  permissions: { deny: ["command(*)", "read_file(*)", "write_file(*)", "mcp(*)", "read_url(*)", "execute_url(*)", "download_url(*)"] },
});
/** Antigravity Auto: documented agentMode "auto" with the terminal sandbox; auto-checks commands outside it. */
const AGY_AUTO_SETTINGS = JSON.stringify({ agentMode: "auto", toolPermission: "proceed-in-sandbox", enableTerminalSandbox: true });

/**
 * The unified mapping table. Manual entries mirror the flags that every CLI adapter hard-codes on `main` today; Auto
 * and Bypass use only each CLI's own documented flags (see `source`). Where a CLI has no documented equivalent —
 * currently OpenCode Bypass — the preset is `unsupported` instead of a fabricated flag.
 */
export const CLI_PERMISSION_MAP = {
  claude: {
    manual: {
      supported: true,
      args: ["--permission-mode", "dontAsk", "--tools", ""],
      allows: { tools: false, fileWrites: false, shell: false, network: false, prompts: "deny" },
      source: "Claude Code CLI reference — --permission-mode dontAsk and --tools \"\" (today's flags)",
      note: "Today's locked-down flags: no CLI tools, and any call that would prompt is denied.",
    },
    auto: {
      supported: true,
      args: ["--permission-mode", "auto"],
      requires: { flags: ["--permission-mode"], accepts: ["auto"] },
      allows: { tools: true, fileWrites: true, shell: true, network: true, prompts: "classifier" },
      source: "Claude Code — Choose a permission mode: --permission-mode auto works with claude -p (classifier reviews calls)",
      note: "Requires a supported model/account; when auto mode is unavailable Claude starts in Manual instead. Replaces --tools \"\".",
    },
    bypass: {
      supported: true,
      args: ["--permission-mode", "bypassPermissions"],
      requires: { flags: ["--permission-mode"], accepts: ["bypassPermissions"] },
      allows: { tools: true, fileWrites: true, shell: true, network: true, prompts: "none" },
      source: "Claude Code CLI reference — --permission-mode bypassPermissions",
      note: "Replaces --tools \"\": built-in tools are available and permission prompts are skipped (a few calls are still denied).",
    },
  },
  codex: {
    manual: {
      supported: true,
      args: ["--sandbox", "read-only"],
      allows: { tools: false, fileWrites: false, shell: false, network: false, prompts: "none" },
      source: "Codex non-interactive mode — codex exec defaults to the read-only sandbox; --sandbox read-only (today's flags)",
      note: "Today's flags: read-only sandbox, web search disabled and extra tool features off.",
    },
    auto: {
      supported: true,
      args: ["--approve-for-me"],
      requires: { flags: ["--approve-for-me"] },
      allows: { tools: true, fileWrites: true, shell: true, network: false, prompts: "classifier" },
      source: "Codex CLI reference — --approve-for-me (automatic approval review with on-request approvals and the workspace-write sandbox)",
      note: "Replaces --sandbox read-only (--approve-for-me conflicts with --sandbox). Network stays off in workspace-write by default.",
    },
    bypass: {
      supported: true,
      args: ["--dangerously-bypass-approvals-and-sandbox"],
      requires: { flags: ["--dangerously-bypass-approvals-and-sandbox"] },
      allows: { tools: true, fileWrites: true, shell: true, network: true, prompts: "none" },
      source: "Codex CLI reference — --dangerously-bypass-approvals-and-sandbox",
      note: "Replaces --sandbox read-only: no approvals and no sandbox.",
    },
  },
  grok: {
    manual: {
      supported: true,
      args: ["--sandbox", "read-only", "--permission-mode", "default"],
      allows: { tools: false, fileWrites: false, shell: false, network: false, prompts: "ask" },
      source: "Grok CLI reference — --sandbox read-only --permission-mode default (today's flags)",
      note: "Today's flags: read-only sandbox, default (ask) permission mode with the tool allow/deny lists.",
    },
    auto: {
      supported: true,
      args: ["--sandbox", "workspace", "--permission-mode", "auto"],
      requires: { flags: ["--sandbox", "--permission-mode"], accepts: ["workspace", "auto"] },
      allows: { tools: true, fileWrites: true, shell: true, network: true, prompts: "classifier" },
      source: "Grok permissions and sandbox — --permission-mode auto (classifier) with the workspace sandbox profile",
      note: "Grok's Auto mode auto-approves safe tools; dangerous ones may still prompt, and deny rules still apply.",
    },
    bypass: {
      supported: true,
      args: ["--sandbox", "off", "--permission-mode", "bypassPermissions"],
      requires: { flags: ["--sandbox", "--permission-mode"], accepts: ["off", "bypassPermissions"] },
      allows: { tools: true, fileWrites: true, shell: true, network: true, prompts: "none" },
      source: "Grok permissions — --permission-mode bypassPermissions (always-approve) with sandbox profile off",
      note: "Replaces the manual tool allow/deny lists and --sandbox read-only.",
    },
  },
  agy: {
    manual: {
      supported: true,
      args: ["--sandbox", "--settings", AGY_MANUAL_SETTINGS],
      allows: { tools: false, fileWrites: false, shell: false, network: false, prompts: "deny" },
      source: "Antigravity CLI settings — toolPermission strict with deny rules and --sandbox (today's flags)",
      note: "Today's flags: terminal sandbox on and every documented tool class denied.",
    },
    auto: {
      supported: true,
      args: ["--sandbox", "--settings", AGY_AUTO_SETTINGS],
      requires: { flags: ["--sandbox", "--settings"], accepts: ["auto", "proceed-in-sandbox"] },
      allows: { tools: true, fileWrites: true, shell: true, network: false, prompts: "classifier" },
      source: "Antigravity CLI modes — agentMode auto with the terminal sandbox; toolPermission proceed-in-sandbox",
      note: "Requires the terminal sandbox. Where auto mode is unavailable (business/enterprise accounts), Antigravity falls back to default mode, which asks.",
    },
    bypass: {
      supported: true,
      args: ["--dangerously-skip-permissions"],
      requires: { flags: ["--dangerously-skip-permissions"] },
      allows: { tools: true, fileWrites: true, shell: true, network: true, prompts: "none" },
      source: "Antigravity CLI reference — --dangerously-skip-permissions (auto-approve all tool permission requests)",
      note: "Replaces the no-tools --settings and the --sandbox flag: deny rules would still block in every mode, so none are passed.",
    },
  },
  opencode: {
    manual: {
      supported: true,
      args: [],
      allows: { tools: false, fileWrites: false, shell: false, network: false, prompts: "deny" },
      source: "OpenCode 2 CLI commands — opencode run without --auto rejects requests that would ask for permission",
      note: "No permission flag: a non-interactive run rejects every request that would ask, and Solum's isolated config denies every tool (#302). Solum does not run OpenCode yet on main.",
    },
    auto: {
      supported: true,
      args: ["--auto"],
      requires: { flags: ["--auto"] },
      allows: { tools: true, fileWrites: true, shell: true, network: true, prompts: "none" },
      source: "OpenCode 2 CLI commands — opencode run --auto (auto-approve permissions that are not explicitly denied)",
      note: "Configured deny rules stay enforced. Solum does not run OpenCode yet on main (#302/#132).",
    },
    bypass: {
      supported: false,
      reason: "OpenCode 2 documents no bypass flag: --auto approves requests that would ask but configured deny rules stay enforced, and Solum's isolated OpenCode config denies tools.",
    },
  },
} as const satisfies CliPermissionMap;

/** Whether `value` names one of the CLI programs this table covers. Safe for object-prototype keys. */
export function isCliPermissionCli(value: unknown): value is CliPermissionCli {
  return typeof value === "string" && (CLI_PERMISSION_CLIS as readonly string[]).includes(value);
}

/** Missing, null, malformed or unknown values become Manual. */
export function normalizeCliPermissionPreset(value: unknown): CliPermissionPreset {
  return typeof value === "string" && (CLI_PERMISSION_PRESETS as readonly string[]).includes(value)
    ? value as CliPermissionPreset : DEFAULT_CLI_PERMISSION_PRESET;
}

/** The mapping entry for one CLI and preset, or undefined for an unknown CLI. */
export function cliPermissionMapping(cli: string, preset: CliPermissionPreset): CliPresetMapping | undefined {
  return isCliPermissionCli(cli) ? CLI_PERMISSION_MAP[cli][preset] : undefined;
}

/** Whether a path is unattended. Only the direct user chat path may run anything beyond Manual; unknown paths are unattended. */
export function isUnattendedPath(path: unknown): boolean {
  return path !== "chat";
}

/** The preset that may run on this path: Auto and Bypass are always lowered to Manual outside a direct user chat. */
export function effectiveCliPermissionPreset(preset: unknown, path: unknown): CliPermissionPreset {
  const wanted = normalizeCliPermissionPreset(preset);
  return wanted === "manual" || isUnattendedPath(path) ? "manual" : wanted;
}

/** What the installed CLI was verified to accept, from its own `--help` / version probe. Missing data fails closed. */
export interface CliPermissionCapabilities {
  /** The installed CLI's version, e.g. "2.1.283". Needed for Bypass consent and its audit record. */
  version?: string | null;
  /** Long option names the installed CLI advertises, such as "--permission-mode". */
  flags?: readonly string[] | null;
  /** Mode/profile/setting values the installed CLI documents as accepted, such as "auto". */
  accepts?: readonly string[] | null;
}

const cleanText = (value: unknown, max: number): string =>
  typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "";

const normalizedVersion = (value: unknown): string => cleanText(value, 80);

const validIso = (value: unknown): string | undefined => {
  if (typeof value !== "string" || value.length > 64) return undefined;
  const at = Date.parse(value);
  return Number.isFinite(at) ? new Date(at).toISOString() : undefined;
};

function capabilityProblems(
  mapping: Extract<CliPresetMapping, { supported: true }>,
  preset: CliPermissionPreset,
  capabilities: CliPermissionCapabilities | null | undefined,
): string[] {
  if (!capabilities) return ["No capability probe was given for the installed CLI."];
  const problems: string[] = [];
  const flags = new Set((capabilities.flags ?? []).filter((flag): flag is string => typeof flag === "string"));
  for (const flag of mapping.requires?.flags ?? []) {
    if (!flags.has(flag)) problems.push(`The installed CLI does not advertise ${flag}.`);
  }
  const accepts = new Set((capabilities.accepts ?? []).filter((value): value is string => typeof value === "string"));
  for (const value of mapping.requires?.accepts ?? []) {
    if (!accepts.has(value)) problems.push(`The installed CLI does not confirm "${value}".`);
  }
  if (preset === "bypass" && normalizedVersion(capabilities.version) === "") problems.push("The installed CLI version is unknown.");
  return problems;
}

export type CliPermissionDowngradeReason = "unattended_path" | "unsupported" | "capability_unverified" | "bypass_consent_required";

export interface ResolveCliPermissionInput {
  /** CLI id: claude | codex | grok | agy | opencode. */
  cli: string;
  /** The preset the user chose. Missing, malformed or unknown means Manual. */
  preset?: CliPermissionPreset | string | null;
  /** Where the invocation comes from. Only "chat" can carry Auto or Bypass; anything else runs Manual. */
  path?: CliPermissionPath | string | null;
  /** What the installed CLI was verified to accept. Missing data keeps Auto and Bypass off. */
  capabilities?: CliPermissionCapabilities | null;
  /** The stored Bypass consent for this CLI/version/capability fingerprint. */
  consent?: CliBypassConsent | null;
}

export type CliPermissionResolution =
  | {
      ok: true;
      cli: CliPermissionCli;
      /** The preset asked for, after normalizing missing/unknown values to Manual. */
      requested: CliPermissionPreset;
      /** What actually runs. Manual unless every gate for a higher preset passed. */
      effective: CliPermissionPreset;
      /** Exact documented arguments for `effective`. */
      args: readonly string[];
      allows: CliPermissionEffects;
      /** True when `effective` is lower than `requested`. */
      downgraded: boolean;
      downgradeReason?: CliPermissionDowngradeReason;
      /** Problems that kept Auto/Bypass off when the capability probe did not satisfy the mapping. */
      capabilityProblems?: readonly string[];
      /** Result of the Bypass consent check, when Bypass was requested and the capability probe passed. */
      bypassConsent?: CliBypassConsentCheck;
      /** The capability fingerprint the Bypass consent must match, when it could be computed. */
      bypassFingerprint?: string;
      /** Caveat of the effective mapping, when there is one. */
      note?: string;
    }
  | { ok: false; cli: string; requested: CliPermissionPreset; reason: "unknown_cli" };

function manualFallback(
  cli: CliPermissionCli,
  requested: CliPermissionPreset,
  reason: CliPermissionDowngradeReason,
  extra: Pick<Extract<CliPermissionResolution, { ok: true }>, "capabilityProblems" | "bypassConsent" | "bypassFingerprint"> = {},
): Extract<CliPermissionResolution, { ok: true }> {
  const entry = CLI_PERMISSION_MAP[cli].manual as Extract<CliPresetMapping, { supported: true }>;
  return {
    ok: true, cli, requested, effective: "manual", args: entry.args, allows: entry.allows,
    downgraded: requested !== "manual", ...(requested !== "manual" ? { downgradeReason: reason } : {}),
    ...(entry.note ? { note: entry.note } : {}), ...extra,
  };
}

/**
 * Resolves one invocation's preset. Every gate is fail-closed: an unknown CLI is refused (`ok: false`); an unattended
 * or unknown path, an unsupported preset, an unverified capability or a missing/invalid Bypass consent all resolve
 * to Manual with the exact Manual arguments and a reason. No gate ever falls forward to Bypass.
 */
export function resolveCliPermission(input: ResolveCliPermissionInput): CliPermissionResolution {
  const cli = typeof input.cli === "string" ? input.cli : String(input.cli ?? "");
  const requested = normalizeCliPermissionPreset(input.preset);
  if (!isCliPermissionCli(cli)) return { ok: false, cli, requested, reason: "unknown_cli" };

  // Manual is the safe baseline and needs no probe, consent or attended path.
  if (requested === "manual") return manualFallback(cli, requested, "unattended_path");

  // Unattended paths never inherit Auto or Bypass.
  if (isUnattendedPath(input.path)) return manualFallback(cli, requested, "unattended_path");

  const mapping = CLI_PERMISSION_MAP[cli][requested];
  if (!mapping.supported) return manualFallback(cli, requested, "unsupported");

  const problems = capabilityProblems(mapping, requested, input.capabilities);
  if (problems.length > 0) return manualFallback(cli, requested, "capability_unverified", { capabilityProblems: problems });

  let bypassFingerprint: string | undefined;
  if (requested === "bypass") {
    const cliVersion = normalizedVersion(input.capabilities?.version);
    bypassFingerprint = bypassCapabilityFingerprint(cli, cliVersion, mapping.args);
    const bypassConsent = checkBypassConsent(input.consent, { cli, cliVersion, capabilityFingerprint: bypassFingerprint });
    if (!bypassConsent.ok) {
      return manualFallback(cli, requested, "bypass_consent_required", { bypassConsent, bypassFingerprint });
    }
    return {
      ok: true, cli, requested, effective: "bypass", args: mapping.args, allows: mapping.allows,
      downgraded: false, bypassConsent, bypassFingerprint, ...(mapping.note ? { note: mapping.note } : {}),
    };
  }

  return {
    ok: true, cli, requested, effective: requested, args: mapping.args, allows: mapping.allows,
    downgraded: false, ...(mapping.note ? { note: mapping.note } : {}),
  };
}

/** A stable fingerprint of the exact Bypass plan (CLI, version, flags) the warning dialog was shown for. */
export function bypassCapabilityFingerprint(cli: string, cliVersion: string, args: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(["cli-bypass", cli, cliVersion, [...args]])).digest("hex").slice(0, 16);
}

export interface BypassConsentExpectation {
  cli: string;
  cliVersion: string;
  /** `bypassCapabilityFingerprint(cli, cliVersion, mapping.args)` for the installed CLI. */
  capabilityFingerprint: string;
}

export type BypassConsentStatus =
  | "ok"
  | "missing"
  | "invalid"
  | "revoked"
  | "terms_changed"
  | "cli_mismatch"
  | "version_changed"
  | "capability_changed";

export type CliBypassConsentCheck = { ok: true; status: "ok" } | { ok: false; status: Exclude<BypassConsentStatus, "ok"> };

/** A stored Bypass consent: for one CLI, one CLI version, one terms version and one exact Bypass plan. */
export interface CliBypassConsent {
  cli: string;
  /** The CLI version named in the warning dialog. A different installed version asks again. */
  cliVersion: string;
  /** The warning/terms version the user agreed to. Must equal `CLI_BYPASS_TERMS_VERSION`. */
  termsVersion: number;
  /** When the user pressed the explicit affirmative (ISO-8601). */
  acceptedAt: string;
  /** The exact Bypass plan (fingerprint) the dialog was shown for. A changed probe/plan asks again. */
  capabilityFingerprint: string;
  /** Set when the user revoked Bypass. A revoked consent never counts. */
  revokedAt?: string;
}

/** Checks a stored consent against the CLI/version/plan about to run. Anything unknown or malformed is not consent. */
export function checkBypassConsent(consent: unknown, expected: BypassConsentExpectation): CliBypassConsentCheck {
  if (consent === null || consent === undefined) return { ok: false, status: "missing" };
  if (typeof consent !== "object" || Array.isArray(consent)) return { ok: false, status: "invalid" };
  const value = consent as Partial<CliBypassConsent>;
  const cli = cleanText(value.cli, 80), cliVersion = cleanText(value.cliVersion, 80), fingerprint = cleanText(value.capabilityFingerprint, 80);
  const acceptedAt = validIso(value.acceptedAt);
  if (!cli || !cliVersion || !fingerprint || !acceptedAt || typeof value.termsVersion !== "number" || !Number.isSafeInteger(value.termsVersion)) {
    return { ok: false, status: "invalid" };
  }
  if (value.revokedAt !== undefined && !validIso(value.revokedAt)) return { ok: false, status: "invalid" };
  if (value.revokedAt !== undefined) return { ok: false, status: "revoked" };
  if (value.termsVersion !== CLI_BYPASS_TERMS_VERSION) return { ok: false, status: "terms_changed" };
  if (cli !== expected.cli) return { ok: false, status: "cli_mismatch" };
  const expectedVersion = cleanText(expected.cliVersion, 80);
  if (!expectedVersion || cliVersion !== expectedVersion) return { ok: false, status: "version_changed" };
  if (fingerprint !== expected.capabilityFingerprint) return { ok: false, status: "capability_changed" };
  return { ok: true, status: "ok" };
}

/** Whether Bypass may run with this stored consent for this CLI/version/plan. Fail-closed on anything else. */
export function canUseBypass(consent: unknown, expected: BypassConsentExpectation): boolean {
  return checkBypassConsent(consent, expected).ok;
}

export interface AcceptBypassTermsInput {
  cli: string;
  cliVersion: string;
  capabilityFingerprint: string;
  /** The terms version the warning dialog actually showed. Must equal `CLI_BYPASS_TERMS_VERSION`. */
  termsVersion: number;
  /** True only for the user's explicit affirmative in the warning dialog. Anything else records no consent. */
  affirmative: boolean;
  now?: Date;
}

/**
 * Records the user's explicit Bypass consent. Returns null unless the user affirmed, the dialog's terms version is
 * current and the CLI/version/fingerprint are known — a stale or malformed dialog cannot become consent.
 */
export function acceptBypassTerms(input: AcceptBypassTermsInput): CliBypassConsent | null {
  if (input.affirmative !== true || input.termsVersion !== CLI_BYPASS_TERMS_VERSION) return null;
  const cli = cleanText(input.cli, 80), cliVersion = cleanText(input.cliVersion, 80), capabilityFingerprint = cleanText(input.capabilityFingerprint, 80);
  if (!cli || !cliVersion || !capabilityFingerprint) return null;
  const now = input.now ?? new Date();
  if (!Number.isFinite(now.getTime())) throw new RangeError("acceptedAt must be a valid time");
  return { cli, cliVersion, termsVersion: input.termsVersion, acceptedAt: now.toISOString(), capabilityFingerprint };
}

/** Revokes Bypass immediately: the next resolve falls back to Manual. Does not mutate the given consent. */
export function revokeBypassConsent(consent: CliBypassConsent, now: Date = new Date()): CliBypassConsent {
  if (!Number.isFinite(now.getTime())) throw new RangeError("revokedAt must be a valid time");
  return { ...consent, revokedAt: now.toISOString() };
}

export const CLI_BYPASS_AUDIT_OUTCOMES = ["answered", "failed", "limit", "timeout", "stopped", "offline"] as const;
export type CliBypassAuditOutcome = typeof CLI_BYPASS_AUDIT_OUTCOMES[number];

/** What an audit record keeps of one Bypass invocation. It never accepts prompt text, messages, notes or secrets. */
export interface CliBypassAuditInput {
  cli: string;
  cliVersion: string;
  /** The resolved Bypass arguments that ran. */
  args: readonly string[];
  /** Working directory / workspace the CLI ran in. */
  cwd: string;
  /** Where the invocation came from. Only a direct user chat ("chat") can run Bypass. */
  path: string;
  startedAt: Date | string;
  endedAt?: Date | string | null;
  outcome: CliBypassAuditOutcome;
  exitCode?: number | null;
}

export interface CliBypassAuditRecord {
  kind: "cli_permission_bypass";
  termsVersion: typeof CLI_BYPASS_TERMS_VERSION;
  cli: string;
  cliVersion: string;
  preset: "bypass";
  args: readonly string[];
  cwd: string;
  path: "chat";
  startedAt: string;
  endedAt: string | null;
  durationMs: number | null;
  outcome: CliBypassAuditOutcome;
  exitCode: number | null;
}

const isoTime = (value: Date | string, name: string): { iso: string; ms: number } => {
  const ms = value instanceof Date ? value.getTime() : typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(ms)) throw new RangeError(`${name} must be a valid time`);
  return { iso: new Date(ms).toISOString(), ms };
};

/**
 * Builds the structured audit record for one Bypass invocation. Only the whitelisted fields below are copied, so
 * anything a caller passes beside them (such as prompt contents or a token) is dropped; text is clipped and control
 * characters are removed. An unattended path or an unknown outcome is refused rather than logged as Bypass.
 */
export function buildCliBypassAuditRecord(input: CliBypassAuditInput): CliBypassAuditRecord {
  if (input.path !== "chat") throw new RangeError("A Bypass audit record exists only for a direct user chat invocation.");
  if (!(CLI_BYPASS_AUDIT_OUTCOMES as readonly string[]).includes(input.outcome)) {
    throw new RangeError(`Unknown Bypass outcome: ${String(input.outcome)}`);
  }
  const cli = cleanText(input.cli, 80), cliVersion = cleanText(input.cliVersion, 80), cwd = cleanText(input.cwd, 1024);
  if (!cli || !cliVersion) throw new RangeError("A Bypass audit record needs the CLI and its version.");
  const started = isoTime(input.startedAt, "startedAt");
  const ended = input.endedAt === undefined || input.endedAt === null ? null : isoTime(input.endedAt, "endedAt");
  if (ended && ended.ms < started.ms) throw new RangeError("endedAt is before startedAt");
  const exitCode = input.exitCode === undefined || input.exitCode === null ? null : input.exitCode;
  if (exitCode !== null && !Number.isSafeInteger(exitCode)) throw new RangeError("exitCode must be an integer or null");
  const args = input.args.slice(0, 64).map((arg) => cleanText(arg, 300));
  return {
    kind: "cli_permission_bypass",
    termsVersion: CLI_BYPASS_TERMS_VERSION,
    cli,
    cliVersion,
    preset: "bypass",
    args,
    cwd,
    path: "chat",
    startedAt: started.iso,
    endedAt: ended?.iso ?? null,
    durationMs: ended ? ended.ms - started.ms : null,
    outcome: input.outcome,
    exitCode,
  };
}
