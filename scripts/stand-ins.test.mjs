import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runnable } from "./testing/stand-in.mjs";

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

/**
 * On Windows two programs run for one stand-in. If the second one stayed when the first is ended, it would keep the output open, and a test
 * that waits for the end would wait for ever.
 */
test("a stand-in is over when it is ended, at whatever moment of its start", { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "solum-stand-in-"));
  const program = runnable(join(dir, "waits"), `#!${process.execPath}\nsetInterval(() => {}, 1000);`);
  const left = [];
  for (let round = 0; round < 8; round++) {
    await Promise.all(Array.from({ length: 10 }, async (_, i) => {
      const after = round * 20 + i * 5, child = spawn(program, [], { stdio: "pipe", windowsHide: true });
      const over = new Promise((resolve) => child.once("close", () => resolve(true)));
      await new Promise((resolve) => setTimeout(resolve, after));
      child.kill("SIGKILL");
      if (await Promise.race([over, new Promise((resolve) => setTimeout(resolve, 10_000, false).unref())])) return;
      left.push(after);
      child.stdout.destroy(); child.stderr.destroy();
    }));
  }
  assert.deepEqual(left, [], "Still there, by the milliseconds after which each was ended.");
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
