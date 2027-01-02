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
  // After many records the thread that copies the log can still have it open for a moment.
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

const add = (id: string, body: string, more: Partial<CreateRecordInput> = {}) =>
  db.createRecord({ id, type: "capture", title: "Window", body, provenance: "ocr", ...more });
const ids = async (query: string, options?: Parameters<RecordSearch["search"]>[1]) =>
  (await search.search(query, options)).map(({ recordId }) => recordId);
const stored = (table: string) => db.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n;

/** What the clock, a shop and a calendar put on a screen. */
const NUMBERS = [
  "오후 6시 30분", "197,000원", "3개", "2026년 12월 31일", "12월 31일 (목)", "6 시 30 분", "5 개", "10명", "두 개", "세 시 반", "5만 원", "십만 원", "수십 개", "10여 명", "일 월 화 수 목 금 토", "일\n월\n화\n수\n목\n금\n토", "월·수·금", "목 14:00", "금 오후 3시",
  "약 30분", "총 12개", "12월 말", "(단위: 원)", "금액(원)", "1회 2번 3대 4장", "여러 번", "몇 시", "1 2 3 4", "09:41", "$12.50",
];
/** Nouns of which the last syllable looks like a particle. */
const LIKE_A_PARTICLE = [
  "시도", "원가", "국가", "회의", "동의", "분만", "일과", "개의", "강의", "종이", "나이", "길이", "높이", "온도", "지도", "속도", "휴가", "평가", "작가", "불만", "대만",
  "결과", "효과", "사과", "통과", "정의", "주의", "문의", "도로", "피로", "경로", "회로", "기와", "수도", "번호", "월세", "초과", "명의", "시가", "대가", "개도", "원도", "일가", "분과", "년도",
];

describe("RecordSearch", () => {
  it("searches records and moments in their own stores, and leaves the moments out with captures:false (#957)", async () => {
    db.createRecord({ id: "note", type: "note", title: "Heron note", body: "heron plan", provenance: "user_direct" });
    add("m1", "heron on screen");
    expect(await ids("heron", { captures: false })).toEqual(["note"]);
    expect(await ids("heron", { type: "capture" })).toEqual(["m1"]);
    expect(search.browse({ captures: false }, 50).map(({ recordId }) => recordId)).toEqual(["note"]);
    expect(search.browse({ type: "capture" }, 50).map(({ recordId }) => recordId)).toEqual(["m1"]);
    // No capture is a row of `records` to leave out: the type is read from `moments` alone.
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE type = 'capture'").get()!.n).toBe(0);
  });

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

  it("finds nothing for a noun that is nowhere, whatever times, prices, counts and dates are there", async () => {
    // Nearly every capture has a clock. Digits are words of their own in the index, so "6시" has the word "시".
    for (const [i, text] of NUMBERS.entries()) add(`numbers${i}`, text, { title: `오후 ${i + 1}시 30분`, tags: ["3개", "1 회"] });
    for (const noun of [...LIKE_A_PARTICLE, "마을", "가을", "겨를", "예은", "또는", "혹은", "더는"]) expect(await ids(noun), noun).toEqual([]);
    // The noun itself may be what counts something, or the short form of a day.
    for (const query of ["일을", "개는", "시를", "시에서", "원을", "분을", "초를", "명은", "번을", "회를", "월은", "장을", "대를", "말을", "약을", "월을", "화를", "목은", "금을", "토는", "수를", "때를"]) expect(await ids(query), query).toEqual([]);
  });

  it("finds a noun of one syllable with another particle beside all of those numbers, and no longer noun that begins with it", async () => {
    for (const [i, text] of NUMBERS.entries()) add(`numbers${i}`, text);
    for (const noun of LIKE_A_PARTICLE) add(noun, `${noun} 내용`);
    const texts = { home: "우리 집에서 일하기", book: "책이 두 권 있다", dog: "개가 3개를 물었다", work: "31일까지 할 일이 많다", medicine: "약은 약 30분 뒤에", door: "문", neck: "12월 31일 (목) 목이 아프다", room: "방 3개" };
    for (const [id, text] of Object.entries(texts)) add(id, text);
    for (const [query, id] of [["집을", "home"], ["집으로", "home"], ["책은", "book"], ["책에서는", "book"], ["개는", "dog"], ["일은", "work"], ["약을", "medicine"], ["문을", "door"], ["목을", "neck"], ["방을", "room"]] as const) {
      expect(await ids(query), query).toEqual([id]);
      expect((await search.search(query))[0], query).toMatchObject({ inText: true });
    }
    // "회의", "강의", "시도" and "국가" are no "회", "강", "시" and "국" with a particle.
    for (const query of ["회를", "강을", "시를", "국을", "원을", "분은"]) expect(await ids(query), query).toEqual([]);
    expect(await ids("회의에서")).toEqual(["회의"]);
    expect(await ids("개를")).toEqual(["dog"]);
  });

  it("puts the word as it was asked for above the same noun with another particle, and cites the line that has the noun", async () => {
    add("clock", "9시\n집중 모드\n모집은 끝\n집에서 보낸 사진", { startAt: "2030-01-02" });
    expect((await search.search("집을"))[0]).toMatchObject({ line: 4, excerpt: "집에서 보낸 사진" });
    add("exact", "집을 고쳤다", { startAt: "2020-01-01" });
    expect((await ids("집을"))[0]).toBe("exact");
    add("title", "9시", { title: "책" });
    expect((await search.search("책은"))[0]).toMatchObject({ recordId: "title", inText: false });
    // Only the filters decide which records count.
    expect(await ids("책은", { until: "2000-01-01" })).toEqual([]);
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
    // A note, of One DB: a capture of the screen is a moment in its own store (#957).
    db.createRecord({ id: "a", type: "note", title: "Window", body: "Heron", provenance: "user_direct" });
    await ids("heron");
    db.updateRecord("a", { status: "done" });
    expect(stored("search_pending")).toBe(0);
    db.updateOwnRecord("a", { properties: { memoryIndexed: true } });
    expect(stored("search_pending")).toBe(0);
    db.updateOwnRecord("a", { properties: { appName: "Safari" } });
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
    // Tags belong to records of One DB; a moment has none (#957).
    db.createRecord({ id: "tagged", type: "note", title: "Résumé", body: "Only text", tags: ["Bewerbung"], properties: { appName: "Pages" }, provenance: "user_direct" });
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
