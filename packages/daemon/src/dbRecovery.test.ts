import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createBackup, getSettings, OneDb, prepareRestore, updateSettings } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let base: string, workspaceDir: string, backups: string;
let opened: SolumContext[] = [];
let warning: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), "solum-db-recovery-"));
  workspaceDir = path.join(base, "workspace");
  backups = path.join(base, "backups");
  opened = [];
  warning = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  for (const ctx of opened) ctx.db.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(base, { recursive: true, force: true });
});

const start = async (finishRestore = true) => {
  const ctx = await createSolumContext({ workspaceDir, port: 0, ...(finishRestore && { finishRestore: true }) });
  opened.push(ctx);
  return ctx;
};
const add = (db: OneDb, id: string, body = "private body ".repeat(600)) =>
  db.createRecord({ id, type: "note", title: `Title ${id}`, body, provenance: "user_direct" });
const corrupt = async (file: string) => {
  const bytes = await readFile(file);
  if (bytes.length > 8192) {
    // An intact header with a damaged b-tree page: SQLite's quick_check reports a broken page.
    bytes.fill(0xff, 4096, 8192);
    await writeFile(file, bytes);
  } else {
    await writeFile(file, Buffer.alloc(Math.max(8192, bytes.length), 0xaa));
  }
};
const damagedDirs = async () => (await readdir(workspaceDir)).filter((name) => name.startsWith("damaged-"));
const makeBackup = async (db: OneDb, now: Date) => {
  updateSettings(db, { advanced: { backupDir: backups } });
  return createBackup(db, backups, { now });
};

