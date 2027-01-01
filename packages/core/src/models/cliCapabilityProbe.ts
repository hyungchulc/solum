import { isCliPermissionCli, type CliPermissionCapabilities, type CliPermissionCli } from "./cliPermissions.js";

/**
 * CLI capability probe parser (#525, Slice 2 — pure core).
 *
 * Turns the plain text of each CLI's own `--version` and `--help` output into the `CliPermissionCapabilities`
 * contract that `resolveCliPermission` checks before Auto or Bypass may run. Nothing here starts a CLI, reads a file
 * or writes settings: the caller runs the commands from `buildProbeArgs` and hands in the captured text.
 *
 * Every parse is fail-closed. Only a long flag the CLI declares in its option section is reported, and only a value
 * the CLI documents as accepted for one of its options. Output that failed to run, is empty, has no option section,
 * or does not match the CLI's documented version shape yields empty capabilities (`version: null, flags: [],
 * accepts: []`), which keeps `resolveCliPermission` on Manual with `capability_unverified`. No flag or value is ever
 * inferred from a missing one.
 */

/** How much of a probe's stdout is read. Extra text is dropped, so a truncated help can only lose capabilities. */
export const CLI_PROBE_HELP_MAX_LENGTH = 64 * 1024;
export const CLI_PROBE_VERSION_MAX_LENGTH = 4 * 1024;

/** The two commands to run for one CLI's probe: the version output and the help output. */
export interface CliProbeArgs {
  readonly version: readonly string[];
  readonly help: readonly string[];
}

/**
 * The help of what Solum starts. For Codex that is `codex exec`, whose options differ from those of the program itself. OpenCode's
 * run flags (`--auto`) live on its `run` subcommand; its top-level help only lists subcommands. The other three CLIs document their
 * flags at the top level.
 */
const PROBE_ARGS: Record<CliPermissionCli, CliProbeArgs> = {
  claude: { version: ["--version"], help: ["--help"] },
  codex: { version: ["--version"], help: ["exec", "--help"] },
  grok: { version: ["--version"], help: ["--help"] },
  agy: { version: ["--version"], help: ["--help"] },
  opencode: { version: ["--version"], help: ["run", "--help"] },
};

/** The probe arguments for one CLI, or null for a CLI the permission table does not cover. */
export function buildProbeArgs(cli: string): CliProbeArgs | null {
  return isCliPermissionCli(cli) ? { version: [...PROBE_ARGS[cli].version], help: [...PROBE_ARGS[cli].help] } : null;
}

/** Capabilities with nothing verified: what an empty, broken or unknown probe becomes. */
export function emptyCliCapabilities(): CliPermissionCapabilities {
  return { version: null, flags: [], accepts: [] };
}

/** The captured stdout of the two probe commands. A command that failed to run, timed out or exited non-zero is null. */
export interface CliProbeOutput {
  /** stdout of `buildProbeArgs(cli).version`. */
  versionOutput?: unknown;
  /** stdout of `buildProbeArgs(cli).help`. */
  helpOutput?: unknown;
}

/**
 * Drops ANSI escapes and turns stray control characters (NUL, BS, ESC, …) into spaces so they cannot glue two words
 * into a flag or a value. Newlines and tabs survive for line-based parsing.
 */
export function cleanProbeText(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/^\uFEFF/, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
    .slice(0, maxLength);
}

const VERSION_CORE = String.raw`\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?`;

/**
 * Each CLI's documented `--version` shape. A line from another program, a multi-line answer, or a stray number is
 * not a version Solum can bind a Bypass consent to, so it stays unknown (null).
 */
const VERSION_PATTERNS: Record<CliPermissionCli, RegExp> = {
  // `2.1.197 (Claude Code)`
  claude: new RegExp(String.raw`^(${VERSION_CORE})\s+\(Claude Code\)$`),
  // `codex-cli 0.163.0`
  codex: new RegExp(String.raw`^codex-cli\s+(${VERSION_CORE})$`),
  // `grok 1.0.116 (d45bc0d81417)` or `grok 1.0.0 (3cd0d0cbce) [stable]`
  grok: new RegExp(String.raw`^grok\s+(${VERSION_CORE})(?:\s+\([0-9a-fA-F]{4,40}\))?(?:\s+\[[A-Za-z][A-Za-z0-9_-]*\])?$`),
  // agy prints the bare version, e.g. `1.5.29`
  agy: new RegExp(String.raw`^(${VERSION_CORE})$`),
  // OpenCode 2 prints `opencode v2.2.6`; 1.x prints the bare `1.19.4`
  opencode: new RegExp(String.raw`^(?:opencode\s+)?v?(${VERSION_CORE})$`),
};

