import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OneDb, RecordSearch } from "@solum/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { freePort } from "../../../scripts/testing/free-port.mjs";
import { signal as send, stoppable, surroundings } from "../../../scripts/testing/stoppable.mjs";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let dir: string, ctx: SolumContext | undefined, server: http.Server | undefined, program: ChildProcess | undefined;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-large-")); });
afterEach(async () => {
  if (program && program.exitCode === null && program.signalCode === null) await new Promise((resolve) => { program!.once("exit", resolve); program!.kill("SIGKILL"); });
  server?.closeAllConnections();
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  ctx?.db.close();
  ctx = server = program = undefined;
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

const cameIn = (db: OneDb, many: number) => db.transaction(() => {
  for (let i = 0; i < many; i++) db.createRecord({ type: "note", title: `Heron ${i}`, body: `Made up ${"some words of a page ".repeat(10)}`, provenance: "user_direct" });
});
async function start() {
  ctx = await createSolumContext({ workspaceDir: dir, port: 0 });
  server = createSolumServer(ctx);
  // A slow computer indexes for as long as an idle connection is kept, and then the next request would go into one that is just being closed.
  server.keepAliveTimeout = 60_000;
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
async function call(url: string, method = "GET", body?: object) {
  const answer = await fetch(url, { method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1" }, body: body && JSON.stringify(body) }), said = await answer.json();
  expect(answer.status, JSON.stringify(said)).toBe(200);
  return said;
}

it("answers a search at once after a large import, says what is missing, and has it all a moment later", async () => {
  const url = await start(), many = 20_000;
  cameIn(ctx!.db, 1);
  expect((await call(`${url}/api/search`, "POST", { query: "heron" })).hits).toHaveLength(1);
  cameIn(ctx!.db, many - 1);
  const search = () => call(`${url}/api/search`, "POST", { query: "heron", limit: 100_000 });
  // A second writer keeps the index pending until both searches and the activity request have returned.
  const writer = new OneDb({ workspaceDir: dir });
  try {
    writer.sqlite.exec("BEGIN IMMEDIATE");
    const [first, session] = await Promise.all([search(), call(`${url}/api/search/session`, "POST", { workspaceKey: ctx!.workspaceKey, query: "heron", includeMemory: false })]);
    expect(first.indexing).toBeGreaterThan(0);
    expect(first.hits).toHaveLength(1);
    expect(first.hits.length + first.indexing).toBe(many);
    expect(session.indexing).toBeGreaterThan(0);
    await call(`${url}/api/activity`);
    expect(ctx!.db.sqlite.prepare("SELECT 1 FROM search_pending LIMIT 1").get()).toBeDefined();
  } finally { writer.close(); }
  await vi.waitFor(() => expect(ctx!.db.sqlite.prepare("SELECT 1 FROM search_pending LIMIT 1").get()).toBeUndefined(), { timeout: 20_000, interval: 50 });
  const last = await search();
  expect(last.hits).toHaveLength(many);
  expect(last).not.toHaveProperty("indexing");
}, 60_000);

it("lists a large memory before each page was read only for somebody who asks again", async () => {
  const url = await start(), memory = ctx!.memoryHub.active as unknown as { outlinesSoon(): Promise<object> };
  const pages = `${url}/api/memory/pages?instance=${encodeURIComponent(ctx!.memoryHub.instance())}`;
  mkdirSync(join(ctx!.memoryHub.rootDir, "03-mtm"), { recursive: true });
  writeFileSync(join(ctx!.memoryHub.rootDir, "03-mtm/plan.md"), "# The plan\n");
  const soon = vi.spyOn(memory, "outlinesSoon").mockResolvedValueOnce({ reading: 1, pages: [{ path: "03-mtm/plan.md", title: "plan", layer: "mtm" }] });
  expect(await call(`${pages}&soon=true`)).toMatchObject({ listed: true, reading: 1, pages: [{ path: "03-mtm/plan.md", title: "plan" }] });
  const list = await call(`${pages}&soon=true`);
  expect(list).not.toHaveProperty("reading");
  expect(list.pages).toContainEqual(expect.objectContaining({ path: "03-mtm/plan.md", title: "The plan" }));
  expect(soon).toHaveBeenCalledTimes(2);
  expect(await call(pages)).toEqual(list);
  expect(soon).toHaveBeenCalledTimes(2);
});

it("indexes by itself after the start what came in while it was closed", async () => {
  const db = new OneDb({ workspaceDir: dir });
  try {
    new RecordSearch(db);
    cameIn(db, 50);
    const port = await freePort();
    program = spawn(process.execPath, ["--no-warnings", ...stoppable.args, "--import", "tsx", "src/server.ts"], {
      cwd: join(import.meta.dirname, ".."), stdio: ["ignore", "ignore", "ignore", ...stoppable.stdio], env: { ...surroundings, PATH: dir, HOME: dir, USERPROFILE: dir, TMPDIR: dir, TEMP: dir, SOLUM_WORKSPACE_DIR: dir, SOLUM_PORT: String(port) },
    });
    await vi.waitFor(() => expect(db.sqlite.prepare("SELECT 1 FROM search_pending LIMIT 1").get()).toBeUndefined(), { timeout: 30_000, interval: 100 });
    // It can be done with that before it listens, and before it hears a wish to end.
    await vi.waitFor(async () => expect((await fetch(`http://127.0.0.1:${port}/api/activity`)).status).toBe(200), { timeout: 10_000, interval: 50 });
    const ended = new Promise((resolve) => program!.once("exit", resolve));
    send(program, "SIGTERM");
    expect(await ended).toBe(0);
  } finally { db.close(); }
}, 60_000);
