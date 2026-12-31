import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { NOT_SYNCED, SYNCED } from "../sync/contents.js";
import { EXPORTED, LEFT_TABLES } from "../transfer/exportTables.js";
import {
  clearRestoredForestGrants,
  cleanForestPagePath,
  ForestReadDeniedError,
  ForestReadGrants,
  forestPage,
  tagsOfPage,
  tagKey,
  type ForestGrantScope,
} from "./forestGrants.js";

let dir: string, db: OneDb, store: ForestReadGrants;
const now = { at: new Date("2026-12-30T01:00:00.000Z") };
const clock = () => now.at;
const all: ForestGrantScope = { kind: "all" };
const folders = (...folders: string[]): ForestGrantScope => ({ kind: "folders", folders });
const tags = (...tags: string[]): ForestGrantScope => ({ kind: "tags", tags });
const page = (path: string, list?: readonly string[]) => forestPage(path, list ? { tags: list } : {});
const NFD = (text: string) => text.normalize("NFD");
const NFC = (text: string) => text.normalize("NFC");

beforeEach(() => {
  now.at = new Date("2026-12-30T01:00:00.000Z");
  dir = mkdtempSync(join(tmpdir(), "solum-forest-grants-"));
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
  store = new ForestReadGrants(db, clock);
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

describe("default deny (#524)", () => {
  it("allows nothing to an agent that has no grant, and reads nothing from disk", async () => {
    const target = page("02-ltm/projects/solum.md");
    expect(store.get("pickle")).toBeUndefined();
    const decision = store.authorize("pickle", target);
    expect(decision).toMatchObject({ allowed: false });
    expect(decision.reason).toContain("No Memory Forest permission for agent pickle");
    expect(store.canRead("pickle", target)).toBe(false);
    expect(store.canPropose("pickle", target)).toBe(false);
    expect(store.filterPages("pickle", [target, page("05-daily/2026-12-30.md")])).toEqual([]);

    let read = 0;
    await expect(store.guardedRead("pickle", target, async () => { read++; return "page text"; })).rejects.toBeInstanceOf(ForestReadDeniedError);
    expect(read).toBe(0);
    expect(() => store.assertAllowed("pickle", target)).toThrow(ForestReadDeniedError);
  });

  it("refuses an empty or malformed agent id without throwing from authorize", () => {
    expect(store.authorize("", page("02-ltm/a.md"))).toMatchObject({ allowed: false, reason: "Invalid agent id." });
    expect(store.authorize("bad\u0000id", page("02-ltm/a.md"))).toMatchObject({ allowed: false, reason: "Invalid agent id." });
    expect(() => store.grant("", { scope: all })).toThrow(TypeError);
    expect(() => store.grant("bad\nname", { scope: all })).toThrow(TypeError);
  });

  it("keeps a valid grant closed while the grant is disabled", () => {
    store.grant("pickle", { scope: all });
    expect(store.disable("pickle")).toBe(true);
    const grant = store.get("pickle")!;
    expect(grant.enabled).toBe(false);
    expect(grant.revokedAt).toBeUndefined();
    expect(store.authorize("pickle", page("02-ltm/a.md")).reason).toContain("switched off");
    expect(store.enable("pickle")).toBe(true);
    expect(store.canRead("pickle", page("02-ltm/a.md"))).toBe(true);
    expect(store.disable("nobody")).toBe(false);
    expect(store.enable("nobody")).toBe(false);
  });
});

describe("scope all and read-only vs propose", () => {
  it("grants every memory page with the recorded identity, times and mode", () => {
    const grant = store.grant("pickle", { scope: all, agentName: "Pickle" });
    expect(grant).toEqual({
      agentId: "pickle", agentName: "Pickle", enabled: true, scope: { kind: "all" }, mode: "read-only",
      createdAt: now.at.toISOString(), updatedAt: now.at.toISOString(),
    });
    expect(store.canRead("pickle", page("01-xltm/a.md"))).toBe(true);
    expect(store.canRead("pickle", page("05-daily/2026-12-30.md"))).toBe(true);
    expect(store.canRead("pickle", page("02-ltm/프로젝트/노트.md"))).toBe(true);
    expect(store.list()).toEqual([grant]);
  });

  it("does not turn a read-only grant into a write one", () => {
    store.grant("pickle", { scope: all });
    expect(store.canRead("pickle", page("02-ltm/a.md"))).toBe(true);
    expect(store.canPropose("pickle", page("02-ltm/a.md"))).toBe(false);
    const decision = store.authorize("pickle", page("02-ltm/a.md"), "propose");
    expect(decision.reason).toContain("may only read");
    expect(() => store.assertAllowed("pickle", page("02-ltm/a.md"), "propose")).toThrow(ForestReadDeniedError);
  });

  it("lets a propose grant read and propose, still inside its scope", () => {
    store.grant("muse", { scope: folders("02-ltm"), mode: "propose" });
    expect(store.canRead("muse", page("02-ltm/a.md"))).toBe(true);
    expect(store.canPropose("muse", page("02-ltm/a.md"))).toBe(true);
    expect(store.canPropose("muse", page("03-mtm/a.md"))).toBe(false);
  });

  it("replaces an earlier grant of the same agent with the new scope and mode", () => {
    store.grant("pickle", { scope: folders("02-ltm") });
    now.at = new Date("2026-12-30T01:05:00.000Z");
    const next = store.grant("pickle", { scope: tags("project"), mode: "propose", expiresAt: "2026-12-31T01:00:00.000Z" });
    expect(next.scope).toEqual({ kind: "tags", tags: ["project"] });
    expect(next.mode).toBe("propose");
    expect(next.createdAt).toBe("2026-12-30T01:05:00.000Z");
    expect(store.canRead("pickle", page("02-ltm/a.md", ["project"]))).toBe(true);
    expect(store.canRead("pickle", page("02-ltm/a.md", ["other"]))).toBe(false);
    expect(store.list()).toHaveLength(1);
  });

  it("refuses an unknown action and an invalid mode or scope kind", () => {
    expect(() => store.authorize("pickle", page("02-ltm/a.md"), "write" as never)).toThrow(TypeError);
    expect(() => store.grant("pickle", { scope: { kind: "pages" } as never })).toThrow(/scope kind/);
    expect(() => store.grant("pickle", { scope: all, mode: "write" as never })).toThrow(/mode/);
    expect(() => store.grant("pickle", null as never)).toThrow(/scope/);
  });
});

describe("folders scope", () => {
  it("covers the granted folder and everything under it, never a sibling with the same prefix", () => {
    store.grant("pickle", { scope: folders("02-ltm", "05-daily/journal") });
    expect(store.canRead("pickle", page("02-ltm/a.md"))).toBe(true);
    expect(store.canRead("pickle", page("02-ltm/projects/solum.md"))).toBe(true);
    expect(store.canRead("pickle", page("05-daily/journal/2026-12-30.md"))).toBe(true);

    expect(store.canRead("pickle", page("02-ltm-backup/a.md"))).toBe(false);
    expect(store.canRead("pickle", page("03-mtm/a.md"))).toBe(false);
    expect(store.canRead("pickle", page("105-daily/journal/a.md"))).toBe(false);
    expect(store.canRead("pickle", page("05-daily/journal-old/a.md"))).toBe(false);
    const decision = store.authorize("pickle", page("03-mtm/secret.md"));
    expect(decision.reason).toContain("outside the granted folders");
    expect(decision.reason).not.toContain("secret content");
  });

  it("compares paths in NFC and without case, for Korean names written in NFD too", () => {
    store.grant("pickle", { scope: folders(NFD("프로젝트/솔룸"), "Projects/Solum") });
    expect(store.get("pickle")!.scope).toEqual({ kind: "folders", folders: [NFC("프로젝트/솔룸"), "Projects/Solum"].sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1)) });
    expect(store.canRead("pickle", page(NFC("프로젝트/솔룸/노트.md")))).toBe(true);
    expect(store.canRead("pickle", page(NFD("프로젝트/솔룸/하위/노트.md")))).toBe(true);
    expect(store.canRead("pickle", page("projects/solum/notes/a.md"))).toBe(true);
    expect(store.canRead("pickle", page("PROJECTS/SOLUM/A.MD"))).toBe(true);
    expect(store.canRead("pickle", page(NFC("프로젝트/다른곳/노트.md")))).toBe(false);
    expect(store.canRead("pickle", page(NFC("프로젝트/솔룸2/노트.md")))).toBe(false);

    // The same in the other direction: a grant in NFC matches a page listed in NFD.
    store.grant("muse", { scope: folders(NFC("프로젝트/솔룸")) });
    expect(store.canRead("muse", page(NFD("프로젝트/솔룸/노트.md")))).toBe(true);
  });

  it("refuses path traversal, absolute paths, backslashes, metadata and non-page paths even with scope all", () => {
    store.grant("pickle", { scope: all });
    const bad = [
      "../secret.md", "02-ltm/../04-stm/secret.md", "02-ltm/./a.md", "02-ltm/../../secret.md",
      "/02-ltm/a.md", "/etc/passwd", "02-ltm\\a.md", "02-ltm//a.md", "02-ltm/a.md/",
      ".solum-meta/state.md", "02-ltm/.solum-meta/proposal.txt",
      "02-ltm/%2e%2e/04-stm/secret.md", "02-ltm/%2E%2E/04-stm/secret.md", "02-ltm%2f..%2f04-stm/secret.md",
      "02-ltm/a.txt", "02-ltm/notes", "02-ltm/a.md\u0000.md", "02-ltm/a.md\n", "02-ltm./a.md", "02-ltm/a.md ",
      "", ".", "..",
    ];
    for (const path of bad) {
      const decision = store.authorize("pickle", { path });
      expect(decision.allowed, path).toBe(false);
      expect(decision.reason, path).toContain("Invalid memory page path");
    }
    expect(store.canRead("pickle", page("02-ltm/ok.md"))).toBe(true);
  });

  it("validates and normalises the scope values; nothing in it is widened to a wildcard or a root", () => {
    const bad = ["", " ", "/02-ltm", "02-ltm/", "02-ltm//a", "02-ltm/../x", "02-ltm/./x", "02-ltm\\x", "02*", "02-?", "02-ltm/a:b",
      "02-ltm/a.", "02-ltm/a ", " 02-ltm", "02-ltm ", ".solum-meta", "02-ltm/..", "%2e%2e/x", "a/b%2Fc", 7 as unknown as string];
    for (const folder of bad) expect(() => store.grant("pickle", { scope: folders(folder) }), String(folder)).toThrow(TypeError);
    expect(() => store.grant("pickle", { scope: { kind: "folders", folders: [] } })).toThrow(/at least one folder/);
    expect(() => store.grant("pickle", { scope: { kind: "folders", folders: "02-ltm" } as never })).toThrow(/at least one folder/);
    expect(() => store.grant("pickle", { scope: folders(...Array.from({ length: 201 }, (_, i) => `f${i}`)) })).toThrow(/at most 200/);

    const deduped = store.grant("pickle", { scope: folders("02-ltm", "02-LTM", "05-daily") });
    expect(deduped.scope).toEqual({ kind: "folders", folders: ["02-ltm", "05-daily"] });
    expect(() => cleanForestPagePath(42)).toThrow(/must be text/);
  });
});

