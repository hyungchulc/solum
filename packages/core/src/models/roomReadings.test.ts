import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { taskRoutingEnvironmentOf } from "../db/taskRoutingEnvironment.js";
import { beginIncognito, endIncognito } from "../incognito/session.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { Notices } from "../notices.js";
import { SchedulerEngine } from "../scheduler/scheduler.js";
import { updateSettings } from "../settings/settings.js";
import type { SettingsPatch } from "../types.js";
import { LimitChecks } from "./limitChecks.js";
import { LimitLog } from "./limits.js";
import { refreshQuotaStatus } from "./quotaStatus.js";
import { answerChat, quotaOrder, runRouted } from "./routing.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

let dir: string, db: OneDb;
const HOUR = 3_600_000, DAY = 24;
const inHours = (hours: number, from = Date.now()) => new Date(from + hours * HOUR);
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-room-"));
  db = new OneDb({ workspaceDir: dir });
  vi.stubEnv("PATH", dir); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:9"); vi.stubEnv("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "");
  models({ routingMode: "quota", providerPriority: ["codex", "claude"] });
});
afterEach(() => { vi.unstubAllEnvs(); db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

const models = (patch: SettingsPatch["models"]) => updateSettings(db, { models: patch });
/** Stand-ins that answer a message, and say what is left when they are asked for that. The numbers are what is left of a week, and for how many hours. */
function install(command: string, body: string) {
  writeFileSync(join(dir, command), `#!${process.execPath}
    const fs = require("node:fs"), args = process.argv.slice(2), all = args.join(" "), say = (line) => console.log(JSON.stringify(line));
    const each = (heard) => require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => heard(JSON.parse(line)));
    if (["auth status", "login status", "login --status"].includes(all)) process.exit(fs.existsSync(${JSON.stringify(join(dir, `${command}.out`))}) ? 1 : 0);
    ${body}`);
  runnable(join(dir, command));
}
type Week = { left: number; hours: number };
const claude = (week: Week | undefined, along = "") => install("claude", `
  if (args.includes("--input-format")) ${week ? `each(({ request_id }) => say({ type: "control_response", response: { subtype: "success", request_id, response: { rate_limits: { seven_day: { utilization: ${100 - week.left}, resets_at: ${JSON.stringify(inHours(week.hours).toISOString())} } } } } }));` : "process.exit(1);"}
  else { fs.readFileSync(0); ${along} say({ type: "result", is_error: false, result: "From Claude" }); }`);
const codex = (week: Week | "broken") => install("codex", `
  if (args[0] === "app-server") each(({ id }) => { ${week === "broken" ? 'console.log("<html>");' : `if (id) say({ id, result: id === 1 ? {} : { rateLimits: { limitId: "codex", primary: { usedPercent: ${100 - week.left}, windowDurationMins: 10080, resetsAt: ${Math.floor(inHours(week.hours).getTime() / 1000)} } } } });`} });
  else { fs.readFileSync(0); say({ type: "item.completed", item: { type: "agent_message", text: "From Codex" } }); say({ type: "turn.completed" }); }`);
const agy = (...groups: Week[]) => install("agy", `
  if (all === "usage --json") say({ status: "SUCCESS", command: { data: { groups: ${JSON.stringify(groups.map(({ left, hours }, at) => ({ description: `Group ${at + 1}`, buckets: [{ window: "weekly", remaining_fraction: left / 100, reset_time: inHours(hours).toISOString() }] })))} } } });
  else { fs.readFileSync(0); say({ event: "result", result: { status: "SUCCESS", response: "From Gemini" } }); }`);
const read = async () => new LimitChecks(db).read(await refreshQuotaStatus());
const chat = async (at = new Date()) => {
  const { modelUsed, routing } = await answerChat(db, { message: "What is new?", modelId: "quota", contextSnippets: [], recordStats: { total: 0, tasks: 0, projects: 0, events: 0 } }, { now: () => at });
  return { by: modelUsed, why: routing!.reason, keys: routing!.why };
};

describe("what the programs say when they are asked", () => {
  it.each([["codex", (week: Week) => codex(week)], ["agy", (week: Week) => agy(week)]] as const)("ranks %s by its number, and keeps its reserve", async (program, install) => {
    models({ providerPriority: [program, "claude"] });
    install({ left: 3, hours: 4 * DAY }); claude({ left: 60, hours: 5 * DAY });
    await read();
    expect(await chat()).toMatchObject({ by: "claude", why: expect.stringMatching(/^60% of its weekly limit is left by its last report/) });
    expect(quotaOrder(db, [program, "claude"]).map(({ model, why }) => [model, why.key])).toEqual([["claude", expect.stringContaining("is left by its last report")], [program, "Only the {reserve}% that you keep is left."]]);
  });

  it.each([["codex", (week: Week) => codex(week)], ["agy", (week: Week) => agy(week)]] as const)("uses up the week of %s that would be lost sooner", async (program, install) => {
    models({ providerPriority: ["claude", program] });
    install({ left: 90, hours: 1.5 * DAY }); claude({ left: 50, hours: 2 * DAY });
    await read();
    expect(await chat()).toMatchObject({ by: program, why: expect.stringMatching(/^90% of its weekly limit is left by its last report/) });
  });

  it("keeps the reserve from what runs by itself, and tells the routing of tasks that there is no room", async () => {
    models({ providerPriority: ["codex"] });
    codex({ left: 40, hours: 4 * DAY }); await read();
    expect(taskRoutingEnvironmentOf(db, { offline: false }).hasQuotaHeadroom).toBe(true);
    codex({ left: 5, hours: 4 * DAY }); await read();
    expect(taskRoutingEnvironmentOf(db, { offline: false }).hasQuotaHeadroom).toBe(false);
    await expect(runRouted(db, { usedFor: "agent_task", about: [], modelId: "auto", task: "chat", textLength: 1, paced: true, run: async (modelUsed, _, send) => ({ reply: (await send({ system: "", prompt: "x" })).text, modelUsed }) })).rejects.toThrow("nothing that runs by itself uses that");
    // Somebody who waits gets it all the same.
    expect((await chat()).by).toBe("codex");
  });

  it("changes nothing in the order when a check fails, or in incognito", async () => {
    codex({ left: 90, hours: 1.5 * DAY }); claude({ left: 50, hours: 2 * DAY }); await read();
    const order = () => quotaOrder(db).map(({ model, left }) => [model, left]), before = [order(), new LimitLog(db).list()];
    codex("broken"); claude(undefined); await read();
    expect([order(), new LimitLog(db).list()]).toEqual(before);
    codex({ left: 1, hours: 4 * DAY });
    beginIncognito(db, true); await read(); endIncognito(db);
    expect(new LimitLog(db).list()).toEqual(before[1]);
  });

  it("takes the newest number of a window, whichever way it came", async () => {
    const week = inHours(3 * DAY), along = (left: number) => `say({ type: "rate_limit_event", rate_limit_info: { status: "allowed", unifiedWindows: { seven_day: { utilization: ${(100 - left) / 100}, resetsAt: ${Math.floor(week.getTime() / 1000)}, status: "allowed" } } } });`;
    models({ providerPriority: ["claude"] });
    claude({ left: 80, hours: 3 * DAY }, along(70)); await read();
    const left = () => 100 - new LimitLog(db).list()[0]!.usedPct!;
    expect([left(), new LimitLog(db).list()[0]!.asked]).toEqual([80, true]);
    await chat();
    expect([left(), new LimitLog(db).list()[0]!.asked]).toEqual([70, undefined]);
    // One that began before the answer came is older, also when it arrives later.
    new LimitChecks(db).read([{ model: "claude", at: new Date().toISOString(), asked: inHours(-1).toISOString(), signedIn: true, supported: true, whole: true, readings: [{ model: "claude", window: "seven_day", usedPct: 10, reached: false, over: false, room: false, at: new Date().toISOString(), resetsAt: week.toISOString() }] }]);
    expect(left()).toBe(70);
    await read();
    expect(left()).toBe(80);
    // An answer that says only that the limit was not in the way is no newer number.
    claude(undefined, `say({ type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "seven_day", resetsAt: ${Math.floor(week.getTime() / 1000)} } });`);
    const { at } = new LimitLog(db).list()[0]!;
    await chat();
    expect(new LimitLog(db).list()).toMatchObject([{ usedPct: 20, at, asked: true }]);
  });

  it("says how old a number is, and goes by it for a fifth of its window, or until the reset when it says that only the reserve is left", async () => {
    models({ providerPriority: ["codex"] });
    codex({ left: 60, hours: 6 * DAY }); await read();
    expect((await chat(inHours(1))).keys?.[0]).toMatchObject({ key: "{left}% of its {window} limit was left on {readAt}, and that resets on {resetsAt}.", params: { left: 60, readAt: new LimitLog(db).list()[0]!.at } });
    expect((await chat(inHours(35))).why).toContain("has not said lately");
    codex({ left: 8, hours: 6 * DAY }); await read();
    expect((await chat(inHours(35))).why).toContain("uses the 10% that you keep");
    // A day before the reset nothing is kept any more, and the number is too old by then.
    expect((await chat(inHours(5.5 * DAY))).why).toContain("has not said lately");
  });

  it("goes by the group of Antigravity with the least left, while one that is used up does not close the others", async () => {
    models({ providerPriority: ["agy"] });
    const left = async (...groups: Week[]) => { agy(...groups); await read(); return new LimitLog(db).list().map(({ usedPct }) => Math.round(100 - usedPct!)); };
    expect(await left({ left: 80, hours: DAY }, { left: 35, hours: 2 * DAY })).toEqual([35]);
    expect(await left({ left: 0, hours: DAY }, { left: 35, hours: 2 * DAY })).toEqual([35]);
    expect(await left({ left: 0, hours: 3 * DAY }, { left: 0, hours: 2 * DAY })).toEqual([0]);
    expect(Date.parse(new LimitLog(db).list()[0]!.resetsAt!)).toBeLessThan(inHours(2 * DAY + 1).getTime());
  });

  it("does not end a refusal with a number alone, and an answer ends a number that said used up", async () => {
    const limits = new LimitLog(db), row = (window: "five_hour" | "seven_day", usedPct: number) => ({ model: "claude", window, usedPct, reached: false, over: false, room: false, at: new Date().toISOString(), resetsAt: inHours(3).toISOString() });
    const status = (...readings: ReturnType<typeof row>[]) => ({ model: "claude", at: new Date().toISOString(), asked: inHours(1).toISOString(), signedIn: true, supported: true, readings });
    limits.save("claude", [{ window: "seven_day", reached: true, resetsAt: inHours(3).toISOString() }], { answered: false, now: new Date() });
    new LimitChecks(db).read([status(row("seven_day", 40))], inHours(1));
    expect(limits.list()).toMatchObject([{ reached: true }]);
    // Its time is over, so the next number is about another window.
    new LimitChecks(db).read([{ ...status({ ...row("seven_day", 30), resetsAt: inHours(100).toISOString() }), asked: inHours(4).toISOString() }], inHours(4));
    expect(limits.list(inHours(4))).toMatchObject([{ reached: false, usedPct: 30, over: false }]);
    limits.save("claude", [], { answered: true, now: new Date() });
    new LimitChecks(db).read([status(row("seven_day", 100))], inHours(1));
    expect(limits.list()).toMatchObject([{ usedPct: 100 }]);
    limits.save("claude", [], { answered: true, now: inHours(1) });
    expect(limits.list()[0]).not.toHaveProperty("usedPct");
  });

  it("uses no number of an account that has signed out", async () => {
    codex({ left: 3, hours: 4 * DAY }); claude({ left: 60, hours: 5 * DAY }); await read();
    const order = () => quotaOrder(db, ["codex", "claude"]).map(({ model, state }) => [model, state]);
    expect(order()).toEqual([["claude", "room"], ["codex", "reserve"]]);
    writeFileSync(join(dir, "codex.out"), ""); await read();
    expect(new LimitLog(db).list().map(({ model }) => model)).toEqual(["claude"]);
    expect(existsSync(join(dir, "codex.out")) && readFileSync(join(dir, "codex.out"), "utf8")).toBe("");
    expect(order()).toEqual([["claude", "room"], ["codex", "unknown"]]);
  });
});

it("warns once before the limit of Codex too, by the number that it gives when it is asked", async () => {
  codex({ left: 15, hours: 4 * DAY });
  const hub = new MemoryHub(dir); await Promise.all([hub.init(), new SchedulerEngine(db).init()]);
  const limits = async () => (await new Notices(db, hub).list()).notices.filter(({ kind }) => kind === "limit");
  expect(await limits()).toEqual([]);
  await read(); await read();
  expect(await limits()).toMatchObject([{ model: "codex", window: "seven_day", usedPct: 85 }]);
});

describe("an Antigravity subscription with named groups", () => {
  const listing = [
    "default-mid\tExample One (Medium)", "other-low\tExample Two (Low)",
    "other-mid\tExample Two (Medium)", "other-high\tExample Two (High)",
  ];
  const installGroups = (first = [100, 2], second = [100, 80], names = listing) => {
    updateSettings(db, { general: { onboardingCompleted: true }, models: { providerPriority: ["agy"] } });
    const groups = [first, second].map((values, i) => ({
      description: "Models within this group: " + (i ? "Example Two, Example Three" : "Example One, Orchestrator (One)"),
      buckets: values.map((left, j) => ({ window: j ? "weekly" : "5h", remaining_fraction: left / 100, reset_time: i && !j && left === 100 ? undefined : inHours(j ? 4 * DAY : 4).toISOString() })),
    }));
    install("agy", `
      if (all === "usage --json") say({ status: "SUCCESS", command: { data: { groups: ${JSON.stringify(groups)} } } });
      else if (all === "--help") console.log("  --model   Model for the current CLI session\\n  models    List available models");
      else if (all === "models") console.log(${JSON.stringify(names.join("\n"))});
      else {
        fs.readFileSync(0);
        const id = args.includes("--model") ? args[args.indexOf("--model") + 1] : "default";
        if (id !== "default" && args.includes("--effort")) process.exit(8);
        say({ event: "result", result: { status: "SUCCESS", response: id } });
      }`);
  };
  const ask = (modelId: string, paced = false) => runRouted(db, {
    modelId, usedFor: modelId === "auto" ? "scheduled_prompt" : "chat", about: [], task: "chat", paced, textLength: 1,
    run: async (modelUsed, standing, send) => ({ reply: (await send({ system: "", prompt: "x", effort: standing.effort })).text, modelUsed }),
  });

  it("sends a listed ID for the open group under the same provider, and for a job with the level of its role", async () => {
    installGroups(); await read();
    await expect(ask("quota", true)).resolves.toMatchObject({ reply: "other-mid", modelUsed: "agy", routing: { reason: expect.stringContaining("80%") } });
    expect(taskRoutingEnvironmentOf(db, { offline: false }).hasQuotaHeadroom).toBe(true);
    expect(quotaOrder(db)[0]).toMatchObject({ model: "agy", left: 80, why: { key: expect.stringContaining("is left by its last report") } });
    models({ roles: { chat: { effort: "high" } } });
    await expect(ask("auto", true)).resolves.toMatchObject({ reply: "other-high", modelUsed: "agy" });
    await expect(ask("quota")).resolves.toMatchObject({ reply: "other-mid" });
    await expect(ask("agy")).resolves.toMatchObject({ reply: "default" });
    await expect(ask("agy/default-mid")).resolves.toMatchObject({ reply: "default-mid" });
  });

  it("cannot combine two groups blocked in opposite windows", async () => {
    installGroups([0, 80], [100, 0]); await read();
    await expect(ask("quota", true)).rejects.toThrow();
    expect(taskRoutingEnvironmentOf(db, { offline: false }).hasQuotaHeadroom).toBe(false);
  });

  it("keeps the reserve when the open family is missing or has a similar name", async () => {
    installGroups(undefined, undefined, [listing[0]!, "unrelated\tExample Two Plus (Medium)"]); await read();
    await expect(ask("quota", true)).rejects.toThrow("nothing that runs by itself uses that");
    await expect(ask("quota")).resolves.toMatchObject({ reply: "default-mid" });
  });
});
