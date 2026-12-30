import { mkdir, mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { openMcp } from "@solum/core";
import { afterEach, beforeEach, expect, it } from "vitest";
import { surroundings } from "../../../scripts/testing/stoppable.mjs";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { forestGrantsOf } from "./forestGrants.js";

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
  await rm(workspaceDir, { recursive: true, force: true, maxRetries: 10 });
});

it("reads Solum's own memory resources and prompt templates through the 2026-07-28 MCP client", async () => {
  // Solum's own client reads as the agent "solum", which has its Memory Forest read grant here (#524).
  forestGrantsOf(ctx.db).grant("solum", { scope: { kind: "all" }, agentName: "solum" });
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

it("speaks 2026-07-28 with Solum's own program over stdio, and counts what else it has", async () => {
  // The real program, with a home and a workspace of its own.
  const home = path.join(workspaceDir, "home"), env = { ...surroundings, HOME: home, USERPROFILE: home, SOLUM_WORKSPACE_DIR: path.join(home, "workspace"), OLLAMA_HOST: "127.0.0.1:1" };
  await mkdir(home);
  // The workspace of the program gets a Memory Forest read grant for the agent "solum" (#524).
  const prepared = await createSolumContext({ workspaceDir: env.SOLUM_WORKSPACE_DIR, port: 0 });
  forestGrantsOf(prepared.db).grant("solum", { scope: { kind: "all" }, agentName: "solum" });
  prepared.db.close();
  const session = await openMcp({ command: [process.execPath, "--no-warnings", "--import", pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href, path.join(import.meta.dirname, "mcpStdio.ts")], env }, AbortSignal.timeout(40_000));
  try {
    expect([session.protocolVersion, session.toolsUnusable, session.toolsWithheld]).toEqual(["2026-07-28", 0, 0]);
    expect(session.tools.length).toBeGreaterThan(0);
    expect(await session.count()).toMatchObject({ resources: { count: expect.any(Number) }, prompts: { count: 3 } });
    // An error of the tool is an answer, in both versions.
    expect(await session.call("no_such_tool", {}).then(({ failed }) => failed, (error: Error) => error.message)).toBeTruthy();
  } finally {
    session.close();
  }
}, 45_000);
