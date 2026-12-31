import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate, setTimeout } from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startIndexing } from "./indexing.js";
import { OneDb } from "./oneDb.js";
import { RecordSearch } from "./recordSearch.js";

let dir: string, db: OneDb, search: RecordSearch;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-indexing-"));
  db = new OneDb({ workspaceDir: dir });
  search = new RecordSearch(db);
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

const MANY = 3_000;
const cameIn = (many = MANY, into = db, from = 0) => into.transaction(() => {
  for (let i = from; i < from + many; i++) into.createRecord({ id: `r${i}`, type: "note", title: `Heron ${i}`, body: `Osprey number${i} ${"some words of a page ".repeat(20)}`, provenance: "user_direct" });
});
const waiting = (of = db) => of.sqlite.prepare("SELECT COUNT(*) AS n FROM search_pending").get()!.n as number;
const all = { limit: 100_000 };
const until = (done: () => boolean) => vi.waitFor(() => expect(done()).toBe(true), { timeout: 20_000, interval: 5 });
/** Indexes a part and stops. That is two records at least: on a slow computer one step can be a single one. */
async function part() {
  const stop = new AbortController(), running = search.catchUp(stop.signal);
  while (waiting() > MANY - 2) await setImmediate();
  stop.abort();
  await running;
  expect(waiting()).toBeGreaterThan(0);
  expect(waiting()).toBeLessThan(MANY);
}

it("answers from what is indexed after much came in, says how much is missing, and has all of it later", async () => {
  cameIn();
  const { hits, indexing } = await search.searchSoon("heron", { ...all, patienceMs: 0 });
  expect(indexing).toBeGreaterThan(0);
  // Nothing is lost without a word.
  expect(hits.length + indexing!).toBe(MANY);
  // Nobody asks again, and it goes on all the same.
  await until(() => !waiting());
  expect(await search.searchSoon("heron", { ...all, patienceMs: 0 })).toMatchObject({ hits: { length: MANY } });
  expect(await search.searchSoon("heron")).not.toHaveProperty("indexing");
  // One new note does not make anybody miss it.
  db.createRecord({ id: "new", type: "note", title: "Kestrel", provenance: "user_direct" });
  expect(await search.searchSoon("kestrel")).toMatchObject({ hits: [{ recordId: "new" }] });
  expect(await search.searchSoon("?!")).toEqual({ hits: [] });
});

it("lets everything else have its turn in between, and whoever needs all of it still gets all", async () => {
  cameIn();
  const left: number[] = [];
  let over = false;
  const others = (async () => { while (!over) { left.push(waiting()); await setImmediate(); } })();
  expect(await search.search("heron", all)).toHaveLength(MANY);
  over = true;
  await others;
  // Seen in many states from outside, so no step had all of it.
  expect(new Set(left).size).toBeGreaterThan(5);
});

it("never finds what was deleted or changed in the middle", async () => {
  cameIn();
  await part();
  const indexed = db.sqlite.prepare("SELECT record_id AS id FROM search_docs LIMIT 2").all().map(({ id }) => id as string);
  const [pending] = db.sqlite.prepare("SELECT record_id AS id FROM search_pending LIMIT 1").all().map(({ id }) => id as string);
  db.deleteRecord(indexed[0]!); db.deleteRecord(pending!);
  db.updateRecord(indexed[1]!, { title: "Kestrel", body: "Something else" });
  const gone = [...indexed, pending];
  const { hits, indexing } = await search.searchSoon("heron", { ...all, patienceMs: 0 });
  expect(indexing).toBeGreaterThan(0);
  expect(hits.filter(({ recordId }) => gone.includes(recordId))).toEqual([]);
  expect((await search.search("heron osprey", all)).filter(({ recordId }) => gone.includes(recordId))).toEqual([]);
  expect((await search.search("kestrel")).map(({ recordId }) => recordId)).toEqual([indexed[1]]);
});

