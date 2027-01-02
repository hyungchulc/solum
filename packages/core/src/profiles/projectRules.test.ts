import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { setPartOf } from "../db/recordLinks.js";
import { RecordTrash } from "../db/recordTrash.js";
import { mayWork, namesPrivateProject, projectRules, projectRulesFile, rulesForTask, rulesInFile, setProjectRules } from "./projectRules.js";
import { sameRules, together, widens } from "./ruleChange.js";
import { TASK_PROGRAMS } from "./taskPrograms.js";

let dir: string, db: OneDb, garden: string, jobs: string, task: string;
const make = (type: "project" | "task", title: string) => db.createRecord({ type, title, provenance: "user_direct" }).id;
const at = (model: string) => ({ model, place: { at: "provider" as const, name: "x" } });
const rows = () => db.sqlite.prepare("SELECT name, overrides FROM project_profiles WHERE id <> 'default'").all();
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-rules-")); db = new OneDb({ workspaceDir: dir }); garden = make("project", "정원 앱"); jobs = make("project", "Job hunt"); task = make("task", "Draw"); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

it("has nothing until something is set, and nothing again when all of it is taken back", () => {
  expect(projectRules(db, garden)).toEqual({ privateMode: false }); expect(namesPrivateProject(db, "정원 앱")).toBe(false);
  expect(setProjectRules(db, garden, { privateMode: true, programs: ["claude", "claude"] })).toEqual({ privateMode: true, programs: ["claude"] });
  // Its name stays in the project, so that no copy is left here.
  expect(rows()).toEqual([{ name: "Project", overrides: JSON.stringify({ allowedProviders: ["claude"], privacy: { privateMode: true } }) }]);
  expect(setProjectRules(db, garden, { privateMode: false })).toEqual({ privateMode: false }); expect(rows()).toEqual([]);
});

it("takes only programs that a Task can ask, and only a project", () => {
  expect(() => setProjectRules(db, garden, { privateMode: false, programs: ["cursor"] })).toThrow(TypeError);
  expect(setProjectRules(db, task, { privateMode: true })).toBeNull(); expect(setProjectRules(db, "none", { privateMode: true })).toBeNull();
});

it("counts for a Task what all of its projects say together, with every account of a program", () => {
  setPartOf(db, task, garden, true); expect(rulesForTask(db, task)).toEqual({ privateMode: false, projects: [] });
  setPartOf(db, task, jobs, true); setProjectRules(db, garden, { privateMode: false, programs: ["claude"] }); setProjectRules(db, jobs, { privateMode: true });
  const both = rulesForTask(db, task); expect(both).toEqual({ privateMode: true, projects: ["Job hunt", "정원 앱"], programs: ["claude"] });
  expect(["claude", "claude@1a2b3c4d", "codex"].map((model) => mayWork(both, at(model)))).toEqual([true, true, false]);
  setProjectRules(db, jobs, { privateMode: false, programs: ["codex"] }); expect(rulesForTask(db, task).programs).toEqual([]); expect(mayWork(rulesForTask(db, task), at("claude"))).toBe(false);
  const few = { privateMode: false, programs: ["agy", "opencode", "ollama"] };
  expect(["agy/gemini-3.5-pro", "opencode/big-pickle", "ollama/small", "grok", "solum-local"].map((model) => mayWork(few, at(model)))).toEqual([true, true, true, false, false]);
});

it("lets nobody work when what was set cannot be read", () => {
  setProjectRules(db, garden, { privateMode: false, programs: ["claude"] }); db.sqlite.prepare("UPDATE project_profiles SET overrides = 'x' WHERE id = ?").run(garden);
  expect(projectRules(db, garden)).toEqual({ privateMode: true, programs: [] });
});

it("knows a private project by its name in a message", () => {
  setProjectRules(db, garden, { privateMode: true }); setProjectRules(db, jobs, { privateMode: false, programs: ["claude"] });
  expect(namesPrivateProject(db, "그럼  정원 앱 화면부터 하자")).toBe(true); expect(namesPrivateProject(db, "job hunt today")).toBe(false); expect(namesPrivateProject(db, "정원 가꾸기")).toBe(false);
});

it("stays with a project in the trash, and goes when that is deleted for good", () => {
  setProjectRules(db, garden, { privateMode: true }); const trash = new RecordTrash(db);
  trash.put(garden, "test"); expect(rows()).toHaveLength(1);
  trash.empty(trash.list().through); expect(rows()).toEqual([]);
});

it("goes into a file and comes back as it was, with nothing else of the project", () => {
  db.updateRecord(garden, { body: "secret plan", title: "정원\n앱" }); expect([projectRulesFile(db, task), projectRulesFile(db, "none")]).toEqual([null, null]);
  for (const rules of [{ privateMode: false }, { privateMode: true, programs: ["codex"] }, { privateMode: false, programs: [] }]) {
    setProjectRules(db, garden, rules); const file = projectRulesFile(db, garden)!;
    expect(file).not.toContain("secret"); expect(rulesInFile(file)).toEqual({ name: "정원 앱", rules, more: false });
  }
  // The rules themselves are not touched by reading one.
  setProjectRules(db, garden, { privateMode: true }); const file = projectRulesFile(db, garden)!; setProjectRules(db, garden, { privateMode: false }); rulesInFile(file); expect(projectRules(db, garden)).toEqual({ privateMode: false });
});

it("takes from a file only what a project shows, and says that there was more", () => {
  const file = (overrides: object, more: object = {}) => JSON.stringify({ format: "solum-project-profile", version: 1, name: "Team", overrides, ...more });
  expect(rulesInFile(file({ allowedProviders: ["claude", "cursor"], enabledMcpServers: ["mail"] }))).toEqual({ name: "Team", rules: { privateMode: false, programs: ["claude"] }, more: true });
  // A list that names nobody here lets nobody work. It must not become "everybody".
  expect(rulesInFile(file({ allowedProviders: ["cursor"], privacy: { privateMode: true, keepSentText: true } }))).toEqual({ name: "Team", rules: { privateMode: true, programs: [] }, more: true });
  for (const bad of ["", "[]", "{}", file({ privacy: { privateMode: false } }), file({ grants: ["all"] }), file({}, { admin: true })]) expect(() => rulesInFile(bad)).toThrow(TypeError);
});

it("knows what rules would allow more than others", () => {
  const free = { privateMode: false }, strict = { privateMode: true, programs: ["claude"] };
  expect(widens(strict, free)).toEqual({ privateMode: true, programs: TASK_PROGRAMS.filter((program) => program !== "claude") }); expect(widens(free, strict)).toEqual({ privateMode: false, programs: [] });
  expect(widens(strict, { privateMode: true, programs: ["codex"] })).toEqual({ privateMode: false, programs: ["codex"] });
  expect(together(strict, free)).toEqual(strict); expect(together(free, free)).toEqual(free); expect(together(strict, { privateMode: false, programs: ["codex"] })).toEqual({ privateMode: true, programs: [] });
  expect([sameRules(free, { privateMode: false, programs: [...TASK_PROGRAMS].reverse() }), sameRules(free, strict)]).toEqual([true, false]);
});
