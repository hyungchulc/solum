import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { NOT_SYNCED, SYNCED } from "../sync/contents.js";
import { EXPORTED, LEFT_TABLES } from "../transfer/exportTables.js";
import {
  clearRestoredForestProposals,
  ForestProposals,
  FOREST_PROPOSAL_DECIDED_BY_MEMORY,
  type ForestProposalInput,
} from "./forestProposals.js";

let dir: string, db: OneDb, store: ForestProposals;
const now = { at: new Date("2026-12-30T01:00:00.000Z") };
const clock = () => now.at;
const PATH = "02-ltm/projects/solum.md";
const SECRET = "the heron eats at noon";

let counter = 0;
const input = (over: Partial<ForestProposalInput> = {}): ForestProposalInput => {
  counter++;
  return {
    id: `proposal-${counter}`, agentId: "pickle", agentName: "pickle", path: PATH, layer: "ltm", mode: "append",
    content: `- a line about ${SECRET}\n`, authorModel: "a model", session: "s-1", evidenceRefs: ["note:1"], baseRevision: "rev-0",
    createdAt: "2026-12-30T00:59:00.000Z", ...over,
  };
};

beforeEach(() => {
  now.at = new Date("2026-12-30T01:00:00.000Z");
  dir = mkdtempSync(join(tmpdir(), "solum-forest-proposals-"));
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
  store = new ForestProposals(db, clock);
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

describe("the review queue in One DB (#524)", () => {
  it("records a waiting proposal with its agent, path, mode, text and evidence, and reads it back", () => {
    const row = store.enqueue(input());
    expect(row).toMatchObject({
      id: row.id, agentId: "pickle", agentName: "pickle", path: PATH, layer: "ltm", mode: "append",
      content: `- a line about ${SECRET}\n`, authorModel: "a model", session: "s-1", evidenceRefs: ["note:1"], baseRevision: "rev-0",
      createdAt: "2026-12-30T00:59:00.000Z", status: "pending",
    });
    expect(row.decidedAt).toBeUndefined();
    expect(row.decidedBy).toBeUndefined();
    expect(row.seq).toBeGreaterThan(0);
    expect(store.get(row.id)).toEqual(row);
    expect(store.get("missing")).toBeUndefined();
  });

  it("keeps one row for the same proposal id (the first record stands) and refuses nothing else", () => {
    const first = store.enqueue(input({ id: "same" }));
    const again = store.enqueue(input({ id: "same", content: "other" }));
    expect(again).toEqual(first);
    expect(store.list().proposals.filter(({ id }) => id === "same")).toHaveLength(1);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM forest_proposals").get()).toEqual({ n: 1 });
  });

  it("refuses an invalid path, layer, mode, agent id, text or time before anything is stored", () => {
    for (const bad of ["../outside.md", "/02-ltm/abs.md", "02-ltm/.solum-meta/x.md", "02-ltm/page.txt", "02-ltm\\x.md"]) {
      expect(() => store.enqueue(input({ path: bad })), bad).toThrow(TypeError);
    }
    expect(() => store.enqueue(input({ layer: "wiki " as never }))).toThrow(TypeError);
    expect(() => store.enqueue(input({ mode: "merge" as never }))).toThrow(TypeError);
    expect(() => store.enqueue(input({ agentId: "" }))).toThrow(TypeError);
    expect(() => store.enqueue(input({ agentId: "bad\nid" }))).toThrow(TypeError);
    expect(() => store.enqueue(input({ content: 42 as never }))).toThrow(TypeError);
    expect(() => store.enqueue(input({ content: "x".repeat(1_000_001) }))).toThrow(TypeError);
    expect(() => store.enqueue(input({ authorModel: "" }))).toThrow(TypeError);
    expect(() => store.enqueue(input({ evidenceRefs: [1 as never] }))).toThrow(TypeError);
    expect(() => store.enqueue(input({ createdAt: "not a date" }))).toThrow(TypeError);
    expect(() => store.enqueue(input({ id: "" }))).toThrow(TypeError);
    expect(store.list({ status: "pending" }).proposals).toEqual([]);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM forest_proposals").get()).toEqual({ n: 0 });
  });
});

describe("listing the queue by cursor (#524)", () => {
  it("lists newest first, by status, with a cursor page and a nextBefore only when more rows follow", () => {
    const ids = Array.from({ length: 5 }, () => store.enqueue(input()).id);
    const all = store.list();
    expect(all.proposals.map(({ id }) => id)).toEqual([...ids].reverse());
    expect(all.nextBefore).toBeUndefined();

    const first = store.list({ limit: 2 });
    expect(first.proposals.map(({ id }) => id)).toEqual([ids[4], ids[3]]);
    expect(first.nextBefore).toBe(first.proposals.at(-1)!.seq);
    const second = store.list({ limit: 2, before: first.nextBefore });
    expect(second.proposals.map(({ id }) => id)).toEqual([ids[2], ids[1]]);
    const third = store.list({ limit: 2, before: second.nextBefore });
    expect(third.proposals.map(({ id }) => id)).toEqual([ids[0]]);
    expect(third.nextBefore).toBeUndefined();

    // Deciding one takes it out of the pending page and puts it in the decided one.
    expect(store.claim(ids[2], "rejected", "desktop_ui")).toMatchObject({ id: ids[2], status: "rejected", decidedBy: "desktop_ui", decidedAt: "2026-12-30T01:00:00.000Z" });
    expect(store.list({ status: "pending" }).proposals.map(({ id }) => id)).toEqual([ids[4], ids[3], ids[1], ids[0]]);
    expect(store.list({ status: "rejected" }).proposals.map(({ id }) => id)).toEqual([ids[2]]);
    expect(store.list({ status: "approved" }).proposals).toEqual([]);
  });

  it("bounds the limit and refuses a bad status or cursor instead of guessing", () => {
    const one = store.enqueue(input());
    expect(store.list({ limit: 0 }).proposals).toHaveLength(1);
    expect(store.list({ limit: 10_000 }).proposals).toHaveLength(1);
    expect(store.list({ limit: Number.NaN }).proposals).toHaveLength(1);
    expect(() => store.list({ status: "done" as never })).toThrow(TypeError);
    expect(() => store.list({ before: -1 })).toThrow(TypeError);
    expect(() => store.list({ before: 1.5 })).toThrow(TypeError);
    expect(store.list({ before: 0 }).proposals).toEqual([]);
    expect(store.list({ before: one.seq })).toEqual({ proposals: [] });
  });
});

describe("an atomic state change pending -> approved | rejected (#524)", () => {
  it("lets exactly one caller claim a waiting proposal, and never claims a decided one again", () => {
    const row = store.enqueue(input());
    const claimed = store.claim(row.id, "approved", "desktop_ui");
    expect(claimed).toMatchObject({ id: row.id, status: "approved", decidedBy: "desktop_ui", content: row.content });
    // A second approval, or a rejection afterwards, changes nothing and returns undefined.
    expect(store.claim(row.id, "approved", "desktop_ui")).toBeUndefined();
    expect(store.claim(row.id, "rejected", "desktop_ui")).toBeUndefined();
    expect(store.get(row.id)).toMatchObject({ status: "approved", decidedAt: "2026-12-30T01:00:00.000Z" });
    expect(store.claim("missing", "approved", "desktop_ui")).toBeUndefined();
    expect(() => store.claim(row.id, "pending" as never, "desktop_ui")).toThrow(TypeError);
  });

  it("puts a failed claim of the same actor back to waiting, and only that one", () => {
    const row = store.enqueue(input());
    expect(store.claim(row.id, "approved", "desktop_ui")).toBeDefined();
    expect(store.release(row.id, "approved", "someone_else")).toBe(false);
    expect(store.release(row.id, "rejected", "desktop_ui")).toBe(false);
    expect(store.release(row.id, "approved", "desktop_ui")).toBe(true);
    expect(store.get(row.id)).toMatchObject({ status: "pending" });
    expect(store.get(row.id)!.decidedAt).toBeUndefined();
    expect(store.release(row.id, "approved", "desktop_ui")).toBe(false);
    // It can be claimed again after being put back.
    expect(store.claim(row.id, "rejected", "desktop_ui")).toMatchObject({ status: "rejected" });
  });

  it("drops the proposed text once decided and keeps everything else about the row", () => {
    const row = store.enqueue(input());
    expect(store.discardContent(row.id)).toBe(true);
    expect(store.discardContent(row.id)).toBe(false);
    const kept = store.get(row.id)!;
    expect(kept.content).toBeUndefined();
    expect(kept).toMatchObject({ id: row.id, agentId: "pickle", path: PATH, layer: "ltm", mode: "append", status: "pending" });
    expect(JSON.stringify(db.sqlite.prepare("SELECT * FROM forest_proposals").all())).not.toContain(SECRET);
  });

  it("applies a decision the Memory Forest made through another route to waiting rows only", () => {
    const committed = store.enqueue(input()), rejected = store.enqueue(input()), waiting = store.enqueue(input()), gone = store.enqueue(input());
    const approvedByUser = store.enqueue(input());
    store.claim(approvedByUser.id, "approved", "desktop_ui");
    const changed = store.syncFromMemory([
      { id: committed.id, status: "committed", committedAt: "2026-12-30T01:05:00.000Z" },
      { id: rejected.id, status: "rejected" },
      { id: waiting.id, status: "pending" },
      { id: approvedByUser.id, status: "rejected" },
    ]);
    expect(changed).toBe(2);
    expect(store.get(committed.id)).toMatchObject({ status: "approved", decidedBy: FOREST_PROPOSAL_DECIDED_BY_MEMORY, decidedAt: "2026-12-30T01:05:00.000Z" });
    expect(store.get(committed.id)!.content).toBeUndefined();
    expect(store.get(rejected.id)).toMatchObject({ status: "rejected", decidedBy: FOREST_PROPOSAL_DECIDED_BY_MEMORY });
    expect(store.get(rejected.id)!.content).toBeUndefined();
    expect(store.get(waiting.id)).toMatchObject({ status: "pending", content: waiting.content });
    // A row the forest no longer lists stays waiting, and a decision already made here is not overwritten.
    expect(store.get(gone.id)).toMatchObject({ status: "pending" });
    expect(store.get(approvedByUser.id)).toMatchObject({ status: "approved", decidedBy: "desktop_ui" });
    expect(store.syncFromMemory([])).toBe(0);
  });
});

describe("restore, export and sync (#524)", () => {
  it("clears the queue when a backup is restored, and does not fail when the table is missing", () => {
    const row = store.enqueue(input());
    store.claim(row.id, "approved", "desktop_ui");
    clearRestoredForestProposals(db.sqlite);
    expect(store.get(row.id)).toBeUndefined();
    expect(store.list().proposals).toEqual([]);
    db.sqlite.exec("DROP TABLE forest_proposals");
    expect(() => clearRestoredForestProposals(db.sqlite)).not.toThrow();
  });

  it("stays on this device: never synced, never exported, and the table is decided", () => {
    expect(NOT_SYNCED.has("forest_proposals")).toBe(true);
    expect(Object.hasOwn(SYNCED, "forest_proposals")).toBe(false);
    expect(LEFT_TABLES.has("forest_proposals")).toBe(true);
    expect(Object.hasOwn(EXPORTED, "forest_proposals")).toBe(false);
    // The same check sync/contents.test.ts and transfer/exportAll.test.ts make over every table of the database.
    const tables = db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'forest_%'").all().map(({ name }) => name as string);
    expect(tables).toEqual(["forest_proposals"]);
  });
});
