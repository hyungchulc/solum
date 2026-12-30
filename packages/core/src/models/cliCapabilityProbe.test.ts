import { describe, expect, it } from "vitest";
import {
  buildProbeArgs, CLI_PROBE_HELP_MAX_LENGTH, emptyCliCapabilities, parseCliCapabilities, parseCliVersion,
} from "./cliCapabilityProbe.js";
import {
  CLI_BYPASS_TERMS_VERSION, CLI_PERMISSION_CLIS, CLI_PERMISSION_MAP, acceptBypassTerms, bypassCapabilityFingerprint,
  resolveCliPermission, type CliPermissionCapabilities, type CliPermissionCli, type CliPresetMapping,
} from "./cliPermissions.js";

const at = new Date("2026-12-30T02:00:00.000Z");
const flagsOf = (capabilities: CliPermissionCapabilities): string[] => [...(capabilities.flags ?? [])];
const acceptsOf = (capabilities: CliPermissionCapabilities): string[] => [...(capabilities.accepts ?? [])];

// Fixtures follow the output shapes captured from each CLI: Claude Code 2.1.x (commander), Codex CLI 0.163 (clap),
// Grok Build 1.0.x (clap), Antigravity CLI 1.5.9 (Go flag help, verbatim `agy --help`), OpenCode `run --help` (yargs).

const CLAUDE_VERSION = "2.1.197 (Claude Code)\n";
const CLAUDE_HELP = `Usage: claude [options] [command] [prompt]

Claude Code - starts an interactive session by default, use -p/--print for
non-interactive output

Arguments:
 prompt Your prompt

Options:
 --add-dir <directories...> Additional directories to allow tool
 access to
 --allow-dangerously-skip-permissions Enable bypassing all permission checks
 as an option, without it being enabled
 by default. Recommended only for
 sandboxes with no internet access.
 --allowedTools, --allowed-tools <tools...>
 Comma or space-separated list of tool names to allow (e.g. "Bash(git *)\\n Edit")
 --append-system-prompt Append a system prompt to the default
 system prompt
 --bare Minimal mode: skip hooks, plugin sync and memory
 via: --system-prompt[-file],
 --append-system-prompt[-file], --add-dir
 (CLAUDE.md dirs), --mcp-config,
 --settings, --agents, --plugin-dir.
 --dangerously-skip-permissions Bypass all permission checks.
 Recommended only for sandboxes with no
 internet access.
 --disable-slash-commands Disable all skills
 --effort Effort level for the current session
 (low, medium, high, xhigh, max)
 --output-format Output format (only works with --print):
 "text" (default), "json" (single
 result), or "stream-json" (realtime
 streaming) (choices: "text", "json",
 "stream-json")
 --permission-mode Permission mode to use for the session
 (choices: "acceptEdits", "auto",
 "bypassPermissions", "default",
 "dontAsk", "plan")
 -p, --print Print response and exit (useful for
 pipes)
 --tools <tools...> Specify the list of available tools from
 the built-in set
 -v, --version Output the version number
 -h, --help Display help for command
`;

const CODEX_VERSION = "codex-cli 0.163.0\n";
const CODEX_HELP = `Codex CLI

If no subcommand is specified, options will be forwarded to the interactive CLI.

Usage: codex [OPTIONS] [PROMPT]
       codex [OPTIONS] [ARGS]

Commands:
  agents       Browse all agent sessions on the shared local app-server daemon
  exec         Run Codex non-interactively [aliases: e]
  login        Manage login

Options:
 -c, --config <key=value>
 Override a configuration value that would otherwise be loaded from config.toml.
 Use a dotted path (foo.bar.baz) to override nested values.
 
 -s, --sandbox <SANDBOX_MODE>
 Select the sandbox policy to use when executing model-generated shell commands
 
 [possible values: read-only, workspace-write, danger-full-access]

 --approve-for-me
 Route approval requests through automatic review using the workspace-write sandbox

 --dangerously-bypass-approvals-and-sandbox
 Skip all confirmation prompts and execute commands without sandboxing. EXTREMELY
 DANGEROUS. Intended solely for running in environments that are externally sandboxed

 -a, --ask-for-approval <APPROVAL_POLICY>
 Configure when the model requires human approval before executing a command

 Possible values:
 - on-request: The model decides when to ask the user for approval
 - never: Never ask for user approval Execution failures are immediately returned to
 the model

 -h, --help
 Print help (see a summary with '-h')

 -V, --version
 Print version
`;

