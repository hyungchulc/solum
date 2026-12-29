import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, readdirSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkDatabaseIntegrity } from "./integrity.js";

let dir: string;
let path: string;
const close: DatabaseSync[] = [];
function open(readOnly = false) {
  const db = new DatabaseSync(path, { readOnly });
  close.push(db);
  return db;
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-integrity-fixture-"));
  path = join(dir, "fixture.db");
});
afterEach(() => {
  for (const db of close.splice(0).reverse()) db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("SQLite integrity diagnostic", () => {
  it("checks an existing read-only connection without changing its bytes or directory", () => {
    const writer = open();
    writer.exec("CREATE TABLE fixture (id INTEGER PRIMARY KEY, value TEXT); INSERT INTO fixture VALUES (1, 'synthetic');");
    writer.close(); close.pop();
    const db = open(true);
    const before = readFileSync(path), files = readdirSync(dir).sort();
    const result = checkDatabaseIntegrity(db);
    expect(result).toMatchObject({ id: "database.integrity", status: "pass", durationMs: expect.any(Number) });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(readFileSync(path)).toEqual(before);
    expect(readdirSync(dir).sort()).toEqual(files);
    expect(db.prepare("SELECT value FROM fixture").get()).toEqual({ value: "synthetic" });
  });

  it("sees committed WAL content without checkpointing or changing database/WAL bytes", () => {
    const db = open();
    db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE fixture(value TEXT); INSERT INTO fixture VALUES ('synthetic');");
    const reader = open(true);
    const before = readFileSync(path), wal = readFileSync(path + "-wal"), files = readdirSync(dir).sort();
    expect(checkDatabaseIntegrity(reader).status).toBe("pass");
    expect(reader.prepare("SELECT value FROM fixture").get()).toEqual({ value: "synthetic" });
    expect(readFileSync(path)).toEqual(before);
    expect(readFileSync(path + "-wal")).toEqual(wal);
    expect(readdirSync(dir).sort()).toEqual(files);
  });

  it("reports invalid SQLite bytes without revealing paths or changing them", () => {
    const bytes = Buffer.alloc(4096, 0x78);
    writeFileSync(path, bytes);
    const db = open(true);
    const result = checkDatabaseIntegrity(db);
    expect(result).toMatchObject({ id: "database.integrity", status: "fail" });
    expect(JSON.stringify(result)).not.toContain(dir);
    expect(JSON.stringify(result)).not.toContain("file is not a database");
    expect(readFileSync(path)).toEqual(bytes);
  });

  it("reports a truncated synthetic database without repair, replacement or deletion", () => {
    const writer = open();
    writer.exec("PRAGMA page_size=1024; CREATE TABLE fixture (blob BLOB); INSERT INTO fixture VALUES (zeroblob(32768));");
    writer.close(); close.pop();
    truncateSync(path, 2048);
    const before = readFileSync(path);
    const db = open(true);
    const result = checkDatabaseIntegrity(db);
    expect(result.status).toBe("fail");
    expect(readFileSync(path)).toEqual(before);
    expect(readdirSync(dir)).toEqual(["fixture.db"]);
  });

  it("reports busy/locked as skipped rather than declaring a database corrupt", () => {
    const writer = open();
    writer.exec("CREATE TABLE fixture(value TEXT)");
    const reader = open(true);
    reader.exec("PRAGMA busy_timeout=0");
    writer.exec("BEGIN EXCLUSIVE");
    try {
      const result = checkDatabaseIntegrity(reader);
      expect(result.status).toBe("skipped");
      expect(JSON.stringify(result)).not.toContain("database is locked");
    } finally { writer.exec("ROLLBACK"); }
    expect(checkDatabaseIntegrity(reader).status).toBe("pass");
  });

  it("distinguishes reported problems, malformed/empty output and extended error codes; never returns raw evidence", () => {
    const response = (rows: object[]) => ({
      prepare: vi.fn(() => ({ all: () => rows })) as unknown as DatabaseSync["prepare"],
    });
    const result = checkDatabaseIntegrity(response([{ quick_check: "fixture private detail" }]));
    expect(result.status).toBe("fail");
    expect(JSON.stringify(result)).not.toContain("fixture private detail");
    for (const rows of [[], [{ unexpected: "ok" }], [{ quick_check: "ok" }, { quick_check: "ok" }]]) {
      expect(checkDatabaseIntegrity(response(rows)).status).toBe("skipped");
    }
    for (const [errcode, status] of [[11, "fail"], [779, "fail"], [26, "fail"], [5, "skipped"], [6, "skipped"], [8, "skipped"], [10, "skipped"], [14, "skipped"], [undefined, "skipped"]] as const) {
      const error = Object.assign(new Error("fixture private path / SQL details"), { errcode });
      const prepare = vi.fn(() => { throw error; });
      const result = checkDatabaseIntegrity({ prepare: prepare as unknown as DatabaseSync["prepare"] });
      expect(result.status).toBe(status);
      expect(JSON.stringify(result)).not.toContain(error.message);
      expect(prepare).toHaveBeenCalledExactlyOnceWith("PRAGMA main.quick_check(1)");
    }
  });
});
