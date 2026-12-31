import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildProbeArgs } from "./cliCapabilityProbe.js";
import {
  cliCapabilityFingerprint, CLI_PROBE_TIMEOUT_CAP_MS, CLI_PROBE_TIMEOUT_MS, findCliOnPath, normalizeProbeCapabilities,
  probeCliCapabilities, type CliProbeCommandOptions, type CliProbeOutcome,
} from "./cliPermissionProbe.js";
import { ending, runnable } from "../../../../scripts/testing/stand-in.mjs";

const CLAUDE_VERSION = "2.1.197 (Claude Code)\n";
const CLAUDE_HELP = `Usage: claude [options]

Options:
 --permission-mode <mode> Permission mode (choices: "acceptEdits", "auto", "bypassPermissions", "default", "dontAsk", "plan")
 --tools <tools...> Specify the list of available tools
`;

const dirs: string[] = [];
function binDir(scripts: Record<string, string>, mode = 0o755): string {
  const dir = mkdtempSync(join(tmpdir(), "solum-cli-probe-"));
  dirs.push(dir);
  for (const [name, body] of Object.entries(scripts)) {
    if (mode & 0o111) runnable(join(dir, name), `#!${process.execPath}\n${body}`); else writeFileSync(join(dir, name), body, { mode });
  }
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

describe("CLI capability fingerprint", () => {
  it("depends on the CLI, its version and its flags and accepts, independent of order", () => {
    const base = { version: "1.2.3", flags: ["--b", "--a"], accepts: ["z", "y"] };
    const basePrint = cliCapabilityFingerprint("claude", base);
    expect(basePrint).toMatch(/^[0-9a-f]{16}$/);
    expect(cliCapabilityFingerprint("claude", { version: "1.2.3", flags: ["--a", "--b"], accepts: ["y", "z"] })).toBe(basePrint);
    expect(cliCapabilityFingerprint("codex", base)).not.toBe(basePrint);
    expect(cliCapabilityFingerprint("claude", { ...base, version: "1.2.4" })).not.toBe(basePrint);
    expect(cliCapabilityFingerprint("claude", { ...base, flags: ["--a"] })).not.toBe(basePrint);
    expect(cliCapabilityFingerprint("claude", { ...base, accepts: ["y"] })).not.toBe(basePrint);
    expect(cliCapabilityFingerprint("claude", null)).toBe(cliCapabilityFingerprint("claude", { version: null, flags: [], accepts: [] }));
  });

  it("normalizes capabilities: no control characters, deduped and sorted, bounded version", () => {
    expect(normalizeProbeCapabilities({ version: " 2.1.197\u0000 ", flags: ["--b", "--a", "--b", 7 as unknown as string], accepts: ["auto", "auto", ""] }))
      .toEqual({ version: "2.1.197", flags: ["--a", "--b"], accepts: ["auto"] });
    expect(normalizeProbeCapabilities({ version: "  ", flags: null, accepts: null })).toEqual({ version: null, flags: [], accepts: [] });
    expect(normalizeProbeCapabilities({ version: "9".repeat(120) }).version).toHaveLength(80);
    expect(normalizeProbeCapabilities(undefined)).toEqual({ version: null, flags: [], accepts: [] });
  });
});

describe("probing an installed CLI", () => {
  it("runs --version then --help with the constant argument arrays and parses the capabilities", async () => {
    const calls: { file: string; args: string[]; options: CliProbeCommandOptions }[] = [];
    const place = { home: "/home/me", env: { PATH: "/opt/bin" } };
    const outcome = await probeCliCapabilities("claude", {
      place,
      locate: async () => "/opt/bin/claude",
      run: async (file, args, options) => {
        calls.push({ file, args: [...args], options });
        return args[0] === "--version" ? CLAUDE_VERSION : CLAUDE_HELP;
      },
    });

    expect(outcome).toEqual({
      cli: "claude", status: "ok",
      capabilities: {
        version: "2.1.197", flags: ["--permission-mode", "--tools"],
        accepts: ["acceptEdits", "auto", "bypassPermissions", "default", "dontAsk", "plan"],
      },
    });
    expect(calls.map(({ file, args }) => [file, args])).toEqual([
      ["/opt/bin/claude", [...buildProbeArgs("claude")!.version]],
      ["/opt/bin/claude", [...buildProbeArgs("claude")!.help]],
    ]);
    for (const call of calls) {
      expect(call.options.timeoutMs).toBe(CLI_PROBE_TIMEOUT_MS);
      expect(call.options.cwd).toBe("/home/me");
      expect(call.options.env).toEqual({ PATH: "/opt/bin" });
    }
  });

  it("uses OpenCode's run --help arguments and caps a longer timeout", async () => {
    const seen: { args: string[]; timeoutMs: number }[] = [];
    const outcome = await probeCliCapabilities("opencode", {
      timeoutMs: 99_999,
      locate: async () => "/opt/bin/opencode",
      run: async (_file, args, options) => {
        seen.push({ args: [...args], timeoutMs: options.timeoutMs });
        return args[0] === "--version" ? "opencode v2.2.6\n" : CLAUDE_HELP;
      },
    });
    expect(outcome.status).toBe("ok");
    expect(outcome.capabilities.version).toBe("2.2.6");
    expect(seen).toEqual([
      { args: ["--version"], timeoutMs: CLI_PROBE_TIMEOUT_CAP_MS },
      { args: ["run", "--help"], timeoutMs: CLI_PROBE_TIMEOUT_CAP_MS },
    ]);
  });

  it("reports missing, without running anything, when the executable is not on the CLI's PATH", async () => {
    let ran = false;
    const outcome = await probeCliCapabilities("codex", {
      place: { home: "/home/me", env: { PATH: "" } },
      locate: async () => null,
      run: async () => { ran = true; return ""; },
    });
    expect(outcome).toEqual({ cli: "codex", status: "missing", capabilities: { version: null, flags: [], accepts: [] } });
    expect(ran).toBe(false);
  });

  it("fails closed when a command fails, times out, throws or yields no readable version", async () => {
    const failed: CliProbeOutcome = { cli: "claude", status: "probe_failed", capabilities: { version: null, flags: [], accepts: [] } };

    // --version failed or timed out: --help is never started.
    let helpCalled = false;
    expect(await probeCliCapabilities("claude", {
      locate: async () => "/opt/bin/claude",
      run: async (_file, args) => { if (args[0] === "--help") helpCalled = true; return null; },
    })).toEqual(failed);
    expect(helpCalled).toBe(false);

    // --help failed or timed out.
    expect(await probeCliCapabilities("claude", {
      locate: async () => "/opt/bin/claude",
      run: async (_file, args) => (args[0] === "--version" ? CLAUDE_VERSION : null),
    })).toEqual(failed);

    // A runner that throws.
    expect(await probeCliCapabilities("claude", {
      locate: async () => "/opt/bin/claude",
      run: async () => { throw new Error("spawn failed"); },
    })).toEqual(failed);

    // Output that is not this CLI's version (an error line, another program's text, or nothing at all).
    for (const versionOutput of ["Error: not logged in\n", "something else 1.0.0\n", ""]) {
      expect(await probeCliCapabilities("claude", {
        locate: async () => "/opt/bin/claude",
        run: async (_file, args) => (args[0] === "--version" ? versionOutput : CLAUDE_HELP),
      }), JSON.stringify(versionOutput)).toEqual(failed);
    }

    // A locator that throws is treated as not installed.
    expect(await probeCliCapabilities("claude", { locate: async () => { throw new Error("EACCES"); } })).toEqual({ ...failed, status: "missing" });
  });

  it("refuses an unknown CLI", async () => {
    for (const cli of ["mystery", "constructor", ""]) {
      await expect(probeCliCapabilities(cli, { locate: async () => null })).rejects.toThrow(TypeError);
    }
  });

  it("finds only an executable file on PATH", async () => {
    const executable = binDir({ claude: "" });
    expect(await findCliOnPath("claude", { PATH: executable })).toBe(join(executable, "claude" + ending));
    expect(await findCliOnPath("codex", { PATH: executable })).toBeNull();
    const plain = binDir({ codex: "not executable\n" }, 0o644);
    expect(await findCliOnPath("codex", { PATH: plain })).toBeNull();
    expect(await findCliOnPath("codex", { PATH: [plain, executable].join(delimiter) })).toBeNull();
  });
});

describe("the real probe runner", () => {
  it("runs a fake CLI with --version and --help through execFile and returns only parsed capabilities", async () => {
    const dir = binDir({
      claude: `if (process.argv[2] === "--version") { console.log(${JSON.stringify(CLAUDE_VERSION.trim())}); console.error("SECRET-TOKEN-0123456789"); process.exit(0); }
        console.log(${JSON.stringify(CLAUDE_HELP)});`,
    });
    const outcome = await probeCliCapabilities("claude", { place: { home: dir, env: { PATH: dir } }, timeoutMs: 2_000 });
    expect(outcome.status).toBe("ok");
    expect(outcome.capabilities.version).toBe("2.1.197");
    expect(outcome.capabilities.flags).toContain("--permission-mode");
    expect(outcome.capabilities.accepts).toContain("bypassPermissions");
    // stderr and raw output never appear in the outcome.
    expect(JSON.stringify(outcome)).not.toContain("SECRET-TOKEN");
    expect(JSON.stringify(outcome)).not.toContain("Usage: claude");
  });

  it("kills a CLI that hangs past the timeout and treats a non-zero exit as probe_failed", async () => {
    const dir = binDir({
      claude: "setTimeout(() => {}, 10_000);",
      codex: "console.log('codex-cli 0.163.0'); process.exit(3);",
    });
    const place = { home: dir, env: { PATH: dir } };
    const started = Date.now();
    expect(await probeCliCapabilities("claude", { place, timeoutMs: 150 }))
      .toEqual({ cli: "claude", status: "probe_failed", capabilities: { version: null, flags: [], accepts: [] } });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(await probeCliCapabilities("codex", { place, timeoutMs: 2_000 }))
      .toEqual({ cli: "codex", status: "probe_failed", capabilities: { version: null, flags: [], accepts: [] } });
    expect(await probeCliCapabilities("grok", { place, timeoutMs: 2_000 }))
      .toEqual({ cli: "grok", status: "missing", capabilities: { version: null, flags: [], accepts: [] } });
  });
});
