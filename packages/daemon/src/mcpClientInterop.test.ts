import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { openMcp } from "@solum/core";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-mcp-client-interop-"));
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true });
});

it("reads Solum's own memory resources and prompt templates through the 2026-07-28 MCP client", async () => {
  const session = await openMcp({ url: new URL(`http://127.0.0.1:${ctx.port}/mcp`) }, AbortSignal.timeout(15_000));
  try {
    expect(session.protocolVersion).toBe("2026-07-28");
    expect(session.capabilities).toMatchObject({ tools: {}, resources: {}, prompts: {} });
    const resources = await session.listResources();
    expect(resources.length).toBeGreaterThan(0);
    expect(resources.every(({ uri }) => uri.startsWith("solum://memory/"))).toBe(true);
    const [first] = await session.readResource(resources[0]!.uri);
    expect(first).toMatchObject({ uri: resources[0]!.uri, mimeType: "text/markdown" });
    expect(first!.text.length).toBeGreaterThan(0);
    const templates = await session.listResourceTemplates();
    expect(templates.some(({ uriTemplate }) => uriTemplate.startsWith("solum://memory/"))).toBe(true);
    const prompts = await session.listPrompts();
    expect(prompts.map(({ name }) => name)).toEqual(expect.arrayContaining(["summarize_day", "find_in_memory", "meeting_follow_up"]));
    const prompt = await session.getPrompt("summarize_day", { date: "2026-12-29" });
    expect(prompt.messages[0]).toMatchObject({ role: "user", text: expect.stringContaining("2026-12-29") });
  } finally {
    session.close();
  }
});
