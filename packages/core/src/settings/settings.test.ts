import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { DEFAULT_EXCLUSION_RULES } from "../security/ingestFilter.js";
import { isTakenShortcut, shortcutsClash } from "../shortcuts/shortcuts.js";
import type { SettingsPatch } from "../types.js";
import {
  DEFAULT_SOLUM_SETTINGS as defaults, defaultModelOf, getSettings, isAgentWritable, mergeSettings, moveOldSettings, resetSettings, settingPaths,
  settingsToExclusionRules, STAGED_SETTINGS, updateSettings, validateSettingsPatch,
} from "./settings.js";

let dir: string;
let db: OneDb;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-settings-"));
  db = new OneDb({ workspaceDir: dir });
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const storedKeys = () => db.sqlite.prepare("SELECT key FROM settings ORDER BY key").all().map((row) => row.key);

describe("settings", () => {
  it("starts from defaults that callers cannot change, and sends nothing out by default", () => {
    getSettings(db).privacy.excludeApps.length = 0;
    expect(getSettings(db)).toEqual(defaults);
    expect(settingsToExclusionRules(getSettings(db))).toEqual(DEFAULT_EXCLUSION_RULES);
    expect(defaults.models).toMatchObject({ routingMode: "manual", defaultProvider: "solum-local" });
    expect(defaults.general.onboardingCompleted).toBe(false);
    expect(defaults.privacy).toMatchObject({ telemetryAsked: false, telemetryShare: false, telemetryCollectionAuthorized: false });
  });

  it("keeps the capture storage limit off by default, and stores a cap in GB from 0 to 10,000", () => {
    expect(defaults.advanced.captureStorageLimitGB).toBe(0);
    expect(getSettings(db).advanced.captureStorageLimitGB).toBe(0);
    // 0 turns the cap off. A number of GB is stored as given; captureLimitBytes keeps a positive one between 0.1 and 10,000 GB.
    for (const gb of [0, 0.1, 0.5, 10, 10_000]) expect(updateSettings(db, { advanced: { captureStorageLimitGB: gb } }).advanced.captureStorageLimitGB).toBe(gb);
    for (const bad of [-1, 10_000.5, Number.NaN, Number.POSITIVE_INFINITY, "10" as unknown as number]) {
      expect(() => updateSettings(db, { advanced: { captureStorageLimitGB: bad } })).toThrow(TypeError);
    }
    expect(getSettings(db).advanced.captureStorageLimitGB).toBe(10_000);
    expect(resetSettings(db, "advanced").advanced.captureStorageLimitGB).toBe(0);
  });

  it("keeps telemetry off until the user opts in, and refuses a share that is not a switch", () => {
    expect(updateSettings(db, { privacy: { telemetryAsked: true, telemetryShare: true } }).privacy).toMatchObject({
      telemetryAsked: true, telemetryShare: true,
    });
    expect(() => updateSettings(db, { privacy: { telemetryShare: "yes" } })).toThrow(TypeError);
    expect(getSettings(db).privacy.telemetryShare).toBe(true);
    expect(() => updateSettings(db, { privacy: { telemetryCollectionAuthorized: true } })).toThrow();
    expect(getSettings(db).privacy.telemetryCollectionAuthorized).toBe(false);
  });

  it("applies changes at once to another process on the workspace, and stores only those", () => {
    const other = new OneDb({ workspaceDir: dir });
    const patch: SettingsPatch = { appearance: { theme: "dark" }, models: { defaultProvider: " codex " }, privacy: { excludeApps: [" Notes ", "", "Notes"] } };
    const changed = updateSettings(db, patch);
    expect(changed).toMatchObject({ appearance: { theme: "dark", accent: "blue" }, models: { defaultProvider: "codex" }, privacy: { excludeApps: ["Notes"] } });
    expect(getSettings(other)).toEqual(changed);
    expect(storedKeys()).toEqual(["appearance.theme", "models.defaultProvider", "privacy.excludeApps"]);
    other.close();
  });

  describe("from before Quota was the only choice by Solum in the chat", () => {
    const store = (key: string, value: unknown) => db.sqlite.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, '')").run(key, JSON.stringify(value));

    it("reads Auto and Auto + Quota as Quota, without a question, and as the choice by the work for the brief", () => {
      for (const before of ["auto", "auto_quota", "quota"]) {
        store("models.routingMode", before); store("models.defaultProvider", before); store("scheduler.briefModel", before);
        expect(getSettings(db)).toMatchObject({ models: { routingMode: "quota", defaultProvider: "quota" }, scheduler: { briefModel: "auto" } });
        expect(defaultModelOf(getSettings(db).models)).toBe("quota");
      }
      // An older app or a program of the user still saves it under that name.
      expect(updateSettings(db, { models: { routingMode: "auto_quota" } } as unknown as SettingsPatch).models.routingMode).toBe("quota");
      expect(() => updateSettings(db, { models: { routingMode: "best" } } as unknown as SettingsPatch)).toThrow("models.routingMode");
    });

    it("leaves a setting out that is gone, and keeps the rest", () => {
      store("models.autoDifficulty", true); store("models.quotaTurns", true);
      expect(getSettings(db).models).toEqual({ ...defaults.models, quotaTurns: true });
    });

    it("keeps whoever was taken off the list switched off, and asks the others that came later", () => {
      expect(getSettings(db).models.providersOff).toEqual([]);
      for (const [list, off] of [
        [["claude", "codex"], ["ollama"]], [["claude@1a2b3c4d", "ollama"], ["codex"]], [["agy", "claude", "codex", "ollama"], []],
        // Nothing but this computer was allowed.
        [["ollama"], ["codex", "claude", "agy", "grok", "cursor-agent", "opencode"]], [[], ["codex", "claude", "agy", "grok", "cursor-agent", "opencode", "ollama"]],
      ] as const) {
        store("models.providerPriority", list);
        expect(getSettings(db).models).toMatchObject({ providerPriority: list, providersOff: off });
      }
      // Once the user has said whom they have switched off, that counts.
      updateSettings(db, { models: { providersOff: [] } });
      expect(getSettings(db).models.providersOff).toEqual([]);
      expect(storedKeys()).toContain("models.providersOff");
    });
  });

  it("validates, canonicalizes, persists and resets custom accents without changing preset preferences",()=>{
    const other = new OneDb({ workspaceDir: dir });
    try {
      expect(updateSettings(db,{appearance:{accent:"purple"}}).appearance.accent).toBe("purple");
      expect(updateSettings(db,{appearance:{accent:"#ab12CD"}}).appearance.accent).toBe("#AB12CD");
      expect(getSettings(other).appearance.accent).toBe("#AB12CD");
      for (const accent of ["#123", "#12345678", "#123456\n", " #123456", "red", "var(--x)", "#000000;background:red", "constructor", null]) {
        expect(()=>updateSettings(db,{appearance:{accent}})).toThrow();
        expect(getSettings(other).appearance.accent).toBe("#AB12CD");
      }
      db.setSetting("appearance.accent","url(https://fixture.invalid)");
      expect(getSettings(other).appearance.accent).toBe("blue");
      expect(resetSettings(db,"appearance").appearance.accent).toBe("blue");
    } finally { other.close(); }
  });

  it("persists a local cosmetic assistant identity with validated name and bundled icon",()=>{
    const other=new OneDb({workspaceDir:dir});
    try {
      expect(getSettings(db).general).toMatchObject({assistantName:"",assistantIcon:"solum"});
      expect(updateSettings(db,{general:{assistantName:"  아리아  ",assistantIcon:"orbit"}}).general).toMatchObject({assistantName:"아리아",assistantIcon:"orbit"});
      expect(getSettings(other).general).toMatchObject({assistantName:"아리아",assistantIcon:"orbit"});
      for(const name of ["x".repeat(41),"name\nother","name\u202eother","\ud800"]) {
        expect(()=>updateSettings(db,{general:{assistantName:name,assistantIcon:"moon"}})).toThrow();
        expect(getSettings(other).general).toMatchObject({assistantName:"아리아",assistantIcon:"orbit"});
      }
      expect(()=>updateSettings(db,{general:{assistantName:"new",assistantIcon:"https://fixture.invalid/icon.svg"}})).toThrow();
      expect(getSettings(other).general).toMatchObject({assistantName:"아리아",assistantIcon:"orbit"});
      for (const icon of ["rabbit","cat","dog","panda","bird","turtle","snail","squirrel","fish","paw","flower","heart","cloud"] as const) {
        expect(updateSettings(db,{general:{assistantIcon:icon}}).general.assistantIcon).toBe(icon);
        expect(getSettings(other).general.assistantIcon).toBe(icon);
      }
      db.setSetting("general.assistantName","unsafe\nvalue");db.setSetting("general.assistantIcon","constructor");
      expect(getSettings(other).general).toMatchObject({assistantName:"",assistantIcon:"solum"});
      expect(resetSettings(db,"general").general).toMatchObject({assistantName:"",assistantIcon:"solum"});
    } finally {other.close();}
  });

  it("resets one section or everything, and leaves Solum's own notes alone", () => {
    db.setSetting("memory.connectedDirs", { "llm-wiki": "/notes" });
    updateSettings(db, { appearance: { theme: "dark" }, memory: { activeSystem: "llm-wiki" } });
    const retained = { ...defaults, memory: { ...defaults.memory, activeSystem: "llm-wiki" } };
    expect(resetSettings(db, "memory")).toEqual({ ...retained, appearance: { ...defaults.appearance, theme: "dark" } });
    expect(resetSettings(db)).toEqual(retained);
    expect(storedKeys()).toEqual(["memory.activeSystem", "memory.connectedDirs"]);
  });

  it("does not ask for Setup again, or bring back the memory line, after the General tab is reset", () => {
    updateSettings(db, { general: { onboardingCompleted: true, memoryChoiceOffered: true, language: "ko" } });
    expect(resetSettings(db, "general").general).toEqual({ ...defaults.general, onboardingCompleted: true, memoryChoiceOffered: true });
  });

  it("resets only the keys of a section that are named, with what is in them, and none that it does not have", () => {
    const changed = { general: { language: "ko", voiceSendOnRelease: true, voiceShortcut: "CommandOrControl+Alt+V" }, appearance: { theme: "dark" }, models: { taskOverrides: { coding: "claude", chat: "codex" } } } as const;
    const before = updateSettings(db, changed);
    expect(resetSettings(db, "general", ["voiceShortcut", "theme", "voice"])).toEqual({ ...before, general: { ...before.general, voiceShortcut: defaults.general.voiceShortcut } });
    expect(resetSettings(db, "general", [])).toEqual(getSettings(db));
    expect(getSettings(db).general).toMatchObject({ language: "ko", voiceSendOnRelease: true });
    expect(resetSettings(db, "models", ["taskOverrides"]).models).toEqual(defaults.models);
  });

  it.each([
    [null], [[]], ["dark"], [{ appearance: null }], [{ appearance: { theme: "sepia" } }], [{ general: { language: "" } }], [{ general: { voiceLanguage: "ko" } }],
    [{ models: { defaultProvider: " " } }], [{ models: { accessToken: "not-a-real-token" } }], [{ models: { taskOverrides: { other: "codex" } } }],
    [{ models: { monthlyBudgetUsd: -1 } }], [{ models: { monthlyBudgetUsd: NaN } }], [{ advanced: { dataRetentionDays: 1.5 } }], [{ advanced: { daemonPort: 1 } }], [{ privacy: { gateStrictness: "off" } }],
    [{ connections: { captureIntervalSec: 0 } }], [{ connections: { repriseCaptureEnabled: "true" } }], [{ connections: { agentTimelineEnabled: "true" } }], [{ privacy: { excludeApps: "Notes" } }],
    [{ privacy: { excludeApps: [3] } }], [{ constructor: {} }], [JSON.parse('{"__proto__":{"theme":"dark"}}')],
  ])("refuses %j", (raw) => {
    expect(() => validateSettingsPatch(raw)).toThrow(TypeError);
    expect(() => updateSettings(db, raw)).toThrow(TypeError);
    expect(storedKeys()).toEqual([]);
  });

  it("keeps a saved memory choice across a full preferences reset", () => {
    updateSettings(db, { general: { onboardingCompleted: true, memoryChoiceOffered: true }, memory: { activeSystem: "llm-wiki" } });
    const reset = resetSettings(db);
    expect(reset.memory.activeSystem).toBe("llm-wiki");
    expect(reset.general.memoryChoiceOffered).toBe(true);
    expect(reset.general.onboardingCompleted).toBe(false);
  });

  it("keeps how One DB opens, as it was used last until the user says otherwise, and takes no view that is not there", () => {
    expect(defaults.general.defaultRecordView).toBe("last");
    for (const defaultRecordView of ["Table", "last"] as const) expect(updateSettings(db, { general: { defaultRecordView } }).general.defaultRecordView).toBe(defaultRecordView);
    expect(() => updateSettings(db, { general: { defaultRecordView: "Dashboard" as never } })).toThrow("general.defaultRecordView");
    expect(getSettings(db).general.defaultRecordView).toBe("last");
  });

  it("refuses the whole change when nothing obeys one of the settings yet", () => {
    expect(() => updateSettings(db, { appearance: { theme: "dark" }, models: { openaiAuthMode: "chatgpt-oauth" } })).toThrow("models.openaiAuthMode cannot be changed yet");
    expect(getSettings(db)).toEqual(defaults);
    // Launch at login is a state of this computer that only its own switch changes, so no setting has it (#149).
    expect(() => updateSettings(db, { general: { launchAtLogin: true } })).toThrow("Unknown setting: general.launchAtLogin.");
    const all = settingPaths(defaults);
    expect([...STAGED_SETTINGS].filter((path) => !all.includes(path))).toEqual([]);
  });

  it("lets voice input send nothing away and nothing unread until the user says so, and no agent say it", () => {
    expect(defaults.general).toMatchObject({ voiceLanguage: "", voiceSendOnRelease: false, voiceElsewhere: false });
    expect(updateSettings(db, { general: { voiceLanguage: "ja-JP", voiceSendOnRelease: true, voiceElsewhere: true } }).general).toMatchObject({ voiceLanguage: "ja-JP", voiceSendOnRelease: true, voiceElsewhere: true });
    expect(["general.voiceLanguage", "general.voiceSendOnRelease", "general.voiceElsewhere", "general.voiceAnswers"].filter(isAgentWritable)).toEqual([]);
  });
  it("reads no answer aloud until the user says so, and takes a voice and a speed for it", () => {
    expect(defaults.general).toMatchObject({ voiceAnswers: false, voiceAnswerVoice: "", voiceAnswerSpeed: "normal" });
    const mine = { voiceAnswers: true, voiceAnswerVoice: "com.apple.voice.compact.ko-KR.Yuna", voiceAnswerSpeed: "fast" } as const;
    expect(updateSettings(db, { general: mine }).general).toMatchObject(mine);
    for (const wrong of [{ voiceAnswerSpeed: "1.5" }, { voiceAnswerVoice: "a\nb" }, { voiceAnswerVoice: "x".repeat(301) }, { voiceAnswers: "yes" }]) expect(() => updateSettings(db, { general: wrong as never })).toThrow();
    expect(updateSettings(db, { general: { voiceAnswerVoice: "" } }).general.voiceAnswerVoice).toBe("");
  });

  it("gives Draw and ask its own shortcut, changeable, never one that is already taken, and off without keys (#954)", () => {
    expect(defaults.general.freezeShortcut).toBe("Control+Shift+X");
    expect(isTakenShortcut(defaults.general.freezeShortcut)).toBe(false);
    for (const [name, other] of Object.entries(defaults.general)) if (name.endsWith("Shortcut") && name !== "freezeShortcut") expect(shortcutsClash(String(other), defaults.general.freezeShortcut), name).toBe(false);
    expect(isAgentWritable("general.freezeShortcut")).toBe(false);
    for (const wrong of ["Shift+F", "F", "Ctrl+Nope"]) expect(() => updateSettings(db, { general: { freezeShortcut: wrong } })).toThrow("must be a shortcut with Command, Control or Alt");
    expect(() => updateSettings(db, { general: { freezeShortcut: "CommandOrControl+C" } })).toThrow("already use this shortcut");
    expect(() => updateSettings(db, { general: { freezeShortcut: defaults.general.quickCaptureShortcut } })).toThrow("shortcut of Quick note");
    expect(() => updateSettings(db, { general: { globalShortcut: defaults.general.freezeShortcut } })).toThrow("shortcut of Draw and ask");
    expect(updateSettings(db, { general: { freezeShortcut: "Control+Alt+F" } }).general.freezeShortcut).toBe("Control+Alt+F");
    expect(getSettings(db).general.freezeShortcut).toBe("Control+Alt+F");
    expect(updateSettings(db, { general: { freezeShortcut: "" } }).general.freezeShortcut).toBe("");
    // Two that are off are not the same keys, and the others are never without theirs.
    expect(updateSettings(db, { general: { globalShortcut: defaults.general.freezeShortcut } }).general.globalShortcut).toBe("Control+Shift+X");
    expect(() => updateSettings(db, { general: { globalShortcut: "" } })).toThrow("must not be empty");
  });

  it("keeps Quick write off and every text of a model in sight until the user says otherwise, with keys of its own", () => {
    expect(defaults.general).toMatchObject({ quickWrite: false, quickWriteCleanUp: false, quickWritePreview: "always" });
    expect(settingPaths(defaults).filter((path) => path.startsWith("general.quickWrite")).filter(isAgentWritable)).toEqual([]);
    expect(() => updateSettings(db, { general: { quickWritePreview: "never" } })).toThrow("must be one of");
    expect(() => updateSettings(db, { general: { quickWriteAskShortcut: defaults.general.quickCaptureShortcut } })).toThrow("shortcut of Quick note");
    expect(() => updateSettings(db, { general: { quickWriteAskShortcut: defaults.general.quickWriteTypeShortcut } })).toThrow("shortcut of Quick write");
    expect(() => updateSettings(db, { general: { globalShortcut: defaults.general.quickWriteDictateShortcut } })).toThrow("shortcut of Quick write");
  });

  it("merges per-task choices and replaces lists", () => {
    const next = mergeSettings(defaults, { models: { taskOverrides: { coding: "claude" }, providerPriority: ["claude"], monthlyBudgetUsd: 12.5 } });
    expect(next.models).toMatchObject({ taskOverrides: { chat: "", coding: "claude" }, providerPriority: ["claude"], monthlyBudgetUsd: 12.5 });
    expect(defaults.models.taskOverrides.coding).toBe("");
    updateSettings(db, { models: { tokenLimits: { claude: 5 } } });
    updateSettings(db, { models: { tokenLimits: { codex: 7 }, reasoningEffort: "low" } });
    expect(getSettings(db).models.tokenLimits).toEqual({ claude: 5, codex: 7 });
    expect(resetSettings(db, "models").models.tokenLimits).toEqual({});
    // One limit at a time, so that another window's stays. 0 takes it away.
    const limits = mergeSettings(mergeSettings(defaults, { models: { tokenLimits: { claude: 5, codex: 7 } } }), { models: { tokenLimits: { claude: 0, grok: 1 } } });
    expect(limits.models.tokenLimits).toEqual({ codex: 7, grok: 1 });
    for (const tokenLimits of [{ claude: 1.5 }, { claude: -1 }, { claude: "5" }, { " ": 5 }, [5]]) expect(() => mergeSettings(defaults, { models: { tokenLimits } } as never)).toThrow(TypeError);
  });

  it("falls back to the default for a stored value this version does not know", () => {
    db.setSetting("appearance.theme", "sepia");
    db.setSetting("privacy.excludeApps", "Notes");
    expect(getSettings(db)).toEqual(defaults);
  });

  it("reads the old true/false Reduce motion setting as the three-way choice", () => {
    db.setSetting("appearance.reducedMotion", true);
    expect(getSettings(db).appearance.reducedMotion).toBe("on");
    db.setSetting("appearance.reducedMotion", false);
    expect(getSettings(db).appearance.reducedMotion).toBe("system");
    expect(updateSettings(db, { appearance: { reducedMotion: "off" } }).appearance.reducedMotion).toBe("off");
    expect(() => updateSettings(db, { appearance: { reducedMotion: true } } as never)).toThrow(TypeError);
    expect(() => updateSettings(db, { appearance: { reducedMotion: "auto" } } as never)).toThrow(TypeError);
  });

  it("moves the choices that older versions stored, once", () => {
    db.setSetting("security.exclusionRules", { excludeApps: ["Diary"], excludeNotifications: { apps: [], keywords: ["code"] } });
    db.setSetting("memory.active", "llm-wiki");
    db.setSetting("reprise.enabled", true);
    db.setSetting("memory.connectedDirs", { "llm-wiki": "/notes" });
    moveOldSettings(db);
    const moved = getSettings(db);
    expect(moved).toMatchObject({
      memory: { activeSystem: "llm-wiki" }, connections: { repriseCaptureEnabled: true },
      privacy: { excludeApps: ["Diary"], excludeNotificationApps: [], excludeNotificationKeywords: ["code"] },
    });
    expect(db.getSetting("memory.connectedDirs")).toEqual({ "llm-wiki": "/notes" });
    updateSettings(db, { memory: { activeSystem: "memory-forest" } });
    moveOldSettings(db);
    expect(getSettings(db).memory.activeSystem).toBe("memory-forest");
  });

  it("takes the programs that Solum never asked off an old list of Auto, once, and keeps the rest in its order", () => {
    updateSettings(db, { models: { providerPriority: ["claude", "grok", "agy", "ollama/small", "cursor-agent", "codex"] } });
    moveOldSettings(db);
    expect(getSettings(db).models.providerPriority).toEqual(["claude", "ollama/small", "codex"]);
    // Whoever puts one there later has chosen it.
    updateSettings(db, { models: { providerPriority: ["claude", "grok"] } });
    moveOldSettings(db);
    expect(getSettings(db).models.providerPriority).toEqual(["claude", "grok"]);
  });

  it("does not store a list for somebody who never changed it", () => {
    moveOldSettings(db);
    expect(db.getSetting("models.providerPriority")).toBeNull();
    expect(getSettings(db)).toEqual(defaults);
  });

  it("lets outside agents change only how Solum looks", () => {
    expect(settingPaths(defaults).filter(isAgentWritable)).toEqual(Object.keys(defaults.appearance).map((field) => `appearance.${field}`));
  });
});

it("old aliases only fill absent canonical fields, never overwrite explicit false or empty arrays",()=>{
  updateSettings(db,{connections:{repriseCaptureEnabled:false},privacy:{excludeApps:[]},memory:{activeSystem:"memory-forest"}});
  db.setSetting("reprise.enabled",true);db.setSetting("memory.active","llm-wiki");db.setSetting("security.exclusionRules",{excludeApps:["Diary"],excludeNotifications:{apps:["Synthetic"],keywords:["fixture"]}});
  moveOldSettings(db);moveOldSettings(db);
  expect(getSettings(db)).toMatchObject({connections:{repriseCaptureEnabled:false},memory:{activeSystem:"memory-forest"},privacy:{excludeApps:[],excludeNotificationApps:["Synthetic"],excludeNotificationKeywords:["fixture"]}});
});
