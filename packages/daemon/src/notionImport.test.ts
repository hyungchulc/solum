import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { beginIncognito, noteImport } from "@solum/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { NotionImport } from "./notionImport.js";

const TOKEN = "ntn_made_up_for_this_test_only", ID = "1".repeat(32), records = { destination: "records", conflicts: "skip" };
let dir: string, workspace: string, ctx: SolumContext, server: http.Server, notion: http.Server, hold: Promise<void> | undefined;
const port = (of: http.Server) => (of.address() as AddressInfo).port;
const open = (one: http.Server) => new Promise<void>((resolve) => one.listen(0, "127.0.0.1", resolve));
const shut = (one: http.Server) => (one.closeAllConnections(), new Promise((resolve) => one.close(resolve)));

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "solum-notion-"));
  workspace = path.join(dir, "workspace");
  // One page, on this computer.
  notion = http.createServer(async (req, res) => {
    await hold;
    const results = req.url === "/search" ? [{ object: "page", id: ID, parent: { type: "workspace" }, properties: { title: { id: "title", type: "title", title: [{ plain_text: "From Notion" }] } } }]
      : [{ id: "2".repeat(32), type: "paragraph", has_children: false, paragraph: { rich_text: [{ type: "text", plain_text: "Text" }] } }];
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ results, has_more: false, next_cursor: null }));
  });
  await open(notion);
  ctx = await createSolumContext({ workspaceDir: workspace, port: 0 });
  ctx.notionImport = new NotionImport({ api: `http://127.0.0.1:${port(notion)}`, second: 1 }, () => noteImport(workspace, "notion"));
  server = createSolumServer(ctx);
  await open(server);
});
afterEach(async () => {
  hold = undefined;
  await ctx.notionImport.close();
  await shut(server);
  await shut(notion);
  ctx.db.close();
  await rm(dir, { recursive: true, force: true });
});

async function call(method: string, what: string, body?: object) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/notes/${what}`, { method, headers: { "Content-Type": "application/json" }, ...(body && { body: JSON.stringify({ workspace, ...body }) }) });
  const text = await response.text();
  expect(text).not.toContain(TOKEN);
  return { status: response.status, data: JSON.parse(text) };
}
const start = (more = {}) => call("POST", "notion", { token: TOKEN, ...more });
const ended = () => vi.waitFor(async () => {
  const { data: { reading } } = await call("GET", "notion");
  expect(reading.running).toBe(false);
  return reading;
});

it("reads in the background, shows what would come, and brings exactly that once", async () => {
  expect((await call("GET", "notion")).data).toEqual({ reading: null });
  const { status, data } = await start(), before = ctx.db.countRecords();
  expect([status, data.reading.running]).toEqual([200, true]);
  const { id, ...done } = await ended();
  expect(done).toEqual({ running: false, ready: true, read: 1, known: 1, files: 0 });
  const source = { notion: id, ...records }, { data: { preview } } = await call("POST", "preview", source);
  expect([preview.format, preview.counts.create, ctx.db.countRecords()]).toEqual(["notion", 1, before]);
  expect((await call("POST", "import", { ...source, receipt: preview.receipt })).data.result).toMatchObject({ created: 1, updated: 0 });
  expect(ctx.db.listRecords().find(({ title }) => title === "From Notion")!.body).toBe("Text");
  // What was read is gone then.
  expect((await call("GET", "notion")).data).toEqual({ reading: null });
  expect((await call("POST", "preview", source)).status).toBe(409);
  await start();
  expect((await call("POST", "preview", { ...source, notion: (await ended()).id })).data.preview.counts).toMatchObject({ create: 0, duplicate: 1 });
  for (const file of (await readdir(workspace, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile())) expect((await readFile(path.join(file.parentPath, file.name))).includes(TOKEN), file.name).toBe(false);
});

it("runs one at a time and can be stopped, and nothing is left", async () => {
  hold = new Promise(() => {});
  const { data: { reading } } = await start(), noted = path.join(workspace, "recovery", "import-notion.json");
  expect((await start()).status).toBe(409);
  // A crash would lose what was read until then, so the next start has to know of it.
  expect(existsSync(noted)).toBe(true);
  expect((await call("DELETE", "notion/another")).status).toBe(409);
  expect((await call("POST", "preview", { notion: reading.id, ...records })).status).toBe(409);
  expect((await call("DELETE", `notion/${reading.id}`)).data.reading).toMatchObject({ running: false, stopped: true });
  expect(existsSync(noted)).toBe(false);
  hold = undefined;
  await start();
  const again = await ended();
  // One that is ready can be thrown away.
  expect((await call("DELETE", `notion/${again.id}`)).data).toEqual({ reading: null });
  await ctx.notionImport.close();
  expect((await start()).status).toBe(409);
});

it("refuses another workspace, no token, two sources and incognito, and takes no address", async () => {
  expect((await start({ workspace: "/elsewhere" })).status).toBe(409);
  for (const token of ["", "short", 1]) expect((await start({ token })).status).toBe(400);
  expect((await call("POST", "preview", { notion: "x", path: dir, ...records })).status).toBe(400);
  expect((await call("POST", "import", { path: dir, ...records, receipt: "x", views: [1] })).status).toBe(400);
  const asked = vi.spyOn(ctx.notionImport, "start");
  await start({ api: "http://127.0.0.1:1", place: { api: "http://127.0.0.1:1" } });
  expect(asked).toHaveBeenCalledExactlyOnceWith(TOKEN, false);
  expect((await ended()).ready).toBe(true);
  await start({ everyComment: true });
  expect(asked).toHaveBeenLastCalledWith(TOKEN, true);
  await ended();
  beginIncognito(ctx.db, true);
  expect((await start()).status).toBe(409);
});

it("says in its own words what went wrong", async () => {
  notion.removeAllListeners("request").on("request", (_, res) => void res.writeHead(401).end(`{"message":"${TOKEN}"}`));
  await start();
  expect(await ended()).toMatchObject({ error: expect.stringContaining("did not accept this token"), errorText: { key: expect.any(String) } });
});
