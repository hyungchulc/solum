import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, constants, stat } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { buildProbeArgs, parseCliCapabilities } from "./cliCapabilityProbe.js";
import {
  CLI_PERMISSION_CLIS, isCliPermissionCli, type CliPermissionCapabilities, type CliPermissionCli,
} from "./cliPermissions.js";

/**
 * Runs each CLI's own capability probe and fingerprints what it measured (#525, Slice 5).
 *
 * `cliCapabilityProbe.ts` (Slice 2) only parses text; this module is the one place that actually starts the installed
 * CLI — `--version` and `--help` as the fixed constant argument arrays from `buildProbeArgs`, never through a shell
 * (`shell: false`) and never with anything but those two arguments. Each command has a short fixed timeout
 * (`CLI_PROBE_TIMEOUT_MS`, capped at `CLI_PROBE_TIMEOUT_CAP_MS`) and a bounded output buffer.
 *
 * Fail-closed: an executable that is not on PATH is `missing`; a timeout, spawn error, non-zero exit or output whose
 * version cannot be read is `probe_failed` with empty capabilities. Raw stdout/stderr, the child environment and any
 * token are never logged and never returned: only the parsed `version`, `flags` and `accepts` leave this module.
 */

/** How long one probe command (`--version` or `--help`) may run before it is killed. */
export const CLI_PROBE_TIMEOUT_MS = 3_000;
/** The most a caller may extend the per-command timeout to. */
export const CLI_PROBE_TIMEOUT_CAP_MS = 5_000;
/** The most output one probe command may write before it is treated as a failed probe. */
export const CLI_PROBE_MAX_BUFFER = 512 * 1024;

/** The executable name of each CLI the permission table covers. */
export const CLI_PROBE_COMMANDS: Record<CliPermissionCli, string> = {
  claude: "claude", codex: "codex", grok: "grok", agy: "agy", opencode: "opencode",
};

export type CliProbeStatus = "ok" | "missing" | "probe_failed";

/** The parsed probe result of one CLI, with no raw output in it. */
export interface CliProbeCapabilities {
  version: string | null;
  flags: string[];
  accepts: string[];
}

export interface CliProbeOutcome {
  cli: CliPermissionCli;
  status: CliProbeStatus;
  capabilities: CliProbeCapabilities;
}

/** Re-probes one CLI. The daemon route takes this so a test can hand in its own probe. */
export type CliProbeRunner = (cli: CliPermissionCli) => Promise<CliProbeOutcome>;

/** Whose CLIs these are: the home folder they run in and the environment they are looked up in. */
export interface CliProbePlace {
  home: string;
  env: NodeJS.ProcessEnv;
}

export interface CliProbeCommandOptions {
  timeoutMs: number;
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}

/** Finds the executable of one command on the PATH of `env`, or null when it is not installed. */
export type CliProbeLocate = (command: string, env: NodeJS.ProcessEnv) => Promise<string | null>;

/** Runs one constant argument array on an absolute executable path; stdout on a clean exit, null otherwise. */
export type CliProbeRun = (file: string, args: readonly string[], options: CliProbeCommandOptions) => Promise<string | null>;

export interface CliProbeOptions {
  place?: CliProbePlace;
  /** Per-command timeout; capped at `CLI_PROBE_TIMEOUT_CAP_MS`. */
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Test seam: where the CLI executable is looked up. */
  locate?: CliProbeLocate;
  /** Test seam: how one probe command is run. */
  run?: CliProbeRun;
}

export function emptyProbeCapabilities(): CliProbeCapabilities {
  return { version: null, flags: [], accepts: [] };
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

/** Text as the probe keeps it: no control characters, trimmed, bounded; flags and accepts deduped and sorted. */
export function normalizeProbeCapabilities(capabilities?: CliPermissionCapabilities | null): CliProbeCapabilities {
  const version = typeof capabilities?.version === "string"
    ? capabilities.version.replace(CONTROL_CHARS, " ").trim().slice(0, 80) : "";
  const flags = [...new Set((capabilities?.flags ?? []).filter((flag): flag is string => typeof flag === "string" && flag !== ""))].sort();
  const accepts = [...new Set((capabilities?.accepts ?? []).filter((value): value is string => typeof value === "string" && value !== ""))].sort();
  return { version: version === "" ? null : version, flags, accepts };
}

/**
 * A stable fingerprint of what an installed CLI was verified to accept (version, flags and accepted values). The
 * stored snapshot compares later probes against it: any change of version, a flag or an accepted value is a change.
 */
export function cliCapabilityFingerprint(cli: string, capabilities?: CliPermissionCapabilities | null): string {
  const { version, flags, accepts } = normalizeProbeCapabilities(capabilities);
  return createHash("sha256").update(JSON.stringify(["cli-capability", cli, version ?? "", flags, accepts])).digest("hex").slice(0, 16);
}

function clampProbeTimeout(timeoutMs: number | undefined): number {
  if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs)) return CLI_PROBE_TIMEOUT_MS;
  return Math.min(CLI_PROBE_TIMEOUT_CAP_MS, Math.max(1, Math.floor(timeoutMs)));
}

