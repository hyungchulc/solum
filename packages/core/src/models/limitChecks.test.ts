import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { beginIncognito, endIncognito } from "../incognito/session.js";
import { updateSettings } from "../settings/settings.js";
import type { SettingsPatch } from "../types.js";
import { LimitChecks } from "./limitChecks.js";
import { LimitLog } from "./limits.js";
import { lookAtLimits, startLimitWatch } from "./limitWatch.js";
import { refreshQuotaStatus } from "./quotaStatus.js";
import { answerChat } from "./routing.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

let dir: string, db: OneDb;
const HOUR = 3_600_000;
const inHours = (hours: number, from = Date.now()) => new Date(from + hours * HOUR);
const none = new AbortController().signal;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-limits-"));
  db = new OneDb({ workspaceDir: dir });
  vi.stubEnv("PATH", dir); vi.stubEnv("SOLUM_AI_ACCOUNTS_DIR", join(dir, "accounts")); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:9"); vi.stubEnv("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "");
  settings({ general: { onboardingCompleted: true }, models: { routingMode: "auto", providerPriority: ["claude", "codex"] } });
  codex();
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

const settings = (patch: SettingsPatch) => updateSettings(db, patch);
/** What one that is asked for an answer and one that is asked for its usage note apart, so that a test can count both. */
function install(command: string, body: string) {
  writeFileSync(join(dir, command), `#!${process.execPath}
    const fs = require("node:fs"), args = process.argv.slice(2), all = args.join(" ");
    const note = (what) => fs.appendFileSync(${JSON.stringify(join(dir, `${command}.log`))}, what + "\\n");
    const say = (line) => console.log(JSON.stringify(line));
    const each = (heard) => require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => heard(JSON.parse(line)));
    ${body}`);
  runnable(join(dir, command));
}
const count = (command: string, what: string) => existsSync(join(dir, `${command}.log`)) ? readFileSync(join(dir, `${command}.log`), "utf8").split("\n").filter((line) => line === what).length : 0;

type Usage = Record<string, { utilization: number; resets_at?: string } | null> | "hangs" | "rubbish" | "signed out";
/** Claude Code. `refuses` is the limit that it says it is at, in its own events, and `usage` what it says when it is asked for that. */
const claude = ({ refuses, resets, usage = {} }: { refuses?: string; resets?: Date; usage?: Usage }) => install("claude", `
  if (all === "auth status") process.exit(${usage === "signed out" ? 1 : 0});
  if (args.includes("--input-format")) {
    note("usage");
    ${usage === "hangs" ? "setInterval(() => {}, 1000);" : usage === "rubbish" ? 'console.log("<html>");' : `each(({ request_id }) => say({ type: "control_response", response: { subtype: "success", request_id, response: { rate_limits: ${JSON.stringify(usage)} } } }));`}
  } else {
    note("asked"); fs.readFileSync(0);
    ${refuses ? `say({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: ${JSON.stringify(refuses)}${resets ? `, resetsAt: ${Math.floor(resets.getTime() / 1000)}` : ""} } });
    say({ type: "result", is_error: true, result: "You've hit your limit" }); process.exitCode = 1;`
    : 'say({ type: "result", is_error: false, result: "From Claude" });'}
  }`);
const codex = () => install("codex", `if (args[0] === "login") process.exit(0); if (args[0] === "app-server") { note("usage"); process.exit(1); }
  note("asked"); say({ type: "item.completed", item: { type: "agent_message", text: "From Codex" } }); say({ type: "turn.completed" });`);

const chat = async (at = new Date(), modelId = "auto") => {
  const { modelUsed, routing } = await answerChat(db, { message: "What is new?", modelId, contextSnippets: [], recordStats: { total: 0, tasks: 0, projects: 0, events: 0 } }, { now: () => at });
  return { by: modelUsed, why: routing?.skipped.map(({ reason }) => reason).join(" ") ?? "" };
};
/** What the window and the route of solumd do with an answer. */
const read = async () => new LimitChecks(db).read(await refreshQuotaStatus());
const ROOM = { five_hour: { utilization: 30 }, seven_day: { utilization: 60 } };