const GROK_VERSION = "grok 1.0.116 (d45bc0d81417)\n";
const GROK_HELP = `Usage: grok [OPTIONS] [PROMPT] [COMMAND]

Arguments:
  [PROMPT]  Initial prompt for the interactive session

Options:
      --allow, --allowedTools <RULE>
          Permission allow rule (compat alias: --allowedTools)
      --always-approve, --yolo
          Auto-approve all tool executions
      --deny, --disallowedTools <RULE>
          Permission deny rule (compat alias: --disallowedTools)
      --disable-web-search
          Disable web search and web fetch tools
      --max-turns <N>
          Maximum number of agent turns
      --no-memory
          Disable memory
      --output-format <OUTPUT_FORMAT>
          Output format for headless runs [possible values: plain, json, streaming-json, streaming-messages-json]
      --permission-mode <MODE>
          Permission mode [possible values: default, acceptEdits, auto, dontAsk, bypassPermissions, plan]
      --prompt-file <PATH>
          Single-turn prompt from a file
      --sandbox <PROFILE>
          Sandbox profile for filesystem and network access [env: GROK_SANDBOX=] [possible values: off, workspace, devbox, read-only, strict]
      --tools <TOOLS>
          Built-in tools to allow (comma-separated)
  -h, --help
          Print help (see a summary with \`-h\`)
  -V, --version
          Print version
`;

const AGY_VERSION = "1.5.29\n";
/** Verbatim top-level `agy --help` (Antigravity CLI 1.5.9, Go flag style). */
const AGY_HELP = `Usage of agy:
  --add-dir                       Add a directory to the workspace (repeatable) (default [])
  --agent                         Agent for the current CLI session
  -c                              Short alias for --continue
  --continue                      Continue the most recent conversation
  --conversation                  Resume a previous conversation by ID
  --dangerously-skip-permissions  Auto-approve all tool permission requests without prompting
  --disable-slash-commands        Disable slash command and skill expansion in print mode
  --effort                        Reasoning effort for the current CLI session (low|medium|high|xhigh|max)
  -i                              Short alias for --prompt-interactive
  --input-format                  Input format for print mode (text, stream-json). stream-json reads one NDJSON message per line from stdin and runs a turn for each; it requires --output-format stream-json (default text)
  --json-schema                   Optional JSON schema string or path to a schema file to enforce structured output (for stream-json, only applicable to the final result)
  --log-file                      Override CLI log file path
  --mode                          Set the agent execution mode for this session (accept-edits, auto, plan)
  --model                         Model for the current CLI session
  --new-project                   Create a new project for this session
  --output-format                 Output format for print mode (text, json, stream-json) (default text)
  -p                              Short alias for --print
  --print                         Run a single prompt non-interactively and print the response
  --print-timeout                 Optional time limit for print mode; 0 waits until the turn completes (default 0s)
  --project                       Project ID or project name for the current CLI session
  --prompt                        Alias for --print
  --prompt-interactive            Run an initial prompt interactively and continue the session
  --remote-agent                  Run this session's conversations using remote agents; --project then names a remote project by ID or name, otherwise they open in this machine's default remote project
  --remote-control                Create a remote connection for the CLI session on start up
  --sandbox                       Run in a sandbox with terminal restrictions enabled
  --settings                      Settings for this session only, never saved: a JSON object of settings.json keys, inline or as a file path

Available subcommands:
  acp             Start the Agent Client Protocol (ACP) stdio server
  agent           List available agents
  mcp             Manage MCP servers (add, remove, list, enable, disable)
`;

const OPENCODE_VERSION = "opencode v2.2.6\n";
/** `opencode run --help`, the run subcommand OpenCode documents its permission flag on (yargs output shape). */
const OPENCODE_RUN_HELP = `opencode run [message..]

run opencode with a message

Positionals:
  message message to send [array] [default: []]

Options:
  -h, --help show help [boolean]
  -v, --version show version number [boolean]
  --print-logs print logs to stderr [boolean]
  --log-level log level [string] [choices: "DEBUG", "INFO", "WARN", "ERROR"]
  --pure run without external plugins [boolean]
  -c, --continue continue the last session [boolean]
  -s, --session session id to continue [string]
  -m, --model model to use in the format of provider/model [string]
  --agent agent to use [string]
  --format format: default (formatted) or json (raw JSON events)
  [string] [choices: "default", "json"] [default: "default"]
  --title title for the session (uses truncated prompt if no value provided) [string]
  --thinking show thinking blocks [boolean]
  -i, --interactive run in direct interactive footer mode [boolean] [default: false]
  --auto auto-approve permissions that are not explicitly denied (dangerous!)
  [boolean] [default: false]
`;

