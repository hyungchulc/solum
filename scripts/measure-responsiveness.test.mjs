import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { BUDGETS, USE_BUDGETS, measure, overBudget, percentile, readOptions } from "./measure-responsiveness.mjs";

test("takes the measurement that so many do not go over", () => {
  assert.equal(percentile([5, 1, 4, 2, 3], 0.5), 3);
  assert.equal(percentile([5, 1, 4, 2, 3], 0.95), 5);
  assert.equal(percentile([], 0.5), 0);
});

test("refuses options that it does not know", () => {
  assert.deepEqual(readOptions(["--size", "small", "--rounds", "3", "--json"]), { sizes: ["small"], rounds: 3, idleMs: 25_000, json: true, check: false });
  for (const args of [["--size", "huge"], ["--rounds", "0"], ["--rounds"], ["--workspace", "/tmp"], ["--check", "--size", "tiny"]]) assert.throws(() => readOptions(args));
});

test("names what is over its budget, and what has none", () => {
  const took = (p95, name = "write a note") => ({ size: "large", results: [{ name, p95 }], idleKeptRecords: true });
  assert.deepEqual(overBudget(took(50)), []);
  assert.match(overBudget(took(50.1)).join(), /"write a note" took 50\.1 ms, and its budget is 50 ms/);
  assert.equal(overBudget(took(1, "something new")).length, 1);
  const [most] = USE_BUDGETS["processor, left alone"].slice(1), uses = (value, name = "processor, left alone") => overBudget({ ...took(1), uses: [{ name, value, unit: "%" }] });
  assert.deepEqual(uses(most), []);
  assert.match(uses(most + 1).join(), /"processor, left alone" was [\d.]+ %, and its budget is/);
  assert.equal(uses(0, "something new").length, 1);
  assert.match(overBudget({ ...took(1), idleKeptRecords: false }).join(), /sent again/);
});

test("docs/performance.md has the same budgets", () => {
  const rows = readFileSync(new URL("../docs/performance.md", import.meta.url), "utf8").split("\n").filter((line) => line.startsWith("| ")).map((line) => line.split("|").map((cell) => cell.trim()));
  for (const [name, budgets] of Object.entries({ ...BUDGETS, ...USE_BUDGETS })) assert.deepEqual(rows.filter((row) => row[1] === name).map((row) => [row[3], row[5]]), [budgets.map((budget) => budget.toLocaleString("en"))], name);
});

// Times depend on the machine, so none is held here. What is sent does not.
test("a daemon that is left alone does not send its records again", { skip: !existsSync(new URL("../packages/daemon/dist/server.js", import.meta.url)) && "Needs pnpm build" }, async () => {
  const { results, uses, idleKeptRecords } = await measure("tiny", { rounds: 3, idleMs: 3_000 });
  const bytes = (name) => results.find((result) => result.name === name).bytes;
  assert.equal(idleKeptRecords, true);
  assert.ok(bytes("focus, nothing changed") < bytes("load everything") - 10_000, `${bytes("focus, nothing changed")} of ${bytes("load everything")} bytes`);
  assert.deepEqual(results.map(({ name }) => name).sort(), Object.keys(BUDGETS).sort());
  assert.deepEqual(uses.map(({ name }) => name).sort(), Object.keys(USE_BUDGETS).sort());
  // Something was read, and not only a line that nobody answers.
  assert.ok(uses.every(({ value }) => Number.isFinite(value) && value >= 0) && uses.find(({ unit }) => unit === "MB").value > 10);
});
