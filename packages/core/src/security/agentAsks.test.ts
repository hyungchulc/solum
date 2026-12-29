import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { AGENT_ASK_LIMITS, AgentAsks, endOpenAsks } from "./agentAsks.js";

let dir: string, db: OneDb, now: number, asks: AgentAsks;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-asks-")); db = new OneDb({ workspaceDir: dir }); now = Date.parse("2026-12-29T10:00:00Z"); asks = new AgentAsks(db, () => now); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
const add = (key: string, agent?: string) => asks.add({ way: "mcp_http", tool: "db_create_record", key, input: { title: key }, ...(agent && { agent }) });

it("runs out after an hour, and when the clock was put back", () => {
  const ask = add("a")!;
  now += AGENT_ASK_LIMITS.waitMs - 1; expect(asks.waiting()).toHaveLength(1);
  now += 1; expect([asks.waiting(), asks.find("a"), asks.take(ask.id)]).toEqual([[], undefined, false]);
  const next = add("a")!; expect(next.id).not.toBe(ask.id);
  now -= 86_400_000; expect([asks.waiting(), asks.find("a"), asks.take(next.id)]).toEqual([[], undefined, false]);
  expect(add("a")!.id).not.toBe(next.id);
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
  expect([asks.find("a"), asks.unclear().length, asks.find("waits"), asks.waiting()]).toMatchObject([{ id, state: "unclear", input: { title: "a" } }, 1, undefined, []]);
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
