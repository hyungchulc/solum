import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { EXPORTED, LEFT_TABLES, SETTINGS_TABLE } from "../transfer/exportTables.js";
import { NOT_SYNCED, SYNCED, SyncContents } from "./contents.js";

it("has a decision about every table, and about every column of what is synced", () => {
  // exportAll.test.ts makes sure that these are all tables that Solum has. A new one fails here too: decide in contents.ts whether it is synced.
  expect([...Object.keys(SYNCED), ...NOT_SYNCED].sort()).toEqual([...Object.keys(EXPORTED), ...LEFT_TABLES, SETTINGS_TABLE].sort());
  const workspaceDir = mkdtempSync(join(tmpdir(), "solum-sync-test-")), db = new OneDb({ workspaceDir });
  try {
    void new SyncContents(db);
    for (const [table, { sent, not }] of Object.entries(SYNCED)) {
      const columns = db.sqlite.prepare("SELECT name FROM pragma_table_info(?)").all(table).map(({ name }) => name as string);
      expect([table, columns.sort()]).toEqual([table, `${sent} ${not ?? ""}`.trim().split(" ").sort()]);
    }
  } finally {
    db.close();
    rmSync(workspaceDir, { recursive: true, force: true });
  }
});