/** The executable on the PATH of `env`, the same lookup the CLI providers use. Not executable files are skipped. */
export async function findCliOnPath(command: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  if (!/^[A-Za-z0-9._-]+$/.test(command)) return null;
  const endings = process.platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of (env.PATH ?? "").split(delimiter).filter(Boolean)) {
    for (const ending of endings) {
      const path = join(dir, command + ending);
      try {
        await access(path, constants.X_OK);
        if ((await stat(path)).isFile()) return path;
      } catch {
        // The next PATH entry.
      }
    }
  }
  return null;
}

/**
 * Runs one probe command with `execFile`: absolute path, the constant arguments, `shell: false`, a fixed timeout and
 * a bounded buffer. A failure, a timeout or a signal is null; what the command printed is never logged here.
 */
export function runProbeCommand(file: string, args: readonly string[], options: CliProbeCommandOptions): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(file, [...args], {
      cwd: options.cwd,
      env: { ...options.env, HOME: options.env.HOME ?? options.cwd },
      timeout: options.timeoutMs,
      killSignal: "SIGKILL",
      maxBuffer: CLI_PROBE_MAX_BUFFER,
      windowsHide: true,
      encoding: "utf8",
      shell: false,
      ...(options.signal && { signal: options.signal }),
    }, (error, stdout) => resolve(error ? null : String(stdout)));
  });
}

/**
 * Re-measures one installed CLI: looks it up on PATH, runs its `--version` then its `--help` (the constant arrays of
 * `buildProbeArgs`), and parses the captured text with `parseCliCapabilities`. An uninstalled CLI is `missing`; a
 * timeout, spawn error, non-zero exit, unreadable version or an error thrown by an injected runner is `probe_failed`.
 * Both yield empty capabilities (fail-closed). An unknown CLI is refused with `TypeError`.
 */
export async function probeCliCapabilities(cli: string, options: CliProbeOptions = {}): Promise<CliProbeOutcome> {
  if (!isCliPermissionCli(cli)) throw new TypeError(`The CLI must be one of: ${CLI_PERMISSION_CLIS.join(", ")}.`);
  const args = buildProbeArgs(cli);
  if (!args) throw new TypeError(`The CLI must be one of: ${CLI_PERMISSION_CLIS.join(", ")}.`);
  const place = options.place ?? { home: process.env.HOME ?? process.cwd(), env: process.env };
  const commandOptions: CliProbeCommandOptions = {
    timeoutMs: clampProbeTimeout(options.timeoutMs), cwd: place.home, env: place.env,
    ...(options.signal && { signal: options.signal }),
  };
  const locate = options.locate ?? findCliOnPath;
  const run = options.run ?? runProbeCommand;

  let file: string | null;
  try {
    file = await locate(CLI_PROBE_COMMANDS[cli], place.env);
  } catch {
    file = null;
  }
  if (!file) return { cli, status: "missing", capabilities: emptyProbeCapabilities() };

  const failed: CliProbeOutcome = { cli, status: "probe_failed", capabilities: emptyProbeCapabilities() };
  let versionOutput: string | null, helpOutput: string | null;
  try {
    versionOutput = await run(file, args.version, commandOptions);
    if (versionOutput === null) return failed;
    helpOutput = await run(file, args.help, commandOptions);
    if (helpOutput === null) return failed;
  } catch {
    return failed;
  }
  const capabilities = normalizeProbeCapabilities(parseCliCapabilities(cli, { versionOutput, helpOutput }));
  // A version Solum cannot read cannot bind or compare any permission: fail closed with no capabilities.
  if (capabilities.version === null) return failed;
  return { cli, status: "ok", capabilities };
}
