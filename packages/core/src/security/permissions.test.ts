import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { PermissionStore, OUTSIDE_CAPABILITIES, PERMISSION_CAPABILITIES, PERMISSION_LOG_KEPT, withoutSecrets, type PermissionRequest } from "./permissions.js";

let dir: string, db: OneDb, store: PermissionStore;
const now = { at: new Date("2026-12-29T06:00:00.000Z") };
const clock = () => now.at;
const server = { kind: "mcp_server", id: "notion" } as const;
const skill = { kind: "skill", id: "summarize" } as const;

const read = (target: string, subject: PermissionRequest["subject"] = server): PermissionRequest =>
  ({ subject, capability: "read_files", target });
const outside = (target: string, capability: PermissionRequest["capability"] = "send_messages"): PermissionRequest =>
  ({ subject: server, capability, target });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-permissions-"));
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
  store = new PermissionStore(db, clock);
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

describe("permissions center", () => {
  it("asks on first use with the exact capability and target, and writes nothing yet", () => {
    const result = store.evaluate(read("/Users/amy/Documents/notes"));
    expect(result.decision).toBe("ask");
    expect(result.reason).toContain("mcp server notion");
    expect(result.reason).toContain("read_files");
    expect(result.reason).toContain("/Users/amy/Documents/notes");
    expect(result.request).toEqual({ subject: server, capability: "read_files", target: "/Users/amy/Documents/notes" });
    expect(store.list()).toEqual([]);
    expect(store.listAudit()).toEqual([]);
  });

  it("allow once covers exactly one matching use and is spent, then it asks again", () => {
    const request = read("/Users/amy/Documents/notes");
    const grant = store.decide(request, "allow_once", { actor: "desktop_ui" });
    expect(grant.mode).toBe("once");
    expect(grant.scope).toBe("/Users/amy/Documents/notes");

    const first = store.evaluate({ ...request, actor: "mcp_tool" });
    expect(first.decision).toBe("allow");
    expect(first.consumedOnce).toBe(true);
    expect(first.grantId).toBe(grant.id);

    const second = store.evaluate(request);
    expect(second.decision).toBe("ask");
    expect(store.get(grant.id)).toBeUndefined();

    const audit = store.listAudit();
    expect(audit.map((entry) => entry.event)).toEqual(["used", "granted"]);
    expect(audit[1]).toMatchObject({ actor: "desktop_ui", mode: "once", decision: "allow" });
    expect(audit[0]).toMatchObject({ actor: "mcp_tool", mode: "once", decision: "allow", target: "/Users/amy/Documents/notes" });
  });

  it("a standing allow covers the folder and its files, not a sibling with the same prefix", () => {
    const folder = read("/Users/amy/Documents");
    store.decide(folder, "always_allow", { actor: "desktop_ui" });
    expect(store.evaluate(read("/Users/amy/Documents/notes/a.md")).decision).toBe("allow");
    expect(store.evaluate(read("/Users/amy/Documents/a.md")).decision).toBe("allow");
    expect(store.evaluate(read("/Users/amy/DocumentsBackup/a.md")).decision).toBe("ask");
    expect(store.evaluate(read("/Users/amy/Desktop/a.md")).decision).toBe("ask");
    // Backslashes and a drive letter are the same folder as the forward-slash form.
    store.decide(read("C:\\Work\\Solum"), "always_allow");
    expect(store.evaluate(read("c:/work/solum/src/a.ts")).decision).toBe("allow");
    expect(store.evaluate(read("C:\\Work\\Other\\a.ts")).decision).toBe("ask");
  });

  it("a network wildcard covers subdomains only, and an exact host covers that host", () => {
    const network = (target: string): PermissionRequest => ({ subject: server, capability: "network", target });
    store.decide(network("api.example.com"), "always_allow", { scope: "*.example.com" });
    expect(store.evaluate(network("API.example.com:443")).decision).toBe("allow");
    expect(store.evaluate(network("a.b.example.com")).decision).toBe("allow");
    expect(store.evaluate(network("example.com")).decision).toBe("ask");
    expect(store.evaluate(network("example.com.evil.test")).decision).toBe("ask");

    store.decide(network("docs.solum.app"), "always_allow");
    expect(store.evaluate(network("docs.solum.app")).decision).toBe("allow");
    expect(store.evaluate(network("docs.solum.app:443")).decision).toBe("allow");
    expect(store.evaluate(network("other.solum.app")).decision).toBe("ask");
    expect(() => store.evaluate(network("https://docs.solum.app/page"))).toThrow(/without a scheme/);
    expect(() => store.evaluate(network("*.example.com"))).toThrow(/wildcards/);
    expect(() => store.evaluate(network("docs.solum.app:99999"))).toThrow(/port/);
  });

  it("refuses ambiguous paths, wildcards and relative scopes instead of widening them", () => {
    expect(() => store.evaluate(read("Documents/notes"))).toThrow(/absolute path/);
    expect(() => store.evaluate(read("/Users/amy/Documents/../private/a.md"))).toThrow(/\. or \.\. segments/);
    expect(() => store.evaluate(read("/Users/amy/./Documents/a.md"))).toThrow(/\. or \.\. segments/);
    expect(() => store.evaluate(read("/Users/amy//Documents/a.md"))).toThrow(/empty path segment/);
    expect(() => store.evaluate(read("/Users/amy/*"))).toThrow(/wildcards/);
    expect(() => store.evaluate(read("\\\\server\\share\\file"))).toThrow(/backslashes/);
    expect(() => store.evaluate(read("/Users/amy/Documents "))).toThrow(/whitespace/);
    expect(() => store.evaluate(read(" /Users/amy/Documents"))).toThrow(/whitespace/);
    expect(() => store.decide(read("/Users/amy/Documents/a.md"), "always_allow", { scope: "/Users/amy/Documents " })).toThrow(/whitespace/);
    expect(() => store.evaluate(read("/Users/amy/Documents\\literal"))).toThrow(/backslashes/);
    expect(() => store.decide(read("/Users/amy/Documents/a.md"), "always_allow", { scope: "/Users/amy/Documents/../Documents" }))
      .toThrow(/\. or \.\. segments/);
    expect(() => store.decide(read("/Users/amy/Documents/a.md"), "always_allow", { scope: "Documents" }))
      .toThrow(/absolute path/);
    expect(() => store.decide(read("/Users/amy/Documents/a.md"), "always_allow", { scope: "/Users/amy/Documents/" })).not.toThrow();
    // A target that climbs out of an allowed folder is refused, never matched against its prefix.
    store.decide(read("/Users/amy/Documents"), "always_allow");
    expect(() => store.evaluate(read("/Users/amy/Documents/../private/a.md"))).toThrow(/\. or \.\. segments/);
    // Windows path aliases are refused: trailing dot/space, alternate data stream colon, reserved device names.
    expect(() => store.evaluate(read("C:/Work/CON"))).toThrow(/reserved device name/);
    expect(() => store.evaluate(read("C:/Work/nul.txt"))).toThrow(/reserved device name/);
    expect(() => store.evaluate(read("C:/Work/COM1.log"))).toThrow(/reserved device name/);
    expect(() => store.evaluate(read("C:/Work/file.txt:stream"))).toThrow(/colon segment/);
    expect(() => store.evaluate(read("C:/Work/trail."))).toThrow(/ending in a dot or space/);
    expect(() => store.evaluate(read("C:/Work/trail /a.md"))).toThrow(/ending in a dot or space/);
    expect(() => store.evaluate(read("C:/Work/trail "))).toThrow(/whitespace/);
    expect(() => store.decide(read("C:/Work/a.md"), "always_allow", { scope: "C:/Work/CON" })).toThrow(/reserved device name/);
    // Ordinary names that merely contain those words are fine.
    expect(store.evaluate(read("C:/Work/console/a.md")).decision).toBe("ask");
    expect(store.evaluate(read("C:/Work/nulon/a.md")).decision).toBe("ask");
  });

  it("requires an outside action target to name the action and a non-empty target", () => {
    expect(() => store.evaluate(outside("email:"))).toThrow(/<action>:<target>/);
    expect(() => store.evaluate(outside("just-text"))).toThrow(/<action>:<target>/);
    expect(() => store.evaluate(outside("Email:amy@example.com"))).toThrow(/<action>:<target>/);
    expect(() => store.evaluate(outside("email:amy@example.com\nsecond line"))).toThrow(/control characters/);
    expect(() => store.evaluate(outside("email:*"))).toThrow(/wildcards/);
    expect(() => store.evaluate(outside("email:amy@*"))).toThrow(/wildcards/);
    expect(() => store.decide(outside("email:amy@example.com"), "allow_once")).not.toThrow();
    expect(store.evaluate(outside("email:amy@example.com")).decision).toBe("allow");
  });

  it("spends an allow-once grant only on exactly the target it was granted for, never a child folder", () => {
    store.decide(read("/Users/amy/Documents"), "allow_once");
    expect(store.evaluate(read("/Users/amy/Documents/a.md")).decision).toBe("ask");
    expect(store.list().length).toBe(1);
    expect(store.evaluate(read("/Users/amy/Documents")).decision).toBe("allow");
    expect(store.list()).toEqual([]);
    const folder = store.decide(read("/Users/amy/Documents"), "always_allow", { scope: "/Users/amy/Documents" });
    expect(store.evaluate(read("/Users/amy/Documents/a.md")).decision).toBe("allow");
    expect(folder.mode).toBe("always");
  });

  it("keeps a Windows drive root canonical so normalizing it again is a no-op", () => {
    const root = store.decide(read("C:\\"), "always_allow");
    expect(root.scope).toBe("c:/");
    expect(store.evaluate(read("C:/Work/a.md")).decision).toBe("allow");
    // Re-using the canonical root as a request or a scope works and gives the same grant.
    expect(store.evaluate(read("c:/")).decision).toBe("allow");
    const again = store.decide(read("c:/"), "always_allow", { scope: "c:/" });
    expect(again.id).toBe(root.id);
    expect(() => store.evaluate(read("C:Work"))).toThrow(/drive path/);
  });

  it("tries a once grant before a standing allow, even when the standing allow is newer", () => {
    const request = read("/Users/amy/Documents/a.md");
    const once = store.decide(request, "allow_once");
    now.at = new Date("2026-12-29T06:01:00.000Z");
    const always = store.decide(request, "always_allow");
    const used = evaluateAt("2026-12-29T06:02:00.000Z", request);
    expect(used).toMatchObject({ decision: "allow", grantId: once.id, consumedOnce: true });
    expect(store.get(once.id)).toBeUndefined();
    expect(store.get(always.id)).toBeDefined();
    expect(store.evaluate(request)).toMatchObject({ decision: "allow", grantId: always.id });
  });

  it("does not allow a once grant whose deletion did not take effect, and keeps grants when the audit write fails", () => {
    const request = read("/Users/amy/Documents/a.md");
    store.decide(request, "allow_once");
    // A trigger that silently ignores the delete makes the affected-row check fail.
    db.sqlite.exec("CREATE TRIGGER ignore_once_delete BEFORE DELETE ON permission_grants WHEN old.mode = 'once' BEGIN SELECT RAISE(IGNORE); END");
    const result = store.evaluate(request);
    expect(result.decision).toBe("ask");
    expect(result.grantId).toBeUndefined();
    expect(store.list().length).toBe(1);
    db.sqlite.exec("DROP TRIGGER ignore_once_delete");

    // If the audit table is unavailable, the grant write is rolled back with it.
    db.sqlite.exec("DROP TABLE permission_audit");
    expect(() => store.decide(read("/Users/amy/Notes"), "always_allow")).toThrow();
    expect(store.list().map((grant) => grant.scope)).toEqual(["/Users/amy/Documents/a.md"]);
  });

  it("checks the actor before revoking or resetting anything", () => {
    const allowed = store.decide(read("/Users/amy/Documents"), "always_allow");
    expect(() => store.revoke(allowed.id, "")).toThrow(/actor must not be empty/);
    expect(() => store.revoke("", "desktop_ui")).toThrow(/grant id must not be empty/);
    expect(store.get(allowed.id)).toBeDefined();
    expect(() => store.resetAll("bad\nactor")).toThrow(/control characters/);
    expect(store.list().length).toBe(1);
  });

  it("a standing deny wins over an allow and is recorded, and the model is told it was denied", () => {
    store.decide(read("/Users/amy/Documents"), "always_allow");
    store.decide(read("/Users/amy/Documents/private"), "deny");
    const result = store.evaluate(read("/Users/amy/Documents/private/taxes.pdf"));
    expect(result.decision).toBe("deny");
    expect(result.reason).toMatch(/^Denied:/);
    expect(result.reason).toContain("read_files");
    expect(result.reason).toContain("/Users/amy/Documents/private/taxes.pdf");
    expect(store.evaluate(read("/Users/amy/Documents/public/a.md")).decision).toBe("allow");
    expect(store.listAudit().some((entry) => entry.event === "denied" && entry.decision === "deny")).toBe(true);
  });

  it("outside actions always ask, and only a standing rule for that exact action and target allows them", () => {
    for (const capability of OUTSIDE_CAPABILITIES) {
      expect(store.evaluate({ subject: server, capability, target: "email:amy@example.com" }).decision).toBe("ask");
    }
    // A standing rule for a different target does not cover this one, and a wildcard standing allow is refused.
    store.decide(outside("email:amy@example.com"), "always_allow");
    expect(store.evaluate(outside("email:amy@example.com")).decision).toBe("allow");
    expect(store.evaluate(outside("email:amy@example.com", "outside_action")).decision).toBe("ask");
    expect(store.evaluate(outside("email:bob@example.com")).decision).toBe("ask");
    expect(() => store.decide(outside("email:bob@example.com"), "always_allow", { scope: "*" }))
      .toThrow(/exact action and target/);
    expect(() => store.decide(outside("email:bob@example.com"), "always_allow", { scope: "email:amy@example.com" }))
      .toThrow(/exact action and target/);
    // Allow once works for one outside action too.
    store.decide(outside("email:bob@example.com"), "allow_once");
    expect(store.evaluate(outside("email:bob@example.com")).decision).toBe("allow");
    expect(store.evaluate(outside("email:bob@example.com")).decision).toBe("ask");
  });

  it("a deny with scope * blocks a whole capability, including outside actions", () => {
    expect(store.decide(outside("delete:records:42", "outside_action"), "deny", { scope: "*" }).scope).toBe("*");
    expect(store.evaluate(outside("delete:records:42", "outside_action")).decision).toBe("deny");
    expect(store.evaluate(outside("post:blog:1", "outside_action")).decision).toBe("deny");
    // Other capabilities and other subjects are unaffected.
    expect(store.evaluate(outside("send:email:amy@example.com", "send_messages")).decision).toBe("ask");
    expect(store.evaluate({ subject: skill, capability: "outside_action", target: "post:blog:1" }).decision).toBe("ask");
  });

  it("lists grants with when granted and last used, and Revoke makes the next request ask again", () => {
    const allowed = store.decide(read("/Users/amy/Documents"), "always_allow", { actor: "desktop_ui" });
    expect(allowed.createdAt).toBe(now.at.toISOString());
    expect(allowed.lastUsedAt).toBeUndefined();
    expect(allowed.useCount).toBe(0);

    evaluateAt("2026-12-29T06:05:00.000Z", read("/Users/amy/Documents/a.md"));
    evaluateAt("2026-12-29T06:06:00.000Z", read("/Users/amy/Documents/b.md"));
    const [listed] = store.list();
    expect(listed).toMatchObject({ id: allowed.id, mode: "always", lastUsedAt: "2026-12-29T06:06:00.000Z", useCount: 2 });

    expect(store.revoke(allowed.id, "desktop_ui")).toBe(true);
    expect(store.revoke(allowed.id)).toBe(false);
    expect(store.list()).toEqual([]);
    expect(store.evaluate(read("/Users/amy/Documents/a.md")).decision).toBe("ask");
    expect(store.listAudit()[0]).toMatchObject({ event: "revoked", grantId: allowed.id, actor: "desktop_ui", decision: "deny" });
  });

  it("filters grants by subject and capability, and Reset all removes every subject's grants", () => {
    store.decide(read("/Users/amy/Documents"), "always_allow");
    store.decide(read("/tmp/other", skill), "always_allow");
    store.decide({ subject: server, capability: "run_commands", target: "git status" }, "always_allow");
    expect(store.list().length).toBe(3);
    expect(store.list({ subject: server }).length).toBe(2);
    expect(store.list({ subject: skill, capability: "read_files" }).length).toBe(1);
    expect(store.list({ capability: "run_commands" }).map((grant) => grant.scope)).toEqual(["git status"]);

    expect(store.resetAll("desktop_ui")).toBe(3);
    expect(store.list()).toEqual([]);
    expect(store.evaluate(read("/Users/amy/Documents")).decision).toBe("ask");
    expect(store.listAudit()[0]).toMatchObject({ event: "reset", actor: "desktop_ui" });
    expect(store.listAudit()[0]!.reason).toContain("3 grants removed");
  });

  it("keeps grants and the audit log across a restart, newest audit first", () => {
    store.decide(read("/Users/amy/Documents"), "always_allow");
    store.evaluate(read("/Users/amy/Documents/a.md"));
    db.close();
    db = new OneDb({ workspaceDir: join(dir, "workspace") });
    const reopened = new PermissionStore(db, clock);
    expect(reopened.list().length).toBe(1);
    expect(reopened.evaluate(read("/Users/amy/Documents/b.md")).decision).toBe("allow");
    const events = reopened.listAudit(1);
    expect(events.length).toBe(1);
    expect(events[0]!.event).toBe("used");
    expect(reopened.listAudit().map((entry) => entry.event)).toEqual(["used", "used", "granted"]);
  });

  it("run_commands matches the exact command and asks for anything else", () => {
    store.decide({ subject: server, capability: "run_commands", target: "git status" }, "always_allow");
    expect(store.evaluate({ subject: server, capability: "run_commands", target: "git status" }).decision).toBe("allow");
    expect(store.evaluate({ subject: server, capability: "run_commands", target: "git status --short" }).decision).toBe("ask");
    expect(store.evaluate({ subject: server, capability: "run_commands", target: "rm -rf /" }).decision).toBe("ask");
  });

  it("a separate store on a new workspace starts empty and never leaks into another workspace", () => {
    store.decide(read("/Users/amy/Documents"), "always_allow");
    const otherDir = mkdtempSync(join(tmpdir(), "solum-permissions-other-"));
    try {
      const otherDb = new OneDb({ workspaceDir: join(otherDir, "workspace") });
      const other = new PermissionStore(otherDb, clock);
      expect(other.list()).toEqual([]);
      expect(other.evaluate(read("/Users/amy/Documents")).decision).toBe("ask");
      otherDb.close();
    } finally {
      rmSync(otherDir, { recursive: true, force: true });
    }
  });

  it("rejects malformed requests, scopes and answers", () => {
    expect(() => store.evaluate({ subject: { kind: "friend" as never, id: "x" }, capability: "read_files", target: "/a" }))
      .toThrow(/subject must be one of/);
    expect(() => store.evaluate({ subject: { kind: "agent", id: "  " }, capability: "read_files", target: "/a" }))
      .toThrow(/subject id/);
    expect(() => store.evaluate({ subject: server, capability: "delete_all" as never, target: "/a" }))
      .toThrow(/capability must be one of/);
    expect(() => store.evaluate(read("*"))).toThrow(/wildcards|exact folder/);
    expect(() => store.evaluate(read("x".repeat(1001)))).toThrow(/at most 1000/);
    expect(() => store.decide(read("/Users/amy/Documents"), "sometimes" as never)).toThrow(/allow_once, always_allow or deny/);
    // A standing scope has to cover the request it answers, and an allow scope cannot end in a bare wildcard.
    expect(() => store.decide(read("/Users/amy/Documents/a.md"), "always_allow", { scope: "/Users/amy/Desktop" }))
      .toThrow(/scope must cover/);
    expect(() => store.decide(read("/Users/amy/Documents/a.md"), "always_allow", { scope: "/Users/*" }))
      .toThrow(/wildcard/);
    expect(() => store.evaluate({ subject: server, capability: "network", target: "not a host" }))
      .toThrow(/host name/);
    expect(() => store.evaluate({ subject: server, capability: "run_commands", target: "ls" })).not.toThrow();
    expect(PERMISSION_CAPABILITIES).toContain("outside_action");
  });
});

