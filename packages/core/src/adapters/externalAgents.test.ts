import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { inEnglish, textOf } from "../texts.js";
import { ExternalAgentConnections } from "./externalAgents.js";
import type { McpServerCheck } from "./mcpClient.js";

let dir: string;
let db: OneDb;
let connections: ExternalAgentConnections;

const CHECK: McpServerCheck = {
  ok: true,
  endpoint: "http://127.0.0.1:47822/mcp",
  latencyMs: 14,
  protocolVersion: "2025-06-18",
  server: { name: "Grok Bot VM", version: "1.2.0" },
  capabilities: { tools: {} },
  tools: [{ name: "vm_health", description: "Check the VM" }],
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-external-agents-"));
  db = new OneDb({ workspaceDir: dir });
  connections = new ExternalAgentConnections(db);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("external agent connections", () => {
  it("keeps the address as it was given without credentials, and starts unchecked", () => {
    const agent = connections.add("  Grok   Bot VM ", " HTTP://127.0.0.1:47822/mcp#frag ", new Date("2026-12-29T00:00:00Z"));
    expect(agent).toMatchObject({ name: "Grok Bot VM", endpoint: "http://127.0.0.1:47822/mcp", createdAt: "2026-12-29T00:00:00.000Z", check: null });
    expect(connections.list()).toEqual([agent]);
  });

  it("refuses a bad address, a missing name and the same address twice", () => {
    for (const endpoint of ["file:///etc/passwd", "not a url", "http://user:secret@127.0.0.1/mcp"]) {
      expect(() => connections.add("Agent", endpoint)).toThrow();
    }
    expect(() => connections.add("   ", "http://127.0.0.1:47822/mcp")).toThrow("at most 80 characters");
    expect(() => connections.add("x".repeat(81), "http://127.0.0.1:47822/mcp")).toThrow("at most 80 characters");
    connections.add("First", "http://127.0.0.1:47822/mcp");
    expect(() => connections.add("Second", "http://127.0.0.1:47822/mcp/")).not.toThrow();
    expect(() => connections.add("Again", "http://127.0.0.1:47822/mcp")).toThrow("connected already");
  });

  it("keeps what a read-only check saw, and survives a restart", () => {
    const agent = connections.add("Grok Bot VM", "http://127.0.0.1:47822/mcp");
    const checked = connections.recordCheck(agent.id, CHECK, new Date("2026-12-29T01:02:03Z"));
    expect(checked.check).toEqual({ ...CHECK, checkedAt: "2026-12-29T01:02:03.000Z" });
    const unchecked = connections.add("Other", "http://127.0.0.1:9/mcp");
    connections.recordCheck(unchecked.id, { ok: false, endpoint: "http://127.0.0.1:9/mcp", latencyMs: 3, error: "Could not reach the server." });
    db.close();
    db = new OneDb({ workspaceDir: dir });
    const again = new ExternalAgentConnections(db);
    expect(again.list().map((item) => [item.name, item.check?.ok])).toEqual([["Grok Bot VM", true], ["Other", false]]);
    expect(again.get(agent.id)?.check).toMatchObject({ server: { name: "Grok Bot VM", version: "1.2.0" }, tools: [{ name: "vm_health" }] });
  });

  it("renames and removes only the connection that exists, and its errors are words Solum knows", () => {
    const agent = connections.add("Grok Bot VM", "http://127.0.0.1:47822/mcp");
    expect(connections.rename(agent.id, "  VM   agent ").name).toBe("VM agent");
    expect(connections.remove(agent.id)).toBe(true);
    expect(connections.remove(agent.id)).toBe(false);
    expect(connections.list()).toEqual([]);
    try {
      connections.rename(agent.id, "Gone");
      expect.unreachable();
    } catch (error) {
      expect(inEnglish(textOf(error)!)).toBe("This external agent service is not connected.");
    }
  });
});
