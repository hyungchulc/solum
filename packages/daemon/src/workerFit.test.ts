import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LimitLog, OneDb, updateSettings, type Effort, type TaskPlannerScope } from "@solum/core";
import { plannedTask, workerOffer } from "./workerFit.js";

let db: OneDb, dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-worker-fit-"));
  vi.stubEnv("HOME", dir); vi.stubEnv("USERPROFILE", dir);
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
});
afterEach(() => {
  db.close(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

const budget = { maxTokens: 100, maxCostMicros: 1000 };
const route = (model: string, efforts: Effort[] = ["low", "medium", "high"]) => ({
  id: "choice-" + model, destination: { model, place: { at: "provider" as const, name: model.startsWith("claude") ? "Claude" : "Codex" } },
  budget, maxWorkers: 2, efforts,
});
const claude = ["claude/opus", "claude/sonnet", "claude/haiku"].map(id => route(id));
const codex = ["codex/gpt-6.3-astra", "codex/gpt-6-sol", "codex/gpt-6-mini"].map(id => route(id));
const scope = (recipients: TaskPlannerScope["recipients"], directMessage = "이 자료로 각각 작업해 줘."): TaskPlannerScope => ({
  source: "direct_user_turn", allowCreate: true, localOnly: false, workspace: "test", conversationId: "chat", turnId: "turn",
  directMessage, main: { destination: route("claude").destination, budget }, recipients, maxWorkers: 3, maxConcurrent: 2,
  budget: { maxTokens: 400, maxCostMicros: 4000 },
});
const worker = (model: string, work?: string, id = "left") => ({
  id, recipient: route(model).id, role: "부분 작업", instruction: "제공한 글에서 해당 항목을 찾아 줘.", ...(work && { work }),
  budget, deadlineMs: 10_000, dependsOn: [],
});
const plan = (s: TaskPlannerScope, ...workers: object[]) =>
  plannedTask(db, { tool: "plan_task", title: "작업", maxConcurrent: 2, workers }, s, () => true).plan;
const selected = (s: TaskPlannerScope, model: string, work?: string) => plan(s, worker(model, work)).workers[0]!;

it("sizes each part independently and preserves original roles, inputs, caps and instructions", () => {
  const source = scope([...claude, ...codex]);
  const simple = { ...worker("codex/gpt-6.3-astra", "quick_lookup"), instruction: "입력한 표 안에서 항목 수를 세어 줘. ".repeat(30) };
  const other = worker("claude/opus", "analysis", "right");
  const task = plan(source, simple, other);
  expect(task.workers).toMatchObject([
    { destination: { model: "codex/gpt-6-mini" }, thinking: "low", role: simple.role, instruction: simple.instruction, budget },
    { destination: { model: "claude/sonnet" }, thinking: "medium", role: other.role, instruction: other.instruction, budget },
  ]);
  expect(task.workers.every(row => row.inputs.length === 1 && row.inputs[0]?.kind === "direct_request" && !row.fallback.length)).toBe(true);
  expect(task.budget).toEqual({ maxTokens: 300, maxCostMicros: 3000 });
  expect(selected(source, "claude/haiku", "complex")).toMatchObject({ destination: { model: "claude/opus" }, thinking: "high" });
  expect(selected(source, "codex/gpt-6.3-astra").destination.model).toBe("codex/gpt-6-mini");
});

it("keeps explicit choices, honors assigned tiers and role limits and uses only supported effort levels", () => {
  const special = route("codex/custom", ["low", "medium"]);
  const recipients = [...codex, special, ...claude];
  updateSettings(db, { models: {
    tierModels: { codex: { light: "custom" } },
    roles: { quick_lookup: { effort: "xhigh" }, analysis: { max: "standard" } },
    taskOverrides: { writing: "claude/opus" },
  } });
  expect(selected(scope(recipients), "codex/gpt-6.3-astra", "quick_lookup")).toMatchObject({ destination: { model: special.destination.model }, thinking: "medium" });
  expect(selected(scope(recipients), "claude/opus", "complex").destination.model).toBe("claude/sonnet");
  expect(selected(scope(recipients), "claude/sonnet", "writing").destination.model).toBe("claude/opus");
  expect(selected(scope(recipients, "Opus로 요약해 줘."), "claude/opus", "summary").destination.model).toBe("claude/opus");
  expect(selected(scope(recipients, "Use GPT 6.3 Astra for extraction."), "codex/gpt-6.3-astra", "quick_lookup").destination.model).toBe("codex/gpt-6.3-astra");
  expect(selected(scope(recipients, "Use Astral as the title."), "codex/gpt-6.3-astra", "quick_lookup").destination.model).toBe(special.destination.model);
});

it("uses reported headroom for a model window without sending it to another login and honors Quota strength", () => {
  const now = new Date(), resetsAt = new Date(now.getTime() + 3 * 86_400_000).toISOString();
  new LimitLog(db).save("claude", [{ window: "seven_day_opus", usedPct: 96, resetsAt }], { now, answered: false });
  const source = scope(claude);
  expect(selected(source, "claude/opus", "complex").destination.model).toBe("claude/sonnet");
  expect(selected(scope(claude, "Use Opus only"), "claude/opus", "complex").destination.model).toBe("claude/opus");
  const own = route("claude@12345678/sonnet");
  expect(selected(scope([...claude, own]), own.destination.model, "quick_lookup").destination.model).toBe(own.destination.model);
  // How a message in the chat finds its program has nothing to do with the strength that the work of a worker needs.
  for (const routingMode of ["quota", "manual"] as const) {
    updateSettings(db, { models: { routingMode } });
    expect(selected(source, "claude/sonnet", "quick_lookup")).toMatchObject({ destination: { model: "claude/haiku" }, thinking: "low" });
  }
});

it("orders the offer by what is left without passing usage to the planner or modifying scope", () => {
  const now = new Date(), resetsAt = new Date(now.getTime() + 3 * 86_400_000).toISOString();
  updateSettings(db, { models: { providerPriority: ["claude", "codex"] } });
  new LimitLog(db).save("claude", [{ window: "seven_day", usedPct: 100, reached: true, resetsAt }], { now, answered: false });
  const source = scope([...claude, ...codex]);
  const offer = workerOffer(db, source, () => true);
  expect(offer.recipients[0]?.destination.model).toBe("codex/gpt-6.3-astra");
  expect(source.recipients[0]?.destination.model).toBe("claude/opus");
  expect(JSON.stringify(offer)).not.toMatch(/usedPct|resetsAt|seven_day/);
});

it("does not upgrade unknowns to known capabilities or silently add unapproved alternatives", () => {
  expect(selected(scope([route("codex")]), "codex", "quick_lookup")).toMatchObject({ destination: { model: "codex" }, thinking: "default" });
  expect(selected(scope([route("codex/unclassified", [])]), "codex/unclassified", "analysis").thinking).toBe("unsupported");
  const opaque = scope([route("codex"), route("codex/unknown-mini"), route("codex/gpt-6.3-astra")]);
  expect(selected(opaque, "codex/gpt-6.3-astra", "quick_lookup").destination.model).toBe("codex/gpt-6.3-astra");
  const limited = scope([route("codex/gpt-6-sol", ["low"]), route("codex/gpt-5", ["medium"]), route("codex/gpt-6.3-astra")]);
  expect(selected(limited, "codex/gpt-6.3-astra", "analysis").destination.model).toBe("codex/gpt-5");
  expect(selected(scope([route("claude/fable"), ...claude]), "claude/fable", "complex").destination.model).toBe("claude/opus");
});

it("validates the original and final plan, including individual budget, capacity and cross-alias limits", () => {
  const restricted = scope([{ ...route("claude/haiku"), maxWorkers: 1 }, route("claude/sonnet"), route("claude/opus")]);
  const a = worker("claude/opus", "quick_lookup"), b = worker("claude/haiku", "quick_lookup", "right");
  expect(plan(restricted, a, b).workers.map(item => item.destination.model)).toEqual(["claude/sonnet", "claude/haiku"]);
  expect(() => plan(restricted, a, b, worker("claude/sonnet", "analysis", "third"))).toThrow("provider");
  expect(() => plan(restricted, { ...a, thinking: "max" })).toThrow("fields");
  expect(() => plan(restricted, { ...a, work: "max" })).toThrow("category");
  expect(() => plan(restricted, { ...a, recipient: "unknown" })).toThrow("recipient");
  expect(() => plan(restricted, { ...a, budget: { ...budget, maxTokens: 101 } })).toThrow("budget");
  const small = scope([{ ...route("claude/haiku"), budget: { ...budget, maxTokens: 99 } }, route("claude/sonnet"), route("claude/opus")]);
  expect(plan(small, a).workers[0]?.destination.model).toBe("claude/sonnet");
});
