import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "./oneDb.js";
import { checkDatabaseIntegrity, moveDamagedDatabase, readSettingFromDatabase } from "./integrity.js";
import { readBackupFolder, rememberBackupFolder } from "./backupFolderPointer.js";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-integrity-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

function corruptPage(path: string) {
  const bytes = readFileSync(path);
  const page = 4096;
  const end = Math.min(bytes.length, page * 2);
  bytes.fill(0xff, page, end);
  writeFileSync(path, bytes);
}

describe("database integrity check", () => {
  it("passes a sound database without changing its bytes", () => {
    const db = new OneDb({ workspaceDir: dir });
    db.createRecord({ type: "note", title: "Kept", body: "x".repeat(6000), provenance: "user_direct" });
    db.deleteRecord(db.listRecords()[0]!.id);
    // Give the database a second page to corrupt in another test and close it cleanly.
    db.createRecord({ type: "note", title: "Second", body: "y".repeat(6000), provenance: "user_direct" });
    db.close();
    const dbPath = join(dir, "solum.db");
    const before = readFileSync(dbPath);
    const result = checkDatabaseIntegrity(dbPath);
    expect(result.status).toBe("pass");
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(readFileSync(dbPath)).toEqual(before);
  });

  it("reports a truncated database and garbage as fail without returning SQL details or paths", () => {
    const db = new OneDb({ workspaceDir: dir });
    db.createRecord({ type: "note", title: "Big", body: "z".repeat(8000), provenance: "user_direct" });
    db.close();
    const dbPath = join(dir, "solum.db");
    const good = readFileSync(dbPath);
    writeFileSync(dbPath, good.subarray(0, 4096));
    const truncated = checkDatabaseIntegrity(dbPath);
    expect(truncated).toMatchObject({ status: "fail" });
    expect(JSON.stringify(truncated)).not.toMatch(/malformed|SQL|solum\.db/i);
    writeFileSync(dbPath, Buffer.alloc(8192, 0xa5));
    expect(checkDatabaseIntegrity(dbPath)).toMatchObject({ status: "fail" });
  });

  it("reports a damaged page with an intact header as fail", () => {
    const db = new OneDb({ workspaceDir: dir });
    db.createRecord({ type: "note", title: "Big", body: "z".repeat(8000), provenance: "user_direct" });
    db.close();
    const dbPath = join(dir, "solum.db");
    corruptPage(dbPath);
    const result = checkDatabaseIntegrity(dbPath);
    expect(result).toMatchObject({ status: "fail" });
  });

  it("skips a missing database", () => {
    expect(checkDatabaseIntegrity(join(dir, "absent.db"))).toEqual({ status: "skipped", reason: "missing", durationMs: 0 });
  });

  it("skips a busy database instead of calling it damaged", () => {
    // A rollback-journal database locked exclusively refuses a read-only check with SQLITE_BUSY.
    const dbPath = join(dir, "busy.db");
    const setup = new DatabaseSync(dbPath);
    setup.exec("PRAGMA journal_mode = DELETE; CREATE TABLE t (a TEXT); INSERT INTO t VALUES ('x');");
    setup.close();
    const writer = new DatabaseSync(dbPath);
    writer.exec("BEGIN EXCLUSIVE; INSERT INTO t VALUES ('y');");
    try {
      const result = checkDatabaseIntegrity(dbPath, { busyTimeoutMs: 50 });
      expect(result).toMatchObject({ status: "skipped", reason: "busy" });
    } finally {
      writer.exec("ROLLBACK");
      writer.close();
    }
  });

  it("moves solum.db and its sidecars into damaged-<timestamp>/ intact", async () => {
    const db = new OneDb({ workspaceDir: dir });
    db.createRecord({ type: "note", title: "Kept", provenance: "user_direct" });
    db.close();
    const dbPath = join(dir, "solum.db");
    writeFileSync(`${dbPath}-wal`, "synthetic wal bytes");
    writeFileSync(`${dbPath}-shm`, "synthetic shm bytes");
    const bytes = readFileSync(dbPath);
    const moved = await moveDamagedDatabase(dir, dbPath, new Date(2026, 11, 29, 13, 5, 7));
    expect(moved.name).toBe("damaged-20261229-130507");
    expect(moved.files.sort()).toEqual(["solum.db", "solum.db-shm", "solum.db-wal"]);
    expect(readFileSync(join(moved.dir, "solum.db"))).toEqual(bytes);
    expect(readFileSync(join(moved.dir, "solum.db-wal"), "utf8")).toBe("synthetic wal bytes");
    expect(readFileSync(join(moved.dir, "solum.db-shm"), "utf8")).toBe("synthetic shm bytes");
    const again = await moveDamagedDatabase(dir, dbPath, new Date(2026, 11, 29, 13, 5, 7));
    expect(again.name).toBe("damaged-20261229-130507_2");
    expect(again.files).toEqual([]);
  });

  it("reads a setting from a sound database and returns undefined from a damaged one", () => {
    const db = new OneDb({ workspaceDir: dir });
    db.setSetting("workspace.id", "synthetic-id");
    db.close();
    const dbPath = join(dir, "solum.db");
    expect(readSettingFromDatabase(dbPath, "workspace.id")).toBe("synthetic-id");
    writeFileSync(dbPath, Buffer.alloc(8192, 0x5a));
    expect(readSettingFromDatabase(dbPath, "workspace.id")).toBeUndefined();
  });

  it("remembers the backup folder beside the workspace", () => {
    const folder = join(dir, "backups");
    mkdirSync(folder);
    rememberBackupFolder(dir, folder);
    expect(readBackupFolder(dir)).toBe(folder);
    rememberBackupFolder(dir, "");
    expect(readBackupFolder(dir)).toBeNull();
  });
});