function supported(cli: CliPermissionCli, preset: "auto" | "bypass") {
  const mapping = CLI_PERMISSION_MAP[cli][preset];
  if (!mapping.supported) throw new Error(`${cli}/${preset} is unsupported`);
  return mapping as Extract<CliPresetMapping, { supported: true }>;
}

function bypassConsent(cli: CliPermissionCli, capabilities: CliPermissionCapabilities) {
  const version = String(capabilities.version ?? "");
  const fingerprint = bypassCapabilityFingerprint(cli, version, supported(cli, "bypass").args);
  return acceptBypassTerms({
    cli, cliVersion: version, capabilityFingerprint: fingerprint, termsVersion: CLI_BYPASS_TERMS_VERSION,
    affirmative: true, now: at,
  });
}

describe("CLI capability probe parser (#525, Slice 2)", () => {
  it("builds the probe commands for all five CLIs, and none for a CLI outside the table", () => {
    expect(CLI_PERMISSION_CLIS).toEqual(["claude", "codex", "grok", "agy", "opencode"]);
    for (const cli of ["claude", "grok", "agy"] as const) {
      expect(buildProbeArgs(cli)).toEqual({ version: ["--version"], help: ["--help"] });
    }
    // Solum starts `codex exec`, and only its own help says what that takes.
    expect(buildProbeArgs("codex")).toEqual({ version: ["--version"], help: ["exec", "--help"] });
    // OpenCode's run flags are only on `run --help`, not the top-level help.
    expect(buildProbeArgs("opencode")).toEqual({ version: ["--version"], help: ["run", "--help"] });
    for (const unknown of ["", "claude-code", "CLAUDE", "__proto__", "constructor", "toString"]) {
      expect(buildProbeArgs(unknown), unknown).toBeNull();
    }
    // Each call returns its own arrays, so a caller cannot change the next probe.
    const first = buildProbeArgs("claude")!;
    (first.help as string[]).push("--bogus");
    expect(buildProbeArgs("claude")).toEqual({ version: ["--version"], help: ["--help"] });
  });

  it("parses each CLI's documented version line and refuses everything else", () => {
    expect(parseCliVersion("claude", CLAUDE_VERSION)).toBe("2.1.197");
    expect(parseCliVersion("codex", CODEX_VERSION)).toBe("0.163.0");
    expect(parseCliVersion("grok", GROK_VERSION)).toBe("1.0.116");
    expect(parseCliVersion("agy", AGY_VERSION)).toBe("1.5.29");
    expect(parseCliVersion("opencode", OPENCODE_VERSION)).toBe("2.2.6");
    // Variants the CLIs have printed: grok's channel tag, OpenCode 1.x's bare number, a bare `v`.
    expect(parseCliVersion("grok", "grok 1.0.0 (3cd0d0cbce) [stable]\n")).toBe("1.0.0");
    expect(parseCliVersion("grok", "grok 1.0.116")).toBe("1.0.116");
    expect(parseCliVersion("opencode", "1.19.4\n")).toBe("1.19.4");
    expect(parseCliVersion("opencode", "v2.1.4\n")).toBe("2.1.4");
    expect(parseCliVersion("opencode", "opencode 2.0.0\n")).toBe("2.0.0");
    // ANSI colour around the line is stripped before matching.
    expect(parseCliVersion("claude", "\u001b[32m2.1.197 (Claude Code)\u001b[0m\n")).toBe("2.1.197");
    // Another program's line, a line without the CLI's name, multi-line output, or prose is not a version.
    expect(parseCliVersion("claude", CODEX_VERSION)).toBeNull();
    expect(parseCliVersion("claude", "2.1.197")).toBeNull();
    expect(parseCliVersion("codex", "0.163.0")).toBeNull();
    expect(parseCliVersion("codex", "codex 0.163.0")).toBeNull();
    expect(parseCliVersion("grok", "1.0.116")).toBeNull();
    expect(parseCliVersion("agy", "agy version 1.5.14 (linux)")).toBeNull();
    expect(parseCliVersion("opencode", "opencode/2.2.6")).toBeNull();
    expect(parseCliVersion("claude", "2.1.197 (Claude Code)\n2.1.197 (Claude Code)\n")).toBeNull();
    expect(parseCliVersion("claude", "error: unknown option '--version'\n")).toBeNull();
    for (const empty of ["", "   \n", null, undefined, 42, {}, []]) {
      expect(parseCliVersion("claude", empty)).toBeNull();
    }
    expect(parseCliVersion("not-a-cli", CLAUDE_VERSION)).toBeNull();
  });

  it("parses Claude's commander help: declared flags and choices wrapped across lines", () => {
    const capabilities = parseCliCapabilities("claude", { versionOutput: CLAUDE_VERSION, helpOutput: CLAUDE_HELP });
    expect(capabilities.version).toBe("2.1.197");
    expect(capabilities.flags).toEqual(expect.arrayContaining([
      "--permission-mode", "--tools", "--print", "--output-format", "--dangerously-skip-permissions",
      "--allow-dangerously-skip-permissions", "--add-dir", "--allowedTools", "--allowed-tools", "--append-system-prompt",
    ]));
    expect(capabilities.accepts).toEqual(expect.arrayContaining([
      "auto", "bypassPermissions", "dontAsk", "default", "acceptEdits", "plan", "text", "json", "stream-json",
    ]));
    // Wrapped prose mentioning `--append-system-prompt[-file]` or an option-like alias is not a declaration.
    expect(capabilities.flags).not.toContain("--append-system-prompt[-file]");
    expect(capabilities.flags).not.toContain("--plugin-dir.");
    expect(flagsOf(capabilities).filter((flag) => flag === "--append-system-prompt")).toHaveLength(1);
    expect(capabilities.accepts).not.toContain("yolo");
  });

  it("parses Codex's clap help: possible-values brackets and the Possible values bullet list", () => {
    const capabilities = parseCliCapabilities("codex", { versionOutput: CODEX_VERSION, helpOutput: CODEX_HELP });
    expect(capabilities.version).toBe("0.163.0");
    expect(capabilities.flags).toEqual(expect.arrayContaining([
      "--sandbox", "--approve-for-me", "--dangerously-bypass-approvals-and-sandbox", "--ask-for-approval",
      "--config", "--help", "--version",
    ]));
    expect(capabilities.accepts).toEqual(expect.arrayContaining([
      "read-only", "workspace-write", "danger-full-access", "on-request", "never",
    ]));
    // The `Commands:` section above Options is not read as flags.
    expect(capabilities.flags).not.toContain("--exec");
  });

  it("parses Grok's clap help: permission modes and sandbox profiles", () => {
    const capabilities = parseCliCapabilities("grok", { versionOutput: GROK_VERSION, helpOutput: GROK_HELP });
    expect(capabilities.version).toBe("1.0.116");
    expect(capabilities.flags).toEqual(expect.arrayContaining([
      "--permission-mode", "--sandbox", "--allow", "--deny", "--max-turns", "--output-format", "--tools",
    ]));
    expect(capabilities.accepts).toEqual(expect.arrayContaining([
      "default", "acceptEdits", "auto", "dontAsk", "bypassPermissions", "plan",
      "off", "workspace", "devbox", "read-only", "strict",
    ]));
    // `--always-approve, --yolo` declares both long names.
    expect(capabilities.flags).toEqual(expect.arrayContaining(["--always-approve", "--yolo"]));
    // Grok's help also writes the list inline in prose with backticks and a trailing default note.
    const proseHelp = "Options:\n      --permission-mode <MODE>\n          Permission mode — possible values: `default`, `acceptEdits`, `auto`, `dontAsk`, `bypassPermissions`, `plan` [default: default]\n";
    expect(parseCliCapabilities("grok", { helpOutput: proseHelp }).accepts)
      .toEqual(["default", "acceptEdits", "auto", "dontAsk", "bypassPermissions", "plan"]);
  });

  it("parses agy's Go-flag help: flags and the mode, effort and format lists written in prose", () => {
    const capabilities = parseCliCapabilities("agy", { versionOutput: AGY_VERSION, helpOutput: AGY_HELP });
    expect(capabilities.version).toBe("1.5.29");
    expect(capabilities.flags).toEqual(expect.arrayContaining([
      "--sandbox", "--settings", "--dangerously-skip-permissions", "--mode", "--model", "--effort", "--print",
    ]));
    expect(capabilities.accepts).toEqual(expect.arrayContaining([
      "accept-edits", "auto", "plan", "low", "medium", "high", "xhigh", "max", "text", "json", "stream-json",
    ]));
    // Prose parentheses such as `(repeatable)`, `(default text)` or `(add, remove, list, enable, disable)` from the
    // subcommands section are not accepted values.
    for (const prose of ["repeatable", "default", "add", "remove", "list", "enable", "disable"]) {
      expect(capabilities.accepts).not.toContain(prose);
    }
    // `agy --help` does not document the settings.json value `proceed-in-sandbox`, so it must not be reported.
    expect(capabilities.accepts).not.toContain("proceed-in-sandbox");
    // `-c`/`-p`/`-i` as short aliases are not long flags, and no subcommand became a flag.
    expect(capabilities.flags).not.toContain("-c");
    expect(capabilities.flags).not.toContain("--acp");
  });

  it("parses OpenCode's run help: --auto, and never the hidden bypass aliases", () => {
    const capabilities = parseCliCapabilities("opencode", { versionOutput: OPENCODE_VERSION, helpOutput: OPENCODE_RUN_HELP });
    expect(capabilities.version).toBe("2.2.6");
    expect(capabilities.flags).toEqual(expect.arrayContaining([
      "--auto", "--format", "--model", "--agent", "--session", "--continue", "--help",
    ]));
    expect(capabilities.accepts).toEqual(expect.arrayContaining(["default", "json", "DEBUG", "INFO", "WARN", "ERROR"]));
    // OpenCode's hidden `--yolo` / `--dangerously-skip-permissions` are not in its help, so they are not reported.
    expect(capabilities.flags).not.toContain("--yolo");
    expect(capabilities.flags).not.toContain("--dangerously-skip-permissions");
    expect(capabilities.accepts).not.toContain("default: false");
  });

  it("returns empty capabilities for empty, failed, broken or option-less output", () => {
    for (const broken of [null, undefined, "", "   \n", 42, [], {}, { helpOutput: null }, { helpOutput: 7 }]) {
      expect(parseCliCapabilities("claude", broken as never)).toEqual({ version: null, flags: [], accepts: [] });
    }
    // An error printed instead of help has no option section.
    const errorText = "error: unknown option '--permission-mode'\nTry 'claude --help' for more information.\n";
    expect(parseCliCapabilities("claude", { versionOutput: "Error: boom", helpOutput: errorText }))
      .toEqual({ version: null, flags: [], accepts: [] });
    // Option-looking lines with no section header are not treated as help.
    const noHeader = "  --permission-mode <mode>\n  (choices: \"auto\", \"bypassPermissions\")\n";
    expect(parseCliCapabilities("claude", { helpOutput: noHeader }).flags).toEqual([]);
    // Flags mentioned only in prose are not declarations.
    const proseOnly = "Options:\n  Use --permission-mode with auto or bypassPermissions to choose.\n";
    expect(parseCliCapabilities("claude", { helpOutput: proseOnly })).toEqual({ version: null, flags: [], accepts: [] });
    // agy needs its own anchor: an `Options:` header alone is not agy help.
    expect(parseCliCapabilities("agy", { helpOutput: "Options:\n  --sandbox  Run sandboxed\n" }).flags).toEqual([]);
    // Unknown CLI: nothing is parsed even from valid output of another CLI.
    for (const unknown of ["", "gemini", "__proto__", "constructor"]) {
      expect(parseCliCapabilities(unknown, { versionOutput: CLAUDE_VERSION, helpOutput: CLAUDE_HELP }))
        .toEqual({ version: null, flags: [], accepts: [] });
    }
    expect(emptyCliCapabilities()).toEqual({ version: null, flags: [], accepts: [] });
  });

  it("keeps a valid version when only help is broken, and keeps help when only version is broken", () => {
    const versionOnly = parseCliCapabilities("claude", { versionOutput: CLAUDE_VERSION, helpOutput: "not help" });
    expect(versionOnly).toEqual({ version: "2.1.197", flags: [], accepts: [] });
    const helpOnly = parseCliCapabilities("claude", { versionOutput: "garbage", helpOutput: CLAUDE_HELP });
    expect(helpOnly.version).toBeNull();
    expect(helpOnly.flags).toContain("--permission-mode");
    expect(helpOnly.accepts).toContain("auto");
  });

  it("reads ANSI-coloured help, drops control characters, caps oversize text and never throws", () => {
    const coloured = CLAUDE_HELP.replace(/^(\s*)(--permission-mode.*)$/m, "$1\u001b[36m$2\u001b[0m")
      .replace("Options:", "\u001b[1mOptions:\u001b[0m");
    const capabilities = parseCliCapabilities("claude", { versionOutput: CLAUDE_VERSION, helpOutput: coloured });
    expect(capabilities.flags).toContain("--permission-mode");
    expect(capabilities.accepts).toContain("auto");

    const noisy = "Options:\n\u0000 --permission-mode Permission mode (choices: \"auto\")\n";
    expect(parseCliCapabilities("claude", { helpOutput: noisy }).flags).toContain("--permission-mode");

    // Oversized output is cut at the cap; it must not throw or report anything undeclared.
    const huge = CLAUDE_HELP + "\n" + "x".repeat(CLI_PROBE_HELP_MAX_LENGTH);
    const capped = parseCliCapabilities("claude", { versionOutput: CLAUDE_VERSION, helpOutput: huge });
    expect(capped.flags).toContain("--permission-mode");
    expect(flagsOf(capped).every((flag) => flag.startsWith("--") && flag.length < 64)).toBe(true);
  });

  it("dedupes flags and values, and never turns a longer flag into a shorter one", () => {
    const help = [
      "Options:",
      " --permission-mode Permission mode to use for the session (choices: \"auto\", \"bypassPermissions\")",
      " --permission-mode Duplicate declaration (choices: \"auto\")",
      " --allow-dangerously-skip-permissions Enable bypassing all permission checks as an option",
      " --sandbox-read Read-only sandbox profile [possible values: on, off]",
      "",
    ].join("\n");
    const capabilities = parseCliCapabilities("claude", { helpOutput: help });
    expect(flagsOf(capabilities).filter((flag) => flag === "--permission-mode")).toHaveLength(1);
    expect(acceptsOf(capabilities).filter((value) => value === "auto")).toHaveLength(1);
    expect(capabilities.flags).not.toContain("--dangerously-skip-permissions");
    expect(capabilities.flags).not.toContain("--sandbox");
    // An agy help that only declares `--allow-dangerously-skip-permissions` does not verify its Bypass flag.
    const agyTrap = "Usage of agy:\n  --allow-dangerously-skip-permissions  Enable bypassing as an option\n";
    const trapped = parseCliCapabilities("agy", { versionOutput: AGY_VERSION, helpOutput: agyTrap });
    expect(trapped.flags).toEqual(["--allow-dangerously-skip-permissions"]);
    const resolution = resolveCliPermission({ cli: "agy", preset: "bypass", path: "chat", capabilities: trapped, consent: bypassConsent("agy", trapped) });
    expect(resolution).toMatchObject({ effective: "manual", downgraded: true, downgradeReason: "capability_unverified" });
    expect((resolution as { capabilityProblems?: string[] }).capabilityProblems)
      .toContain("The installed CLI does not advertise --dangerously-skip-permissions.");
    // A Grok help declaring only `--sandbox-read` does not verify `--sandbox`.
    const grokTrap = parseCliCapabilities("grok", {
      versionOutput: GROK_VERSION,
      helpOutput: "Options:\n      --sandbox-read <PROFILE>\n          Sandbox [possible values: off, workspace]\n" +
        "      --permission-mode <MODE>\n          Mode [possible values: auto, bypassPermissions]\n",
    });
    expect(grokTrap.flags).toEqual(["--sandbox-read", "--permission-mode"]);
    expect(resolveCliPermission({ cli: "grok", preset: "auto", path: "chat", capabilities: grokTrap }))
      .toMatchObject({ effective: "manual", downgradeReason: "capability_unverified" });
  });

  it("fails closed to Manual when the installed CLI does not declare a required flag", () => {
    const noPermissionMode = CLAUDE_HELP.replace(/ --permission-mode Permission mode[\s\S]*?"plan"\)\n/, "");
    expect(noPermissionMode).not.toContain("--permission-mode");
    const capabilities = parseCliCapabilities("claude", { versionOutput: CLAUDE_VERSION, helpOutput: noPermissionMode });
    expect(capabilities.flags).not.toContain("--permission-mode");
    const auto = resolveCliPermission({ cli: "claude", preset: "auto", path: "chat", capabilities });
    expect(auto).toMatchObject({ ok: true, effective: "manual", downgraded: true, downgradeReason: "capability_unverified" });
    expect((auto as { capabilityProblems?: string[] }).capabilityProblems)
      .toContain("The installed CLI does not advertise --permission-mode.");
    const bypass = resolveCliPermission({ cli: "claude", preset: "bypass", path: "chat", capabilities, consent: bypassConsent("claude", capabilities) });
    expect(bypass).toMatchObject({ effective: "manual", downgradeReason: "capability_unverified" });
  });

  it("fails closed to Manual when the documented values do not include the one a preset needs", () => {
    const choices = CLAUDE_HELP.replace(
      /\(choices: "acceptEdits", "auto",\n "bypassPermissions", "default",\n "dontAsk", "plan"\)/,
      "(choices: \"auto\", \"default\")",
    );
    expect(choices).not.toContain("bypassPermissions");
    const capabilities = parseCliCapabilities("claude", { versionOutput: CLAUDE_VERSION, helpOutput: choices });
    expect(capabilities.accepts).toContain("auto");
    expect(capabilities.accepts).not.toContain("bypassPermissions");
    expect(resolveCliPermission({ cli: "claude", preset: "auto", path: "chat", capabilities }))
      .toMatchObject({ effective: "auto", args: ["--permission-mode", "auto"] });
    const bypass = resolveCliPermission({ cli: "claude", preset: "bypass", path: "chat", capabilities, consent: bypassConsent("claude", capabilities) });
    expect(bypass).toMatchObject({ effective: "manual", downgraded: true, downgradeReason: "capability_unverified" });
    expect((bypass as { capabilityProblems?: string[] }).capabilityProblems)
      .toContain("The installed CLI does not confirm \"bypassPermissions\".");
  });

  it("resolves verified Auto and Bypass end to end for Claude, Codex and Grok", () => {
    const probes = {
      claude: parseCliCapabilities("claude", { versionOutput: CLAUDE_VERSION, helpOutput: CLAUDE_HELP }),
      codex: parseCliCapabilities("codex", { versionOutput: CODEX_VERSION, helpOutput: CODEX_HELP }),
      grok: parseCliCapabilities("grok", { versionOutput: GROK_VERSION, helpOutput: GROK_HELP }),
    } as const;

    expect(resolveCliPermission({ cli: "claude", preset: "auto", path: "chat", capabilities: probes.claude }))
      .toMatchObject({ ok: true, effective: "auto", downgraded: false, args: ["--permission-mode", "auto"] });
    expect(resolveCliPermission({ cli: "codex", preset: "auto", path: "chat", capabilities: probes.codex }))
      .toMatchObject({ ok: true, effective: "auto", args: ["--approve-for-me"] });
    expect(resolveCliPermission({ cli: "grok", preset: "auto", path: "chat", capabilities: probes.grok }))
      .toMatchObject({ ok: true, effective: "auto", args: ["--sandbox", "workspace", "--permission-mode", "auto"] });

    expect(resolveCliPermission({
      cli: "claude", preset: "bypass", path: "chat", capabilities: probes.claude,
      consent: bypassConsent("claude", probes.claude),
    })).toMatchObject({ ok: true, effective: "bypass", args: ["--permission-mode", "bypassPermissions"] });
    expect(resolveCliPermission({
      cli: "codex", preset: "bypass", path: "chat", capabilities: probes.codex,
      consent: bypassConsent("codex", probes.codex),
    })).toMatchObject({ ok: true, effective: "bypass", args: ["--dangerously-bypass-approvals-and-sandbox"] });
    expect(resolveCliPermission({
      cli: "grok", preset: "bypass", path: "chat", capabilities: probes.grok,
      consent: bypassConsent("grok", probes.grok),
    })).toMatchObject({ ok: true, effective: "bypass", args: ["--sandbox", "off", "--permission-mode", "bypassPermissions"] });

    // A verified probe still needs the explicit versioned consent for Bypass.
    expect(resolveCliPermission({ cli: "claude", preset: "bypass", path: "chat", capabilities: probes.claude }))
      .toMatchObject({ effective: "manual", downgraded: true, downgradeReason: "bypass_consent_required" });
    // And Bypass is never inherited by an unattended path, even when everything verifies.
    for (const path of ["background", "scheduler", "messenger", "external_agent", "unknown"]) {
      expect(resolveCliPermission({
        cli: "claude", preset: "bypass", path, capabilities: probes.claude, consent: bypassConsent("claude", probes.claude),
      })).toMatchObject({ effective: "manual", downgradeReason: "unattended_path" });
    }
  });

  it("keeps agy Auto unverified until its help documents proceed-in-sandbox, while Bypass verifies", () => {
    const capabilities = parseCliCapabilities("agy", { versionOutput: AGY_VERSION, helpOutput: AGY_HELP });
    const auto = resolveCliPermission({ cli: "agy", preset: "auto", path: "chat", capabilities });
    expect(auto).toMatchObject({ ok: true, effective: "manual", downgraded: true, downgradeReason: "capability_unverified" });
    expect((auto as { capabilityProblems?: string[] }).capabilityProblems)
      .toEqual(expect.arrayContaining(["The installed CLI does not confirm \"proceed-in-sandbox\"."]));
    expect((auto as { capabilityProblems?: string[] }).capabilityProblems).not.toContain("The installed CLI does not confirm \"auto\"");

    expect(resolveCliPermission({
      cli: "agy", preset: "bypass", path: "chat", capabilities, consent: bypassConsent("agy", capabilities),
    })).toMatchObject({ ok: true, effective: "bypass", args: ["--dangerously-skip-permissions"] });

    // When a help text documents proceed-in-sandbox as an accepted value in agy's `(a, b, c)` form, Auto verifies.
    const futureHelp = AGY_HELP.replace(
      "  --sandbox                       Run in a sandbox with terminal restrictions enabled\n",
      "  --sandbox                       Run in a sandbox with terminal restrictions enabled\n" +
      "  --tool-permission               Global tool permission preset (strict, request-review, proceed-in-sandbox, always-proceed)\n",
    );
    const future = parseCliCapabilities("agy", { versionOutput: AGY_VERSION, helpOutput: futureHelp });
    expect(future.accepts).toContain("proceed-in-sandbox");
    expect(resolveCliPermission({ cli: "agy", preset: "auto", path: "chat", capabilities: future }))
      .toMatchObject({ ok: true, effective: "auto", downgraded: false });
  });

  it("keeps OpenCode Bypass unsupported even when the probe verifies Auto", () => {
    const capabilities = parseCliCapabilities("opencode", { versionOutput: OPENCODE_VERSION, helpOutput: OPENCODE_RUN_HELP });
    expect(resolveCliPermission({ cli: "opencode", preset: "auto", path: "chat", capabilities }))
      .toMatchObject({ ok: true, effective: "auto", downgraded: false, args: ["--auto"] });
    const bypass = resolveCliPermission({ cli: "opencode", preset: "bypass", path: "chat", capabilities });
    expect(bypass).toMatchObject({ ok: true, effective: "manual", downgraded: true, downgradeReason: "unsupported", args: [] });
    expect((bypass as { capabilityProblems?: string[] }).capabilityProblems).toBeUndefined();
    expect(CLI_PERMISSION_MAP.opencode.bypass.supported).toBe(false);
  });

  it("keeps every CLI on Manual for Auto and Bypass when the probe failed or produced empty capabilities", () => {
    const empty = parseCliCapabilities("claude", { versionOutput: null, helpOutput: null });
    expect(empty).toEqual(emptyCliCapabilities());
    for (const cli of CLI_PERMISSION_CLIS) {
      const capabilities = parseCliCapabilities(cli, { versionOutput: "", helpOutput: "" });
      expect(resolveCliPermission({ cli, preset: "auto", path: "chat", capabilities }))
        .toMatchObject({ ok: true, effective: "manual", downgraded: true, downgradeReason: "capability_unverified" });
      if (!CLI_PERMISSION_MAP[cli].bypass.supported) {
        expect(resolveCliPermission({ cli, preset: "bypass", path: "chat", capabilities }))
          .toMatchObject({ ok: true, effective: "manual", downgraded: true, downgradeReason: "unsupported" });
        continue;
      }
      const withVersion = { ...capabilities, version: "1.2.3" };
      expect(resolveCliPermission({ cli, preset: "bypass", path: "chat", capabilities: withVersion, consent: bypassConsent(cli, withVersion) }))
        .toMatchObject({ ok: true, effective: "manual", downgraded: true, downgradeReason: "capability_unverified" });
    }
  });

  it("keeps Bypass unverified when the CLI version is unknown, while Auto still resolves", () => {
    const capabilities = parseCliCapabilities("claude", { helpOutput: CLAUDE_HELP });
    expect(capabilities.version).toBeNull();
    expect(resolveCliPermission({ cli: "claude", preset: "auto", path: "chat", capabilities }))
      .toMatchObject({ ok: true, effective: "auto", downgraded: false });
    const bypass = resolveCliPermission({
      cli: "claude", preset: "bypass", path: "chat", capabilities, consent: bypassConsent("claude", capabilities),
    });
    expect(bypass).toMatchObject({ ok: true, effective: "manual", downgraded: true, downgradeReason: "capability_unverified" });
    expect((bypass as { capabilityProblems?: string[] }).capabilityProblems)
      .toContain("The installed CLI version is unknown.");
  });
});