describe("tags scope", () => {
  it("allows only pages that carry a granted tag, compared in NFC and without case", () => {
    store.grant("muse", { scope: tags("Project", NFD("공개")) });
    expect(store.get("muse")!.scope).toEqual({ kind: "tags", tags: ["Project", NFC("공개")].sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1)) });
    expect(store.canRead("muse", page("02-ltm/a.md", ["internal", "project"]))).toBe(true);
    expect(store.canRead("muse", page("02-ltm/a.md", [NFC("공개")]))).toBe(true);
    expect(store.canRead("muse", page("02-ltm/a.md", [NFD("공개")]))).toBe(true);
    expect(store.canRead("muse", page("02-ltm/a.md", ["other"]))).toBe(false);
    // No tags known is closed, not open.
    expect(store.canRead("muse", page("02-ltm/a.md"))).toBe(false);
    expect(store.authorize("muse", page("02-ltm/a.md", ["other"])).reason).toContain("outside the granted tags");
  });

  it("reads tags from a YAML front matter block for scoped reads, without trusting text in the body", () => {
    const withTags = forestPage("02-ltm/a.md", { content: "---\ntitle: A\ntags: [Alpha, \"#공개\"]\n---\n# A\n\ntags: [project]\n" });
    store.grant("muse", { scope: tags("alpha") });
    expect(store.canRead("muse", withTags)).toBe(true);
    expect(store.canRead("muse", forestPage("02-ltm/b.md", { content: "# B\n\ntags: [alpha]\n" }))).toBe(false);
    // Explicit tags win over the content's front matter.
    expect(store.canRead("muse", forestPage("02-ltm/c.md", { tags: ["other"], content: "---\ntags: [alpha]\n---\n" }))).toBe(false);
  });

  it("extracts front matter tags in bracket, comma and list form, once per tag", () => {
    expect(tagsOfPage("---\ntags: [alpha, \"베타\", #gamma, ALPHA]\n---\nbody")).toEqual(["alpha", "베타", "gamma"]);
    expect(tagsOfPage("---\ntags: one, two\n---\n")).toEqual(["one", "two"]);
    expect(tagsOfPage("---\ntitle: x\ntags:\n  - one\n  - 'two'\nother: y\n---\nbody")).toEqual(["one", "two"]);
    expect(tagsOfPage("\uFEFF---\r\ntags: [one]\r\n---\r\nbody")).toEqual(["one"]);
    expect(tagsOfPage("# no front matter\ntags: [alpha]\n")).toEqual([]);
    expect(tagsOfPage("---\ntags: []\n---\n")).toEqual([]);
    expect(tagsOfPage("---\nopen: true\n")).toEqual([]);
  });

  it("validates tag scope values, strips a leading # and dedupes", () => {
    expect(tagKey(" #Work ")).toBe("work");
    const grant = store.grant("muse", { scope: tags("#Work", "work", "공개".normalize("NFD")) });
    expect(grant.scope).toEqual({ kind: "tags", tags: ["Work", NFC("공개")].sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1)) });
    expect(() => store.grant("muse", { scope: tags() })).toThrow(/at least one tag/);
    expect(() => store.grant("muse", { scope: tags("  ") })).toThrow(/must not be empty/);
    expect(() => store.grant("muse", { scope: tags("#") })).toThrow(/must not be empty/);
    expect(() => store.grant("muse", { scope: tags("bad\u0000tag") })).toThrow(/control/);
    expect(() => store.grant("muse", { scope: tags("x".repeat(101)) })).toThrow(/at most 100/);
  });
});