describe("a limit and what the program says later", () => {
  it("is over when the next reading shows room, though it was to last until tomorrow, and Auto asks with the next message", async () => {
    claude({ refuses: "seven_day", resets: inHours(26), usage: ROOM });
    expect(await chat()).toMatchObject({ by: "codex", why: expect.stringContaining("weekly limit is used up") });
    expect(await chat()).toMatchObject({ by: "codex", why: expect.stringContaining("weekly limit is used up") });
    expect(count("claude", "asked")).toBe(1);
    await read();
    expect(new LimitLog(db).list().filter(({ reached }) => reached)).toEqual([]);
    claude({ usage: ROOM });
    expect(await chat()).toEqual({ by: "claude", why: "" });
  });

  it("is not over by a reading from before, by one with a full window that counts, or by one that is no answer", async () => {
    await read();
    claude({ refuses: "five_hour", resets: inHours(4), usage: ROOM });
    await read();
    await chat();
    const held = async () => { const { by } = await chat(); return by === "codex" && count("claude", "asked") === 1; };
    expect(await held()).toBe(true);
    for (const usage of [
      { five_hour: { utilization: 10 }, seven_day: { utilization: 100 } }, { five_hour: null, seven_day: { utilization: 3 } }, { five_hour: { utilization: 0.4 }, seven_day: { utilization: 3 } },
      { five_hour: { utilization: 5, resets_at: "2020-01-01T00:00:00Z" }, seven_day: { utilization: 3 } }, {}, "rubbish",
    ] as Usage[]) {
      claude({ refuses: "five_hour", resets: inHours(4), usage });
      await read();
      expect(await held(), JSON.stringify(usage)).toBe(true);
    }
    // A week for other models only does not count for its own choice.
    claude({ usage: { ...ROOM, seven_day_sonnet: { utilization: 100 } } });
    await read();
    expect((await chat()).by).toBe("claude");
  });

  it("counts the week of a single model for the ones that it is for", async () => {
    settings({ models: { tierModels: { claude: { standard: "opus" } } } });
    claude({ refuses: "seven_day_opus", resets: inHours(50), usage: { ...ROOM, seven_day_opus: { utilization: 100 } } });
    await chat(); await read();
    expect((await chat()).by).toBe("codex");
    claude({ usage: { ...ROOM, seven_day_opus: { utilization: 20 } } });
    await read();
    expect((await chat()).by).toBe("claude");
  });

  it("holds for Quota, too", async () => {
    settings({ models: { routingMode: "quota" } });
    claude({ refuses: "seven_day", resets: inHours(26), usage: ROOM });
    await chat(new Date(), "quota");
    expect((await chat(new Date(), "quota")).by).toBe("codex");
    settings({ models: { providerPriority: ["claude"] } });
    await expect(chat(new Date(), "quota")).rejects.toThrow("weekly limit is used up");
    claude({ usage: ROOM });
    await read();
    expect((await chat(new Date(), "quota")).by).toBe("claude");
  });

  it("leaves a program alone for one hour, then two and four, when it refuses though its number shows room, also after a restart", async () => {
    claude({ refuses: "seven_day", resets: inHours(100), usage: ROOM });
    let at = new Date();
    // The clock of the readings goes on with that of the messages.
    vi.useFakeTimers({ toFake: ["Date"], now: at });
    try {
      const step = (hours: number) => { at = inHours(hours, at.getTime()); vi.setSystemTime(at); };
      await chat(at); step(0.1); await read(); step(0.1);
      let asked = 1;
      for (const hours of [1, 2, 4, 8]) {
        await chat(at);
        expect(count("claude", "asked")).toBe(++asked);
        // The number goes on saying that there is room.
        step(0.01); await read(); step(hours - 0.05);
        db.close(); db = new OneDb({ workspaceDir: dir });
        const { by, why } = await chat(at);
        expect(by).toBe("codex");
        expect(why).toContain("It refused although its usage shows room");
        expect(count("claude", "asked")).toBe(asked);
        step(0.1);
      }
      // An answer begins that anew.
      claude({ usage: ROOM });
      expect((await chat(at)).by).toBe("claude");
      step(1);
      claude({ refuses: "seven_day", resets: inHours(100, at.getTime()), usage: ROOM });
      await chat(at); step(0.01); await read(); step(0.01); await chat(at); step(0.01); await read(); step(1);
      asked = count("claude", "asked");
      await chat(at);
      expect(count("claude", "asked")).toBe(asked + 1);
    } finally { vi.useRealTimers(); }
  });

  it("asks no program with every message that refuses without a time while its number shows room", async () => {
    claude({ refuses: "seven_day", usage: ROOM });
    await read();
    for (let n = 0; n < 4; n++) expect((await chat()).by).toBe("codex");
    expect(count("claude", "asked")).toBe(1);
    // The number says so itself by now, so that is what counts and there is nothing to be careful about.
    claude({ refuses: "seven_day", usage: { ...ROOM, seven_day: { utilization: 100 } } });
    await read();
    expect(new LimitChecks(db).waits("claude", undefined, false, new Date())).toBeUndefined();
  });

  it("never waits longer than the program itself has said, and counts two that went out together once", async () => {
    const checks = new LimitChecks(db), began = new Date();
    claude({ usage: ROOM });
    await read();
    const at = (minutes: number) => new Date(began.getTime() + minutes * 60_000), limit = { window: "five_hour", resetsAt: at(100).toISOString() } as const;
    checks.refused("claude", {}, { began, now: at(1) });
    checks.refused("claude", {}, { began, now: at(2) });
    expect(checks.waits("claude", undefined, false, at(3))).toEqual({ until: at(61).toISOString(), only: false });
    checks.refused("claude", limit, { began: at(70), now: at(71) });
    expect(checks.waits("claude", undefined, false, at(72))).toEqual({ until: at(100).toISOString(), only: false });
    checks.answered("claude", undefined, at(75));
    checks.refused("claude", {}, { began: at(20), now: at(21) });
    checks.refused("claude", limit, { began: at(5), now: at(6) });
    expect(checks.waits("claude", undefined, false, at(7))).toEqual({ until: at(81).toISOString(), only: false });
  });

  it("does not hold a request that went out before the reading against its number, nor a wait or a reading from before the clock was set back", async () => {
    const checks = new LimitChecks(db), began = new Date(Date.now() - 60_000), resetsAt = inHours(20).toISOString();
    claude({ usage: ROOM });
    checks.refused("claude", { window: "seven_day", resetsAt }, { began, now: began });
    await read();
    checks.refused("claude", { window: "seven_day", resetsAt }, { began, now: new Date() });
    expect(checks.waits("claude", undefined, false, new Date())).toBeUndefined();
    await read();
    checks.refused("claude", {}, { began: new Date(), now: new Date() });
    expect(checks.waits("claude", undefined, false, inHours(0.5))).toBeDefined();
    expect(checks.waits("claude", undefined, false, inHours(-500))).toBeUndefined();
    // The number says something else by now, and it is taken in although the stored one seems to be of a later time.
    checks.read([{ model: "claude", at: "", asked: inHours(-500).toISOString(), signedIn: true, supported: true, whole: true, readings: [{ model: "claude", window: "seven_day", usedPct: 100, at: "", reached: false, over: false, room: false }] }], inHours(-499.9));
    expect(checks.waits("claude", undefined, false, inHours(0.5))).toBeUndefined();
  });

  it("goes by the account that is signed in now: another one with room ends the limit, and one that is signed out leaves nothing behind", async () => {
    claude({ refuses: "seven_day", resets: inHours(26), usage: "signed out" });
    await chat(); await read();
    expect((await chat()).by).toBe("codex");
    // Somebody else signs in, who has not used anything yet.
    claude({ refuses: "seven_day", resets: inHours(100), usage: { five_hour: { utilization: 0 }, seven_day: { utilization: 0 } } });
    await read(); await chat(); await read(); await chat();
    expect(count("claude", "asked")).toBe(3);
    expect((await chat()).why).toContain("It refused although");
    // And the first one comes back. What was known about the second one does not hold for them.
    claude({ usage: "signed out" }); await read();
    claude({ usage: ROOM }); await read();
    expect((await chat()).by).toBe("claude");
  });
});

