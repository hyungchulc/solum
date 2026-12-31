import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb, type CreateRecordInput } from "./oneDb.js";
import { RecordSearch } from "./recordSearch.js";

let dir: string;
let db: OneDb;
let search: RecordSearch;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-search-"));
  db = new OneDb({ workspaceDir: dir });
  search = new RecordSearch(db);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const add = (id: string, body: string, more: Partial<CreateRecordInput> = {}) =>
  db.createRecord({ id, type: "capture", title: "Window", body, provenance: "ocr", ...more });
const ids = async (query: string, options?: Parameters<RecordSearch["search"]>[1]) =>
  (await search.search(query, options)).map(({ recordId }) => recordId);
const stored = (table: string) => db.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n;

describe("RecordSearch", () => {
  it("ranks a telling word and a title above common words, in Korean with particles too", async () => {
    for (let i = 0; i < 20; i++) add(`noise${i}`, "회의 자료와 the meeting notes");
    add("korean", "아무 내용\n예산안은 다음 주에 확정한다");
    add("english", "Budgets are planned here");
    add("title", "Nothing else", { title: "Budget overview" });
    expect((await ids("예산안 회의"))[0]).toBe("korean");
    expect(await ids("what is the budget?")).toEqual(["title", "english"]);
    expect((await search.search("예산안"))[0]).toMatchObject({ excerpt: "예산안은 다음 주에 확정한다", type: "capture", title: "Window" });
    expect(await ids("?!")).toEqual([]);
    expect(await ids('" OR title:* NEAR(')).toEqual([]);
  });

  it("finds a Korean word with any particle or none, and nothing that has only the particle in common", async () => {
    const texts = ["팀 회의에서 정한 것", "회의록 정리", "예산안을 검토한다", "냉장고 수리", "학교에서 온 편지", "서울까지 가는 기차", "집에서 일하기", "방 계약서", "월세는 25일", "이번 주 계획", "Slack 알림"];
    for (const text of texts) add(text, text);
    for (const [query, ...found] of [
      ["회의", "회의록 정리", "팀 회의에서 정한 것"], ["회의에서", "팀 회의에서 정한 것", "회의록 정리"], ["회의에서는", "팀 회의에서 정한 것", "회의록 정리"], ["예산안은", "예산안을 검토한다"],
      ["냉장고에서", "냉장고 수리"], ["서울에서", "서울까지 가는 기차"], ["월세를", "월세는 25일"], ["자동차에서"], ["여권까지"], ["Slack이", "Slack 알림"], ["Jira에서"],
      // A word of one syllable has no pair of its own.
      ["집", "집에서 일하기"], ["집을", "집에서 일하기"], ["방에서", "방 계약서"], ["방".normalize("NFD") + "은", "방 계약서"],
    ] as const) expect((await ids(query)).sort(), query).toEqual([...found].sort());
    expect((await search.search("집을"))[0]).toMatchObject({ inText: true, excerpt: "집에서 일하기" });
    // Neither the beginning of another word nor the end of one that only looks like a particle.
    add("river", "강남 가는 길"); add("closet", "방향을 바꾼다");
    for (const query of ["강의", "가을", "나이"]) expect(await ids(query), query).toEqual([]);
    expect(await ids("방을")).toEqual(["방 계약서"]);
  });

  it("says which captures are of what was said", async () => {
    add("seen", "Kestrel on the screen", { properties: { appName: "Notes" } });
    add("said", "Kestrel, she said", { properties: { kind: "transcript" } });
    db.createRecord({ id: "note", type: "note", title: "Kestrel", properties: { kind: "transcript" }, provenance: "user_direct" });
    expect(Object.fromEntries((await search.search("kestrel")).map(({ recordId, spoken }) => [recordId, spoken]))).toEqual({ seen: undefined, said: true, note: undefined });
  });

  it("says which of the tasks it found repeat", async () => {
    add("a", "Kestrel", { type: "task", dueAt: "2030-01-05", repeat: { rule: "FREQ=DAILY" } });
    add("b", "Kestrel", { type: "task" });
    expect(Object.fromEntries((await search.search("kestrel")).map(({ recordId, repeats }) => [recordId, repeats]))).toEqual({ a: true, b: undefined });
  });

  it("follows every change to a record, also from before the index existed or from another process", async () => {
    const other = new OneDb({ workspaceDir: dir });
    other.createRecord({ id: "a", type: "note", title: "Heron", provenance: "user_direct" });
    expect(await ids("heron")).toEqual(["a"]);
    db.updateRecord("a", { title: "Osprey", tags: ["birds"] });
    expect(await Promise.all([ids("heron"), ids("osprey"), ids("birds")])).toEqual([[], ["a"], ["a"]]);
    other.deleteRecord("a");
    expect([stored("search_docs"), stored("search_pending"), stored("search_index")]).toEqual([0, 0, 0]);

    add("b", "Kestrel");
    db.setSetting("search.indexVersion", 0);
    search = new RecordSearch(other);
    expect(await ids("kestrel")).toEqual(["b"]);
    other.close();
  });

  it("does not index a record again when only its bookkeeping changed", async () => {
    add("a", "Heron");
    await ids("heron");
    db.updateRecord("a", { status: "done", properties: { memoryIndexed: true } });
    expect(stored("search_pending")).toBe(0);
    db.updateRecord("a", { properties: { appName: "Safari" } });
    expect(await ids("safari")).toEqual(["a"]);
  });

  it("filters by type, app and day", async () => {
    add("early", "Heron", { startAt: "2027-01-10T09:00:00Z", properties: { appName: "Safari" } });
    add("late", "Heron", { startAt: "2027-01-12T09:00:00Z", properties: { appName: "Slack" } });
    add("day", "Heron", { type: "task", dueAt: "2027-01-11" });
    expect(await ids("heron", { type: "task" })).toEqual(["day"]);
    expect(await ids("heron", { app: "slack" })).toEqual(["late"]);
    expect(await ids("heron", { since: "2027-01-11", until: "2027-01-11" })).toEqual(["day"]);
    expect((await ids("heron", { since: "2027-01-11" })).sort()).toEqual(["day", "late"]);
    expect(await ids("heron", { limit: 1 })).toHaveLength(1);
  });

  it("finds with every limit the start of the same order, also when many records score the same", async () => {
    for (let i = 0; i < 60; i++) {
      add(`r${i}`, i % 5 ? "Heron at the lake" : "Heron heron", { type: i % 2 ? "note" : "capture", startAt: `2027-01-${String(10 + i % 7)}T09:00:00Z` });
    }
    for (const filters of [{}, { type: "note" }, { since: "2027-01-12" }] as const) {
      const all = await search.search("heron lake", { ...filters, limit: 100 });
      expect(new Set(all.map(({ score }) => score)).size).toBe(2);
      expect(all).toEqual([...all].sort((a, b) => b.score - a.score || b.at.localeCompare(a.at) || (a.recordId < b.recordId ? -1 : 1)));
      for (const limit of [0, 1, 7, all.length - 1, all.length]) expect(await search.search("heron lake", { ...filters, limit })).toEqual(all.slice(0, limit));
    }
  });

  // The zone is set for this one test. On Windows SQLite asks the system's own C library, which does not know such a name.
  it.skipIf(process.platform === "win32")("takes a time without a zone as local, like everything else in the app", async () => {
    vi.stubEnv("TZ", "Asia/Seoul");
    try {
      add("local", "Heron", { type: "task", dueAt: "2026-12-30T20:00:00" });
      add("short", "Heron", { type: "task", dueAt: "2026-12-30T20:00" });
      add("offset", "Heron", { type: "task", dueAt: "2026-12-30T06:00:00.500-05:00" });
      add("utc", "Heron", { type: "task", dueAt: "2026-12-30T11:00:00.500Z" });
      expect((await ids("heron", { since: "2026-12-30", until: "2026-12-30" })).sort()).toEqual(["local", "offset", "short", "utc"]);
      expect((await ids("heron", { since: "2026-12-30T20:00:00", until: "2026-12-30T11:00:00Z" })).sort()).toEqual(["local", "short"]);
      expect((await ids("heron", { since: "2026-12-30T11:00:00.500Z", until: "2026-12-30T11:00:00.500Z" })).sort()).toEqual(["offset", "utc"]);
      expect(await ids("heron", { since: "2026-12-31" })).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("opens a saved search as it was, without records deleted since and without keeping their text", async () => {
    add("a", "The heron flies");
    add("b", "Heron");
    const hits = await search.search("heron");
    const saved = search.save("heron", { type: "capture" }, hits)!;
    expect(saved).toMatchObject({ query: "heron", filters: { type: "capture" }, hitCount: 2 });
    add("c", "Heron");
    expect(search.reopen(saved.id)).toEqual({ search: saved, hits });
    expect(JSON.stringify(db.sqlite.prepare("SELECT * FROM saved_searches").all())).not.toContain("flies");
    db.deleteRecord("a");
    expect(search.reopen(saved.id)!.hits.map(({ recordId }) => recordId)).toEqual(["b"]);
    expect(search.history()[0]!.hitCount).toBe(1);
    // Another record under the same id, as an import can make, is not what the search found.
    add("a", "Something else");
    expect(search.reopen(saved.id)!.hits.map(({ recordId }) => recordId)).toEqual(["b"]);
    expect(search.save("late", {}, [...hits, { ...hits[0]!, recordId: "gone" }])!.hitCount).toBe(2);
  });

  it("shows the line that matched in every spelling, or says that only the title, app or tags did", async () => {
    const lines: Record<string, string> = {
      cafe: "The café serves coffee", "café": "The cafe is closed", Istanbul: "Flug nach İSTANBUL", uber: "Überweisung am Montag",
      αθηνα: "Πτήση για Αθήνα", "हिन्दी": "यह हिन्दी है", "𠮷野": "明日は𠮷野家", "мой": "Это мой дом",
    };
    for (const [query, line] of Object.entries(lines)) {
      add(query, `first line unrelated\n${line.normalize("NFD")}`);
      const hits = await search.search(query);
      expect(hits.find(({ recordId }) => recordId === query), query).toMatchObject({ excerpt: line.normalize("NFC"), inText: true });
    }
    expect(await ids("हिन्द")).not.toEqual([]);
    expect(await ids("मोर")).toEqual([]);
    add("tagged", "Only text", { title: "Résumé", tags: ["Bewerbung"], properties: { appName: "Pages" } });
    for (const query of ["resume", "bewerbung", "pages"]) {
      expect(await search.search(query)).toMatchObject([{ recordId: "tagged", excerpt: "Only text", inText: false }]);
    }
  });

  it("keeps each search once, newest first, up to a limit, and forgets on request", async () => {
    for (let i = 0; i < 203; i++) search.save(`q${i}`, {}, []);
    search.save("q50", {}, []);
    const history = search.history();
    expect(history).toHaveLength(200);
    expect(history.slice(0, 2).map(({ query }) => query)).toEqual(["q50", "q202"]);
    expect(search.forget(history[0]!.id)).toBe(1);
    expect(search.reopen(history[0]!.id)).toBeNull();
    expect(search.forget()).toBe(199);
    expect(search.history()).toEqual([]);
  });
});
