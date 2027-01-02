import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import http from "node:http";
import { createHash, randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { applyRestore, captureChoice, createBackup, encryptBackups, getSettings, OneDb, prepareRestore, updateSettings } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { managedHttpVerifier, MANAGED_HTTP_HEADER, MANAGED_NONCE_HEADER } from "./managedLaunch.js";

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
const makeBackup = async (db: OneDb, folder: string, now: Date) => {
  updateSettings(db, { advanced: { backupDir: folder } });
  return createBackup(db, folder, { now });
};
/** Serves a context on a loopback port for the tests that call the HTTP API. */
const serve = async (ctx: SolumContext, managed = false) => {
  const challenge = randomBytes(32), token = createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex");
  const server = createSolumServer(ctx, undefined, managed ? managedHttpVerifier(challenge) : undefined);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const raw = async (method: string, pathname: string, body?: unknown, headers: Record<string, string> = {}, proof = managed): Promise<Response> => {
    if (!managed) return fetch(`http://127.0.0.1:${ctx.port}${pathname}`, { method, headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    const send = (method: string, pathname: string, headers: Record<string, string>, body?: unknown) => new Promise<Response>((resolve, reject) => {
      const text = body === undefined ? undefined : JSON.stringify(body);
      const req = http.request({ host: "127.0.0.1", port: ctx.port, path: pathname, method, agent, headers: { ...headers, ...(text === undefined ? {} : { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(text)) }) } }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve(new Response(res.statusCode === 204 ? null : Buffer.concat(chunks), { status: res.statusCode! })));
      });
      req.on("error", reject); req.end(text);
    });
    try {
      if (proof) expect((await send("GET", "/api/managed-proof", { [MANAGED_NONCE_HEADER]: randomBytes(32).toString("hex") })).status).toBe(204);
      return await send(method, pathname, { ...(proof && { [MANAGED_HTTP_HEADER]: token }), ...headers }, body);
    } finally { agent.destroy(); }
  };
  const request = (method: string, pathname: string, body?: unknown) => raw(method, pathname,
    managed && body && typeof body === "object" ? { recoveryJournal: ctx.recoveryJournal, ...body } : body,
    managed ? { "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey } : {});
  const close = async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); };
  return { request, raw, close };
};
/** A workspace whose only backups in the folder and live database are damaged beyond quick_check. */
const damagedWorkspace = async () => {
  const initial = new OneDb({ workspaceDir });
  add(initial, "lost");
  const made = await makeBackup(initial, backups, new Date("2030-01-01T00:00:00Z"));
  initial.close();
  await corrupt(path.join(backups, made.name, "solum.db"));
  await corrupt(path.join(workspaceDir, "solum.db"));
  return made;
};

