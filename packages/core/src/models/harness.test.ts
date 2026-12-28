import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { EVERY_MODEL, Harness, MAX_RULES_LENGTH, SOLUM_RULES } from "./harness.js";

let dir: string;
let db: OneDb;
let harness: Harness;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-harness-"));
  db = new OneDb({ workspaceDir: dir });
  harness = new Harness(db);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("Harness", () => {
  it("puts Solum's rules first and the most specific rules last", () => {
    expect(harness.prompt("claude")).toBe(SOLUM_RULES);
    harness.save("ollama/small", "One line only.");
    harness.save("ollama", "Be plain.");
    harness.save(EVERY_MODEL, " Call me John. ");
    const prompt = harness.prompt("ollama/small");
    expect(prompt.startsWith(SOLUM_RULES)).toBe(true);
    expect([...prompt.matchAll(/^# .*$|Call me John\.|Be plain\.|One line only\./gm)].map(([text]) => text)).toEqual([
      "# The user's rules for every model", "Call me John.", "# The user's rules for ollama", "Be plain.",
      "# The user's rules for ollama/small", "One line only.",
    ]);
    expect(harness.prompt("claude")).not.toContain("Be plain.");
  });

  it("keeps every version and goes back to one without losing the others", () => {
    const first = harness.save("claude", "First");
    harness.save("claude", "Second");
    expect(harness.save("claude", "Second ").id).toBe(harness.versions("claude")[0]!.id);
    harness.save("claude", "");
    expect(harness.current()).toEqual([]);
    expect(harness.prompt("claude")).toBe(SOLUM_RULES);

    expect(harness.restore(first.id)!.text).toBe("First");
    expect(harness.versions("claude").map(({ text }) => text)).toEqual(["First", "", "Second", "First"]);
    expect(new Harness(db).current()).toMatchObject([{ scope: "claude", text: "First" }]);
    expect(harness.restore(999)).toBeNull();
  });

  it("previews a draft without saving it", () => {
    harness.save(EVERY_MODEL, "Saved");
    const preview = harness.prompt("codex", { [EVERY_MODEL]: "", codex: "Draft" });
    expect(preview).toContain("Draft");
    expect(preview).not.toContain("Saved");
    expect(harness.prompt("codex")).not.toContain("Draft");
    expect(harness.prompt("codex", { claude: "Other" })).not.toContain("Other");
    expect(() => harness.prompt("codex", { codx: "Typo" })).toThrow('cannot run "codx"');
  });

  it("refuses rules that would do nothing or are too long", () => {
    for (const scope of ["grok", "solum-local", "auto", "", "ollama/", "ollama/ "]) expect(() => harness.save(scope, "Hi"), scope).toThrow("cannot run");
    expect(() => harness.save("claude", "x".repeat(MAX_RULES_LENGTH + 1))).toThrow("at most");
    expect(() => harness.save("claude", 3)).toThrow(TypeError);
    expect(harness.versions("claude")).toEqual([]);
  });
});