describe("expiry", () => {
  it("allows before expiry, and refuses at and after the moment it expires", () => {
    const expiresAt = "2026-12-30T02:00:00.000Z";
    const grant = store.grant("pickle", { scope: all, expiresAt });
    expect(grant.expiresAt).toBe(expiresAt);
    now.at = new Date("2026-12-30T01:59:59.999Z");
    expect(store.canRead("pickle", page("02-ltm/a.md"))).toBe(true);
    now.at = new Date(expiresAt);
    const decision = store.authorize("pickle", page("02-ltm/a.md"));
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain("expired");
    expect(store.canRead("pickle", page("02-ltm/a.md"))).toBe(false);
    expect(store.enable("pickle")).toBe(false);
    expect(store.get("pickle")).toMatchObject({ expiresAt, enabled: true });
  });

  it("fails closed on an unreadable expiry, and refuses an expiry that is not in the future", () => {
    store.grant("pickle", { scope: all, expiresAt: "2026-12-31T00:00:00.000Z" });
    db.sqlite.prepare("UPDATE forest_read_grants SET expires_at = ? WHERE agent_id = ?").run("not-a-date", "pickle");
    expect(store.authorize("pickle", page("02-ltm/a.md")).reason).toContain("expired");

    expect(() => store.grant("muse", { scope: all, expiresAt: now.at })).toThrow(/later than now/);
    expect(() => store.grant("muse", { scope: all, expiresAt: "2026-12-29T00:00:00.000Z" })).toThrow(/later than now/);
    expect(() => store.grant("muse", { scope: all, expiresAt: "soon" })).toThrow(/must be a date/);
    expect(store.grant("muse", { scope: all, expiresAt: new Date("2026-12-30T03:00:00.000Z") }).expiresAt).toBe("2026-12-30T03:00:00.000Z");
  });
});

