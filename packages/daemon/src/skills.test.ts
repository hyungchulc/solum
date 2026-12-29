import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let dir: string, home: string, ctx: SolumContext, server: http.Server;
const md = "---\nname: notes\ndescription: Makes notes.\n---\nDo it.\n", target = () => join(home, ".agents", "skills", "notes", "SKILL.md");
async function open(finishRestore = false) {
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0, finishRestore, cliPlace: { home, env: { PATH: join(dir, "bin") } } });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
}
async function close() { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); ctx.db.close(); }
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-skill-routes-")); home = join(dir, "home");
  mkdirSync(join(home, ".codex"), { recursive: true }); mkdirSync(join(dir, "mine", "notes"), { recursive: true }); writeFileSync(join(dir, "mine", "notes", "SKILL.md"), md);
  await open();
});
afterEach(async () => { await close(); rmSync(dir, { recursive: true, force: true }); });

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = { "X-Solum-Request": "1" }) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/skills${route}`, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
async function apply(request: object) {
  const { preview } = (await call("POST", "/preview", { request })).data;
  return (await call("POST", "/apply", { request, digest: preview.digest })).data;
}
async function wanted() {
  const { found } = (await call("POST", "/find", { text: join(dir, "mine") })).data;
  const { skill } = (await call("POST", "/look", { source: { ...found.source, path: found.paths[0] } })).data;
  return { action: "install", skill, folders: ["agents"] };
}

it("installs only what was shown, writes it into the log, updates it and takes it out again", async () => {
  const request = await wanted();
  expect(await call("POST", "/apply", { request, digest: "0" })).toMatchObject({ status: 409, data: { text: { key: expect.stringContaining("Stale preview") } } });
  expect(existsSync(target())).toBe(false);
  const { results, state } = await apply(request), { id } = state.items[0];
  expect([results, state.items[0].places, readFileSync(target(), "utf8")]).toEqual([[{ folder: "agents", path: join(target(), ".."), ok: true }], expect.arrayContaining([{ folder: "agents", path: join(target(), ".."), state: "ok" }]), md]);
  expect(ctx.db.listAudit().some((entry) => JSON.stringify(entry).includes("write the skill notes ("))).toBe(true);
  expect((await call("POST", `/${id}/check`, {})).data).toEqual({ skill: null });
  writeFileSync(join(dir, "mine", "notes", "SKILL.md"), md + "More.\n");
  await apply({ action: "update", id, skill: (await call("POST", `/${id}/check`, {})).data.skill });
  expect(readFileSync(target(), "utf8")).toContain("More.");
  expect((await apply({ action: "remove", id })).state.items).toEqual([]);
  expect(existsSync(target())).toBe(false);
});

it("lets only the app do it, and takes nothing it does not know", async () => {
  const request = await wanted();
  for (const route of ["/find", "/look", "/preview", "/apply", "/take", "/x/check"]) expect((await call("POST", route, { request }, {})).status, route).toBe(403);
  expect((await call("GET", "", undefined, { Origin: "https://evil.example" })).status).toBe(403);
  for (const one of [{}, { action: "burn" }, { ...request, folders: ["../x"] }, { ...request, folders: "agents" }, { ...request, over: ["x"] }, { action: "write", id: "gone", folders: ["agents"] }, { action: "remove", id: "gone" }]) expect((await call("POST", "/preview", { request: one })).status, JSON.stringify(one)).toBe(400);
  expect((await call("POST", "/preview", { request: { ...request, skill: "gone" } })).status).toBe(409);
  for (const source of [{ type: "found", ref: dir }, { type: "folder", ref: "x" }, { type: "folder", ref: dir, path: "../x" }, { type: "github", ref: "a/b" }]) expect((await call("POST", "/look", { source })).status, JSON.stringify(source)).toBe(400);
  expect((await call("DELETE", "/gone/places/agents")).status).toBe(404); expect((await call("POST", "/take", { path: "/etc" })).status).toBe(400);
  expect((await call("POST", "/preview", { request }, { "X-Solum-Request": "1", "X-Solum-Workspace": "other" })).status).toBe(409);
});

it("has the skills in a backup, and writes none by itself after a restore", async () => {
  await apply(await wanted());
  const outside = async (method: string, route: string, body?: object) => (await fetch(`http://127.0.0.1:${ctx.port}/api/${route}`, { method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1" }, body: body && JSON.stringify(body) })).json();
  await outside("PATCH", "settings", { advanced: { backupDir: dir } }); await outside("POST", "backups", {});
  const { workspace, folder, backups: [{ name, digest }] } = await outside("GET", "backups");
  await outside("POST", "backups/restore", { name, digest, workspace, folder, confirm: true });
  rmSync(join(home, ".agents"), { recursive: true });
  await close(); await open(true);
  const { state } = (await call("GET", "")).data;
  expect([state.items[0].places[0].state, existsSync(join(home, ".agents"))]).toEqual(["gone", false]);
  await apply({ action: "write", id: state.items[0].id, folders: ["agents"] });
  expect(readFileSync(target(), "utf8")).toBe(md);
});