/** Reads one CLI's version from its `--version` output. Anything but one matching line is unknown (null). */
export function parseCliVersion(cli: string, output: unknown): string | null {
  if (!isCliPermissionCli(cli)) return null;
  const lines = cleanProbeText(output, CLI_PROBE_VERSION_MAX_LENGTH).split(/\r?\n/)
    .map((line) => line.trim()).filter((line) => line !== "");
  if (lines.length !== 1) return null;
  return VERSION_PATTERNS[cli].exec(lines[0])?.[1] ?? null;
}

/**
 * An option declaration line: 1–8 spaces of indent, an optional short alias (`-p, `), then one or more long flags
 * (aliases may be comma-separated, as in `--allowedTools, --allowed-tools`), followed by whitespace or end of line.
 * Requiring whitespace after the flag keeps prose forms such as `--append-system-prompt[-file]` and option-like
 * wrapped description lines out of the flag list.
 */
const OPTION_DECLARATION = new RegExp(
  String.raw`^[ \t]{1,8}(?:-[A-Za-z0-9](?:,[ \t]*|[ \t]+))?` +
  String.raw`((?:--[A-Za-z][A-Za-z0-9_-]*(?:\.\.\.)?)(?:[ \t]*,[ \t]*--[A-Za-z][A-Za-z0-9_-]*(?:\.\.\.)?)*)` +
  String.raw`(?=$|[ \t])`,
);

/** A value name Solum is willing to report: an identifier, never prose or punctuation. */
const VALUE_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

const LONG_FLAG = /^--[A-Za-z][A-Za-z0-9_-]*$/;

/**
 * The indented lines of the help's option section, or null when there is no such section. A non-indented line is the
 * next section's header (e.g. `Commands:` / `Available subcommands:`) and ends the section. Without an anchor header
 * the text is treated as not being help at all, so an error message can never contribute a flag.
 */
function optionSectionLines(cli: CliPermissionCli, help: string): string[] | null {
  const lines = help.replace(/\r\n?/g, "\n").split("\n");
  // agy's Go-flag help has no `Options:` header; its flags follow the `Usage of agy:` line. OpenCode and the clap /
  // commander CLIs use `Options:` (or `Flags:` on some subcommand help pages).
  const start = cli === "agy"
    ? lines.findIndex((line) => /^Usage of (?:agy|antigravity):\s*$/.test(line))
    : lines.findIndex((line) => /^(?:Options|Flags):\s*$/.test(line));
  if (start < 0) return null;
  const section: string[] = [];
  for (let index = start + 1; index < lines.length; index++) {
    const line = lines[index];
    if (line.trim() !== "" && !/^[ \t]/.test(line)) break;
    section.push(line.replace(/\t/g, "  "));
  }
  return section;
}

interface HelpOption {
  flags: string[];
  /** The declaration line's remainder (placeholder and description) plus every continuation line until the next option. */
  text: string[];
}

function parseHelpOptions(lines: readonly string[]): HelpOption[] {
  const options: HelpOption[] = [];
  let current: HelpOption | null = null;
  for (const line of lines) {
    const match = OPTION_DECLARATION.exec(line);
    if (match) {
      current = {
        flags: match[1].split(",").map((flag) => flag.trim().replace(/\.\.\.$/, "")),
        text: [line.slice(match[0].length)],
      };
      options.push(current);
    } else if (current) {
      current.text.push(line.trim());
    }
  }
  return options;
}

