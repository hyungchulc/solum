import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { updateSettings } from "../settings/settings.js";
import { screenChoice } from "./screenChoice.js";

let dir: string, db: OneDb;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-screen-choice-")); db = new OneDb({ workspaceDir: dir }); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

it("takes the model of the chosen program that answers soonest, and lets it think as little as it can", () => {
  for (const chosen of ["claude", "claude/opus", "claude/haiku"]) expect(screenChoice(db, chosen, "high")).toEqual({ modelId: "claude", pinnedName: "sonnet", effort: "low" });
  // An account of its own stays the one that is asked.
  expect(screenChoice(db, "claude@1a2b3c4d/opus")).toEqual({ modelId: "claude@1a2b3c4d", pinnedName: "sonnet", effort: "low" });
  // Where the user has said which model is the usual one of a program, it is that.
  updateSettings(db, { models: { tierModels: { claude: { standard: "sonnet-5-6" } } } });
  expect(screenChoice(db, "claude").pinnedName).toBe("sonnet-5-6");
});

it("keeps the model of a program of which nobody has measured one, and changes only how long it thinks", () => {
  expect(screenChoice(db, "codex", "high")).toEqual({ modelId: "codex", effort: "low" });
  expect(screenChoice(db, "codex/gpt-x", "high", ["low", "high"])).toEqual({ modelId: "codex/gpt-x", effort: "low" });
  // A level that the exact model does not have would be refused.
  expect(screenChoice(db, "codex/gpt-x", "high", ["high"])).toEqual({ modelId: "codex/gpt-x" });
  expect(screenChoice(db, "ollama/seer:1b")).toEqual({ modelId: "ollama/seer:1b" });
});

it("is the choice of the chat when the user wants that", () => {
  updateSettings(db, { models: { screenAnswers: "chat" } });
  expect(screenChoice(db, "claude/opus", "high")).toEqual({ modelId: "claude/opus", effort: "high" });
  expect(screenChoice(db, "claude")).toEqual({ modelId: "claude" });
});