function evaluateAt(at: string, request: PermissionRequest) {
  now.at = new Date(at);
  const result = store.evaluate(request);
  now.at = new Date("2026-12-29T06:00:00.000Z");
  return result;
}

describe("the log of what features have switches for", () => {
  const later = (day: number) => { now.at = new Date(Date.UTC(2026, 11, day)); };
  const lines = () => store.history({ limit: 100 }).entries.reverse().map(({ event, subject, name, level, by }) => [event, subject, name, level, by].join(" "));
  const known = (id: string) => { const { level, at, before } = store.noted().get(id) ?? {}; return [level, at?.slice(0, 10), before]; };
  beforeEach(() => { later(1); });

  it("says since when, and that it does not know what was before it began", () => {
    store.follow([{ id: "mcp:1:find", name: "Mail: find", level: "ask" }], "solum");
    expect([lines(), store.began(), known("mcp:1:find")]).toEqual([[], "2026-12-01T00:00:00.000Z", ["ask", "2026-12-01", true]]);
    later(2); store.follow([{ id: "mcp:1:find", name: "Post: find", level: "free" }, { id: "models", name: "", level: "on" }, { id: "mcp:2", name: "Off", level: "off" }], "user");
    expect(known("mcp:1:find")).toEqual(["free", "2026-12-02", false]);
    later(3); store.follow([{ id: "mcp:1:find", name: "Post: find", level: "ask" }, { id: "mcp:2", name: "Off", level: "off" }], "user"); store.follow([], "solum");
    // The same again is nothing new.
    store.follow([], "solum");
    expect(lines()).toEqual(["granted mcp:1:find Post: find free user", "granted models  on user", "revoked mcp:1:find Post: find ask user", "revoked models  off user", "revoked mcp:1:find Post: find off solum"]);
  });

  it("is one log with that of the rules, which a switch never becomes", () => {
    store.follow([], "solum"); store.follow([{ id: "agents", name: "", level: "on" }], "user");
    const grant = store.decide(read("/Users/amy/notes"), "always_allow", { actor: "user" });
    store.follow([{ id: "agents", name: "", level: "on" }], "solum");
    expect(lines()).toEqual(["granted agents  on user", "granted mcp_server:notion notion always user"]);
    expect(store.history().entries[0]).toMatchObject({ capability: "read_files", target: "/Users/amy/notes" });
    expect([store.list().map(({ id }) => id), [...store.noted().keys()]]).toEqual([[grant.id], ["agents"]]);
    expect(db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'permission%' ORDER BY name").all().map(({ name }) => name)).toEqual(["permission_audit", "permission_grants"]);
  });

  it("logs a Memory Forest read of an agent with its tool, scope and decision only, and makes no rule", () => {
    store.noteForestRead("used", "pickle", { tool: "memory_read", scope: "all pages", reason: "Allowed by the Memory Forest grant for agent pickle.", by: "mcp_http" });
    store.noteForestRead("denied", "muse", { tool: "memory_search", scope: "folders 02-ltm", by: "mcp_stdio" });
    const [denied, used] = store.listAudit();
    expect(used).toMatchObject({ event: "used", subject: { kind: "agent", id: "pickle" }, capability: "read_files", target: "memory_read", scope: "all pages", decision: "allow", actor: "mcp_http" });
    expect(denied).toMatchObject({ event: "denied", subject: { kind: "agent", id: "muse" }, capability: "read_files", target: "memory_search", scope: "folders 02-ltm", decision: "deny", actor: "mcp_stdio" });
    expect(used.reason).toContain("Allowed by the Memory Forest grant");
    expect(store.list()).toEqual([]);
    const { entries } = store.history({ limit: 10 });
    expect(entries[1]).toMatchObject({ event: "used", subject: "agent:pickle", name: "pickle", capability: "read_files", target: "memory_read", by: "mcp_http" });
    expect(entries[0]).toMatchObject({ event: "denied", subject: "agent:muse", name: "muse", capability: "read_files", target: "memory_search", by: "mcp_stdio" });
  });

  it("keeps so many uses that nobody can push out what others did, and always the last use of each", () => {
    store.follow([{ id: "agents", name: "", level: "on" }], "user");
    store.noteFeature("used", { id: "mcp:1:find", name: "Mail: find" }, "model"); store.noteFeature("used", { id: "agents", name: "db_query" }, "mcp_stdio");
    later(2); db.sqlite.exec("BEGIN");
    for (let count = 0; count < PERMISSION_LOG_KEPT + 50; count++) store.noteFeature("used", { id: "agents", name: "db_query" }, "mcp_http");
    db.sqlite.exec("COMMIT");
    const { entries } = store.history({ limit: 5000 });
    expect([entries.length, entries.filter(({ by }) => by === "mcp_http").length]).toEqual([PERMISSION_LOG_KEPT + 2, PERMISSION_LOG_KEPT]);
    expect([store.lastUse({ id: "mcp:1:find" }), store.lastUse({ under: "mcp:1:" }), store.lastUse({ under: "mcp:2:" }), store.lastUse({ by: "mcp_stdio" }), store.lastUse({ id: "agents" })].map((at) => at?.slice(8, 10))).toEqual(["01", "01", undefined, "01", "02"]);
  });

  it("goes on with a workspace whose log is from before", () => {
    // As the first version of this store made it.
    db.sqlite.exec("DROP INDEX idx_permission_audit_event");
    store.decide(read("/Users/amy/notes"), "deny");
    const again = new PermissionStore(db, clock);
    again.follow([{ id: "agents", name: "", level: "on" }], "solum");
    expect([again.list().length, again.history().entries.length, again.noted().get("agents")?.before]).toEqual([1, 1, true]);
  });

  it("writes no key of a command into the log, and decides by the whole command", () => {
    const command = { subject: skill, capability: "run_commands", target: "deploy --token HERON-key --to prod" } as const;
    store.decide(command, "always_allow"); expect(store.evaluate(command).decision).toBe("allow"); expect(store.evaluate({ ...command, target: "deploy --token other --to prod" }).decision).toBe("ask");
    expect(JSON.stringify(store.listAudit())).not.toContain("HERON"); expect(store.history().entries[0]!.target).toBe("deploy --token [redacted] --to prod");
    expect(["npx mail --api-key=abc x", "API_TOKEN=abc npx mail", 'srv --password "a b" x', "npx keymail --tokens-file"].map(withoutSecrets)).toEqual(["npx mail --api-key=[redacted] x", "API_TOKEN=[redacted] npx mail", "srv --password [redacted] x", "npx keymail --tokens-file"]);
  });
});
