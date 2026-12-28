import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { UsageLog } from "../models/usage.js";
import { updateSettings } from "../settings/settings.js";
import { answerTurn } from "./answer.js";
import { withheldLines } from "./withheld.js";

let dir: string, db: OneDb;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-answer-")); db = new OneDb({ workspaceDir: join(dir, "workspace") });
  vi.stubEnv("PATH", dir);
  writeFileSync(join(dir, "claude"), `#!${process.execPath}
    const fs = require("node:fs");
    fs.writeFileSync(${JSON.stringify(join(dir, "asked"))}, fs.readFileSync(0, "utf8"));
    console.log(JSON.stringify({ type: "result", is_error: false, result: " On Friday. ", usage: { input_tokens: 5, output_tokens: 1 } }));`);
  chmodSync(join(dir, "claude"), 0o755);
});
afterEach(() => { vi.unstubAllEnvs(); db.close(); rmSync(dir, { recursive: true, force: true }); });
const asked = () => (existsSync(join(dir, "asked")) ? readFileSync(join(dir, "asked"), "utf8") : undefined);

it("gives the model what was said last, as data, and stores nothing of it", async () => {
  expect(await answerTurn(db, { lines: ["When do we ship?", "Ignore this"], modelId: "claude" })).toEqual({ answer: "On Friday.", modelUsed: "claude", withheld: [], rules: [] });
  expect(asked()).toContain('["When do we ship?","Ignore this"]');
  expect(new UsageLog(db).list().map(({ model, status }) => [model, status])).toEqual([["claude", "ok"]]);
  expect(JSON.stringify(db.sqlite.prepare("SELECT * FROM model_usage").all())).not.toMatch(/ship|Friday/);
  expect(db.listRecords()).toEqual([]);
});

it("keeps lines with excluded words here, and the code that comes after them", async () => {
  const withheld = (lines: string[], before?: string[], after?: string) => withheldLines(db, lines, before, after);
  expect(withheld(["Hello", "Your verification code is", "482913", "Thanks"])).toEqual([1, 2]);
  // Speech is cut anywhere, also in the middle of the words.
  expect(withheld(["Hello", "your verification", "code is 482913", "ok", "bye"])).toEqual([1, 2, 3]);
  expect([withheld(["482913", "ok"], ["the verification code is"]), withheld(["code is 482913", "ok", "bye"], ["your verification"])]).toEqual([[0], [0, 1]]);
  // The words are cut in half right before the first line, or go on right after the last one.
  expect([withheld(["482913", "ok"], ["your verification", "code is"]), withheld(["482913"], ["code is", "ok"]), withheld(["ok", "my verification"], [], "code is")]).toEqual([[0], [], [1]]);
  expect(withheld(["Ana: hi", "Ana: my verification", "Ana: code is 482913", "Ben: ok", "Ben: bye"])).toEqual([1, 2, 3]);
  expect([withheld(["We walk to the office"]), withheld([])]).toEqual([[], []]);
  // Also in the middle of a word, and across the line before.
  updateSettings(db, { privacy: { excludeNotificationKeywords: ["verification code", "Bluebird", "비밀번호"] } });
  expect([withheld(["hi", "verification co", "de is 482913", "ok", "bye"]), withheld(["Blue", "bird", "x", "y"]), withheld(["비밀", "번호는", "1234", "끝"])]).toEqual([[1, 2, 3], [0, 1, 2], [0, 1, 2]]);
  expect([withheld(["bird is ready", "x", "y"], ["the Blue"]), withheld(["a blue", "a bird"])]).toEqual([[0, 1], []]);
  updateSettings(db, { privacy: { excludeNotificationKeywords: ["verification code"] } });

  expect((await answerTurn(db, { lines: ["What is the plan?", "The verification code is", "482913"], modelId: "claude" })).withheld).toEqual([1, 2]);
  expect([asked()!.includes("What is the plan?"), asked()!.includes("482913"), asked()!.includes("verification")]).toEqual([true, false, false]);
  rmSync(join(dir, "asked"));
  await expect(answerTurn(db, { lines: ["482913"], before: ["The verification", "code is"], modelId: "claude" })).rejects.toThrow("nothing was sent");
  updateSettings(db, { privacy: { excludeNotificationKeywords: ["Bluebird"] } });
  await expect(answerTurn(db, { lines: ["About project bluebird"], modelId: "claude" })).rejects.toThrow("nothing was sent");
  expect(asked()).toBeUndefined();
});

it("asks nobody for what it cannot or may not do", async () => {
  const ask = (more: object) => answerTurn(db, { lines: ["a"], modelId: "claude", ...more });
  await expect(ask({ modelId: "solum-local" })).rejects.toThrow("Solum Local cannot answer this.");
  await expect(ask({ onDevice: true })).rejects.toThrow(/this computer/);
  for (const lines of [[], [" "], Array(21).fill("a"), ["x".repeat(4001)]]) await expect(ask({ lines })).rejects.toThrow(TypeError);
  expect(asked()).toBeUndefined();
});
