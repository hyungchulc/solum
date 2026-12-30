import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { measure, percentile, readOptions } from "./measure-responsiveness.mjs";

test("takes the measurement that so many do not go over", () => {
  assert.equal(percentile([5, 1, 4, 2, 3], 0.5), 3);
  assert.equal(percentile([5, 1, 4, 2, 3], 0.95), 5);
  assert.equal(percentile([], 0.5), 0);
});

test("refuses options that it does not know", () => {
  assert.deepEqual(readOptions(["--size", "small", "--rounds", "3", "--json"]), { sizes: ["small"], rounds: 3, idleMs: 10_000, json: true });
  for (const args of [["--size", "huge"], ["--rounds", "0"], ["--rounds"], ["--workspace", "/tmp"]]) assert.throws(() => readOptions(args));
});

// Times depend on the machine, so none is held here. What is sent does not.
test("a daemon that is left alone does not send its records again", { skip: !existsSync(new URL("../packages/daemon/dist/server.js", import.meta.url)) && "Needs pnpm build" }, async () => {
  const { results, idleKeptRecords } = await measure("tiny", { rounds: 3, idleMs: 3_000 });
  const bytes = (name) => results.find((result) => result.name === name).bytes;
  assert.equal(idleKeptRecords, true);
  assert.ok(bytes("focus, nothing changed") < bytes("load everything") - 10_000, `${bytes("focus, nothing changed")} of ${bytes("load everything")} bytes`);
  assert.equal(results.length, 8);
});
