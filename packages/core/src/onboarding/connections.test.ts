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
    install("grok", 'if (process.argv.includes("--help")) console.log("Usage: grok\\n\\nCommands:\\n  whoami  Show the signed-in account\\n\\nOptions:\\n  -h"); else console.log(JSON.stringify({ isAuthenticated: true, userEmail: "owner@example.com" }));');
    install("agy", 'process.exit(process.argv.slice(2).join(" ") === "login --status" ? 0 : 7);');
    install("opencode", "process.exit(0);");
    const found = await detectOnboardingConnections({ inboxOpen: false, checkSignIn: true });
    expect(found.clis.find((cli) => cli.id === "claude")).toMatchObject({
      installed: true, runnable: true, signedIn: true, note: "Claude is signed in.",
    });
    expect(found.clis.find((cli) => cli.id === "codex")).toMatchObject({
      installed: true, runnable: true, signedIn: false,
      note: 'Codex is not signed in. Run "codex" in a terminal and sign in there.',
    });
    expect(found.clis.find((cli) => cli.id === "grok")).toMatchObject({
      installed: true, runnable: false, signedIn: true, note: "Grok is signed in.",compatibility:"incompatible",
    });
    expect(found.clis.find((cli) => cli.id === "agy")).toMatchObject({
      installed: true, runnable: true, signedIn: true, note: "Gemini is signed in.",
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
    const help=["Options:",...["--no-auto-update","--no-memory","--prompt-file","--output-format","--verbatim","--tools","--disallowed-tools","--no-subagents","--no-plan","--disable-web-search","--max-turns","--sandbox","--permission-mode"].map(flag=>"  "+flag),"Commands:","  login  No status"].join("\n");
    install("grok",`if(process.argv[2]==="--help")console.log(${JSON.stringify(help)});else throw Error("no login or prompt");`);
    const passive=await detectOnboardingConnections({inboxOpen:false});
    expect(passive.clis.find(cli=>cli.id==="grok")).toMatchObject({installed:true,runnable:false,compatibility:"unchecked",signedIn:null});
    const checked=await detectOnboardingConnections({inboxOpen:false,checkSignIn:true});
    expect(checked.clis.find(cli=>cli.id==="grok")).toMatchObject({installed:true,runnable:false,compatibility:"compatible",signedIn:null});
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
  // One from npm cannot be started yet, so its button would only fail.
  expect(installFrom("codex", "C:\\Users\\ana\\AppData\\Roaming\\npm\\codex.CMD", windows)).toMatchObject({ script: true, from: "releases.openai.com" });
  expect(installFrom("codex", "/usr/bin/codex.cmd", linux)).not.toHaveProperty("script");
});
