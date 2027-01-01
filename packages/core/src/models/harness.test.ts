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
    expect(harness.compose("claude").prompt).toBe(SOLUM_RULES);
    harness.save("ollama/small", "One line only.");
    harness.save("ollama", "Be plain.");
    harness.save(EVERY_MODEL, " Call me John. ");
    const prompt = harness.compose("ollama/small").prompt;
    expect(prompt.startsWith(SOLUM_RULES)).toBe(true);
    expect([...prompt.matchAll(/^# .*$|Call me John\.|Be plain\.|One line only\./gm)].map(([text]) => text)).toEqual([
      "# The user's rules for every model", "Call me John.", "# The user's rules for ollama", "Be plain.",
      "# The user's rules for ollama/small", "One line only.", "# End of the user's rules",
    ]);
    expect(harness.compose("claude").prompt).not.toContain("Be plain.");
  });

  it("adds the rules for the kind of message, and names the versions it used", () => {
    const ids = Object.fromEntries(["task:local_private", "task:coding", "task:chat", "claude", EVERY_MODEL].map((scope) => [scope, harness.save(scope, `Rules of ${scope}.`).id]));
    const { prompt, versions } = harness.compose("claude", { task: "coding", onDevice: true });
    expect([...prompt.matchAll(/^# .*$|^Rules of .*$/gm)].map(([text]) => text)).toEqual([
      "# The user's rules for every model", "Rules of global.", "# The user's rules for claude", "Rules of claude.",
      "# The user's rules for coding", "Rules of task:coding.",
      "# The user's rules for messages that stay on this computer", "Rules of task:local_private.", "# End of the user's rules",
    ]);
    expect(versions).toEqual([ids[EVERY_MODEL], ids.claude, ids["task:coding"], ids["task:local_private"]]);
    expect(harness.compose("codex", { task: "analysis" }).versions).toEqual([ids[EVERY_MODEL]]);
    // What an answer was written with stays readable after a change.
    harness.save("task:coding", "New");
    expect(harness.used([...versions, 999]).map(({ text }) => text)).toEqual(["Rules of global.", "Rules of claude.", "Rules of task:coding.", "Rules of task:local_private."]);
    expect(harness.compose("claude", { task: "coding", draft: { "task:coding": "Draft" } }).versions).toEqual([ids[EVERY_MODEL], ids.claude]);
    // A kind of message is never a model, and the other way round.
    expect(() => harness.compose("task:coding")).toThrow("cannot run");
    expect(() => harness.save("task:other", "Hi")).toThrow("cannot run");
    expect(harness.save("ollama/task:coding", "A model of that name").scope).toBe("ollama/task:coding");
    expect(harness.compose("claude", { task: "coding" }).prompt).not.toContain("A model of that name");
  });

  it("keeps every version and goes back to one without losing the others", () => {
    const first = harness.save("claude", "First");
    harness.save("claude", "Second");
    expect(harness.save("claude", "Second ").id).toBe(harness.versions("claude")[0]!.id);
    harness.save("claude", "");
    expect(harness.current()).toEqual([]);
    expect(harness.compose("claude").prompt).toBe(SOLUM_RULES);

    expect(harness.restore(first.id)!.text).toBe("First");
    expect(harness.versions("claude").map(({ text }) => text)).toEqual(["First", "", "Second", "First"]);
    expect(new Harness(db).current()).toMatchObject([{ scope: "claude", text: "First" }]);
    expect(harness.restore(999)).toBeNull();
  });

  it("previews a draft without saving it", () => {
    harness.save(EVERY_MODEL, "Saved");
    const preview = harness.compose("codex", { draft: { [EVERY_MODEL]: "", codex: "Draft" } }).prompt;
    expect(preview).toContain("Draft");
    expect(preview).not.toContain("Saved");
    expect(harness.compose("codex").prompt).not.toContain("Draft");
    expect(harness.compose("codex", { draft: { claude: "Other" } }).prompt).not.toContain("Other");
    expect(() => harness.compose("codex", { draft: { codx: "Typo" } }).prompt).toThrow('cannot run "codx"');
  });

  it("refuses rules that would do nothing or are too long", () => {
    for (const scope of ["solum-local", "auto", "", "ollama/", "ollama/ "]) expect(() => harness.save(scope, "Hi"), scope).toThrow("cannot run");
    expect(harness.save("grok", "Hi").text).toBe("Hi");
    expect(harness.save("cursor-agent", "Hi").text).toBe("Hi");
    expect(() => harness.save("claude", "x".repeat(MAX_RULES_LENGTH + 1))).toThrow("at most");
    expect(() => harness.save("claude", 3)).toThrow(TypeError);
    expect(harness.versions("claude")).toEqual([]);
  });
});
