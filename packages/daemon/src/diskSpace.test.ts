import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { updateSettings, type Notice } from "@solum/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

const GB = 1e9;
let dir: string, ctx: SolumContext, server: http.Server, free: number | null;

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "solum-disk-")); free = 12 * GB;
  vi.stubEnv("PATH", dir); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
  ctx = await createSolumContext({ workspaceDir: path.join(dir, "workspace"), port: 0, seedDemo: false, readRoom: async () => (free === null ? null : { free, total: 500 * GB }) });
  server = createSolumServer(ctx);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close(); vi.unstubAllEnvs(); vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, { method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1" }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: response.status, data: (await response.json()) as any };
}
const diskNotices = async () => ((await call("GET", "/api/notices")).data.notices as Notice[]).filter(({ kind }) => kind === "disk_space");
const health = async () => ((await call("GET", "/api/doctor")).data.report.checks as { id: string; status: string; message: string }[]).find(({ id }) => id === "disk.space");
const second = Buffer.alloc(32_000, 7).toString("base64");

it("tells once, stops what can wait, and goes on by itself", async () => {
  await ctx.disk.look();
  expect([await diskNotices(), (await health())?.status, ctx.repriseCapture.shouldCapture({ secureFieldActive: false } as never).matchedRule]).toEqual([[], "pass", "capture:disabled"]);
  updateSettings(ctx.db, { connections: { repriseCaptureEnabled: true } }); await ctx.followSettings();
  free = 8 * GB; await ctx.disk.look();
  const [low] = await diskNotices();
  expect([low, (await health())?.status]).toMatchObject([{ kind: "disk_space", paused: false, seen: false }, "warn"]);
  await call("POST", "/api/notices/seen", { ids: [low!.id] });
  free = GB; await ctx.disk.look();
  // That something has stopped is news, also to who has seen the first one.
  expect(await diskNotices()).toMatchObject([{ paused: true, seen: false, freeBytes: GB }]);
  expect(await health()).toMatchObject({ status: "fail", message: expect.stringContaining("almost full") });
  expect(ctx.repriseCapture.shouldCapture({ secureFieldActive: false } as never)).toEqual({ allowed: false, matchedRule: "capture:disk" });
  // Notes go on.
  expect((await call("POST", "/api/records", { type: "note", title: "By hand" })).status).toBe(200);
  free = 12 * GB; await ctx.disk.look();
  expect([await diskNotices(), (await health())?.status, ctx.repriseCapture.shouldCapture({ activeApp: { name: "A", bundleId: "a" }, visibleApps: [], secureFieldActive: false } as never).matchedRule]).toEqual([[], "pass", undefined]);
  free = null;
  expect(await health()).toMatchObject({ status: "warn", message: expect.stringContaining("not known") });
});

it("lets a running recording go on and says so, and ends it whole before nothing is left", async () => {
  const lease = "a".repeat(30), { data: { record } } = await call("POST", "/api/recording", { title: "Meeting", lease });
  const add = (offset: number) => call("POST", "/api/recording/audio", { lease, offset, contentBase64: second });
  expect(await add(0)).toEqual({ status: 200, data: { bytes: 32_000 } });
  free = GB; await ctx.disk.look();
  expect(await add(32_000)).toEqual({ status: 200, data: { bytes: 64_000, freeBytes: GB } });
  free = 0.1 * GB; await ctx.disk.look();
  const ended = await add(64_000);
  expect(ended).toMatchObject({ status: 507, data: { error: expect.stringContaining("What was recorded until then is kept."), text: { key: expect.any(String) } } });
  expect(ctx.db.listAttachments(record.id)).toMatchObject([{ sizeBytes: 44 + 64_000 }]);
  expect(await call("POST", "/api/recording", { title: "Next", lease: "b".repeat(30) })).toMatchObject({ status: 507, data: { text: { params: { neededBytes: 3 * GB, freeBytes: 0.1 * GB } } } });
});

it("refuses a backup and a restore that do not fit with the numbers, and says what Solum uses", async () => {
  const folder = path.join(dir, "backups");
  updateSettings(ctx.db, { advanced: { backupDir: folder } });
  free = 0.2 * GB;
  expect(await call("POST", "/api/backups", {})).toMatchObject({ status: 400, data: { error: expect.stringMatching(/^This needs .*, and 200 MB are free\.$/) } });
  free = 12 * GB;
  const { data: { backup } } = await call("POST", "/api/backups", {}), { data: { workspaceDir: _, ...list } } = await call("GET", "/api/backups");
  free = 0.2 * GB;
  const restore = await call("POST", "/api/backups/restore", { workspace: ctx.workspaceDir, folder, name: backup.name, digest: backup.digest, confirm: true });
  expect([restore, list.backups?.length]).toMatchObject([{ status: 400, data: { error: expect.stringMatching(/^This needs .*, and 200 MB are free\.$/) } }, 1]);
  expect(existsSync(path.join(ctx.workspaceDir, "restore"))).toBe(false);
  const { data: use } = await call("GET", "/api/storage/use");
  expect(use).toMatchObject({ room: { free: 0.2 * GB }, uses: expect.arrayContaining([{ kind: "backups", bytes: expect.any(Number) }, { kind: "database", bytes: expect.any(Number) }]) });
});

it("says in plain words that the disk is full when SQLite does", async () => {
  vi.spyOn(ctx.db, "createRecord").mockImplementation(() => { throw Object.assign(new Error("database or disk is full"), { code: "ERR_SQLITE_ERROR", errcode: 13 }); });
  expect(await call("POST", "/api/records", { type: "note", title: "n" })).toMatchObject({ status: 507, data: { error: "The disk is full, so this could not be done. Make room, and try again." } });
});