/** Splits an enum list: quoted/backticked items when there are any, otherwise comma- or pipe-separated words. */
function splitList(raw: string): string[] {
  const quoted = [...raw.matchAll(/["'`]([^"'`]+)["'`]/g)].map((match) => match[1]);
  return quoted.length > 0 ? quoted : raw.split(/[|,]/).map((part) => part.trim());
}

/**
 * The values one option's block documents as accepted, from the notation each CLI's help actually uses:
 * commander `(choices: "a", "b")`, yargs `[choices: "a", "b"]`, clap `[possible values: a, b]` and its
 * `Possible values:` bullet list, inline prose `possible values: \`a\`, \`b\``, `<a|b|c>` value placeholders, and
 * for agy's Go-flag help, plain parenthetical lists such as `(accept-edits, auto, plan)`.
 */
function collectAcceptedValues(option: HelpOption, cli: CliPermissionCli): string[] {
  const values: string[] = [];
  const remember = (raw: readonly string[]) => {
    for (const value of raw) {
      const trimmed = value.trim();
      if (VALUE_NAME.test(trimmed)) values.push(trimmed);
    }
  };

  // Join lines so a list wrapped across lines (commander does this) is read as one.
  const text = option.text.join(" ").replace(/\s+/g, " ");

  // commander: `(choices: "acceptEdits", "auto", ...)` — Claude Code
  for (const match of text.matchAll(/\(choices:\s*([^)]*)\)/gi)) remember(splitList(match[1]));
  // yargs: `[choices: "default", "json"]` — OpenCode 1.x
  for (const match of text.matchAll(/\[choices:\s*([^\]]*)\]/gi)) remember(splitList(match[1]));
  // clap: `[possible values: read-only, workspace-write, danger-full-access]` — Codex, Grok
  for (const match of text.matchAll(/\[possible values:\s*([^\]]*)\]/gi)) remember(splitList(match[1]));
  // clap: a `Possible values:` header followed by `- value: description` bullets — Codex `--ask-for-approval`
  let inPossibleValues = false;
  for (const rawLine of option.text) {
    const line = rawLine.trim();
    if (/^possible values:\s*$/i.test(line)) {
      inPossibleValues = true;
      continue;
    }
    if (!inPossibleValues) continue;
    const bullet = /^-\s+([A-Za-z0-9][\w-]*)\s*:/.exec(line);
    if (bullet) remember([bullet[1]]);
    else if (line !== "") inPossibleValues = false;
  }
  // Inline prose: `Permission mode — possible values: \`default\`, \`auto\`, ...` — Grok's help line. A trailing
  // `[default: …]` or similar bracket note is cut off, and a `Possible values:` bullet header is not a value list.
  for (const match of text.matchAll(/(?<!\[)possible values:\s*([^.\n]+)/gi)) {
    const listed = match[1].split("[")[0].trim();
    if (listed === "" || listed.startsWith("-")) continue;
    remember(splitList(listed));
  }
  // Value placeholder with alternatives: `--mode <accept-edits|auto|plan>`
  const placeholder = /<([^<>\s]+)>/.exec(option.text[0] ?? "")?.[1];
  if (placeholder && /[|,]/.test(placeholder)) remember(placeholder.split(/[|,]/));
  // agy (Go-flag help) writes its enums in plain parentheses: `(accept-edits, auto, plan)`, `(low|medium|high|max)`.
  // Only identifier-only lists of two or more count, so `(default text)` or `(for stream-json, only applicable …)`
  // are not values.
  if (cli === "agy") {
    for (const match of text.matchAll(/\(([^()]*)\)/g)) {
      const parts = match[1].split(/[|,]/).map((part) => part.trim());
      if (parts.length >= 2 && parts.every((part) => VALUE_NAME.test(part))) remember(parts);
    }
  }
  return values;
}

/** Search mode values must belong to this option, never to a sandbox flag or an example. */
export function hasCodexSearchMode(output: unknown): boolean {
  const section = optionSectionLines("codex", cleanProbeText(output, CLI_PROBE_HELP_MAX_LENGTH));
  const options = parseHelpOptions(section ?? []).filter((option) => option.flags.includes("--web-search"));
  if (options.length !== 1 || !/^\s+<MODE>(?:\s|$)/.test(options[0].text[0])) return false;
  const values = collectAcceptedValues(options[0], "codex");
  return values.length === 0 ? !/(?:possible values|choices):/i.test(options[0].text.join(" "))
    : values.includes("disabled") && values.includes("live");
}

const unique = (items: readonly string[]): string[] => [...new Set(items)];

function parseHelpCapabilities(cli: CliPermissionCli, help: string): { flags: string[]; accepts: string[] } {
  const section = optionSectionLines(cli, help);
  if (!section) return { flags: [], accepts: [] };
  const options = parseHelpOptions(section);
  if (options.length === 0) return { flags: [], accepts: [] };
  const flags = unique(options.flatMap((option) => option.flags).filter((flag) => LONG_FLAG.test(flag)));
  const accepts = unique(options.flatMap((option) => collectAcceptedValues(option, cli)));
  return { flags, accepts };
}

/**
 * Parses the captured `--version` and `--help` outputs of one CLI into `CliPermissionCapabilities`. Either output
 * may be missing, empty or wrong: the version then stays null and the help contributes nothing, so Auto and Bypass
 * remain unverified and `resolveCliPermission` keeps the invocation on Manual. An unknown CLI yields empty
 * capabilities.
 */
export function parseCliCapabilities(cli: string, output?: CliProbeOutput | null): CliPermissionCapabilities {
  if (!isCliPermissionCli(cli)) return emptyCliCapabilities();
  const version = parseCliVersion(cli, output?.versionOutput);
  const help = cleanProbeText(output?.helpOutput, CLI_PROBE_HELP_MAX_LENGTH);
  if (help === "") return { version, flags: [], accepts: [] };
  const { flags, accepts } = parseHelpCapabilities(cli, help);
  return { version, flags, accepts };
}
