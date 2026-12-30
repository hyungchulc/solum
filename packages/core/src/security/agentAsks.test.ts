import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { AGENT_ASK_LIMITS, AgentAsks, askUntil, clearRestoredAsks, endOpenAsks } from "./agentAsks.js";

let dir: string, db: OneDb, now: number, asks: AgentAsks;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-asks-")); db = new OneDb({ workspaceDir: dir }); now = Date.parse("2026-12-29T10:00:00Z"); asks = new AgentAsks(db, () => now); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
const add = (key: string, agent?: string) => asks.add({ way: "mcp_http", tool: "db_create_record", key, input: { type: "note", title: key, body: `Text of ${key}` }, ...(agent && { agent }) });
const stored = () => db.sqlite.prepare("SELECT * FROM agent_asks").all(), MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

it("runs out after an hour, and when the clock was put back", () => {
  const ask = add("a")!;
  now += AGENT_ASK_LIMITS.waitMs - 1; expect(asks.waiting()).toHaveLength(1);
  now += 1; expect([asks.waiting(), asks.find("a"), asks.take(ask.id)]).toEqual([[], undefined, false]);
  asks.settle(); expect(asks.find("a")).toMatchObject({ id: ask.id, state: "expired" }); asks.tell(ask.id);
  const next = add("a")!; expect(next.id).not.toBe(ask.id);
  // A clock that is put right by a second ends nothing.
  now -= 1_000; asks.settle(); expect([asks.waiting().length, asks.find("a")?.state, asks.take(next.id)]).toEqual([1, "waiting", true]); asks.forget(next.id, "waiting"); asks.end(next.id, "refused", 0);
  const last = add("b")!;
  now -= DAY; expect([asks.waiting(), asks.find("b"), asks.take(last.id)]).toEqual([[], undefined, false]);
  // It ends with the time of now, so that it is not listed for as long as the clock was ahead, and nothing brings it back.
  asks.settle(); expect(asks.expired()).toMatchObject([{ id: last.id, at: now, until: now + DAY }]);
  now += DAY - 1; expect([asks.waiting(), asks.take(last.id), asks.expired().length]).toEqual([[], false, 1]);
  now += 1; asks.settle(); expect([asks.expired(), stored()]).toEqual([[], []]);
});

it("lists what nobody answered for a day, without its content or a secret, and tells the agent once", () => {
  const key = "sk-ant-api03-" + "aB3dE5fG7hJ9kL1m".repeat(5), title = `Use ${key} for ${"the ferns ".repeat(12)}`;
  const { id } = asks.add({ way: "mcp_stdio", agent: "codex", tool: "db_create_record", key: "k", input: { type: "task", title, body: "A whole page", tags: ["home"] } })!;
  asks.add({ way: "mcp_http", tool: "scheduler_run", key: "j", input: { jobId: "brief" } }); asks.add({ way: "mcp_http", tool: "settings_update", key: "s", input: { appearance: { theme: "dark" } } });
  now += HOUR + MINUTE; asks.settle();
  const said = JSON.stringify(stored()); for (const words of [key.slice(0, 20), "A whole page", "home", "dark"]) expect(said).not.toContain(words);
  expect(asks.expired().map(({ input }) => input)).toEqual([{ kind: "settings", paths: ["appearance.theme"] }, { kind: "job", jobId: "brief" }, { kind: "record", type: "task", title: expect.stringMatching(/^Use .+ferns.*…$/) }]);
  expect((asks.expired()[2]!.input as { title: string }).title.length).toBeLessThanOrEqual(AGENT_ASK_LIMITS.brief);
  // No way leads back.
  expect(asks.take(id)).toBe(false); asks.end(id, "done", DAY); asks.lose(id); expect(asks.find("k")).toMatchObject({ id, state: "expired" });
  expect([asks.tell(id), asks.tell(id), asks.find("k"), asks.expired().find((ask) => ask.id === id)?.told]).toEqual([true, false, undefined, true]);
  // Nothing is written while there is nothing to end.
  db.sqlite.exec("CREATE TRIGGER quiet BEFORE UPDATE ON agent_asks BEGIN SELECT RAISE(ABORT, 'Written'); END; CREATE TRIGGER quiet2 BEFORE DELETE ON agent_asks BEGIN SELECT RAISE(ABORT, 'Written'); END"); asks.settle(); db.sqlite.exec("DROP TRIGGER quiet; DROP TRIGGER quiet2");
  now += DAY - 1; expect(asks.expired()).toHaveLength(3);
  now += 1; asks.settle(); expect(stored()).toEqual([]);
});

it("asks anew at once when the user lets it, or after the agent has heard, and lists the old one no more", () => {
  const first = add("a")!, second = add("b")!;
  now += HOUR; asks.settle();
  asks.letAskAgain(first.id); expect([asks.find("a"), asks.expired().map(({ id }) => id), asks.waiting()]).toEqual([undefined, [second.id], []]);
  expect(add("a")).toMatchObject({ state: "waiting" }); expect(add("b")).toMatchObject({ id: second.id, state: "expired" });
  asks.tell(second.id); expect(asks.expired()).toHaveLength(1);
  const again = add("b")!; expect([again.state, asks.expired(), asks.waiting().length]).toEqual(["waiting", [], 2]);
  // All night long: one row in the list, and each question is heard of once.
  for (let count = 0; count < 10; count++) { now += HOUR; asks.settle(); expect([asks.tell(asks.find("b")!.id), asks.find("b"), add("b")!.state]).toEqual([true, undefined, "waiting"]); }
  expect(asks.expired().map(({ input }) => (input as { title: string }).title)).toEqual(["a"]);
  // Only what has ended goes that way.
  asks.letAskAgain(asks.find("b")!.id); expect(asks.waiting()).toHaveLength(1);
});