describe("startup database integrity and recovery (#240)", () => {
  it("checks a healthy database, records the pass and leaves the workspace as it was", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "kept");
    initial.close();
    const ctx = await start();
    expect(ctx.databaseIntegrity).toMatchObject({ id: "database.integrity", status: "pass" });
    expect(ctx.databaseIntegrity.durationMs).toBeGreaterThanOrEqual(0);
    expect(ctx.databaseRecovery).toBeUndefined();
    expect(ctx.db.getRecord("kept")).not.toBeNull();
    expect(await damagedDirs()).toEqual([]);
    expect(existsSync(path.join(workspaceDir, "restore", "state.json"))).toBe(false);
  });

  it("keeps a damaged database aside and waits for the owner's explicit empty-workspace choice when no backup folder is configured", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "lost");
    initial.close();
    // A workspace that never made a backup has no workspace id yet: the pin beside it is absent.
    const pinPath = path.join(workspaceDir, ".workspace-identity");
    expect(existsSync(pinPath)).toBe(false);
    const dbPath = path.join(workspaceDir, "solum.db");
    await corrupt(dbPath);
    const damagedBytes = await readFile(dbPath);

    const ctx = await start();
    expect(ctx.recoveryOnly).toBe(true);
    expect(ctx.databaseIntegrity.status).toBe("fail");
    expect(ctx.databaseRecovery).toMatchObject({ outcome: "awaiting-choice", reason: "no-backup" });
    expect(ctx.databaseRecovery?.backup).toBeUndefined();
    expect(ctx.databaseRecovery?.folder).toBeUndefined();
    // Before the owner chooses: no new workspace database, no new workspace id, no scheduler, memory or capture to start.
    expect(existsSync(dbPath)).toBe(false);
    expect(existsSync(pinPath)).toBe(false);
    expect(() => (ctx.scheduler as unknown as { init: unknown }).init).toThrow(/waiting for your recovery choice/);
    expect(() => (ctx.memoryHub as unknown as { init: unknown }).init).toThrow(/waiting for your recovery choice/);
    await expect(start(false)).rejects.toThrow(/waiting for a recovery choice/);
    const [dir] = await damagedDirs();
    expect(dir).toMatch(/^damaged-\d{8}-\d{6}/);
    expect(await readFile(path.join(workspaceDir, dir!, "solum.db"))).toEqual(damagedBytes);
    expect(warning.mock.calls.some(([message]) => /did not restore a backup by itself \(no-backup\)/.test(String(message)) && String(message).includes(dir!))).toBe(true);
    expect(ctx.databaseRecovery?.damagedDir).toBe(dir);
    ctx.db.close();
    opened = opened.filter((entry) => entry !== ctx);

    // The waiting state persists across restarts until the owner chooses, and only the confirmed journal-bound choice ends it.
    const waiting = await start();
    expect(waiting.recoveryOnly).toBe(true);
    expect(waiting.databaseRecovery).toMatchObject({ outcome: "awaiting-choice", reason: "no-backup", damagedDir: dir });
    expect(existsSync(dbPath)).toBe(false);
    const { request, close } = await serve(waiting, true);
    try {
      const boot = await (await request("GET", "/api/bootstrap")).json() as { recoveryJournal?: string; readOnly?: boolean };
      expect(boot.readOnly).toBe(true);
      expect(boot.recoveryJournal).toMatch(/^sha256:[0-9a-f]{64}$/);
      const listed = await (await request("GET", "/api/backups")).json() as { workspaceId?: string; recoveryJournal?: string; folder: string | null; backups: unknown[] };
      expect(listed).toMatchObject({ folder: null, backups: [], recoveryJournal: boot.recoveryJournal });
      expect(listed.workspaceId).toBeUndefined();
      expect((await request("POST", "/api/recovery/continue-empty", {})).status).toBe(400);
      expect((await request("POST", "/api/recovery/continue-empty", { confirm: true, recoveryJournal: "sha256:" + "0".repeat(64) })).status).toBe(409);
      const chosen = await request("POST", "/api/recovery/continue-empty", { confirm: true });
      expect(chosen.status).toBe(200);
      expect(await chosen.json()).toMatchObject({ restartRequired: true, recovery: { outcome: "empty", chosen: "empty" } });
      expect(existsSync(dbPath)).toBe(false);
    } finally {
      await close();
    }
    waiting.db.close();
    opened = opened.filter((entry) => entry !== waiting);

    const next = await start();
    expect(next.recoveryOnly).toBeUndefined();
    expect(next.db.listRecords()).toEqual([]);
    expect(next.databaseRecovery).toMatchObject({ outcome: "empty", chosen: "empty" });
    expect(await damagedDirs()).toEqual([dir!]);
    expect(existsSync(pinPath)).toBe(false);
  });

  it("waits for the owner's explicit choice when the configured backup folder has no backups at all", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "lost");
    await mkdir(backups, { recursive: true });
    updateSettings(initial, { advanced: { backupDir: backups } });
    initial.close();
    const pinPath = path.join(workspaceDir, ".workspace-identity");
    const dbPath = path.join(workspaceDir, "solum.db");
    await corrupt(dbPath);
    const damagedBytes = await readFile(dbPath);

    const waiting = await start();
    expect(waiting.recoveryOnly).toBe(true);
    expect(waiting.databaseRecovery).toMatchObject({ outcome: "awaiting-choice", reason: "no-backup", folder: await realpath(backups) });
    expect(waiting.databaseRecovery?.backup).toBeUndefined();
    expect(existsSync(dbPath)).toBe(false);
    expect(existsSync(pinPath)).toBe(false);
    expect(() => (waiting.scheduler as unknown as { init: unknown }).init).toThrow(/waiting for your recovery choice/);
    const [dir] = await damagedDirs();
    expect(await readFile(path.join(workspaceDir, dir!, "solum.db"))).toEqual(damagedBytes);

    const { request, close } = await serve(waiting, true);
    try {
      const boot = await (await request("GET", "/api/bootstrap")).json() as { recoveryJournal?: string; backupFolder?: string; readOnly?: boolean };
      expect(boot).toMatchObject({ readOnly: true, backupFolder: await realpath(backups) });
      expect(boot.recoveryJournal).toMatch(/^sha256:[0-9a-f]{64}$/);
      const chosen = await request("POST", "/api/recovery/continue-empty", { confirm: true });
      expect(chosen.status).toBe(200);
      expect(await chosen.json()).toMatchObject({ restartRequired: true, recovery: { outcome: "empty", chosen: "empty" } });
      expect(existsSync(dbPath)).toBe(false);
    } finally {
      await close();
    }
    waiting.db.close();
    opened = opened.filter((entry) => entry !== waiting);

    const next = await start();
    expect(next.recoveryOnly).toBeUndefined();
    expect(next.db.listRecords()).toEqual([]);
    expect(next.databaseRecovery).toMatchObject({ outcome: "empty", chosen: "empty" });
    expect(await damagedDirs()).toEqual([dir!]);
    expect(existsSync(pinPath)).toBe(false);
  });

  it("still lets a pinned workspace choose an empty workspace when its configured backup folder is now empty", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "lost");
    await makeBackup(initial, path.join(base, "earlier-backups"), new Date("2030-01-01T00:00:00Z"));
    await mkdir(backups, { recursive: true });
    updateSettings(initial, { advanced: { backupDir: backups } });
    initial.close();
    const pinPath = path.join(workspaceDir, ".workspace-identity");
    const pinBefore = await readFile(pinPath, "utf8");
    const workspaceId = (JSON.parse(pinBefore) as { workspaceId: string }).workspaceId;
    const dbPath = path.join(workspaceDir, "solum.db");
    await corrupt(dbPath);

    const waiting = await start();
    expect(waiting.recoveryOnly).toBe(true);
    expect(waiting.databaseRecovery).toMatchObject({ outcome: "awaiting-choice", reason: "no-backup", folder: await realpath(backups) });
    expect(existsSync(dbPath)).toBe(false);
    expect(await readFile(pinPath, "utf8")).toBe(pinBefore);
    const { request, close } = await serve(waiting, true);
    try {
      const listed = await (await request("GET", "/api/backups")).json() as { workspaceId?: string; backups: unknown[] };
      expect(listed.workspaceId).toBe(workspaceId);
      expect(listed.backups).toEqual([]);
      const chosen = await request("POST", "/api/recovery/continue-empty", { confirm: true });
      expect(chosen.status).toBe(200);
      expect(await chosen.json()).toMatchObject({ restartRequired: true, recovery: { outcome: "empty", chosen: "empty" } });
    } finally {
      await close();
    }
    waiting.db.close();
    opened = opened.filter((entry) => entry !== waiting);

    const next = await start();
    expect(next.recoveryOnly).toBeUndefined();
    expect(next.db.listRecords()).toEqual([]);
    expect(next.databaseRecovery).toMatchObject({ outcome: "empty", chosen: "empty" });
  });

  it("does not revive unavailable current consent during automatic damaged database recovery", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "known-backed-up");
    updateSettings(initial, {
      connections: { mcpServerEnabled: true, mcpHttpEnabled: true, repriseCaptureEnabled: true, tailscaleBridgeEnabled: true },
      models: { routingMode: "quota", defaultProvider: "claude", providerPriority: ["claude"], autoTaskProposals: true, autoFallbackOnRateLimit: true, whenOffline: "wait", taskOverrides: { chat: "claude" } },
      privacy: { gateStrictness: "standard", homeLocalOnly: false, homeWebSearch: true, skipSecureFields: false, scrubCaptures: false, keepSentText: true },
      scheduler: { enabled: true }, advanced: { dataRetentionDays: 30, soundRetentionDays: 7, trashRetentionDays: 7, versionRetentionDays: 7 },
    });
    initial.setSetting("privacy.telemetryAsked", true);
    initial.setSetting("privacy.telemetryShare", true);
    await makeBackup(initial, backups, new Date("2030-01-01T00:00:00Z"));
    updateSettings(initial, {
      connections: { mcpServerEnabled: false, mcpHttpEnabled: false, repriseCaptureEnabled: false, tailscaleBridgeEnabled: false },
      models: { routingMode: "manual", defaultProvider: "solum-local", autoTaskProposals: false, autoFallbackOnRateLimit: false, whenOffline: "tell" },
      privacy: { gateStrictness: "strict", homeLocalOnly: true, homeWebSearch: false, skipSecureFields: true, scrubCaptures: true, keepSentText: false },
      scheduler: { enabled: false },
    });
    initial.close();
    // Destroy only this disposable SQLite fixture; no record from it is readable.
    await writeFile(path.join(workspaceDir, "solum.db"), Buffer.alloc(8192, 0xaa));
    const ctx = await start(), settings = getSettings(ctx.db);
    expect(ctx.databaseRecovery?.outcome).toBe("restored");
    expect(ctx.db.getRecord("known-backed-up")).not.toBeNull();
    expect(settings.connections).toMatchObject({ mcpServerEnabled: false, mcpHttpEnabled: false, repriseCaptureEnabled: false, tailscaleBridgeEnabled: false });
    expect(settings.models).toMatchObject({ routingMode: "manual", defaultProvider: "solum-local", providerPriority: [], autoTaskProposals: false, autoFallbackOnRateLimit: false, whenOffline: "tell", taskOverrides: { chat: "" } });
    expect(settings.models.roles.chat.order).toEqual(["solum-local"]);
    expect(settings.privacy).toMatchObject({ gateStrictness: "strict", homeLocalOnly: true, homeWebSearch: false, skipSecureFields: true, scrubCaptures: true, keepSentText: false, telemetryAsked: false, telemetryShare: false });
    expect(settings.scheduler.enabled).toBe(false);
    expect(settings.advanced).toMatchObject({ dataRetentionDays: 0, soundRetentionDays: 0, trashRetentionDays: 0, versionRetentionDays: 0 });
    expect(captureChoice(ctx.db).on).toBe(false);
    expect(JSON.parse(await readFile(path.join(workspaceDir, "restore", "state.json"), "utf8"))).toMatchObject({ consentReset: true });
    const [damaged] = await damagedDirs();
    expect(await readFile(path.join(workspaceDir, damaged!, "solum.db"))).toEqual(Buffer.alloc(8192, 0xaa));
  });

  it("restores the newest verified backup of this workspace when solum.db is damaged and reports it in /api/bootstrap", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "kept");
    const { name } = await makeBackup(initial, backups, new Date("2030-01-01T00:00:00Z"));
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
    const first = await makeBackup(initial, backups, new Date("2030-01-01T00:00:00Z"));
    add(initial, "newer");
    const second = await createBackup(initial, backups, { now: new Date("2030-01-02T00:00:00Z") });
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

  it("waits for the owner when every backup is damaged, keeping the damaged backups and the damaged database", async () => {
    const { name } = await damagedWorkspace();

    const ctx = await start();
    expect(ctx.recoveryOnly).toBe(true);
    expect(ctx.databaseRecovery).toMatchObject({ outcome: "awaiting-choice", reason: "backup-damaged" });
    // No writable empty workspace was opened while waiting.
    expect(existsSync(path.join(workspaceDir, "solum.db"))).toBe(false);
    expect(() => (ctx.db as unknown as OneDb).listRecords()).toThrow(/not open/);
    expect(await readdir(backups)).toEqual([name]);
    expect(await damagedDirs()).toHaveLength(1);
    expect(warning.mock.calls.some(([message]) => /did not restore a backup by itself/.test(String(message)) && /Waiting for your choice/.test(String(message)))).toBe(true);
  });

  it("never restores another workspace's backup when this workspace's identity cannot be verified", async () => {
    // Workspace B makes a verified backup in the shared folder; it shows a foreign record.
    const otherDir = path.join(base, "workspace-b");
    const folderB = path.join(base, "shared-backups");
    const other = new OneDb({ workspaceDir: otherDir });
    add(other, "foreign-record");
    await makeBackup(other, folderB, new Date("2030-01-01T00:00:00Z"));
    other.close();

    // Workspace A is damaged and never pinned an identity (it never made a backup); the damaged database cannot be read for one.
    const initial = new OneDb({ workspaceDir });
    add(initial, "mine");
    initial.close();
    await writeFile(path.join(workspaceDir, ".backup-folder"), JSON.stringify({ folder: folderB }) + "\n");
    expect(existsSync(path.join(workspaceDir, ".workspace-identity"))).toBe(false);
    await corrupt(path.join(workspaceDir, "solum.db"));

    const ctx = await start();
    expect(ctx.recoveryOnly).toBe(true);
    expect(ctx.databaseRecovery).toMatchObject({ outcome: "awaiting-choice", reason: "identity-unverified" });
    expect(existsSync(path.join(workspaceDir, "solum.db"))).toBe(false);
    // No identity was pinned and no foreign record was put anywhere.
    expect(existsSync(path.join(workspaceDir, ".workspace-identity"))).toBe(false);
    const [dir] = await damagedDirs();
    expect(existsSync(path.join(workspaceDir, dir!, "solum.db"))).toBe(true);
  });

  it("skips a newer backup that belongs to another workspace and restores this workspace's own older one", async () => {
    const folder = path.join(base, "shared");
    const mine = new OneDb({ workspaceDir });
    add(mine, "my-record");
    const own = await makeBackup(mine, folder, new Date("2030-01-01T00:00:00Z"));
    mine.close();
    // A newer backup of another workspace lands in the same folder.
    const other = new OneDb({ workspaceDir: path.join(base, "other-workspace") });
    add(other, "foreign-record");
    await makeBackup(other, folder, new Date("2030-01-02T00:00:00Z"));
    other.close();
    await corrupt(path.join(workspaceDir, "solum.db"));

    const ctx = await start();
    expect(ctx.databaseRecovery).toMatchObject({ outcome: "restored", backup: { name: own.name } });
    expect(ctx.db.getRecord("my-record")).not.toBeNull();
    expect(ctx.db.getRecord("foreign-record")).toBeNull();
  });

  it("does not silently pick an older plain backup or an empty workspace when the newest own backup is encrypted", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "older-plain");
    await makeBackup(initial, backups, new Date("2030-01-01T00:00:00Z"));
    const id = await encryptBackups(initial, "correct horse battery staple", null);
    add(initial, "encrypted-newest");
    const encrypted = await createBackup(initial, backups, { seen: id, now: new Date("2030-01-02T00:00:00Z") });
    initial.close();
    const pinBefore = await readFile(path.join(workspaceDir, ".workspace-identity"), "utf8");
    await corrupt(path.join(workspaceDir, "solum.db"));

    const ctx = await start();
    expect(ctx.recoveryOnly).toBe(true);
    expect(ctx.databaseRecovery).toMatchObject({ outcome: "awaiting-choice", reason: "encrypted", candidate: encrypted.name });
    expect(ctx.databaseRecovery?.backup).toBeUndefined();
    // Neither the older plain backup nor an empty workspace was taken silently as the answer, and the waiting state did
    // not open a workspace, pin a new identity or make a new plaintext backup.
    expect(existsSync(path.join(workspaceDir, "solum.db"))).toBe(false);
    expect(await readFile(path.join(workspaceDir, ".workspace-identity"), "utf8")).toBe(pinBefore);
    expect(await readdir(backups)).toHaveLength(2);
    expect(warning.mock.calls.some(([message]) => /did not restore a backup by itself.*encrypted/.test(String(message)) && String(message).includes(encrypted.name))).toBe(true);
  });

  it("refuses to pin a backup to a workspace whose pinned folder does not match", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "kept");
    await makeBackup(initial, backups, new Date("2030-01-01T00:00:00Z"));
    initial.close();
    const pin = JSON.parse(await readFile(path.join(workspaceDir, ".workspace-identity"), "utf8")) as { workspaceId: string; folder: string };
    expect(pin.folder).toBe(await realpath(workspaceDir));
    await writeFile(path.join(workspaceDir, ".workspace-identity"), JSON.stringify({ ...pin, folder: "/somewhere/else" }) + "\n");
    const pinBefore = await readFile(path.join(workspaceDir, ".workspace-identity"), "utf8");
    await corrupt(path.join(workspaceDir, "solum.db"));

    const ctx = await start();
    expect(ctx.recoveryOnly).toBe(true);
    expect(ctx.databaseRecovery).toMatchObject({ outcome: "awaiting-choice", reason: "identity-unverified" });
    expect(existsSync(path.join(workspaceDir, "solum.db"))).toBe(false);
    // The rejected pin is left as it was; nothing was replaced by a new workspace identity.
    expect(await readFile(path.join(workspaceDir, ".workspace-identity"), "utf8")).toBe(pinBefore);
  });

  it("preserves the original when the restore itself fails", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "kept");
    await makeBackup(initial, backups, new Date("2030-01-01T00:00:00Z"));
    initial.close();
    await corrupt(path.join(workspaceDir, "solum.db"));
    const damagedBytes = await readFile(path.join(workspaceDir, "solum.db"));
    // The restore folder cannot be made, so preparing the restore fails after the damaged files were set aside.
    await writeFile(path.join(workspaceDir, "restore"), "in the way");

    const ctx = await start();
    expect(ctx.recoveryOnly).toBe(true);
    expect(ctx.databaseRecovery).toMatchObject({ outcome: "awaiting-choice", reason: "restore-failed" });
    const [dir] = await damagedDirs();
    expect(await readFile(path.join(workspaceDir, dir!, "solum.db"))).toEqual(damagedBytes);
    expect(existsSync(path.join(workspaceDir, "solum.db"))).toBe(false);
  });

  it("defers without moving anything while another program holds the restore lease", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "kept");
    await makeBackup(initial, backups, new Date("2030-01-01T00:00:00Z"));
    initial.close();
    const dbPath = path.join(workspaceDir, "solum.db");
    await corrupt(dbPath);
    const damagedBytes = await readFile(dbPath);
    const { DatabaseSync } = await import("node:sqlite");
    const lock = new DatabaseSync(path.join(workspaceDir, "restore.lock"));
    lock.exec("BEGIN EXCLUSIVE");
    try {
      await expect(start()).rejects.toThrow(/another program is preparing or cancelling a restore/);
      // The original is still in place, nothing was moved aside and nothing was restored or emptied.
      expect(await readFile(dbPath)).toEqual(damagedBytes);
      expect(await damagedDirs()).toEqual([]);
      expect(existsSync(path.join(workspaceDir, "restore", "state.json"))).toBe(false);
    } finally {
      lock.exec("ROLLBACK");
      lock.close();
    }
    // Once the lease is free the same start recovers normally.
    const ctx = await start();
    expect(ctx.databaseRecovery).toMatchObject({ outcome: "restored" });
    expect(ctx.db.getRecord("kept")).not.toBeNull();
  });

  it("resumes an interrupted move of the damaged files instead of skipping the recovery", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "lost");
    initial.close();
    const dbPath = path.join(workspaceDir, "solum.db");
    await corrupt(dbPath);
    const damagedBytes = await readFile(dbPath);
    // A stop after the first rename: solum.db is in damaged-…, the sidecar is still at the root, the journal says "moving".
    const dir = "damaged-20300101-000000";
    await (await import("node:fs/promises")).mkdir(path.join(workspaceDir, dir), { recursive: true });
    await (await import("node:fs/promises")).rename(dbPath, path.join(workspaceDir, dir, "solum.db"));
    await writeFile(path.join(workspaceDir, "solum.db-wal"), "synthetic wal");
    await writeFile(path.join(workspaceDir, ".recovery-journal.json"), JSON.stringify({
      version: 1, at: "2030-01-01T00:00:00.000Z", damagedDir: dir, files: ["solum.db", "solum.db-wal"], step: "moving",
    }));

    // While the interrupted journal is not finished, a solum-mcp style open refuses instead of creating a database.
    await expect(start(false)).rejects.toThrow(/waiting for a recovery choice/);
    expect(existsSync(dbPath)).toBe(false);

    const ctx = await start();
    expect(ctx.databaseIntegrity.status).toBe("fail");
    expect(ctx.recoveryOnly).toBe(true);
    expect(ctx.databaseRecovery).toMatchObject({ outcome: "awaiting-choice", reason: "no-backup", damagedDir: dir });
    expect(await readFile(path.join(workspaceDir, dir, "solum.db"))).toEqual(damagedBytes);
    expect(await readFile(path.join(workspaceDir, dir, "solum.db-wal"), "utf8")).toBe("synthetic wal");
    expect(await damagedDirs()).toEqual([dir]);
    const journal = JSON.parse(await readFile(path.join(workspaceDir, ".recovery-journal.json"), "utf8")) as { step: string; outcome: string; reason?: string };
    expect(journal).toMatchObject({ step: "done", outcome: "awaiting-choice", reason: "no-backup" });
  });

  it("never writes through a symbolic link at the backup-folder pointer", async () => {
    const { readBackupFolder, rememberBackupFolder } = await import("@solum/core");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(workspaceDir, { recursive: true });
    const target = path.join(base, "elsewhere.json");
    await writeFile(target, "do not touch");
    await symlink(target, path.join(workspaceDir, ".backup-folder"));
    // A link is not Solum's own pointer: it is ignored (and not followed).
    expect(readBackupFolder(workspaceDir)).toBeNull();
    rememberBackupFolder(workspaceDir, backups);
    expect(await readFile(target, "utf8")).toBe("do not touch");
    expect(readBackupFolder(workspaceDir)).toBe(backups);
    const info = await (await import("node:fs/promises")).lstat(path.join(workspaceDir, ".backup-folder"));
    expect(info.isSymbolicLink()).toBe(false);
  });

  it("applies a restore that was already prepared even when the old database is damaged", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "kept");
    const { name } = await makeBackup(initial, backups, new Date("2030-01-01T00:00:00Z"));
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
    expect(await realpath(getSettings(ctx.db).advanced.backupDir!)).toBe(await realpath(backups));
  });

  it("does not run the startup check for solum-mcp style opens or when SOLUM_SKIP_DB_CHECK=1", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "kept");
    initial.close();
    const mcp = await start(false);
    expect(mcp.databaseIntegrity).toMatchObject({ status: "skipped", reason: "not-daemon", durationMs: 0 });
    mcp.db.close();
    opened = opened.filter((ctx) => ctx !== mcp);

    vi.stubEnv("SOLUM_SKIP_DB_CHECK", "1");
    const skipped = await start(true);
    expect(skipped.databaseIntegrity).toMatchObject({ status: "skipped", reason: "disabled", durationMs: 0 });
    skipped.db.close();
    opened = opened.filter((ctx) => ctx !== skipped);
    vi.unstubAllEnvs();

    // A corrupt database is not moved aside by a non-daemon open: that open does not pay for the check.
    await corrupt(path.join(workspaceDir, "solum.db"));
    const mcpCorrupt = await start(false);
    expect(mcpCorrupt.databaseIntegrity).toMatchObject({ status: "skipped", reason: "not-daemon", durationMs: 0 });
    expect(mcpCorrupt.databaseRecovery).toBeUndefined();
    expect(await damagedDirs()).toEqual([]);
  });

  it("keeps waiting without opening a workspace across restarts until the owner chooses", async () => {
    await damagedWorkspace();
    const pinBefore = await readFile(path.join(workspaceDir, ".workspace-identity"), "utf8");

    const first = await start();
    expect(first.recoveryOnly).toBe(true);
    expect(first.databaseRecovery).toMatchObject({ outcome: "awaiting-choice", reason: "backup-damaged" });
    const second = await start();
    expect(second.recoveryOnly).toBe(true);
    expect(second.databaseRecovery).toMatchObject({ outcome: "awaiting-choice", reason: "backup-damaged" });
    expect(existsSync(path.join(workspaceDir, "solum.db"))).toBe(false);
    expect(await damagedDirs()).toHaveLength(1);
    expect(await readFile(path.join(workspaceDir, ".workspace-identity"), "utf8")).toBe(pinBefore);
    // A solum-mcp style open refuses too instead of creating a fresh database while the choice is open.
    await expect(start(false)).rejects.toThrow(/waiting for a recovery choice/);
    expect(existsSync(path.join(workspaceDir, "solum.db"))).toBe(false);
  });

  it("answers only the read-only recovery status, backup list and recovery choice, and refuses records, backup creation and MCP", async () => {
    const { name } = await damagedWorkspace();
    const ctx = await start();
    expect(ctx.recoveryOnly).toBe(true);
    const { request, close } = await serve(ctx);
    try {
      const boot = await request("GET", "/api/bootstrap");
      expect(boot.status).toBe(200);
      const data = await boot.json() as { recoveryOnly: boolean; readOnly: boolean; databaseRecovery: { outcome: string }; databaseIntegrity: { status: string } };
      expect(data).toMatchObject({ recoveryOnly: true, readOnly: true, databaseRecovery: { outcome: "awaiting-choice" }, databaseIntegrity: { status: "fail" } });

      const list = await request("GET", "/api/backups");
      expect(list.status).toBe(200);
      const listed = await list.json() as { backups: { name: string }[]; recoveryOnly: boolean };
      expect(listed.recoveryOnly).toBe(true);
      expect(listed.backups.map((backup) => backup.name)).toEqual([name]);

      expect((await request("GET", "/health")).status).toBe(200);

      for (const [method, pathname, body] of [
        ["POST", "/api/records", { type: "note", title: "dummy", provenance: "user_direct" }],
        ["GET", "/api/records", undefined],
        ["POST", "/api/backups", {}],
        ["POST", "/api/chat", { message: "hello" }],
        ["POST", "/api/task-runs/fixture/start", {}],
        ["GET", "/api/task-runs/fixture", undefined],
        ["POST", "/api/settings/reset", {}],
        ["POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "initialize", params: {} }],
      ] as const) {
        const response = await request(method, pathname, body);
        expect(response.status, `${method} ${pathname}`).toBe(503);
        expect((await response.json() as { error: string }).error, `${method} ${pathname}`).toMatch(/waiting for your recovery choice/);
      }

      // Nothing above opened or wrote a workspace database; the context's own handles refuse ordinary work.
      expect(existsSync(path.join(workspaceDir, "solum.db"))).toBe(false);
      expect(() => (ctx.db as unknown as OneDb).createRecord({ type: "note", title: "dummy", provenance: "user_direct" })).toThrow(/not open/);
      expect(() => (ctx.scheduler as unknown as { init: unknown }).init).toThrow(/waiting for your recovery choice/);
      expect(() => (ctx.memoryHub as unknown as { init: unknown }).init).toThrow(/waiting for your recovery choice/);
      expect(ctx.db.close()).toBeUndefined();
      // Daemon shutdown closes the managers: that is a harmless no-op in recovery-only mode while real work is refused.
      await expect(Promise.resolve((ctx.mcpServers as unknown as { close: () => unknown }).close())).resolves.toBeUndefined();
      await expect(Promise.resolve((ctx.inboxServer as unknown as { close: () => unknown }).close())).resolves.toBeUndefined();
      await expect(Promise.resolve((ctx.repriseImport as unknown as { close: () => unknown }).close())).resolves.toBeUndefined();
      expect(() => (ctx.mcpServers as unknown as { list: unknown }).list).toThrow(/waiting for your recovery choice/);
      // The request pipeline reads the pending chat consent question for every request, including recovery routes.
      expect((ctx.chatQueue as unknown as { consent: () => string }).consent()).toBe("");
      expect(() => (ctx.chatQueue as unknown as { hint: unknown }).hint).toThrow(/waiting for your recovery choice/);
    } finally {
      await close();
    }
  });

  it("lets the owner choose the encrypted backup from the waiting status and restores it on the next start", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "older-plain");
    await makeBackup(initial, backups, new Date("2030-01-01T00:00:00Z"));
    const id = await encryptBackups(initial, "correct horse battery staple", null);
    add(initial, "encrypted-newest");
    const encrypted = await createBackup(initial, backups, { seen: id, now: new Date("2030-01-02T00:00:00Z") });
    initial.close();
    await corrupt(path.join(workspaceDir, "solum.db"));

    const waiting = await start();
    expect(waiting.recoveryOnly).toBe(true);
    expect(waiting.databaseRecovery).toMatchObject({ outcome: "awaiting-choice", reason: "encrypted", candidate: encrypted.name });
    const { request, close } = await serve(waiting, true);
    try {
      const listed = await (await request("GET", "/api/backups")).json() as { workspace: string; folder: string; backups: { name: string; digest: string; encrypted?: true }[] };
      const shown = listed.backups.find((backup) => backup.name === encrypted.name)!;
      expect(shown.encrypted).toBe(true);
      // Without the explicit confirmation the restore is refused.
      const unconfirmed = await request("POST", "/api/backups/restore", { name: encrypted.name, workspace: listed.workspace, folder: listed.folder, digest: shown.digest, passphrase: "correct horse battery staple" });
      expect(unconfirmed.status).toBe(400);
      const prepared = await request("POST", "/api/backups/restore", {
        name: encrypted.name, workspace: listed.workspace, folder: listed.folder, digest: shown.digest, confirm: true, passphrase: "correct horse battery staple",
      });
      expect(prepared.status).toBe(200);
      expect((await prepared.json() as { restore: { done: boolean } }).restore.done).toBe(false);
      // Preparing the restore still does not open a workspace database.
      expect(existsSync(path.join(workspaceDir, "solum.db"))).toBe(false);
    } finally {
      await close();
    }
    waiting.db.close();
    opened = opened.filter((ctx) => ctx !== waiting);

    // The next start applies the prepared restore the owner chose and resolves the waiting state.
    const restored = await start();
    expect(restored.recoveryOnly).toBeUndefined();
    expect(restored.databaseRecovery).toBeUndefined();
    expect(restored.db.getRecord("encrypted-newest")).not.toBeNull();
  });

  it("continues with an empty workspace only on the owner's explicit choice, keeping the damaged copy", async () => {
    await damagedWorkspace();
    const waiting = await start();
    expect(waiting.recoveryOnly).toBe(true);
    const { request, close } = await serve(waiting, true);
    try {
      // Without the explicit confirmation nothing changes.
      expect((await request("POST", "/api/recovery/continue-empty", {})).status).toBe(400);
      const chosen = await request("POST", "/api/recovery/continue-empty", { confirm: true });
      expect(chosen.status).toBe(200);
      expect(await chosen.json()).toMatchObject({ recovery: { outcome: "empty", chosen: "empty" } });
      // The choice is recorded; the workspace is still closed until the next start.
      expect(existsSync(path.join(workspaceDir, "solum.db"))).toBe(false);
    } finally {
      await close();
    }
    waiting.db.close();
    opened = opened.filter((ctx) => ctx !== waiting);

    const next = await start();
    expect(next.recoveryOnly).toBeUndefined();
    expect(next.db.listRecords()).toEqual([]);
    expect(next.databaseRecovery).toMatchObject({ outcome: "empty", chosen: "empty" });
    expect(await damagedDirs()).toHaveLength(1);
    expect(next.db.getSetting("database.recovery")).toMatchObject({ outcome: "empty", chosen: "empty" });
    next.db.close();
    opened = opened.filter((ctx) => ctx !== next);

    // Following starts are normal and keep the notice in the new database.
    const third = await start();
    expect(third.recoveryOnly).toBeUndefined();
    expect(third.db.getSetting("database.recovery")).toMatchObject({ outcome: "empty", chosen: "empty" });
  });

  it("rejects a recovery journal that names a non-owned file or escapes the workspace without moving anything", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "lost");
    initial.close();
    await corrupt(path.join(workspaceDir, "solum.db"));
    const damagedBytes = await readFile(path.join(workspaceDir, "solum.db"));
    const sibling = path.join(base, "sibling.txt");
    await writeFile(sibling, "not solum's");
    const journals: unknown[] = [
      // A sibling file outside the workspace named as if it were a database sidecar.
      { version: 1, at: "2030-01-01T00:00:00.000Z", damagedDir: "damaged-20300101-000000", files: ["solum.db", "../sibling.txt"], step: "moving" },
      // A damaged folder name that leaves the workspace.
      { version: 1, at: "2030-01-01T00:00:00.000Z", damagedDir: "../outside", files: ["solum.db"], step: "moving" },
      { version: 1, at: "2030-01-01T00:00:00.000Z", damagedDir: "damaged-20300101-000000", files: [".workspace-identity"], step: "moving" },
      // Unknown enum values.
      { version: 1, at: "2030-01-01T00:00:00.000Z", damagedDir: "damaged-20300101-000000", files: ["solum.db"], step: "bogus" },
      { version: 1, at: "2030-01-01T00:00:00.000Z", damagedDir: "damaged-20300101-000000", files: ["solum.db"], step: "done", outcome: "weird" },
      { version: 1, at: "2030-01-01T00:00:00.000Z", damagedDir: "damaged-20300101-000000", files: ["solum.db"], step: "done", outcome: "awaiting-choice", reason: "unknown-reason" },
      { version: 1, at: "2030-01-01T00:00:00.000Z", damagedDir: "damaged-20300101-000000", files: ["solum.db"], step: "done", outcome: "awaiting-choice", resolved: "maybe" },
    ];
    for (const journal of journals) {
      await writeFile(path.join(workspaceDir, ".recovery-journal.json"), JSON.stringify(journal));
      const ctx = await start();
      expect(ctx.recoveryOnly, JSON.stringify(journal)).toBe(true);
      expect(ctx.databaseRecovery, JSON.stringify(journal)).toMatchObject({ outcome: "awaiting-choice", reason: "journal-invalid" });
      expect(await damagedDirs(), JSON.stringify(journal)).toEqual([]);
      expect(await readFile(path.join(workspaceDir, "solum.db"))).toEqual(damagedBytes);
      expect(await readFile(sibling, "utf8")).toBe("not solum's");
      expect(await readFile(path.join(workspaceDir, ".recovery-journal.json"), "utf8")).toBe(JSON.stringify(journal));
      ctx.db.close();
      opened = opened.filter((entry) => entry !== ctx);
    }
    // Broken JSON and a link at the journal name fail closed too.
    await writeFile(path.join(workspaceDir, ".recovery-journal.json"), "{ not json");
    expect((await start()).databaseRecovery).toMatchObject({ outcome: "awaiting-choice", reason: "journal-invalid" });
    const linkTarget = path.join(base, "journal-target.json");
    await writeFile(linkTarget, JSON.stringify({ version: 1, at: "2030-01-01T00:00:00.000Z", damagedDir: "damaged-20300101-000000", files: ["solum.db"], step: "moving" }));
    await rm(path.join(workspaceDir, ".recovery-journal.json"), { force: true });
    await symlink(linkTarget, path.join(workspaceDir, ".recovery-journal.json"));
    const linked = await start();
    expect(linked.recoveryOnly).toBe(true);
    expect(linked.databaseRecovery).toMatchObject({ outcome: "awaiting-choice", reason: "journal-invalid" });
    expect(await damagedDirs()).toEqual([]);
  });

  it("never writes the recovery journal through a symbolic link at a predictable temporary path", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "lost");
    initial.close();
    await corrupt(path.join(workspaceDir, "solum.db"));
    const target = path.join(base, "do-not-touch.txt");
    await writeFile(target, "do not touch");
    // The old temporary name was predictable from the process id; a link placed there must not be followed.
    await symlink(target, path.join(workspaceDir, `.recovery-journal.json.${process.pid}.tmp`));
    const ctx = await start();
    expect(ctx.databaseRecovery).toMatchObject({ outcome: "awaiting-choice", reason: "no-backup" });
    expect(await readFile(target, "utf8")).toBe("do not touch");
    const journal = JSON.parse(await readFile(path.join(workspaceDir, ".recovery-journal.json"), "utf8")) as { step: string; outcome: string; reason?: string };
    expect(journal).toMatchObject({ step: "done", outcome: "awaiting-choice", reason: "no-backup" });
    // No new temporary journal file is left behind; only the link that was planted there is still there.
    expect((await readdir(workspaceDir)).filter((name) => name.startsWith(".recovery-journal.json.") && name.endsWith(".tmp"))).toEqual([`.recovery-journal.json.${process.pid}.tmp`]);
  });

  it("does not restore a backup whose manifest claims this workspace but whose verified database belongs to another one", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "mine");
    const own = await makeBackup(initial, backups, new Date("2030-01-01T00:00:00Z"));
    initial.close();
    const pin = JSON.parse(await readFile(path.join(workspaceDir, ".workspace-identity"), "utf8")) as { workspaceId: string };
    // Workspace B makes a verified backup in the same folder ...
    const other = new OneDb({ workspaceDir: path.join(base, "other-workspace") });
    add(other, "foreign-record");
    const foreign = await makeBackup(other, backups, new Date("2030-01-02T00:00:00Z"));
    other.close();
    // ... and its manifest is edited to claim workspace A's pinned id. The files still verify (manifest.json is not in the
    // hashed file list), but the database inside carries workspace B's own id.
    const manifestPath = path.join(backups, foreign.name, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { workspaceId: string; files: { path: string }[] };
    expect(manifest.files.some((file) => file.path === "manifest.json")).toBe(false);
    await writeFile(manifestPath, JSON.stringify({ ...manifest, workspaceId: pin.workspaceId }));
    await rename(path.join(backups, own.name), path.join(base, `held-${own.name}`));
    await corrupt(path.join(workspaceDir, "solum.db"));

    const waiting = await start();
    expect(waiting.recoveryOnly).toBe(true);
    expect(waiting.databaseRecovery).toMatchObject({ outcome: "awaiting-choice", reason: "backup-identity-mismatch" });
    expect(waiting.databaseRecovery?.backup).toBeUndefined();
    expect(existsSync(path.join(workspaceDir, "solum.db"))).toBe(false);
    waiting.db.close();
    opened = opened.filter((ctx) => ctx !== waiting);
    await rename(path.join(base, `held-${own.name}`), path.join(backups, own.name));
  });

  it("lets a confirmed restore resolve an untrusted recovery journal instead of staying in recovery-only", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "kept");
    const { name } = await makeBackup(initial, backups, new Date("2030-01-01T00:00:00Z"));
    initial.close();
    await corrupt(path.join(workspaceDir, "solum.db"));
    await writeFile(path.join(workspaceDir, ".recovery-journal.json"), "{ not json");

    const waiting = await start();
    expect(waiting.recoveryOnly).toBe(true);
    expect(waiting.databaseRecovery).toMatchObject({ outcome: "awaiting-choice", reason: "journal-invalid" });
    const { request, close } = await serve(waiting, true);
    try {
      const listed = await (await request("GET", "/api/backups")).json() as { workspace: string; folder: string; backups: { name: string; digest: string }[] };
      const shown = listed.backups.find((backup) => backup.name === name)!;
      expect(shown).toBeDefined();
      const prepared = await request("POST", "/api/backups/restore", { name, workspace: listed.workspace, folder: listed.folder, digest: shown.digest, confirm: true });
      expect(prepared.status).toBe(200);
    } finally {
      await close();
    }
    waiting.db.close();
    opened = opened.filter((ctx) => ctx !== waiting);

    // The next start applies the restore the owner confirmed and records that choice in place of the broken marker.
    const restored = await start();
    expect(restored.recoveryOnly).toBeUndefined();
    expect(restored.databaseRecovery).toBeUndefined();
    expect(restored.db.getRecord("kept")).not.toBeNull();
    const journal = JSON.parse(await readFile(path.join(workspaceDir, ".recovery-journal.json"), "utf8")) as { version: number; step: string; outcome: string; resolved?: string; damagedDir: string };
    expect(journal).toMatchObject({ version: 1, step: "done", outcome: "awaiting-choice", resolved: "restore" });
    expect(journal.damagedDir).toMatch(/^damaged-\d{8}-\d{6}/);
  });

  it("restores a workspace reached through a symbolic link alias when the pinned folder is its real path", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "kept");
    await makeBackup(initial, backups, new Date("2030-01-01T00:00:00Z"));
    initial.close();
    await corrupt(path.join(workspaceDir, "solum.db"));
    // A directory symlink, as /var -> /private/var on macOS: the same workspace by another path.
    const alias = path.join(base, "workspace-alias");
    await symlink(workspaceDir, alias);

    const ctx = await createSolumContext({ workspaceDir: alias, port: 0, finishRestore: true });
    opened.push(ctx);
    expect(ctx.recoveryOnly).toBeUndefined();
    expect(ctx.databaseRecovery).toMatchObject({ outcome: "restored" });
    expect(ctx.db.getRecord("kept")).not.toBeNull();
  });

  it("keeps the recovery confirmation in the atomic ready restore state and resolves after a stop between exchange and journal update", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "kept");
    const { name } = await makeBackup(initial, backups, new Date("2030-01-01T00:00:00Z"));
    initial.close();
    await corrupt(path.join(workspaceDir, "solum.db"));
    await writeFile(path.join(workspaceDir, ".recovery-journal.json"), "{ not json");
    const waiting = await start();
    expect(waiting.recoveryOnly).toBe(true);
    let shown: { name: string; digest: string } | undefined;
    const { request, close } = await serve(waiting, true);
    try {
      const listed = await (await request("GET", "/api/backups")).json() as { workspace: string; folder: string; backups: { name: string; digest: string }[] };
      shown = listed.backups.find((backup) => backup.name === name)!;
      const prepared = await request("POST", "/api/backups/restore", { name, workspace: listed.workspace, folder: listed.folder, digest: shown.digest, confirm: true });
      expect(prepared.status).toBe(200);
    } finally {
      await close();
    }
    waiting.db.close();
    opened = opened.filter((ctx) => ctx !== waiting);

    // The owner's confirmation is part of the same atomic ready-state write: there is no window after prepareRestore in
    // which the restore is ready but its confirmation is missing.
    type State = { step: string; recoveryConfirmation?: { id: string; backup: string; digest: string; journal: string } };
    const ready = JSON.parse(await readFile(path.join(workspaceDir, "restore", "state.json"), "utf8")) as State;
    expect(ready.step).toBe("ready");
    expect(ready.recoveryConfirmation).toMatchObject({ backup: name, digest: shown!.digest });
    expect(ready.recoveryConfirmation!.journal).toMatch(/^sha256:/);

    // The exchange finishes (as applyRestore does at the start) and the process stops before the journal is marked resolved.
    const applied = await applyRestore(workspaceDir);
    expect(applied?.done).toBe(true);
    const finished = JSON.parse(await readFile(path.join(workspaceDir, "restore", "state.json"), "utf8")) as State;
    expect(finished.step).toBe("done");
    expect(finished.recoveryConfirmation).toMatchObject({ id: applied!.id, backup: name, digest: applied!.backup.digest });
    // The journal is still the untrusted marker: the resolution did not happen yet.
    expect(await readFile(path.join(workspaceDir, ".recovery-journal.json"), "utf8")).toBe("{ not json");

    // The next start finds applyRestore already done (null) and still resolves from the confirmation in the state.
    const next = await start();
    expect(next.recoveryOnly).toBeUndefined();
    expect(next.databaseRecovery).toBeUndefined();
    expect(next.db.getRecord("kept")).not.toBeNull();
    const journal = JSON.parse(await readFile(path.join(workspaceDir, ".recovery-journal.json"), "utf8")) as { resolved?: string };
    expect(journal.resolved).toBe("restore");
  });

  it("does not let an unrelated or unconfirmed finished restore resolve a waiting recovery", async () => {
    await damagedWorkspace();
    const digest = "a".repeat(64);
    const finish = async (extra: Record<string, unknown> = {}) => {
      await mkdir(path.join(workspaceDir, "restore"), { recursive: true });
      await writeFile(path.join(workspaceDir, "restore", "state.json"), JSON.stringify({
        backup: { name: "solum-backup-20300101-000000", createdAt: "2030-01-01T00:00:00.000Z", format: 1, workspaceId: "old", scheduled: false, bytes: 1, digest },
        copy: "old-done-restore", aside: "before-restore-old", step: "done", finishedAt: "2030-01-01T00:00:00.000Z", ...extra,
      }));
    };
    // (a) A finished restore with no recovery confirmation at all (such as one restored from Settings before).
    await finish();
    const first = await start();
    expect(first.recoveryOnly).toBe(true);
    expect(first.databaseRecovery).toMatchObject({ outcome: "awaiting-choice", reason: "backup-damaged" });
    expect(existsSync(path.join(workspaceDir, "solum.db"))).toBe(false);
    first.db.close();
    opened = opened.filter((ctx) => ctx !== first);

    // (b) A confirmation whose id is not the finished restore's id.
    await finish({ recoveryConfirmation: { id: "another-restore", backup: "solum-backup-20300101-000000", digest, journal: `sha256:${"0".repeat(64)}`, at: "2030-01-02T00:00:00.000Z" } });
    const second = await start();
    expect(second.recoveryOnly).toBe(true);
    expect(second.databaseRecovery).toMatchObject({ outcome: "awaiting-choice", reason: "backup-damaged" });
    second.db.close();
    opened = opened.filter((ctx) => ctx !== second);

    // (c) A self-consistent confirmation for this restore, but for a different journal than the one waiting now.
    await finish({ recoveryConfirmation: { id: "old-done-restore", backup: "solum-backup-20300101-000000", digest, journal: `sha256:${"0".repeat(64)}`, at: "2030-01-02T00:00:00.000Z" } });
    const third = await start();
    expect(third.recoveryOnly).toBe(true);
    expect(third.databaseRecovery).toMatchObject({ outcome: "awaiting-choice", reason: "backup-damaged" });
    expect(existsSync(path.join(workspaceDir, "solum.db"))).toBe(false);
  });

  it("skips a verified backup with a mismatched database identity and restores this workspace's own older backup", async () => {
    const initial = new OneDb({ workspaceDir });
    add(initial, "mine");
    const own = await makeBackup(initial, backups, new Date("2030-01-01T00:00:00Z"));
    initial.close();
    const pin = JSON.parse(await readFile(path.join(workspaceDir, ".workspace-identity"), "utf8")) as { workspaceId: string };
    const other = new OneDb({ workspaceDir: path.join(base, "other-workspace") });
    add(other, "foreign-record");
    const foreign = await makeBackup(other, backups, new Date("2030-01-02T00:00:00Z"));
    other.close();
    const manifestPath = path.join(backups, foreign.name, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { workspaceId: string };
    await writeFile(manifestPath, JSON.stringify({ ...manifest, workspaceId: pin.workspaceId }));
    await corrupt(path.join(workspaceDir, "solum.db"));

    const ctx = await start();
    expect(ctx.recoveryOnly).toBeUndefined();
    expect(ctx.databaseRecovery).toMatchObject({ outcome: "restored", backup: { name: own.name } });
    expect(ctx.db.getRecord("mine")).not.toBeNull();
    expect(ctx.db.getRecord("foreign-record")).toBeNull();
  });
});