describe("the look while nobody looks", () => {
  const limited = async (usage: Usage = ROOM) => { claude({ refuses: "seven_day", resets: inHours(26), usage }); await chat(); };

  it("asks only a program that is at its limit, and ends that limit", async () => {
    claude({ usage: ROOM });
    await lookAtLimits(db, none);
    expect([count("claude", "usage"), count("codex", "usage")]).toEqual([0, 0]);
    await limited();
    const stop = startLimitWatch(db, { pauseMs: () => 20 });
    try { await vi.waitFor(() => expect(count("claude", "usage")).toBe(1), { timeout: 5000 }); await vi.waitFor(() => expect(new LimitChecks(db).atLimit()).toEqual([]), { timeout: 5000 }); } finally { await stop(); }
    const looks = count("claude", "usage");
    await new Promise((done) => setTimeout(done, 100));
    expect([looks, count("claude", "usage"), count("codex", "usage")]).toEqual([1, 1, 0]);
    claude({});
    expect((await chat()).by).toBe("claude");
  });

  it("does not happen in incognito, when only models on this computer may be used, before setup is done, or for a program that the user took off the list", async () => {
    await limited();
    const looks = async () => { await lookAtLimits(db, none); return count("claude", "usage"); };
    beginIncognito(db, true);
    expect(await looks()).toBe(0);
    endIncognito(db);
    settings({ privacy: { privateMode: true, privateLocalOnly: true } });
    expect(await looks()).toBe(0);
    settings({ privacy: { privateMode: false, homeLocalOnly: true } });
    expect(await looks()).toBe(0);
    settings({ privacy: { homeLocalOnly: false } });
    settings({ general: { onboardingCompleted: false } });
    expect(await looks()).toBe(0);
    settings({ general: { onboardingCompleted: true }, models: { providerPriority: ["codex"] } });
    expect(await looks()).toBe(0);
    settings({ models: { providerPriority: ["claude", "codex"] } });
    expect(await looks()).toBe(1);
  });

  it("keeps nothing of what it hears when the user goes incognito meanwhile, and stops with solumd", async () => {
    await limited();
    const looking = lookAtLimits(db, none);
    beginIncognito(db, true);
    await looking;
    endIncognito(db);
    expect(count("claude", "usage")).toBe(1);
    expect(new LimitChecks(db).atLimit()).toEqual(["claude"]);

    claude({ refuses: "seven_day", resets: inHours(26), usage: "hangs" });
    const stop = startLimitWatch(db, { pauseMs: () => 1 });
    await vi.waitFor(() => expect(count("claude", "usage")).toBe(2), { timeout: 5000 });
    const began = Date.now();
    await stop();
    expect(Date.now() - began).toBeLessThan(2000);
    expect(new LimitChecks(db).atLimit()).toEqual(["claude"]);
  });
});
