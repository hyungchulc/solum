import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { OneDb } from "./oneDb.js";
import { RecordSearch } from "./recordSearch.js";

let dir: string, db: OneDb, search: RecordSearch;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-search-state-"));
  db = new OneDb({ workspaceDir: dir });
  search = new RecordSearch(db);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const add = (id: string, status: "todo" | "in_progress" | "done" | "archived", title = "Dentist") =>
  db.createRecord({ id, type: "task", title, body: "Book the dentist", status, provenance: "user_direct" });
const ids = async (options: Parameters<RecordSearch["search"]>[1] = {}) => (await search.search("dentist", options)).map(({ recordId }) => recordId).sort();

it("asks for open or for finished tasks, and leaves a search without that as it was", async () => {
  add("open", "todo"); add("doing", "in_progress"); add("done", "done"); add("gone", "archived");
  expect(await ids()).toEqual(["doing", "done", "gone", "open"]);
  expect(await ids({ state: "open" })).toEqual(["doing", "open"]);
  expect(await ids({ state: "finished" })).toEqual(["done", "gone"]);
  // More finished ones match than one answer can take, and the open ones are still the ones found.
  for (let index = 0; index < 12; index++) add(`old${index}`, "done", "Old dentist");
  expect(await ids({ state: "open", limit: 2 })).toEqual(["doing", "open"]);
  expect((await search.search("dentist", { state: "finished", limit: 4 })).every(({ recordId }) => !["open", "doing"].includes(recordId))).toBe(true);
  // Browsing a period without words leaves finished ones out too.
  expect(search.browse({ state: "open" }, 20).map(({ recordId }) => recordId).sort()).toEqual(["doing", "open"]);
});

it("keeps the state with a saved search", () => {
  add("a", "done"); add("b", "todo");
  const saved = search.save("dentist", { state: "open" }, search.browse({ state: "open" }, 10));
  expect(saved?.filters).toEqual({ state: "open" });
  expect(search.reopen(saved!.id)?.hits.map(({ recordId }) => recordId)).toEqual(["b"]);
});
