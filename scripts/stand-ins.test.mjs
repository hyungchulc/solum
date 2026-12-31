import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/**
 * Windows starts no file because of its first line or its mode. A test that makes up a program that way fails there and nowhere else, and
 * the one who wrote it hears of it only after half an hour of CI. This says it at once, on every system.
 */
test("a program that a test makes up starts on Windows too, or the test says that it is not for Windows", () => {
  const wrong = [];
  for (const folder of ["packages/core/src", "packages/daemon/src", "apps/desktop/src"]) {
    for (const name of readdirSync(join(root, folder), { recursive: true })) {
      if (!/\.(?:test|testProgram)\.tsx?$/.test(name)) continue;
      const text = readFileSync(join(root, folder, name), "utf8");
      const makesOne = /[`"']#!(?:\$\{process\.execPath\}|\/)/.test(text) && /chmod|0o7[05][05]/.test(text);
      if (makesOne && !text.includes("testing/stand-in.mjs") && !/(?:skip|run)If\(|skip:/.test(text)) wrong.push(join(folder, name));
    }
  }
  assert.deepEqual(wrong, [], "Use `runnable` of scripts/testing/stand-in.mjs in place of a mode, or skip the test on Windows with the reason.");
});