it("waits for as long as the user has chosen, and in the evening for an hour", () => {
  const at = (time: string) => Date.parse(time), until = (wait: "hour" | "evening" | "day", time: string, zone = "Asia/Seoul") => new Date(askUntil(wait, at(time), zone)).toISOString();
  expect([until("hour", "2026-12-29T03:00:00Z"), until("day", "2026-12-29T03:00:00Z")]).toEqual(["2026-12-29T04:00:00.000Z", "2026-12-30T03:00:00.000Z"]);
  // Nine in the evening in Seoul is noon in UTC.
  expect(["2026-12-28T15:00:00Z", "2026-12-29T03:00:00Z", "2026-12-29T11:30:00Z", "2026-12-29T12:00:00Z", "2026-12-29T14:59:00Z"].map((time) => until("evening", time)))
    .toEqual(["2026-12-29T12:00:00.000Z", "2026-12-29T12:00:00.000Z", "2026-12-29T12:30:00.000Z", "2026-12-29T13:00:00.000Z", "2026-12-29T15:59:00.000Z"]);
  // Also on the day on which the clocks go back.
  expect(until("evening", "2026-10-25T00:30:00Z", "Europe/Berlin")).toBe("2026-10-25T20:00:00.000Z");
});

it("lets no question of before a restore count or be seen", () => {
  add("a"); now += HOUR; asks.settle(); add("b");
  clearRestoredAsks(db.sqlite); expect([stored(), asks.waiting(), asks.expired(), asks.lastExpired()]).toEqual([[], [], [], undefined]);
});

it("takes over the table of a version that knew no expired ones, with what waits in it", () => {
  const { id } = add("a")!, job = add("j")!; asks.take(job.id);
  const sql = (db.sqlite.prepare("SELECT sql FROM sqlite_schema WHERE name = 'agent_asks'").get()!.sql as string).replace(", 'expired')", ")"), rows = stored();
  db.sqlite.exec(`ALTER TABLE agent_asks RENAME TO kept; ${sql.replace(/"?agent_asks"?/, "agent_asks")}; INSERT INTO agent_asks SELECT * FROM kept; DROP TABLE kept`);
  expect(() => db.sqlite.exec("UPDATE agent_asks SET state = 'expired'")).toThrow();
  asks = new AgentAsks(db, () => now); expect(stored()).toEqual(rows);
  endOpenAsks(db, now); expect([asks.waiting().map((ask) => ask.id), asks.unclear().map((ask) => ask.id)]).toEqual([[id], [job.id]]);
  now += HOUR; asks.settle(); expect(asks.expired()).toMatchObject([{ id }]);
  expect(db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'agent_asks%' AND type = 'table'").all()).toHaveLength(1);
});

it("is taken once, keeps what became of it without its content, and forgets that later", () => {
  const { id } = add("a")!;
  expect([asks.take(id), asks.take(id), asks.find("a")]).toMatchObject([true, false, { state: "doing" }]);
  asks.end(id, "done", 5_000, "record-1");
  expect(asks.find("a")).toMatchObject({ state: "done", result: "record-1", input: undefined });
  now += 5_000; expect(asks.find("a")).toBeUndefined();
});

it("takes only so many in an hour, whatever became of them", () => {
  for (let count = 0; count < AGENT_ASK_LIMITS.hour; count++) { const ask = add(`${count}`, `name ${count}`)!; asks.take(ask.id); asks.end(ask.id, "refused", 86_400_000); }
  expect(add("more")).toBeNull();
  now += AGENT_ASK_LIMITS.waitMs + 1; expect(add("more")).toMatchObject({ state: "waiting" });
});

it("keeps what a stop left unclear for a day or until the user has looked, whatever the clock says, and never takes it a second time", () => {
  const { id } = add("a")!; add("waits"); asks.take(id);
  asks.forget(id, "unclear"); expect(asks.find("a")).toMatchObject({ state: "doing" });
  endOpenAsks(db, now);
  expect([asks.find("a"), asks.unclear().length, asks.find("waits"), asks.waiting().length]).toMatchObject([{ id, state: "unclear", input: { title: "a" } }, 1, { state: "waiting", input: { title: "waits", body: "Text of waits" } }, 1]);
  asks.end(id, "done", 5_000); expect([asks.take(id), add("a")!.state]).toEqual([false, "unclear"]);
  now -= 3_600_000; expect([asks.find("a")!.state, add("a")!.state]).toEqual(["unclear", "unclear"]);
  now += 3_600_000 + AGENT_ASK_LIMITS.unclearMs; expect([asks.find("a"), asks.unclear(), add("a")!.state]).toEqual([undefined, [], "waiting"]);
  const next = asks.find("a")!.id; asks.take(next); asks.lose(next); asks.forget(next, "unclear"); expect(add("a")!.state).toBe("waiting");
});

it("starts over with a table that a test of this has left, because that cannot say that something is unclear", () => {
  db.sqlite.exec("DROP TABLE agent_asks; CREATE TABLE agent_asks (id TEXT PRIMARY KEY, state TEXT NOT NULL CHECK (state IN ('waiting', 'doing'))); INSERT INTO agent_asks VALUES ('a', 'doing')");
  endOpenAsks(db, now); asks = new AgentAsks(db, () => now);
  expect([asks.unclear(), add("a")!.state]).toEqual([[], "waiting"]);
});