describe("startup database integrity and recovery (#240)", () => {
  it("checks a healthy database, records the pass and leaves the workspace as it was", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "kept");
    initial.close();
    const ctx = await start();
    expect(ctx.databaseIntegrity.status).toBe("pass");
    expect(ctx.databaseIntegrity.durationMs).toBeGreaterThanOrEqual(0);
    expect(ctx.databaseRecovery).toBeUndefined();
    expect(ctx.db.getRecord("kept")).not.toBeNull();
    expect(await damagedDirs()).toEqual([]);
    expect(existsSync(path.join(workspaceDir, "restore", "state.json"))).toBe(false);
  });

  it("moves a damaged database aside intact and starts empty when there are no backups", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "lost");
    initial.close();
    const dbPath = path.join(workspaceDir, "solum.db");
    await corrupt(dbPath);
    const damagedBytes = await readFile(dbPath);

    const ctx = await start();
    expect(ctx.databaseIntegrity.status).toBe("fail");
    expect(ctx.databaseRecovery).toMatchObject({ outcome: "empty" });
    expect(ctx.databaseRecovery?.backup).toBeUndefined();
    expect(ctx.db.listRecords()).toEqual([]);
    const [dir] = await damagedDirs();
    expect(dir).toMatch(/^damaged-\d{8}-\d{6}/);
    expect(await readFile(path.join(workspaceDir, dir!, "solum.db"))).toEqual(damagedBytes);
    expect(warning.mock.calls.some(([message]) => /damaged database.*empty workspace/.test(String(message)) && String(message).includes(dir!))).toBe(true);
  });

  it("restores the newest verified backup when solum.db is damaged and reports it in /api/bootstrap", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "kept");
    const { name } = await makeBackup(initial, new Date("2030-01-01T00:00:00Z"));
    add(initial, "since");
    initial.close();
    const dbPath = path.join(workspaceDir, "solum.db");
    await corrupt(dbPath);
    const damagedBytes = await readFile(dbPath);

    const ctx = await start();
    expect(ctx.databaseIntegrity.status).toBe("fail");
    expect(ctx.databaseRecovery).toMatchObject({ outcome: "restored", backup: { name, folder: await realpath(backups) } });
    expect(ctx.db.getRecord("kept")).not.toBeNull();
    expect(ctx.db.getRecord("since")).toBeNull();
    expect(getSettings(ctx.db).advanced.backupDir).toBe(await realpath(backups));
    const [dir] = await damagedDirs();
    expect(await readFile(path.join(workspaceDir, dir!, "solum.db"))).toEqual(damagedBytes);
    expect(warning.mock.calls.some(([message]) => /damaged database and restored the backup/.test(String(message)) && String(message).includes(name))).toBe(true);

    const server = createSolumServer(ctx);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const response = await fetch(`http://127.0.0.1:${ctx.port}/api/bootstrap`);
      expect(response.status).toBe(200);
      const data = await response.json() as { databaseIntegrity: { status: string }; databaseRecovery: { outcome: string; backup: { name: string } } };
      expect(data.databaseIntegrity.status).toBe("fail");
      expect(data.databaseRecovery).toMatchObject({ outcome: "restored", backup: { name } });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("skips a damaged newest backup and restores the next older good one, keeping the damaged backup", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "older");
    const first = await makeBackup(initial, new Date("2030-01-01T00:00:00Z"));
    add(initial, "newer");
    const second = await makeBackup(initial, new Date("2030-01-02T00:00:00Z"));
    initial.close();
    const names = (await readdir(backups)).sort().reverse();
    expect(names[0]).toBe(second.name);
    expect(names[1]).toBe(first.name);
    await corrupt(path.join(backups, second.name, "solum.db"));
    await corrupt(path.join(workspaceDir, "solum.db"));

    const ctx = await start();
    expect(ctx.databaseRecovery).toMatchObject({ outcome: "restored", backup: { name: first.name } });
    expect(ctx.db.getRecord("older")).not.toBeNull();
    expect(ctx.db.getRecord("newer")).toBeNull();
    expect(await readdir(backups)).toHaveLength(2);
  });

  it("starts empty when every backup is damaged, leaving the damaged backups and the damaged database in place", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "lost");
    const { name } = await makeBackup(initial, new Date("2030-01-01T00:00:00Z"));
    initial.close();
    await corrupt(path.join(backups, name, "solum.db"));
    await corrupt(path.join(workspaceDir, "solum.db"));

    const ctx = await start();
    expect(ctx.databaseRecovery).toMatchObject({ outcome: "empty" });
    expect(ctx.db.listRecords()).toEqual([]);
    expect(await readdir(backups)).toEqual([name]);
    expect(await damagedDirs()).toHaveLength(1);
  });

  it("applies a restore that was already prepared even when the old database is damaged", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "kept");
    const { name } = await makeBackup(initial, new Date("2030-01-01T00:00:00Z"));
    add(initial, "since");
    await prepareRestore(initial, backups, name);
    initial.close();
    const dbPath = path.join(workspaceDir, "solum.db");
    await corrupt(dbPath);
    const damagedBytes = await readFile(dbPath);

    const ctx = await start();
    expect(ctx.db.getRecord("kept")).not.toBeNull();
    expect(ctx.db.getRecord("since")).toBeNull();
    expect(ctx.databaseRecovery).toBeUndefined();
    expect(await damagedDirs()).toEqual([]);
    const asides = (await readdir(workspaceDir)).filter((entry) => entry.startsWith("before-restore-"));
    expect(asides).toHaveLength(1);
    const beforeRestore = await readFile(path.join(workspaceDir, asides[0]!, "solum.db"));
    // The existing restore flushes the old database out of WAL mode, which changes a few header bytes; the damaged page stays.
    expect(beforeRestore.length).toBe(damagedBytes.length);
    expect(beforeRestore.subarray(4096)).toEqual(damagedBytes.subarray(4096));
    expect(getSettings(ctx.db).advanced.backupDir).toBe(await realpath(backups));
  });

  it("does not run the startup check for solum-mcp style opens or when SOLUM_SKIP_DB_CHECK=1", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "kept");
    initial.close();
    const mcp = await start(false);
    expect(mcp.databaseIntegrity).toEqual({ status: "skipped", reason: "not-daemon", durationMs: 0 });
    mcp.db.close();
    opened = opened.filter((ctx) => ctx !== mcp);

    vi.stubEnv("SOLUM_SKIP_DB_CHECK", "1");
    const skipped = await start(true);
    expect(skipped.databaseIntegrity).toEqual({ status: "skipped", reason: "disabled", durationMs: 0 });
    skipped.db.close();
    opened = opened.filter((ctx) => ctx !== skipped);
    vi.unstubAllEnvs();

    // A corrupt database is not moved aside by a non-daemon open: that open does not pay for the check.
    await corrupt(path.join(workspaceDir, "solum.db"));
    const mcpCorrupt = await start(false);
    expect(mcpCorrupt.databaseIntegrity).toEqual({ status: "skipped", reason: "not-daemon", durationMs: 0 });
    expect(mcpCorrupt.databaseRecovery).toBeUndefined();
    expect(await damagedDirs()).toEqual([]);
  });
});