describe("instant revoke", () => {
  it("refuses the very next read after revoke and cannot be switched back on", () => {
    store.grant("pickle", { scope: all, mode: "propose" });
    expect(store.canRead("pickle", page("02-ltm/a.md"))).toBe(true);
    expect(store.revoke("pickle")).toBe(true);
    expect(store.get("pickle")).toMatchObject({ enabled: false, revokedAt: now.at.toISOString() });
    expect(store.authorize("pickle", page("02-ltm/a.md")).reason).toContain("revoked");
    expect(store.canPropose("pickle", page("02-ltm/a.md"))).toBe(false);
    expect(store.enable("pickle")).toBe(false);
    expect(store.revoke("pickle")).toBe(false);
    expect(store.canRead("pickle", page("02-ltm/a.md"))).toBe(false);
  });

  it("is read fresh from the database on every call, with no per-store cache", () => {
    const other = new ForestReadGrants(db, clock);
    store.grant("pickle", { scope: folders("02-ltm") });
    expect(other.canRead("pickle", page("02-ltm/a.md"))).toBe(true);

    other.disable("pickle");
    expect(store.canRead("pickle", page("02-ltm/a.md"))).toBe(false);
    other.enable("pickle");
    expect(store.canRead("pickle", page("02-ltm/a.md"))).toBe(true);

    other.revoke("pickle");
    expect(store.canRead("pickle", page("02-ltm/a.md"))).toBe(false);
    expect(other.canRead("pickle", page("02-ltm/a.md"))).toBe(false);
  });

  it("discards a read that was already waiting when the grant is revoked or switched off", async () => {
    let release!: (value: string) => void;
    const waiting = () => new Promise<string>((resolve) => { release = resolve; });
    store.grant("pickle", { scope: all });

    const revoked = store.guardedRead("pickle", page("02-ltm/a.md"), waiting);
    store.revoke("pickle");
    release("secret text");
    await expect(revoked).rejects.toBeInstanceOf(ForestReadDeniedError);

    store.grant("pickle", { scope: all });
    const disabled = store.guardedRead("pickle", page("02-ltm/a.md"), waiting);
    store.disable("pickle");
    release("secret text");
    await expect(disabled).rejects.toBeInstanceOf(ForestReadDeniedError);

    store.enable("pickle");
    const expired = store.guardedRead("pickle", page("02-ltm/a.md"), waiting);
    await expect(async () => {
      now.at = new Date("2027-01-01T00:00:00.000Z");
      store.grant("pickle", { scope: all, expiresAt: "2027-01-02T00:00:00.000Z" });
      now.at = new Date("2027-01-03T00:00:00.000Z");
      release("secret text");
      await expired;
    }).rejects.toBeInstanceOf(ForestReadDeniedError);
  });

  it("returns the guarded value while the grant stays valid, and filters lists with the same rule", async () => {
    store.grant("pickle", { scope: folders("02-ltm") });
    const pages = [page("02-ltm/a.md"), page("03-mtm/b.md"), page("02-ltm/c.md")];
    expect(store.filterPages("pickle", pages).map(({ path }) => path)).toEqual(["02-ltm/a.md", "02-ltm/c.md"]);
    await expect(store.guardedRead("pickle", page("02-ltm/a.md"), async () => "ok")).resolves.toBe("ok");
    store.revoke("pickle");
    expect(store.filterPages("pickle", pages)).toEqual([]);
  });

  it("revokes every agent at once", () => {
    store.grant("pickle", { scope: all });
    store.grant("muse", { scope: all });
    expect(store.revokeAll()).toBe(2);
    expect(store.revokeAll()).toBe(0);
    expect(store.canRead("pickle", page("02-ltm/a.md"))).toBe(false);
    expect(store.canRead("muse", page("02-ltm/a.md"))).toBe(false);
  });
});

