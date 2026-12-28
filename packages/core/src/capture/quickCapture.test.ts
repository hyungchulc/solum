import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OneDb } from "../db/oneDb.js";
import { buildQuickCaptureRecord, parseQuickCaptureText, parseTagField } from "./quickCapture.js";
import { formatShortcut, isValidShortcut, matchesShortcut, normalizeShortcut, shortcutFromEvent, shortcutsClash } from "../shortcuts/shortcuts.js";
import { STAGED_SETTINGS, getSettings, updateSettings } from "../settings/settings.js";

describe("quick capture text", () => {
  it("uses the first line as the title and the rest as the body", () => {
    expect(parseQuickCaptureText("Buy milk\nAt the corner shop\nBefore six")).toEqual({
      title: "Buy milk", body: "At the corner shop\nBefore six", tags: [],
    });
  });

  it("skips empty lines before the title and trims the body", () => {
    expect(parseQuickCaptureText("\n\n  Idea   one \n\n details \n\n")).toEqual({ title: "Idea one", body: "details", tags: [] });
  });

  it("turns #tags into tags, in any language, and takes them out of the text", () => {
    expect(parseQuickCaptureText("Call Sam #work #가족\nAsk about #work and #project/solum")).toEqual({
      title: "Call Sam", body: "Ask about and", tags: ["work", "가족", "project/solum"],
    });
  });

  it("leaves a # that is not a tag, such as in a word or a number sign", () => {
    expect(parseQuickCaptureText("C# notes and item#3")).toEqual({ title: "C# notes and item#3", body: "", tags: [] });
  });

  it("keeps a long first line whole in the body", () => {
    const long = "word ".repeat(60).trim();
    const parsed = parseQuickCaptureText(long);
    expect(parsed.title.length).toBeLessThanOrEqual(200);
    expect(parsed.body).toBe(long);
  });

  it("reads the tags field with commas, spaces and leading hashes", () => {
    expect(parseTagField("#home, errands  Home,,")).toEqual(["home", "errands"]);
  });
});

describe("quick capture record", () => {
  it("saves an inbox record with user_direct provenance", () => {
    expect(buildQuickCaptureRecord({ text: "Plan trip #travel\nLook at trains", type: "task", tags: "family", dueDate: "2027-01-02" })).toEqual({
      type: "task", title: "Plan trip", body: "Look at trains", status: "inbox", tags: ["travel", "family"],
      dueAt: "2027-01-02", provenance: "user_direct",
    });
  });

  it("has nothing to save for empty text", () => {
    expect(buildQuickCaptureRecord({ text: "  \n ", type: "note" })).toBeNull();
  });

  it("uses the tags as the title when the text is only tags", () => {
    expect(buildQuickCaptureRecord({ text: "#idea #later", type: "note" })).toMatchObject({ title: "#idea #later", tags: ["idea", "later"] });
  });

  it("refuses a due date that is not a day", () => {
    expect(() => buildQuickCaptureRecord({ text: "x", type: "task", dueDate: "tomorrow" })).toThrow(/due date/);
  });

  it("stores the record in One DB as inbox and user_direct", () => {
    const dir = mkdtempSync(join(tmpdir(), "solum-quick-capture-"));
    const db = new OneDb({ workspaceDir: dir });
    try {
      const input = buildQuickCaptureRecord({ text: "Remember this #memo\nBody", type: "note" })!;
      const saved = db.createRecord(input);
      expect(db.getRecord(saved.id)).toMatchObject({ type: "note", title: "Remember this", body: "Body", status: "inbox", tags: ["memo"], provenance: "user_direct" });
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("shortcuts", () => {
  it("accepts shortcuts with a modifier and refuses the rest", () => {
    for (const good of ["CommandOrControl+Shift+C", "Ctrl+Alt+K", "Alt+Space", "Control+F2", "cmd+shift+c"]) expect(isValidShortcut(good), good).toBe(true);
    for (const bad of ["", "C", "Shift+C", "Shift+", "Ctrl+Shift", "Ctrl+Ctrl+C", "Ctrl+Banana", "Hyper+C"]) expect(isValidShortcut(bad), bad).toBe(false);
  });

  it("normalizes spelling and order", () => {
    expect(normalizeShortcut("shift + cmdorctrl + c")).toBe("CommandOrControl+Shift+C");
  });

  it("sees a clash with the timeline shortcut across CommandOrControl spellings", () => {
    expect(shortcutsClash("CommandOrControl+Shift+Space", "Shift+CommandOrControl+Space")).toBe(true);
    expect(shortcutsClash("Control+Shift+C", "CommandOrControl+Shift+C")).toBe(true);
    expect(shortcutsClash("CommandOrControl+Shift+C", "CommandOrControl+Shift+Space")).toBe(false);
    expect(shortcutsClash("Alt+Shift+C", "CommandOrControl+Shift+C")).toBe(false);
  });

  it("matches key presses and ignores presses while Korean is being composed", () => {
    const press = { key: "C", code: "KeyC", metaKey: false, ctrlKey: true, altKey: false, shiftKey: true, repeat: false, isComposing: false };
    expect(matchesShortcut(press, "CommandOrControl+Shift+C", false)).toBe(true);
    expect(matchesShortcut({ ...press, isComposing: true }, "CommandOrControl+Shift+C", false)).toBe(false);
    expect(matchesShortcut({ ...press, shiftKey: false }, "CommandOrControl+Shift+C", false)).toBe(false);
    expect(shortcutFromEvent({ ...press, ctrlKey: false }, false)).toBeNull();
  });

  it("writes shortcuts for Mac and other keyboards", () => {
    expect(formatShortcut("CommandOrControl+Shift+C", true)).toBe("⌘⇧C");
    expect(formatShortcut("CommandOrControl+Shift+C", false)).toBe("Ctrl+Shift+C");
  });
});

describe("quick capture shortcut setting", () => {
  function withDb(run: (db: OneDb) => void) {
    const dir = mkdtempSync(join(tmpdir(), "solum-quick-capture-settings-"));
    const db = new OneDb({ workspaceDir: dir });
    try { run(db); } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
  }

  it("is no longer staged and can be saved and changed", () => {
    expect(STAGED_SETTINGS.has("general.quickCaptureShortcut")).toBe(false);
    withDb((db) => {
      expect(updateSettings(db, { general: { quickCaptureShortcut: "Control+Alt+N" } }).general.quickCaptureShortcut).toBe("Control+Alt+N");
      expect(updateSettings(db, { general: { quickCaptureShortcut: " Alt+Shift+K " } }).general.quickCaptureShortcut).toBe("Alt+Shift+K");
      expect(getSettings(db).general.quickCaptureShortcut).toBe("Alt+Shift+K");
    });
  });

  it("refuses invalid shortcuts and keeps the saved one", () => {
    withDb((db) => {
      expect(() => updateSettings(db, { general: { quickCaptureShortcut: "C" } })).toThrow(/shortcut with a modifier/);
      expect(() => updateSettings(db, { general: { quickCaptureShortcut: "Ctrl+Nope" } })).toThrow(/shortcut with a modifier/);
      expect(getSettings(db).general.quickCaptureShortcut).toBe("CommandOrControl+Shift+C");
    });
  });

  it("refuses the timeline shortcut", () => {
    withDb((db) => {
      expect(() => updateSettings(db, { general: { quickCaptureShortcut: "Shift+CommandOrControl+Space" } })).toThrow(/timeline shortcut/);
      expect(getSettings(db).general.quickCaptureShortcut).toBe("CommandOrControl+Shift+C");
    });
  });
});
