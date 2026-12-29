import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { detectOnboardingConnections } from "./connections.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-onboarding-"));
  vi.stubEnv("PATH", dir);
  vi.stubEnv("OLLAMA_HOST", "127.0.0.1:9");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function install(command: string, script: string) {
  writeFileSync(join(dir, command), `#!${process.execPath}\n${script}`);
  chmodSync(join(dir, command), 0o755);
}

describe("detectOnboardingConnections", () => {
  it("asks an installed CLI for its own sign-in status and never reads what it prints", async () => {
    install("claude", 'console.log("owner@example.com"); process.exit(0);');
    install("codex", "process.exit(1);");
    install("grok", 'console.log(JSON.stringify({ isAuthenticated: true, userEmail: "owner@example.com" }));');
    install("agy", 'process.exit(process.argv.slice(2).join(" ") === "login --status" ? 0 : 7);');
    install("opencode", "process.exit(0);");
    const found = await detectOnboardingConnections({ mcpUrl: "http://127.0.0.1:47821/mcp", inboxOpen: false });
    expect(found.clis.find((cli) => cli.id === "claude")).toMatchObject({
      installed: true, runnable: true, signedIn: true, note: "Claude is signed in.",
    });
    expect(found.clis.find((cli) => cli.id === "codex")).toMatchObject({
      installed: true, runnable: true, signedIn: false,
      note: 'Codex is not signed in. Run "codex" in a terminal and sign in there.',
    });
    expect(found.clis.find((cli) => cli.id === "grok")).toMatchObject({
      installed: true, runnable: true, signedIn: true, note: "Grok is signed in.",
    });
    expect(found.clis.find((cli) => cli.id === "agy")).toMatchObject({
      installed: true, runnable: true, signedIn: true, note: "Gemini is signed in.",
    });
    expect(found.clis.find((cli) => cli.id === "opencode")).toMatchObject({
      installed: true, runnable: false, signedIn: null, note: "Installed, but Solum cannot use it yet.",
    });
    expect(JSON.stringify(found)).not.toMatch(/owner@example.com|token|password/i);
    expect(found.ollama).toMatchObject({ installed: false, running: false });
    expect(found.agents.map((agent) => agent.id)).toEqual(["grok-bot", "pickle", "muse", "dots"]);
    expect(found.agents.find((agent) => agent.id === "dots")).toMatchObject({ available: false, connected: false });
  });

  it("marks inbox agents that already have a place, and leaves Dots unavailable", async () => {
    const found = await detectOnboardingConnections({
      mcpUrl: "http://127.0.0.1:47821/mcp", inboxOpen: true, inboxKinds: ["pickle", "other"],
    });
    expect(found.inboxOpen).toBe(true);
    expect(found.agents.find((agent) => agent.id === "pickle")?.connected).toBe(true);
    expect(found.agents.find((agent) => agent.id === "muse")?.connected).toBe(false);
    expect(found.clis.every((cli) => !cli.installed)).toBe(true);
  });

  it("treats a running Ollama with no model as running", async () => {
    install("ollama", "process.exit(0);");
    const server: Server = createServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ models: [] }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    vi.stubEnv("OLLAMA_HOST", `127.0.0.1:${(server.address() as AddressInfo).port}`);
    try {
      const found = await detectOnboardingConnections({ mcpUrl: "http://127.0.0.1:47821/mcp", inboxOpen: false });
      expect(found.ollama).toMatchObject({
        installed: true, running: true, modelCount: 0, note: "Running, but no model is downloaded yet.",
      });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});