describe("one-time prompt", () => {
  it("is due once for a new agent, is recorded as asked, and is not shown again", () => {
    expect(store.promptStatus("pickle")).toEqual({ show: true });
    expect(store.promptOf("pickle")).toBeUndefined();
    expect(store.promptStatus("pickle"), "status alone records nothing").toEqual({ show: true });

    expect(store.requestPrompt("pickle", { agentName: "Pickle" })).toEqual({ show: true, state: "asked" });
    expect(store.promptOf("pickle")).toEqual({ agentId: "pickle", agentName: "Pickle", state: "asked", askedAt: now.at.toISOString() });
    expect(store.requestPrompt("pickle", { agentName: "Pickle" })).toEqual({ show: false, state: "asked", blockedBy: "asked" });
    expect(store.promptOf("pickle")!.askedAt).toBe(now.at.toISOString());
    expect(store.canRead("pickle", page("02-ltm/a.md"))).toBe(false);
  });

  it("persists a decline so a declined agent is not prompted again, also from another store instance", () => {
    expect(store.requestPrompt("muse", { agentName: "Muse" }).show).toBe(true);
    now.at = new Date("2026-12-30T01:02:00.000Z");
    const declined = store.declinePrompt("muse");
    expect(declined).toMatchObject({ agentId: "muse", agentName: "Muse", state: "declined", askedAt: "2026-12-30T01:00:00.000Z", declinedAt: now.at.toISOString() });
    expect(store.promptStatus("muse")).toEqual({ show: false, state: "declined", blockedBy: "declined" });
    expect(store.requestPrompt("muse")).toEqual({ show: false, state: "declined", blockedBy: "declined" });

    const reopened = new ForestReadGrants(db, clock);
    expect(reopened.requestPrompt("muse")).toEqual({ show: false, state: "declined", blockedBy: "declined" });
    expect(reopened.canRead("muse", page("02-ltm/a.md"))).toBe(false);
    expect(reopened.listPrompts()).toEqual([declined]);
  });

  it("keeps memory closed when the user declines, revoking a grant that was there", () => {
    store.grant("pickle", { scope: all });
    store.declinePrompt("pickle");
    expect(store.canRead("pickle", page("02-ltm/a.md"))).toBe(false);
    expect(store.get("pickle")).toMatchObject({ enabled: false, revokedAt: now.at.toISOString() });
    expect(store.requestPrompt("pickle").show).toBe(false);
  });

  it("stops asking once the user said yes, switches the grant off, or revokes it", () => {
    store.grant("pickle", { scope: all, agentName: "Pickle" });
    expect(store.promptOf("pickle")).toBeUndefined();
    expect(store.promptStatus("pickle")).toEqual({ show: false, blockedBy: "granted" });
    expect(store.requestPrompt("pickle").show).toBe(false);

    store.disable("pickle");
    expect(store.promptStatus("pickle")).toEqual({ show: false, blockedBy: "disabled" });
    expect(store.requestPrompt("pickle").show).toBe(false);

    store.enable("pickle");
    store.revoke("pickle");
    expect(store.promptStatus("pickle")).toEqual({ show: false, blockedBy: "revoked" });
    expect(store.requestPrompt("pickle").show).toBe(false);
  });

  it("re-opens a prompt only when the user asks, and a new grant clears the prompt", () => {
    store.declinePrompt("muse");
    expect(store.reopenPrompt("muse")).toBe(true);
    expect(store.reopenPrompt("muse")).toBe(false);
    expect(store.promptStatus("muse")).toEqual({ show: true });
    expect(store.requestPrompt("muse").show).toBe(true);

    store.grant("muse", { scope: folders("02-ltm"), agentName: "Muse" });
    expect(store.promptOf("muse")).toBeUndefined();
    expect(store.canRead("muse", page("02-ltm/a.md"))).toBe(true);
  });

  it("asks again after a grant expires, but not after a decline", () => {
    store.grant("pickle", { scope: all, expiresAt: "2026-12-30T02:00:00.000Z" });
    expect(store.promptStatus("pickle")).toEqual({ show: false, blockedBy: "granted" });
    now.at = new Date("2026-12-30T02:00:00.000Z");
    expect(store.canRead("pickle", page("02-ltm/a.md"))).toBe(false);
    expect(store.promptStatus("pickle")).toEqual({ show: true });
    expect(store.requestPrompt("pickle").show).toBe(true);

    store.declinePrompt("muse");
    expect(store.promptStatus("muse")).toEqual({ show: false, state: "declined", blockedBy: "declined" });
  });

  it("keeps the prompt name when a later answer has none, and validates it", () => {
    store.requestPrompt("pickle", { agentName: "Pickle" });
    store.declinePrompt("pickle");
    expect(store.promptOf("pickle")!.agentName).toBe("Pickle");
    store.reopenPrompt("pickle");
    expect(store.promptOf("pickle")).toBeUndefined();
    expect(() => store.requestPrompt("x", { agentName: "bad\u0000name" })).toThrow(/control/);
    expect(() => store.requestPrompt("x", { agentName: "n".repeat(201) })).toThrow(/at most 200/);
  });
});