it("leaves a changed record out of the search for a noun of one syllable too, until it is indexed", async () => {
  for (const id of ["stays", "changed"]) db.createRecord({ id, type: "note", title: "집에서 일하기", provenance: "user_direct" });
  await search.catchUp();
  cameIn();
  db.updateRecord("changed", { title: "문은 닫힘, 집이 좁다" });
  for (const query of ["집에서", "집을"]) {
    // Another program writes, so nothing is indexed in between.
    const other = new OneDb({ workspaceDir: dir });
    try {
      other.sqlite.exec("BEGIN IMMEDIATE");
      const { hits, indexing } = await search.searchSoon(query, { patienceMs: 0 });
      expect([query, indexing, hits.map(({ recordId }) => recordId)]).toEqual([query, MANY + 1, ["stays"]]);
    } finally { other.sqlite.exec("COMMIT"); other.close(); }
  }
  expect((await search.search("집을")).map(({ recordId }) => recordId).sort()).toEqual(["changed", "stays"]);
  expect((await search.search("문을")).map(({ recordId }) => recordId)).toEqual(["changed"]);
});

it("goes on after a stop, also in a copy of the database that was made in the middle", async () => {
  cameIn();
  await part();
  const other = join(dir, "restored");
  mkdirSync(other);
  db.sqlite.exec(`VACUUM INTO '${join(other, "solum.db")}'`);
  db.close();
  for (const workspaceDir of [other, dir]) {
    db = new OneDb({ workspaceDir });
    search = new RecordSearch(db);
    expect(waiting()).toBeGreaterThan(0);
    expect(await search.search("heron", all)).toHaveLength(MANY);
    if (workspaceDir === other) db.close();
  }
});

it("shares the work with another program, and does not stand still while that one writes", async () => {
  cameIn();
  const other = new OneDb({ workspaceDir: dir });
  try {
    await Promise.all([search.catchUp(), new RecordSearch(other).catchUp()]);
    expect(waiting()).toBe(0);
    expect(new Set((await search.search("heron", all)).map(({ recordId }) => recordId)).size).toBe(MANY);
    cameIn(5, other, MANY);
    other.sqlite.exec("BEGIN IMMEDIATE");
    const began = performance.now();
    expect(await search.searchSoon("heron", { patienceMs: 20 })).toMatchObject({ indexing: 5 });
    // SQLite alone would wait for up to five seconds, and this program with it.
    expect(performance.now() - began).toBeLessThan(2_000);
    other.sqlite.exec("COMMIT");
    expect(await search.search("heron", all)).toHaveLength(MANY + 5);
    expect(db.sqlite.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5_000 });
  } finally { other.close(); }
});

it("leaves the log of the database to SQLite again when it is done", async () => {
  const copies = () => Object.values(db.sqlite.prepare("PRAGMA wal_autocheckpoint").get()!)[0];
  cameIn();
  const stop = new AbortController(), running = search.catchUp(stop.signal);
  await until(() => copies() === 0);
  stop.abort();
  await running;
  await until(() => copies() === 1_000);
  await search.catchUp();
  await until(() => copies() === 1_000);
});

it("does not go round and round over a record that is not there", async () => {
  db.sqlite.exec("INSERT INTO search_pending VALUES ('nobody')");
  await search.catchUp();
  expect(waiting()).toBe(0);
});

it("indexes in the background what any program has brought in, without a search", async () => {
  const other = new OneDb({ workspaceDir: dir }), stop = startIndexing(db, () => { new RecordSearch(db); }, { firstMs: 1, everyMs: 10 });
  try {
    cameIn(200, other);
    await until(() => !waiting());
    other.createRecord({ id: "later", type: "note", title: "Kestrel", provenance: "user_direct" });
    await until(() => !waiting());
    await stop();
    other.createRecord({ id: "after", type: "note", title: "Kestrel", provenance: "user_direct" });
    await setTimeout(60);
    expect(waiting()).toBe(1);
  } finally { await stop(); other.close(); }
});

it("tells a problem once and tries again", async () => {
  const told = vi.spyOn(console, "error").mockImplementation(() => {});
  let broken = true, tries = 0;
  const stop = startIndexing(db, () => { tries++; if (broken) throw new Error("database or disk is full"); }, { firstMs: 1, everyMs: 2 });
  try {
    db.createRecord({ id: "a", type: "note", title: "Heron", provenance: "user_direct" });
    await until(() => tries > 3);
    expect(told.mock.calls).toEqual([["The search index: database or disk is full"]]);
    broken = false;
    await until(() => !waiting());
  } finally { await stop(); told.mockRestore(); }
});
