import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

let dir: string, ctx: SolumContext, server: http.Server;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-forest-routes-"));
  vi.stubEnv("PATH", dir);
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => {
  await ctx.forest.bring().catch(() => {});
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = { "X-Solum-Request": "1" }) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}

/** Prints what `forest` 1.0.0b6 prints, makes no pages, and keeps what it was asked. */
function installForest() {
  writeFileSync(join(dir, "forest"), `#!${process.execPath}
    const fs = require("node:fs"), args = process.argv.slice(2), of = (name) => args.find((arg) => arg.startsWith("--" + name + "="))?.slice(name.length + 3);
    if (args[0] === "--version") { console.log("forest 1.0.0b6"); process.exit(0); }
    fs.appendFileSync(${JSON.stringify(join(dir, "log"))}, JSON.stringify(args) + "\\n");
    const root = of("root") ?? args[args.indexOf("--root") + 1], isNew = !fs.existsSync(root + "/forest.toml");
    const say = (value, code = 0) => { console.log(JSON.stringify(value)); process.exit(code); };
    if (args[0] === "setup") {
      if (!args.includes("--dry-run")) { fs.mkdirSync(root, { recursive: true }); fs.writeFileSync(root + "/forest.toml", ""); fs.mkdirSync(root + "/.forest/setup", { recursive: true }); fs.writeFileSync(root + "/.forest/setup/solum.json", String(process.hrtime.bigint())); }
      say({ next: "done", new: isNew, agent: { id: "solum", name: of("as") }, changed: isNew ? ["a new forest"] : [], todo: [] });
    }
    if (args[0] === "agents") say({ agents: [{ id: "solum" }] });
    if (args[0] === "intake") {
      if (fs.existsSync(${JSON.stringify(join(dir, "busy"))})) say({ ok: false, error: { code: "lock_busy", message: "Another writer works." } }, 2);
      fs.appendFileSync(${JSON.stringify(join(dir, "lane"))}, fs.readFileSync(of("transcript"))); say({ ok: true, files: [{ read_to_end: true }] });
    }
    if (args[0] === "index") while (fs.existsSync(${JSON.stringify(join(dir, "hold"))})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    if (args[0] === "doctor") say({ result: "passed", checks: [] }, 1);
    say({ ok: true, results: [] });`);
  runnable(join(dir, "forest"));
}
const lines = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
const answers = () => ({ root: join(dir, "made up"), name: "Solum", main: true, conversations: "all", earlier: false, keeper: "nobody" });

it("sets one up only as it was shown, reads it as its agent, and brings chats there", async () => {
  expect((await call("GET", "/api/forest")).data).toEqual({ version: null });
  expect(await call("POST", "/api/forest/preview", answers())).toMatchObject({ status: 502, data: { text: { key: expect.stringContaining("Install agent-memory-forest") } } });
  installForest();
  for (const missing of ["main", "conversations", "earlier", "keeper", "root"]) expect((await call("POST", "/api/forest/preview", { ...answers(), [missing]: undefined })).status).toBe(400);
  expect((await call("POST", "/api/forest/preview", { ...answers(), keeper: "this" })).status).toBe(400);
  // Another website can start no program.
  expect((await call("POST", "/api/forest/preview", answers(), {})).status).toBe(403);
  const { preview } = (await call("POST", "/api/forest/preview", answers())).data;
  expect(preview).toMatchObject({ isNew: true, changes: ["a new forest"] });
  expect(existsSync(answers().root)).toBe(false);
  expect((await call("POST", "/api/forest/setup", { ...answers(), conversations: "asked", digest: preview.digest })).status).toBe(409);
  const { data } = await call("POST", "/api/forest/setup", { ...answers(), digest: preview.digest });
  expect(data).toMatchObject({ version: "1.0.0b6", waiting: 0, agent: { dir: answers().root, id: "solum", conversations: "all" } });
  expect((await call("GET", "/api/bootstrap")).data).toMatchObject({ activeMemorySystem: "memory-forest", forestTakes: "all" });
  await call("GET", "/api/memory/search?q=kiln");
  expect(lines("log").at(-1)).toEqual(expect.arrayContaining(["search", "--as=solum", "kiln"]));

  await call("POST", "/api/chat", { message: "Fire the bowls", modelId: "solum-local" });
  await vi.waitFor(() => expect(lines("lane").map(({ role, text }) => [role, text])[0]).toEqual(["owner", "Fire the bowls"]));
  await ctx.forest.bring();
  await call("POST", "/api/chat", { message: "Only here", modelId: "solum-local", onDevice: true });
  expect((await call("POST", "/api/forest/bring", {})).data).toEqual({ brought: 0 });
  expect(lines("lane")).toHaveLength(2);

  writeFileSync(join(dir, "busy"), "");
  await call("POST", "/api/chat", { message: "Later", modelId: "solum-local" });
  await vi.waitFor(async () => expect((await call("GET", "/api/forest")).data).toMatchObject({ waiting: 1, problem: { error: "Something else is writing into the forest right now. Try again later." } }));
  expect((await call("POST", "/api/forest/bring", {})).status).toBe(502);
  rmSync(join(dir, "busy"));
  expect((await call("POST", "/api/forest/bring", {})).data).toEqual({ brought: 1 });
  expect((await call("POST", "/api/forest/doctor", {})).data.report).toEqual({ result: "passed", checks: [] });

  // Without it, Solum reads only what everybody may see, and nothing goes there.
  expect((await call("DELETE", "/api/forest")).data).toEqual({ version: "1.0.0b6" });
  await call("GET", "/api/memory/search?q=kiln");
  expect(lines("log").at(-1).some((arg: string) => arg.startsWith("--as"))).toBe(false);
  await call("POST", "/api/chat", { message: "Not there", modelId: "solum-local" });
  expect((await call("DELETE", "/api/forest")).status).toBe(404);
  expect(lines("lane")).toHaveLength(4);
});

