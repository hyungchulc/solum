import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { installTaskLifecycleSchema } from "./taskLifecycleSchema.js";

it("takes the triggers of an older version away, which made every waiting Task stale with a change of the settings, and draws nothing again", () => {
  const root = mkdtempSync(join(tmpdir(), "solum-task-schema-")), db = new OneDb({ workspaceDir: root });
  try {
    installTaskLifecycleSchema(db);
    for (const action of ["insert", "update", "delete"]) db.sqlite.exec(`CREATE TRIGGER task_api_policy_${action} AFTER ${action} ON settings BEGIN UPDATE task_api_policy SET revision=revision+1 WHERE singleton=1; END`);
    installTaskLifecycleSchema(db);
    expect(db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND name LIKE 'task_api_%'").all()).toEqual([]);
    const drawn = () => db.sqlite.prepare("PRAGMA schema_version").get()!.schema_version, before = drawn();
    installTaskLifecycleSchema(db);
    expect(drawn()).toBe(before);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});
