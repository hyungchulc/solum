import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { detectOnboardingConnections, installFrom } from "./connections.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-onboarding-"));
  vi.stubEnv("PATH", dir);
  vi.stubEnv("OLLAMA_HOST", "127.0.0.1:9");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

function install(command: string, script: string) {
  writeFileSync(join(dir, command), `#!${process.execPath}\n${script}`);
  runnable(join(dir, command));
}

const GROK_HELP = `Usage: grok [OPTIONS] [PROMPT] [COMMAND]

Commands:
  login     Sign in
  logout    Sign out
  models    List available models
  agent     Run as an agent

Options:
      --no-memory                 Disable memory
      --prompt-file <PATH>        Prompt from a file
      --output-format <FORMAT>    Output format
      --verbatim                  Verbatim prompt
      --tools <TOOLS>             Tools to allow
      --disallowed-tools <TOOLS>  Tools to remove
      --deny <RULE>               Deny rule
      --no-subagents              No subagents
      --no-plan                   No plan
      --disable-web-search        No web search
      --max-turns <N>             Max turns
      --sandbox <PROFILE>         Sandbox
      --permission-mode <MODE>    Permission mode`;

describe("detectOnboardingConnections", () => {
  it("finds an installed CLI without asking it to sign in", async () => {
    const asked = join(dir, "asked");
    install("claude", `require("node:fs").writeFileSync(${JSON.stringify(asked)}, "yes"); process.exit(0);`);
    const found = await detectOnboardingConnections({ inboxOpen: false });
    expect(found.signInChecked).toBe(false);
    expect(found.clis.find((cli) => cli.id === "claude")).toMatchObject({ installed: true, runnable: true, signedIn: null });
    expect(() => statSync(asked)).toThrow();
  });

  it("asks an installed CLI for its own sign-in status and never reads what it prints", async () => {
    install("claude", 'console.log("owner@example.com"); process.exit(0);');
    install("codex", "process.exit(1);");
    install("grok", `const a = process.argv.slice(2);
      if (a[0] === "--version" || a[0] === "--no-auto-update") { console.log("grok 1.0.122 (abc) [stable]"); process.exit(0); }
      if (a[0] === "--help") { console.log(${JSON.stringify(GROK_HELP)}); process.exit(0); }
      if (a[0] === "models") { console.log("You are logged in with owner@example.com"); process.exit(0); }
      throw Error("no prompt");`);
    install("agy", 'process.exit(process.argv.slice(2).join(" ") === "login --status" ? 0 : 7);');
    install("opencode", "process.exit(0);");
    const found = await detectOnboardingConnections({ inboxOpen: false, checkSignIn: true });
    expect(found.clis.find((cli) => cli.id === "claude")).toMatchObject({
      installed: true, runnable: true, signedIn: true, note: "Claude Code is signed in.",
    });
    expect(found.clis.find((cli) => cli.id === "codex")).toMatchObject({
      installed: true, runnable: true, signedIn: false,
      note: 'Codex is not signed in. Run "codex" in a terminal and sign in there.',
    });
    expect(found.clis.find((cli) => cli.id === "grok")).toMatchObject({
      installed: true, runnable: true, signedIn: true, note: "Grok CLI is signed in.", compatibility: "compatible",
    });
    expect(found.clis.find((cli) => cli.id === "agy")).toMatchObject({
      installed: true, runnable: true, signedIn: true, note: "Antigravity CLI is signed in.",
    });
    const opencode = found.clis.filter((cli) => cli.id.startsWith("opencode/"));
    expect(opencode).toHaveLength(8);
    expect(opencode.every((cli) => cli.installed && cli.runnable && cli.signedIn === null && cli.name.endsWith("(OpenCode)") && cli.note.startsWith("Free through OpenCode 2"))).toBe(true);
    expect(opencode.filter((cli) => cli.note.includes("may be used to improve")).map((cli) => cli.id)).toEqual(["opencode/big-pickle", "opencode/tidepool-alpha-free", "opencode/iceman-free", "opencode/flint-v1.1-free"]);
    expect(JSON.stringify(found)).not.toMatch(/owner@example.com|token|password/i);
    expect(found.ollama).toMatchObject({ installed: false, running: false });
    expect(found.agents.map((agent) => agent.id)).toEqual(["grok-bot", "pickle", "muse", "dots", "other"]);
    expect(found.agents.find((agent) => agent.id === "dots")).toMatchObject({ available: false, connected: false });
    expect(found.agents.find((agent) => agent.id === "grok-bot")).toMatchObject({ connected: false });
    expect(found).not.toHaveProperty("mcpUrl");
  });

  it("can explicitly verify installed but unchecked Grok without assuming signed-in status",async()=>{
    install("grok",`const a=process.argv.slice(2);
      if(a[0]==="--version"||a[0]==="--no-auto-update"){console.log("grok 1.0.122 (abc) [stable]");process.exit(0);}
      if(a[0]==="--help"){console.log(${JSON.stringify(GROK_HELP)});process.exit(0);}
      if(a[0]==="models"){console.log("something unknown");process.exit(0);}
      throw Error("no login or prompt");`);
    const passive=await detectOnboardingConnections({inboxOpen:false});
    expect(passive.clis.find(cli=>cli.id==="grok")).toMatchObject({installed:true,runnable:false,compatibility:"unchecked",signedIn:null});
    const checked=await detectOnboardingConnections({inboxOpen:false,checkSignIn:true});
    expect(checked.clis.find(cli=>cli.id==="grok")).toMatchObject({installed:true,runnable:true,compatibility:"compatible",signedIn:null});
  });
  it("treats an inbox place as configured until the agent has an active token and has been seen", async () => {
    const found = await detectOnboardingConnections({
      inboxOpen: true,
      inboxAgents: [
        { kind: "pickle", token: "active" },
        { kind: "muse", token: "revoked", lastSeenAt: "2026-12-29T00:00:00.000Z" },
        { kind: "other", token: "active", lastSeenAt: "2026-12-29T00:00:00.000Z" },
      ],
    });
    expect(found.inboxOpen).toBe(true);
    expect(found.agents.find((agent) => agent.id === "pickle")).toMatchObject({ configured: true, connected: false });
    expect(found.agents.find((agent) => agent.id === "muse")).toMatchObject({ configured: true, connected: false });
    const seen = await detectOnboardingConnections({
      inboxOpen: true,
      inboxAgents: [{ kind: "pickle", token: "active", lastSeenAt: new Date().toISOString() }],
    });
    expect(seen.agents.find((agent) => agent.id === "pickle")).toMatchObject({ configured: true, connected: true });
    const closed = await detectOnboardingConnections({ inboxOpen: false, inboxAgents: [{ kind: "pickle", token: "active", lastSeenAt: "2026-12-29T00:00:00.000Z" }] });
    expect(closed.agents.find((agent) => agent.id === "pickle")).toMatchObject({ configured: true, connected: false, previouslySeen: true });
    expect(found.clis.every((cli) => !cli.installed)).toBe(true);
  });

  it("treats a running Ollama with no model as running", async () => {
    install("ollama", "process.exit(0);");
    let calls = 0;
    const server: Server = createServer((_req, res) => {
      calls++;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ models: [] }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    vi.stubEnv("OLLAMA_HOST", `127.0.0.1:${(server.address() as AddressInfo).port}`);
    try {
      const unchecked = await detectOnboardingConnections({ inboxOpen: false });
      expect(unchecked.ollama).toMatchObject({ installed: true, running: false, modelCount: 0, note: "Installed. Running state has not been checked." });
      expect(calls).toBe(0);
      const found = await detectOnboardingConnections({ inboxOpen: false, checkSignIn: true });
      expect(calls).toBe(1);
      expect(found.ollama).toMatchObject({
        installed: true, running: true, modelCount: 0, note: "Running, but no model is downloaded yet.",
      });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});

it("gives each AI on Windows its maker's page, a sign-in where it has one, and the site of the ones that Solum fetches", () => {
  const windows = { platform: "win32", release: "10.0.26100", arch: "x64", home: "C:\\Users\\ana" } as const, linux = { ...windows, platform: "linux" } as const;
  expect(installFrom("claude", undefined, windows)).toEqual({ product: "Claude Code", maker: "Anthropic", page: "https://code.claude.com/docs/en/setup", signIn: true, from: "downloads.claude.ai" });
  expect(installFrom("codex", undefined, windows)).toMatchObject({ from: "releases.openai.com" });
  expect(installFrom("agy", undefined, windows)).toMatchObject({ from: expect.stringMatching(/^antigravity-/) }); expect(installFrom("opencode", undefined, windows)).toMatchObject({ from: "registry.npmjs.org" });
  for (const id of ["grok", "cursor-agent"] as const) {
    const said = installFrom(id, undefined, windows);
    expect(said.maker).toBeTruthy(); expect(said.page).toMatch(/^https:/); expect(said).not.toHaveProperty("from");
    expect(said).toEqual(installFrom(id, undefined, linux));
  }
  expect(installFrom("claude", undefined, linux)).not.toHaveProperty("from"); expect(installFrom("claude", undefined, { ...windows, release: "10.0.17134" })).not.toHaveProperty("from");
  // In Solum's own folder the signature is looked at before every sign-in, however Windows writes the folder. Not that of a maker who is not known.
  expect(installFrom("claude", "c:\\users\\Ana\\.local\\bin\\claude.EXE", windows)).not.toHaveProperty("elsewhere");
  expect(installFrom("grok", "C:\\Users\\ana\\.local\\bin\\grok.exe", windows)).toMatchObject({ elsewhere: true });
  expect(installFrom("claude", "C:\\Tools\\claude.exe", windows)).toMatchObject({ elsewhere: true, signIn: true });
  // Also one that npm has put there as a script.
  expect(installFrom("codex", "C:\\Users\\ana\\AppData\\Roaming\\npm\\codex.CMD", windows)).toMatchObject({ elsewhere: true, signIn: true });
});
