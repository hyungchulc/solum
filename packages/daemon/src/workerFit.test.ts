import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LimitLog, OneDb, updateSettings, UsageLog, type Effort, type TaskPlannerScope, type TaskRecipient } from "@solum/core";
import { bestWorkers, plannedTask } from "./workerFit.js";

let db: OneDb, dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-worker-fit-"));
  vi.stubEnv("HOME", dir); vi.stubEnv("USERPROFILE", dir);
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
});
afterEach(() => {
  db.close(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

const route = (model: string, efforts: Effort[] = ["low", "medium", "high"]): TaskRecipient => ({
  id: model, name: model, destination: { model, place: model.startsWith("ollama/") ? { at: "here" } : { at: "provider", name: model.split(/[@/]/)[0]! } }, efforts,
});
const routes = (...models: string[]) => models.map((model) => route(model));
const claude = routes("claude", "claude/opus", "claude/sonnet", "claude/haiku"), codex = routes("codex", "codex/gpt-6.3-astra", "codex/gpt-6-sol", "codex/gpt-6-mini");
const scope = (recipients: TaskRecipient[]): TaskPlannerScope => ({
  source: "direct_user_turn", allowCreate: true, localOnly: false, workspace: "test", conversationId: "chat", turnId: "turn",
  directMessage: "이 자료로 각각 작업해 줘.", main: { destination: route("claude").destination }, recipients, maxWorkers: 4,
});
type Part = { work?: string; web?: boolean; recipient?: string; role?: string; instruction?: string };
const plan = (recipients: TaskRecipient[], parts: Part[], programs?: string[]) => plannedTask(db, {
  tool: "plan_task", title: "작업", workers: parts.map((part, i) => ({ id: `part-${i}`, role: "부분 작업", instruction: "제공한 글에서 해당 항목을 찾아 줘.", dependsOn: [], web: false, ...part })),
}, scope(recipients), () => true, programs).plan.workers;
const models = (...args: Parameters<typeof plan>) => plan(...args).map(({ destination }) => destination.model);
/** What a program has said of its week. */
const used = (model: string, usedPct: number, window: "seven_day" | "seven_day_opus" = "seven_day") => {
  const now = new Date();
  new LimitLog(db).save(model, [{ window, usedPct, reached: usedPct >= 100, resetsAt: new Date(now.getTime() + 3 * 86_400_000).toISOString() }], { now, answered: false });
};

it("sizes each part by its work and keeps its role and instruction", () => {
  const simple = { work: "quick_lookup", role: "추출", instruction: "입력한 표 안에서 항목 수를 세어 줘. ".repeat(30) };
  const parts = plan([...claude, ...codex], [simple, { work: "analysis" }, { work: "complex" }]);
  expect(parts).toMatchObject([
    { destination: { model: "claude/haiku" }, thinking: "low", role: simple.role, instruction: simple.instruction },
    { destination: { model: "codex/gpt-6-sol" }, thinking: "medium" }, { destination: { model: "claude/opus" }, thinking: "high" },
  ]);
  expect(parts.every(({ inputs }) => inputs.length === 1 && inputs[0]?.kind === "direct_request")).toBe(true);
});

it("has the next best ones of other programs take over, and nobody for one that the user has named or where no other model may take over", () => {
  used("claude", 20); used("codex", 70);
  const all = [...claude, ...codex, ...routes("grok", "cursor-agent")], others = (...args: Parameters<typeof plan>) => plan(...args).map(({ fallback }) => fallback.map(({ model }) => model));
  expect(models(all, [{ work: "analysis" }])).toEqual(["claude/sonnet"]);
  expect(others(all, [{ work: "analysis" }, { work: "analysis", recipient: "claude" }])).toEqual([["grok", "cursor-agent"], []]);
  // For what has to be looked up first the others with a search, and then better one without than none.
  expect(others(all, [{ work: "analysis", web: true }])).toEqual([["codex/gpt-6-sol", "grok"]]);
  expect(others(all, [{ work: "analysis" }], ["claude", "codex"])).toEqual([["codex/gpt-6-sol"]]);
  expect(bestWorkers(db, all, { title: "비교", text: "" }).others.map(({ model }) => model)).toEqual(["codex/gpt-6-sol", "grok"]);
  updateSettings(db, { models: { autoFallbackOnRateLimit: false } });
  expect(others(all, [{ work: "analysis" }])).toEqual([[]]);
});

it("gives the work to the one with the most left of its plan, and to another only when a part would have to wait for a place", () => {
  used("claude", 20); used("codex", 70);
  const all = [...claude, ...codex, ...routes("agy", "grok")], analysis = { work: "analysis" };
  expect(models(all, [analysis, analysis])).toEqual(["claude/sonnet", "claude/sonnet"]);
  // Nobody knows what the others have left, so they count as used evenly.
  expect(models(all, [analysis, analysis, analysis, analysis])).toEqual(["claude/sonnet", "claude/sonnet", "agy", "grok"]);
  used("claude", 60);
  expect(models(all, [analysis])).toEqual(["agy"]);
});

it("takes nothing of what the user keeps of a plan while another has something left, whatever the strength, and what is used up last", () => {
  used("codex", 93);
  const sonnet = routes("claude/sonnet");
  expect(models([...codex, ...sonnet], [{ work: "complex" }, { work: "complex" }, { work: "complex" }])).toEqual(["claude/sonnet", "claude/sonnet", "claude/sonnet"]);
  used("claude", 100);
  expect(models([...claude, ...codex], [{ work: "complex" }])).toEqual(["codex/gpt-6.3-astra"]);
});

it("counts a limit that the user has set like a plan that is used up", () => {
  used("claude", 20); used("codex", 95);
  updateSettings(db, { models: { tokenLimits: { claude: 1 } } });
  new UsageLog(db).record({ at: new Date().toISOString(), model: "claude", task: "chat", reason: "", status: "ok", inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, usageSource: "measured", durationMs: 1 });
  expect(models([...claude, ...codex], [{ work: "analysis" }])).toEqual(["codex/gpt-6-sol"]);
});

it("keeps free models and those on this computer for light work, and for the rest when no plan has anything left", () => {
  const all = [...codex, ...routes("opencode/deepseek-v4.1-flash-free", "ollama/small")];
  expect(models(all, [{ work: "quick_lookup" }, { work: "analysis" }])).toEqual(["codex/gpt-6-mini", "codex/gpt-6-sol"]);
  used("codex", 95);
  expect(plan(all, [{ work: "quick_lookup" }, { work: "analysis" }])).toMatchObject([{ destination: { model: "opencode/deepseek-v4.1-flash-free" }, thinking: "unsupported" }, { destination: { model: "codex/gpt-6-sol" } }]);
  used("codex", 100);
  expect(plan([...codex, route("ollama/small")], [{ work: "analysis" }])).toMatchObject([{ destination: { model: "ollama/small", place: { at: "here" } }, deadlineMs: 2_700_000 }]);
});

it("gives a part that has to be looked up to a program with a search", () => {
  used("codex", 60); used("claude", 70);
  const all = [...claude, ...codex, route("grok")];
  expect(models(all, [{ work: "analysis", web: true }, { work: "analysis", web: false }])).toEqual(["codex/gpt-6-sol", "grok"]);
  expect(models([route("grok")], [{ work: "analysis", web: true }])).toEqual(["grok"]);
  updateSettings(db, { privacy: { homeWebSearch: false } });
  expect(models(all, [{ work: "analysis", web: true }])).toEqual(["grok"]);
  updateSettings(db, { privacy: { homeWebSearch: true } });
  used("codex", 95);
  expect(models(all, [{ work: "analysis", web: true }])).toEqual(["claude/sonnet"]);
  used("claude", 100); used("codex", 100);
  expect(models(all, [{ work: "analysis", web: true }])).toEqual(["grok"]);
});

it("keeps to whom the user has named: a model as it is, and of a program the one that fits", () => {
  used("codex", 96);
  const all = [...claude, ...codex, ...routes("claude/fable", "codex/fixture", "agy")];
  expect(models(all, [{ recipient: "codex", work: "analysis" }, { recipient: "codex", work: "quick_lookup" }, { recipient: "claude/fable", work: "quick_lookup" }, { recipient: "codex/fixture" }]))
    .toEqual(["codex/gpt-6-sol", "codex/gpt-6-mini", "claude/fable", "codex/fixture"]);
  expect(models(all, [{ recipient: "agy", web: true }])).toEqual(["agy"]);
  expect(() => plan(all, [{ recipient: "grok" }])).toThrow("recipient");
});

it("honors the tiers, the strengths and the model that the user has set for a kind of work, and only levels that a model has", () => {
  const all = [...claude, ...codex, route("codex/custom", ["low", "medium"])];
  updateSettings(db, { models: {
    providerPriority: ["codex", "claude"], tierModels: { codex: { light: "custom" } },
    roles: { quick_lookup: { effort: "xhigh" }, analysis: { max: "standard" } }, taskOverrides: { writing: "claude/opus" },
  } });
  used("claude", 50);
  expect(plan(all, [{ work: "quick_lookup" }])).toMatchObject([{ destination: { model: "codex/custom" }, thinking: "medium" }]);
  expect(models(all, [{ work: "complex" }, { work: "writing" }])).toEqual(["codex/gpt-6-sol", "claude/opus"]);
  // With nobody of that strength here, the part is still done.
  updateSettings(db, { models: { roles: { analysis: { max: "light" } } } });
  expect(models(routes("codex"), [{ work: "analysis" }])).toEqual(["codex"]);
});

it("looks at the limit of a single model too, and never takes the most expensive one or an unknown name by itself", () => {
  used("claude", 20); used("claude", 97, "seven_day_opus");
  expect(models([...claude, route("claude/fable")], [{ work: "complex" }])).toEqual(["claude/sonnet"]);
  // Another account has a plan of its own.
  expect(models([...claude, route("claude@12345678/opus")], [{ work: "complex" }])).toEqual(["claude@12345678/opus"]);
  expect(plan(routes("codex"), [{ work: "quick_lookup" }])).toMatchObject([{ destination: { model: "codex" }, thinking: "default" }]);
  expect(models(routes("codex", "codex/unknown-mini", "codex/gpt-6.3-astra"), [{ work: "quick_lookup" }])).toEqual(["codex"]);
});

it("lets only the programs of the project work, where it says so", () => {
  used("claude", 20); used("codex", 96);
  expect(models([...claude, ...codex], [{ work: "analysis" }], ["codex", "grok"])).toEqual(["codex/gpt-6-sol"]);
  // Then the Task says before its start that nobody may.
  expect(models([...claude, ...codex], [{ work: "analysis" }], ["grok"])).toEqual(["claude/sonnet"]);
});

it("puts first who does a task of the user best, and keeps everybody else in the list", () => {
  used("claude", 70); used("codex", 97);
  const all = [...claude, ...codex, ...routes("claude/fable", "grok", "ollama/small")], best = bestWorkers(db, all, { title: "자전거 두 대 비교", text: "어느 쪽이 더 가벼운지 비교하고 이유를 정리해 줘." });
  expect(best.recipients.map(({ id }) => id).slice(0, 2)).toEqual(["claude/sonnet", "claude"]);
  expect(best.recipients).toHaveLength(all.length);
  expect(best.thinking(best.recipients[0]!)).toBe("medium");
});