describe("access state before a page is looked at", () => {
  it("reports missing, active, disabled, revoked and expired from the database as it is now", () => {
    expect(store.accessState("pickle")).toEqual({ active: false, state: "missing" });
    expect(store.accessState("")).toEqual({ active: false, state: "missing" });
    expect(store.accessState("bad\u0000id")).toEqual({ active: false, state: "missing" });

    store.grant("pickle", { scope: folders("02-ltm"), agentName: "Pickle" });
    expect(store.accessState("pickle")).toMatchObject({ active: true, grant: { agentId: "pickle", enabled: true, scope: { kind: "folders", folders: ["02-ltm"] } } });

    store.disable("pickle");
    expect(store.accessState("pickle")).toMatchObject({ active: false, state: "disabled", grant: { agentId: "pickle" } });
    store.enable("pickle");
    expect(store.accessState("pickle")).toMatchObject({ active: true });

    store.revoke("pickle");
    expect(store.accessState("pickle")).toMatchObject({ active: false, state: "revoked", grant: { revokedAt: now.at.toISOString() } });
  });

  it("closes by itself after the expiry, also from another store, and agrees with authorize", () => {
    store.grant("pickle", { scope: all, expiresAt: "2026-12-30T02:00:00.000Z" });
    expect(store.accessState("pickle")).toMatchObject({ active: true });
    now.at = new Date("2026-12-30T02:00:00.000Z");
    const other = new ForestReadGrants(db, clock);
    expect(other.accessState("pickle")).toMatchObject({ active: false, state: "expired", grant: { expiresAt: "2026-12-30T02:00:00.000Z" } });
    expect(other.authorize("pickle", page("02-ltm/a.md"))).toMatchObject({ allowed: false, reason: expect.stringContaining("expired") });
    // A corrupt expiry closes the grant as well.
    db.sqlite.prepare("UPDATE forest_read_grants SET expires_at = 'not a date' WHERE agent_id = 'pickle'").run();
    expect(other.accessState("pickle")).toMatchObject({ active: false, state: "expired" });
  });
});