describe("managed recovery choice authority", () => {
  /** A valid backup, a damaged live DB, and a regular but unreadable journal. The owner must decide. */
  async function waitingFixture() {
    const initial = new OneDb({ workspaceDir });
    add(initial, "retained-in-backup");
    const backup = await makeBackup(initial, backups, new Date("2030-01-01T00:00:00Z"));
    initial.close();
    const livePath = path.join(workspaceDir, "solum.db");
    await writeFile(livePath, Buffer.alloc(8192, 0xab));
    const journalPath = path.join(workspaceDir, ".recovery-journal.json");
    await writeFile(journalPath, "{ invalid recovery journal");
    const waiting = await start();
    expect(waiting.recoveryOnly).toBe(true);
    return { waiting, backup, livePath, journalPath };
  }

  it("requires managed proof, exact generation and journal; atomically binds backup, pending choice and cancellation", async () => {
    const { waiting, backup, livePath, journalPath } = await waitingFixture();
    const original = await readFile(livePath), oldJournal = await readFile(journalPath);
    const secured = await serve(waiting, true);
    const otherWaiting = await start(), unmanaged = await serve(otherWaiting);
    try {
      const untrustedHeaders = { "X-Solum-Request": "1", "X-Solum-Workspace": otherWaiting.workspaceKey };
      expect((await unmanaged.raw("POST", "/api/recovery/continue-empty", { confirm: true, recoveryJournal: otherWaiting.recoveryJournal }, untrustedHeaders)).status).toBe(403);
      expect(await readFile(journalPath)).toEqual(oldJournal);
      expect(await readFile(livePath)).toEqual(original);
    } finally { await unmanaged.close(); }
    try {
      const exact = { "X-Solum-Request": "1", "X-Solum-Workspace": waiting.workspaceKey };
      const boot = await (await secured.raw("GET", "/api/bootstrap")).json() as { workspaceKey: string; recoveryJournal: string };
      expect(boot.workspaceKey).toBe(waiting.workspaceKey);
      expect(boot.workspaceKey).not.toBe(otherWaiting.workspaceKey);
      expect(boot.recoveryJournal).toMatch(/^sha256:[0-9a-f]{64}$/);
      const choice = { confirm: true, recoveryJournal: boot.recoveryJournal };
      expect((await secured.raw("POST", "/api/recovery/continue-empty", choice, exact, false)).status).toBe(401);
      expect((await secured.raw("POST", "/api/recovery/continue-empty", choice, { "X-Solum-Request": "1" })).status).toBe(403);
      expect((await secured.raw("POST", "/api/recovery/continue-empty?workspace=" + waiting.workspaceKey, choice, { "X-Solum-Request": "1" })).status).toBe(403);
      expect((await secured.raw("POST", "/api/recovery/continue-empty", choice, { ...exact, "X-Solum-Workspace": otherWaiting.workspaceKey })).status).toBe(409);
      expect((await secured.raw("POST", "/api/recovery/continue-empty", { confirm: true, recoveryJournal: "sha256:" + "0".repeat(64) }, exact)).status).toBe(409);
      expect((await secured.raw("POST", "/api/recovery/continue-empty", { confirm: false, recoveryJournal: boot.recoveryJournal }, exact)).status).toBe(400);

      const listed = await (await secured.raw("GET", "/api/backups")).json() as { workspace: string; folder: string; recoveryJournal: string; backups: { name: string; digest: string }[] };
      expect(listed.recoveryJournal).toBe(boot.recoveryJournal);
      const shown = listed.backups.find(item => item.name === backup.name)!;
      const restore = { ...choice, workspace: listed.workspace, folder: listed.folder, name: shown.name, digest: shown.digest };
      expect((await secured.raw("POST", "/api/backups/restore", { ...restore, folder: path.join(base, "other") }, exact)).status).toBe(409);
      expect((await secured.raw("POST", "/api/backups/restore", { ...restore, digest: "0".repeat(64) }, exact)).status).toBe(409);
      expect(existsSync(path.join(workspaceDir, "restore", "state.json"))).toBe(false);
      const manifestPath = path.join(backups, shown.name, "manifest.json");
      const originalManifest = await readFile(manifestPath);
      // A digest of a mislabeled manifest is not evidence of the database's own workspace identity.
      try {
        await writeFile(manifestPath, JSON.stringify({ ...JSON.parse(originalManifest.toString("utf8")), workspaceId: "not-the-database-identity" }));
        const altered = await (await secured.raw("GET", "/api/backups")).json() as { backups: { name: string; digest: string }[] };
        const wrong = altered.backups.find(item => item.name === shown.name)!;
        expect((await secured.raw("POST", "/api/backups/restore", { ...restore, digest: wrong.digest }, exact)).status).toBe(409);
        expect(existsSync(path.join(workspaceDir, "restore", "state.json"))).toBe(false);
      } finally { await writeFile(manifestPath, originalManifest); }
      // A foreign verified DB must be refused even if its public manifest claims the currently pinned ID.
      const foreign = new OneDb({ workspaceDir: path.join(base, "foreign") });
      add(foreign, "foreign-only");
      const foreignBackup = await makeBackup(foreign, backups, new Date("2030-01-02T00:00:00Z"));
      foreign.close();
      const foreignManifest = path.join(backups, foreignBackup.name, "manifest.json");
      await writeFile(foreignManifest, JSON.stringify({ ...JSON.parse(await readFile(foreignManifest, "utf8")), workspaceId: waiting.recoveryWorkspaceId }));
      const forged = await (await secured.raw("GET", "/api/backups")).json() as { backups: { name: string; digest: string }[] };
      const foreignShown = forged.backups.find(item => item.name === foreignBackup.name)!;
      expect((await secured.raw("POST", "/api/backups/restore", { ...restore, name: foreignShown.name, digest: foreignShown.digest }, exact)).status).toBe(409);
      expect(existsSync(path.join(workspaceDir, "restore", "state.json"))).toBe(false);

      const { DatabaseSync } = await import("node:sqlite");
      const held = new DatabaseSync(path.join(workspaceDir, "restore.lock"));
      held.exec("BEGIN EXCLUSIVE");
      try { expect((await secured.raw("POST", "/api/recovery/continue-empty", choice, exact)).status).toBe(409); }
      finally { held.close(); }

      const prepared = await secured.raw("POST", "/api/backups/restore", restore, exact);
      expect(prepared.status).toBe(200);
      const receipt = await prepared.json() as { restartRequired: boolean; restore: { id: string; backup: { digest: string }; recoveryConfirmation: { journal: string } } };
      expect(receipt.restartRequired).toBe(true);
      expect(receipt.restore.recoveryConfirmation.journal).toBe(boot.recoveryJournal);
      expect(await (await secured.raw("GET", "/api/bootstrap")).json()).toMatchObject({ restartRequired: true });
      expect((await secured.raw("POST", "/api/recovery/continue-empty", choice, exact)).status).toBe(409);
      expect((await secured.raw("POST", "/api/backups/restore", restore, exact)).status).toBe(409);
      const cancelPath = "/api/backups/restore/" + receipt.restore.id;
      expect((await secured.raw("DELETE", cancelPath, { ...choice, digest: "0".repeat(64) }, exact)).status).toBe(409);
      expect((await secured.raw("DELETE", cancelPath, { ...choice, digest: receipt.restore.backup.digest }, exact)).status).toBe(200);
      expect((await secured.raw("DELETE", cancelPath, { ...choice, digest: receipt.restore.backup.digest }, exact)).status).toBe(409);

      const empty = await secured.raw("POST", "/api/recovery/continue-empty", choice, exact);
      expect(empty.status).toBe(200);
      expect(await empty.json()).toMatchObject({ restartRequired: true, recovery: { chosen: "empty", outcome: "empty" } });
      const afterChoice = await (await secured.raw("GET", "/api/bootstrap")).json() as { restartRequired?: boolean; recoveryJournal?: string; databaseRecovery?: unknown };
      expect(afterChoice).toMatchObject({ restartRequired: true, databaseRecovery: { outcome: "empty", chosen: "empty" } });
      expect(afterChoice.recoveryJournal).toBeUndefined();
      expect((await secured.raw("POST", "/api/recovery/continue-empty", choice, exact)).status).toBe(409);
      expect((await secured.raw("POST", "/api/backups/restore", restore, exact)).status).toBe(409);
      expect(existsSync(livePath)).toBe(false);
      const [damaged] = await damagedDirs();
      expect(await readFile(path.join(workspaceDir, damaged!, "solum.db"))).toEqual(original);
      const next = await start();
      expect(next.recoveryOnly).toBeUndefined();
      expect(next.databaseRecovery).toMatchObject({ outcome: "empty", chosen: "empty" });
      expect(next.db.listRecords()).toEqual([]);
    } finally { await secured.close(); }
  }, 30000);

  it("does not apply a previously ready recovery receipt after the journal changes before restart", async () => {
    const { waiting, backup, livePath, journalPath } = await waitingFixture();
    const original = await readFile(livePath);
    const { request, close } = await serve(waiting, true);
    try {
      const listed = await (await request("GET", "/api/backups")).json() as { workspace: string; folder: string; backups: { name: string; digest: string }[] };
      const shown = listed.backups.find(item => item.name === backup.name)!;
      expect((await request("POST", "/api/backups/restore", { confirm: true, workspace: listed.workspace, folder: listed.folder, name: shown.name, digest: shown.digest })).status).toBe(200);
      const changed = Buffer.from("{ another different recovery journal");
      await writeFile(journalPath, changed);
      expect((await request("POST", "/api/recovery/continue-empty", { confirm: true })).status).toBe(409);
      const result = await applyRestore(workspaceDir);
      expect(result).toMatchObject({ done: false, problem: expect.stringContaining("changed") });
      expect(await readFile(livePath)).toEqual(original);
      expect(await readFile(journalPath)).toEqual(changed);
      expect((await readdir(workspaceDir)).some(name => name.startsWith("before-restore-"))).toBe(false);
      const next = await start();
      expect(next.recoveryOnly).toBe(true);
      expect(next.workspaceKey).not.toBe(waiting.workspaceKey);
      expect(await readFile(livePath)).toEqual(original);
    } finally { await close(); }
  });

  it("refuses the same journal bytes when the waiting workspace directory was replaced", async () => {
    const { waiting, journalPath, livePath } = await waitingFixture();
    const original = await readFile(livePath), journal = await readFile(journalPath);
    const { raw, close } = await serve(waiting, true);
    const retained = path.join(base, "original-workspace");
    try {
      await rename(workspaceDir, retained);
      await mkdir(workspaceDir);
      await writeFile(journalPath, journal);
      await writeFile(livePath, original);
      const boot = await (await raw("GET", "/api/bootstrap")).json() as { recoveryJournal?: string };
      expect(boot.recoveryJournal).toBeUndefined();
      expect((await raw("POST", "/api/recovery/continue-empty", { confirm: true, recoveryJournal: waiting.recoveryJournal },
        { "X-Solum-Request": "1", "X-Solum-Workspace": waiting.workspaceKey })).status).toBe(409);
      expect(existsSync(path.join(workspaceDir, "restore.lock"))).toBe(false);
      expect(await readFile(livePath)).toEqual(original);
      expect(await readFile(path.join(retained, "solum.db"))).toEqual(original);
    } finally { await close(); }
  });

  it("keeps an unpinned recovery workspace status-only even with a known journal hash", async () => {
    const { waiting: former, livePath, journalPath } = await waitingFixture();
    const original = await readFile(livePath), journal = await readFile(journalPath);
    await rm(path.join(workspaceDir, ".workspace-identity"));
    const waiting = await start(), { raw, close } = await serve(waiting, true);
    try {
      const boot = await (await raw("GET", "/api/bootstrap")).json() as { recoveryJournal?: string };
      expect(boot.recoveryJournal).toBeUndefined();
      const list = await (await raw("GET", "/api/backups")).json() as { workspaceId?: string };
      expect(list.workspaceId).toBeUndefined();
      expect((await raw("POST", "/api/recovery/continue-empty", { confirm: true, recoveryJournal: former.recoveryJournal }, { "X-Solum-Request": "1", "X-Solum-Workspace": waiting.workspaceKey })).status).toBe(409);
      expect(await readFile(livePath)).toEqual(original);
      expect(await readFile(journalPath)).toEqual(journal);
    } finally { await close(); }
  });

  it("cannot authorize recovery using a link or generic unreadable-journal marker", async () => {
    const { journalPath, livePath } = await waitingFixture();
    const before = await readFile(livePath), target = path.join(base, "other-file");
    await writeFile(target, "synthetic data");
    await rm(journalPath);
    await symlink(target, journalPath);
    const waiting = await start(), { raw, close } = await serve(waiting, true);
    try {
      const boot = await (await raw("GET", "/api/bootstrap")).json() as { recoveryJournal?: string };
      expect(boot.recoveryJournal).toBeUndefined();
      expect((await raw("POST", "/api/recovery/continue-empty", { confirm: true, recoveryJournal: "not-a-file" }, { "X-Solum-Request": "1", "X-Solum-Workspace": waiting.workspaceKey })).status).toBe(409);
      expect(await readFile(target, "utf8")).toBe("synthetic data");
      expect(await readFile(livePath)).toEqual(before);
    } finally { await close(); }
  });
});