it("brings nothing more after another folder was connected, also when the first one is back", async () => {
  installForest();
  const { preview } = (await call("POST", "/api/forest/preview", answers())).data;
  await call("POST", "/api/forest/setup", { ...answers(), digest: preview.digest });
  // The same one again changes nothing.
  await call("POST", "/api/memory/connect", { replace: ctx.memoryHub.instance(), kind: "memory-forest", dirPath: answers().root });
  expect((await call("GET", "/api/forest")).data.agent.id).toBe("solum");
  mkdirSync(join(dir, "own"));
  expect((await call("POST", "/api/memory/connect", { replace: ctx.memoryHub.instance(), kind: "memory-forest", dirPath: join(dir, "own") })).status).toBe(200);
  await call("POST", "/api/memory/connect", { replace: ctx.memoryHub.instance(), kind: "memory-forest", dirPath: answers().root });
  expect((await call("GET", "/api/forest")).data).toEqual({ version: "1.0.0b6" });
});

it("lets what the user wants last win over a setup that is on its way", async () => {
  installForest(); mkdirSync(join(dir, "own"));
  const setUp = async (more: object) => { const all = { ...answers(), ...more }, { preview } = (await call("POST", "/api/forest/preview", all)).data; return call("POST", "/api/forest/setup", { replace: ctx.memoryHub.instance(), ...all, digest: preview.digest }); };
  const newer = [
    () => call("DELETE", "/api/forest"),
    () => call("POST", "/api/memory/connect", { replace: ctx.memoryHub.instance(), kind: "memory-forest", dirPath: join(dir, "own") }),
    () => call("POST", "/api/memory/connect", { replace: ctx.memoryHub.instance(), kind: "memory-forest", dirPath: answers().root }),
  ];
  for (const [index, choose] of newer.entries()) {
    expect((await setUp({ conversations: "asked" })).status).toBe(200);
    writeFileSync(join(dir, "hold"), ""); const builds = () => lines("log").filter(([command]) => command === "index").length, before = builds();
    const late = setUp({ root: join(dir, `late ${index}`) });
    // This fixture starts many child processes under load. Wait for the
    // actual index admission, and always drain the held request on failure.
    try {
      await vi.waitFor(() => expect(builds()).toBeGreaterThan(before), { timeout: 5_000 });
      expect((await choose()).status).toBe(200);
    } finally {
      rmSync(join(dir, "hold"), { force: true });
      await late.catch(() => {});
    }
    expect(await late).toMatchObject({ status: 409, data: { text: { key: expect.stringContaining("something else was chosen meanwhile") } } });
    const dirs = ctx.db.getSetting<Record<string, string>>("memory.connectedDirs");
    expect([ctx.memoryHub.getAdapter("memory-forest").rootDir, ctx.forest.info()?.dir, dirs?.["memory-forest"]]).toEqual(
      [index === 1 ? join(dir, "own") : answers().root, index === 2 ? answers().root : undefined, index === 1 ? join(dir, "own") : answers().root]);
  }
  // Marks are only for a forest that takes marked chats.
  const { conversation } = (await call("POST", "/api/chat", { message: "Mark me", modelId: "solum-local" })).data;
  const mark = () => call("PATCH", `/api/conversations/${conversation.id}`, { forest: true });
  expect((await mark()).status).toBe(200);
  await call("DELETE", "/api/forest");
  expect((await mark()).status).toBe(409);
  // It starts some forty programs.
}, 30_000);