describe("restore, export and sync", () => {
  it("clears every grant and prompt when a backup is restored, so the agent asks again", () => {
    store.grant("pickle", { scope: all });
    store.requestPrompt("muse");
    store.declinePrompt("muse");
    clearRestoredForestGrants(db.sqlite);
    expect(store.get("pickle")).toBeUndefined();
    expect(store.promptOf("muse")).toBeUndefined();
    expect(store.canRead("pickle", page("02-ltm/a.md"))).toBe(false);
    expect(store.promptStatus("muse")).toEqual({ show: true });

    db.sqlite.exec("DROP TABLE forest_read_grants; DROP TABLE forest_read_prompts");
    expect(() => clearRestoredForestGrants(db.sqlite)).not.toThrow();
  });

  it("stays on this device: never synced, never exported, and both tables are decided", () => {
    for (const table of ["forest_read_grants", "forest_read_prompts"]) {
      expect(NOT_SYNCED.has(table), table).toBe(true);
      expect(Object.hasOwn(SYNCED, table), table).toBe(false);
      expect(LEFT_TABLES.has(table), table).toBe(true);
      expect(Object.hasOwn(EXPORTED, table), table).toBe(false);
    }
    // The same check sync/contents.test.ts and transfer/exportAll.test.ts make over every table of the database.
    const tables = () => db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'forest_read_%'").all().map(({ name }) => name as string);
    // A look makes no table, and everything is closed without one. The first ask makes both.
    expect([store.list(), store.listPrompts(), store.get("pickle"), store.promptOf("pickle"), store.promptStatus("pickle"), store.accessState("pickle"), store.canRead("pickle", page("02-ltm/a.md"))])
      .toEqual([[], [], undefined, undefined, { show: true }, { active: false, state: "missing" }, false]);
    expect([store.enable("pickle"), store.disable("pickle"), store.revoke("pickle"), store.revokeAll(), store.reopenPrompt("pickle")]).toEqual([false, false, false, 0, false]);
    expect(tables()).toEqual([]);
    store.requestPrompt("pickle");
    expect(tables()).toEqual(["forest_read_grants", "forest_read_prompts"]);
  });
});

