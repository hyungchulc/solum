import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { PERMISSION_LOG_KEPT, PermissionLog } from "./permissionLog.js";

let dir: string, db: OneDb, log: PermissionLog, now: Date;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-permission-log-")); db = new OneDb({ workspaceDir: dir }); now = new Date("2026-12-01T00:00:00Z"); log = new PermissionLog(db, () => now); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
const later = (day: number) => { now = new Date(Date.UTC(2026, 11, day)); };
const lines = () => log.list({ limit: 100 }).entries.reverse().map(({ event, subject, name, level, by }) => [event, subject, name, level, by].join(" "));

it("says since when, and that it does not know what was before it began", () => {
  log.note([{ id: "mcp:1:find", name: "Mail: find", level: "ask" }], "solum");
  expect([lines(), log.began(), log.since("mcp:1:find", "ask")]).toEqual([[], "2026-12-01T00:00:00.000Z", { since: "2026-12-01T00:00:00.000Z", before: true }]);
  later(2); log.note([{ id: "mcp:1:find", name: "Post: find", level: "free" }, { id: "models", name: "", level: "on" }, { id: "mcp:2", name: "Off", level: "off" }], "user");
  expect(log.since("mcp:1:find", "free")).toEqual({ since: "2026-12-02T00:00:00.000Z" });
  // Not for another state than the one that was noted.
  expect(log.since("mcp:1:find", "ask")).toBeUndefined();
  later(3); log.note([{ id: "mcp:1:find", name: "Post: find", level: "ask" }, { id: "mcp:2", name: "Off", level: "off" }], "user"); log.note([], "solum");
  expect(lines()).toEqual(["grant mcp:1:find Post: find free user", "grant models  on user", "revoke mcp:1:find Post: find ask user", "revoke models  off user", "revoke mcp:1:find Post: find off solum"]);
});

it("keeps so many of each kind that nobody can push out what others did", () => {
  log.add({ event: "grant", subject: "agents", name: "", level: "on", by: "user" });
  log.add({ event: "use", subject: "mcp:1:find", name: "Mail: find", by: "model" });
  db.sqlite.exec("BEGIN");
  for (let count = 0; count < PERMISSION_LOG_KEPT + 50; count++) log.add({ event: "use", subject: "agents", name: "db_query", by: "mcp_http" });
  db.sqlite.exec("COMMIT");
  const { entries } = log.list({ limit: 5000 });
  expect([entries.length, entries.filter(({ by }) => by === "mcp_http").length]).toEqual([PERMISSION_LOG_KEPT + 2, PERMISSION_LOG_KEPT]);
  expect([log.lastUse({ subject: "mcp:1:find" }), log.lastUse({ under: "mcp:1:" }), log.lastUse({ under: "mcp:2:" }), log.lastUse({ by: "mcp_stdio" })]).toEqual(["2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z", undefined, undefined]);
});