describe("what is asked about", () => {
  it("is no name that looks like a key or a folder of the user, because the app does not show one", () => {
    for (const name of ["sk-abcdefgh1234", "/Users/somebody/agent", "/home/somebody", "ghp_abcdefgh1234", "x".repeat(121)]) {
      expect(store.requestPrompt(name), name).toEqual({ show: false, blockedBy: "name" });
    }
    expect(store.listPrompts()).toEqual([]);
    // A word that only ends like the start of a key is one of these names.
    expect(["task-scheduler", "desk-assistant", "피클"].map((name) => store.requestPrompt(name).show)).toEqual([true, true, true]);
  });

  it("is no more than twenty agents at once, and goes on when one is answered", () => {
    for (let i = 0; i < 20; i++) expect(store.requestPrompt(`agent ${i}`).show).toBe(true);
    expect(store.requestPrompt("one more")).toEqual({ show: false, blockedBy: "full" });
    expect(store.requestPrompt("agent 3")).toMatchObject({ show: false, blockedBy: "asked" });
    store.declinePrompt("agent 3");
    expect(store.requestPrompt("one more").show).toBe(true);
  });

  it("ends with a revoke, also of an agent that never had a permission, and a no stays", () => {
    store.requestPrompt("removed");
    expect(store.revoke("removed")).toBe(false);
    expect(store.listPrompts()).toEqual([]);
    store.declinePrompt("refused"); store.revoke("refused");
    expect(store.promptOf("refused")?.state).toBe("declined");
  });
});

describe("layers", () => {
  const layered = (path: string, layer?: "ltm" | "daily" | "wiki") => ({ path, ...(layer && { layer }) });

  it("covers the pages of the chosen layers, and none whose layer is not known", () => {
    expect(store.grant("pickle", { scope: { kind: "layers", layers: ["daily", "ltm", "ltm"] } }).scope).toEqual({ kind: "layers", layers: ["ltm", "daily"] });
    expect([layered("02-ltm/a.md", "ltm"), layered("05-daily/a.md", "daily"), layered("topics/a.md", "wiki"), layered("02-ltm/a.md")].map((one) => store.canRead("pickle", one))).toEqual([true, true, false, false]);
    expect(store.authorize("pickle", layered("topics/a.md", "wiki")).reason).toContain("outside the granted layers");
    for (const layers of [[], ["ltm", "all"], "ltm"]) expect(() => store.grant("pickle", { scope: { kind: "layers", layers } as never })).toThrow(TypeError);
  });

  it("makes a table from before anew with all that is in it", () => {
    // As it was made until now, with a grant that was revoked and one that is good.
    db.sqlite.exec(`CREATE TABLE forest_read_grants (agent_id TEXT PRIMARY KEY, agent_name TEXT, enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)), scope_kind TEXT NOT NULL CHECK (scope_kind IN ('all', 'folders', 'tags')),
      scope_values TEXT NOT NULL, mode TEXT NOT NULL CHECK (mode IN ('read-only', 'propose')), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, expires_at TEXT, revoked_at TEXT);
      CREATE TABLE forest_read_prompts (agent_id TEXT PRIMARY KEY, agent_name TEXT, state TEXT NOT NULL CHECK (state IN ('asked', 'declined')), asked_at TEXT NOT NULL, declined_at TEXT);
      INSERT INTO forest_read_grants VALUES ('a', 'A', 1, 'folders', '["02-ltm"]', 'propose', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', NULL, NULL), ('b', NULL, 0, 'all', '[]', 'read-only', '2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z', NULL, '2026-12-02T00:00:00.000Z');`);
    const before = store.list();
    expect(before.map(({ agentId }) => agentId)).toEqual(["b", "a"]);
    store.grant("c", { scope: { kind: "layers", layers: ["ltm"] } });
    expect(store.list().filter(({ agentId }) => agentId !== "c")).toEqual(before);
    expect([store.canRead("a", page("02-ltm/x.md")), store.canRead("b", page("02-ltm/x.md")), store.canRead("c", layered("02-ltm/x.md", "ltm"))]).toEqual([true, false, true]);
    expect(db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'forest_read_grants%' AND type = 'table'").all()).toEqual([{ name: "forest_read_grants" }]);
  });
});
