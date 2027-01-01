import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claudeQuota, cursorQuota, grokQuota, refreshQuotaStatus } from "./quotaStatus.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-usage-")); vi.stubEnv("PATH", dir); vi.stubEnv("SOLUM_AI_ACCOUNTS_DIR", join(dir, "accounts")); vi.stubEnv("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", ""); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

const later = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString().replace("Z", "+00:00");
/** A stand-in that notes every start and every line it gets, so that a test can see that no prompt was among them. */
function install(name: string, body: string, at = join(dir, name)) {
  writeFileSync(at, `#!${process.execPath}
    const fs = require("node:fs"), args = process.argv.slice(2), all = args.join(" ");
    const note = (what) => fs.appendFileSync(${JSON.stringify(join(dir, `${name}.log`))}, what + "\\n");
    const say = (line) => console.log(JSON.stringify(line));
    const each = (heard) => require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => { note("> " + line); heard(JSON.parse(line)); });
    note(all); ${body}`);
  runnable(at);
}
/** One that has ended and was not collected yet is not alive. */
const alive = (pid: number) => {
  try { process.kill(pid, 0); } catch { return false; }
  try { return !/ Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return !existsSync("/proc"); }
};
const log = (name: string) => existsSync(join(dir, `${name}.log`)) ? readFileSync(join(dir, `${name}.log`), "utf8").trim().split("\n") : [];
const claude = (limits: unknown) => install("claude", `
  if (all === "auth status") process.exit(0);
  each((asked) => say({ type: "control_response", response: { subtype: "success", request_id: asked.request_id, response: { subscription_type: "max", email: "PRIVATE", rate_limits: ${JSON.stringify(limits)} } } }));
  say({ type: "system", subtype: "init", tools: [] });`);
const GROK_HELP = "Usage: grok [PROMPT]\\n\\nCommands:\\n  agent   Run without the terminal\\n  login   Sign in\\n\\nOptions:\\n  -h, --help";
const grok = (name: string, billing: string, at?: string) => install(name, `
  if (all === "--version") { console.log("grok 2.0.30 (abc)"); process.exit(0); }
  if (all === "--help") { console.log("${GROK_HELP}"); process.exit(0); }
  if (all !== "agent --no-leader stdio") process.exit(9);
  each(({ id, method }) => { say({ jsonrpc: "2.0", method: "session/update", params: {} }); say({ jsonrpc: "2.0", id, ...(method === "initialize" ? { result: { protocolVersion: 1 } } : ${billing}) }); });`, at);
const cursor = (usage: string) => install("cursor-agent", `
  if (all === "--version") { console.log("2026.12.18-abc1234"); process.exit(0); }
  if (all === "--help") { console.log("Usage: cursor-agent [options] [command] [prompt...]\\n\\nOptions:\\n  --json\\n\\nCommands:\\n  usage [options]   Show usage\\n  login"); process.exit(0); }
  if (all !== "usage --json") process.exit(9);
  ${usage}`);
function unified(plan: object, help = "Print your plan's usage limit.\n  --json   Print the plan as JSON.", error = { code: -32601, message: "Method not found" }) {
  install("cursor-agent", `
    if (all === "--version") console.log("grok 2.0.31 (abc) [unified]");
    else if (all === "--help") console.log("Commands:\\n  agent   Run\\n  usage   Usage");
    else if (all === "agent --no-leader stdio") each(({ id }) => say({ jsonrpc: "2.0", id, ...(id === 1 ? { result: {} } : { error: ${JSON.stringify(error)} }) }));
    else if (all === "usage --help") console.log(${JSON.stringify(help)});
    else if (all === "usage --json" && process.env.GROK_MEMORY === "0" && process.env.GROK_DISABLE_AUTOUPDATER === "1") say(${JSON.stringify(plan)});
    else process.exit(9);`);
}
const one = async (model: "claude" | "grok" | "cursor-agent" | "codex" | "agy", signal?: AbortSignal) => (await refreshQuotaStatus(signal, { only: [model] }))[0]!;

describe("the usage of Claude Code, Grok and Cursor", () => {
  it("shows each by its own answer with the reset time that it gave, and sends no prompt", async () => {
    const [five, week, period] = [later(3), later(90), later(400)];
    claude({ five_hour: { utilization: 32, resets_at: five }, seven_day: { utilization: 71, resets_at: week }, seven_day_opus: null, model_scoped: [{ display_name: "Sonnet", utilization: 12, resets_at: week }, { display_name: "Fable", utilization: 5, resets_at: week }] });
    grok("grok", JSON.stringify({ result: { config: { creditUsagePercent: 41.5, currentPeriod: { start: later(-100), end: week } } } }));
    cursor(`say({ usedPercent: 63, resetsAt: ${JSON.stringify(period)}, status: "active" });`);
    const found = Object.fromEntries((await refreshQuotaStatus()).map((status) => [status.model, status]));
    const iso = (at: string) => new Date(at).toISOString();
    expect(Object.keys(found).sort()).toEqual(["claude", "cursor-agent", "grok"]);
    expect(found.claude).toMatchObject({ signedIn: true, supported: true, whole: true, readings: [
      { window: "five_hour", usedPct: 32, resetsAt: iso(five) }, { window: "seven_day", usedPct: 71, resetsAt: iso(week) }, { window: "seven_day_sonnet", usedPct: 12, resetsAt: iso(week) }, { window: "seven_day", group: "Fable", usedPct: 5 }] });
    expect(found.grok).toMatchObject({ model: "grok", signedIn: true, whole: true, readings: [{ window: "billing_period", usedPct: 41.5, resetsAt: iso(week) }] });
    expect(found["cursor-agent"]).toMatchObject({ signedIn: true, whole: true, readings: [{ window: "billing_period", usedPct: 63, resetsAt: iso(period) }] });
    expect(JSON.stringify(found)).not.toContain("PRIVATE");
    // The only things that went in, and the only words that they were started with.
    expect(log("claude")).toEqual(["auth status", expect.stringMatching(/^-p --input-format stream-json --output-format stream-json --verbose --tools /),
      `> ${JSON.stringify({ type: "control_request", request_id: "usage", request: { subtype: "get_usage", skip_behaviors: true } })}`]);
    expect(log("grok").map((line) => line.startsWith("> ") ? JSON.parse(line.slice(2)).method : line)).toEqual(["--help", "agent --no-leader stdio", "initialize", "_x.ai/billing"]);
    expect(log("cursor-agent")).toEqual(["--version", "--help", "usage --json"]);
    // What a program is does not have to be asked again.
    await one("cursor-agent");
    expect(log("cursor-agent").slice(3)).toEqual(["usage --json"]);
  });

  it("keeps signed out, a failed check and no number apart, and none of them is 0%", async () => {
    cursor('process.stderr.write("Error: Not signed in. Run cursor-agent login\\n"); process.exit(1);');
    expect(await one("cursor-agent")).toMatchObject({ signedIn: false, readings: [] });
    expect((await one("cursor-agent")).failed).toBeUndefined();
    grok("grok", '{ error: { code: -32000, message: "Authentication required to fetch billing data." } }');
    expect(await one("grok")).toMatchObject({ signedIn: false, readings: [] });

    cursor('process.stderr.write("Error: connect ETIMEDOUT PRIVATE\\n"); process.exit(1);');
    const failed = await one("cursor-agent");
    expect(failed).toMatchObject({ signedIn: null, failed: true, readings: [] });
    expect(JSON.stringify(failed)).not.toContain("PRIVATE");
    grok("grok", '{ error: { code: -32603, message: "internal" } }');
    expect(await one("grok")).toMatchObject({ signedIn: null, failed: true });

    for (const answer of ['say({ percentUsed: 4 });', 'say({ usedPercent: "12" });', 'say({ usedPercent: null, resetsAt: null });', 'say([]);']) {
      cursor(answer);
      const none = await one("cursor-agent");
      expect(none).toMatchObject({ signedIn: null, readings: [] });
      expect([none.failed, none.whole]).toEqual([undefined, undefined]);
    }
    // This version does not have the question.
    grok("grok", '{ error: { code: -32601, message: "Method not found" } }');
    expect(await one("grok")).toMatchObject({ readings: [] });
    expect((await one("grok")).failed).toBeUndefined();
    claude(null);
    expect(await one("claude")).toMatchObject({ signedIn: true, readings: [] });
    expect((await one("claude")).failed).toBeUndefined();
  });

  it("requires an object for ACP billing and reads a unified Build plan when the extension is missing", async () => {
    const end = later(70);
    grok("grok", JSON.stringify({ result: { config: { creditUsagePercent: 21, currentPeriod: { end } } } }));
    unified({ status: "ok", period: "monthly", usedPercent: 57.25, resetsAt: end, partialFailure: null, plan: "PRIVATE" });
    const classic = await one("grok"), build = await one("cursor-agent");
    for (const name of ["grok", "cursor-agent"]) {
      const calls = log(name).filter(line => line.startsWith("> ")).map(line => JSON.parse(line.slice(2)));
      expect(calls[1]).toEqual({ jsonrpc: "2.0", id: 2, method: "_x.ai/billing", params: {} });
    }
    expect(classic).toMatchObject({ model: "grok", whole: true, readings: [{ model: "grok", usedPct: 21 }] });
    expect(build).toMatchObject({ model: "cursor-agent", grokBuild: true, signedIn: true, whole: true,
      readings: [{ model: "cursor-agent", window: "billing_period", usedPct: 57.25, resetsAt: new Date(end).toISOString() }] });
    expect(JSON.stringify(build)).not.toContain("PRIVATE");
    expect(log("cursor-agent").slice(-2)).toEqual(["usage --help", "usage --json"]);
  });

  it("does not run usage on a session-only version or retry a signed-out account", async () => {
    unified({}, "Print session tokens only.\n  --json");
    expect(await one("cursor-agent")).toMatchObject({ grokBuild: true, readings: [], signedIn: null });
    expect(log("cursor-agent")).not.toContain("usage --json");
    unified({}, undefined, { code: -32000, message: "Authentication required to fetch billing data." });
    expect(await one("cursor-agent")).toMatchObject({ grokBuild: true, signedIn: false, readings: [] });
    expect(log("cursor-agent").at(-1)).toContain("_x.ai/billing");
  });

  it("never reports a partial or malformed plan as remaining credit", async () => {
    const plan = { status: "ok", usedPercent: 0, resetsAt: later(70) };
    for (const data of [{ ...plan, partialFailure: "PRIVATE" }, { ...plan, usedPercent: -4 }, { ...plan, status: "unknown" }]) {
      unified(data);
      const report = await one("cursor-agent");
      expect(report).toMatchObject({ grokBuild: true, signedIn: null, readings: [] });
      expect(report.whole).toBeUndefined();
      expect(JSON.stringify(report)).not.toContain("PRIVATE");
    }
  }, 15000);
  it("gives no word to a program that could take it for a prompt", async () => {
    // An older Cursor without the command, and something else under each of the names.
    install("cursor-agent", 'if (all === "--version") console.log("2025.01.01-abc"); else if (all === "--help") console.log("Commands:\\n  login\\n"); else note("PROMPT");');
    expect(await one("cursor-agent")).toMatchObject({ readings: [], signedIn: null });
    expect(log("cursor-agent")).toEqual(["--version", "--help"]);
    install("grok", 'if (all === "--help") console.log("Usage: grok <prompt>\\n\\nOptions:\\n  agent of change"); else note("PROMPT");');
    expect((await one("grok")).failed).toBeUndefined();
    expect(log("grok")).toEqual(["--help"]);
  });

  // Windows starts only an `.exe`, and a link to one needs a right of its own there.
  it.skipIf(process.platform === "win32")("knows Grok Build under the name cursor-agent by its version and by the file, and keeps it apart from grok", async () => {
    grok("grok", JSON.stringify({ result: { config: { creditUsagePercent: 10, currentPeriod: { end: later(50) } } } }));
    grok("cursor-agent", JSON.stringify({ result: { config: { creditUsagePercent: 90, currentPeriod: { end: later(70) } } } }));
    const found = await refreshQuotaStatus();
    expect(found.map(({ model, grokBuild, readings }) => [model, grokBuild, readings[0]?.model, readings[0]?.usedPct])).toEqual([["grok", undefined, "grok", 10], ["cursor-agent", true, "cursor-agent", 90]]);
    expect(log("cursor-agent")).not.toContain("usage --json");
    rmSync(join(dir, "cursor-agent"));
    mkdirSync(join(dir, "bin"));
    grok("second", JSON.stringify({ result: { config: { creditUsagePercent: 80, currentPeriod: { end: later(70) } } } }), join(dir, "bin", "grok"));
    symlinkSync(join(dir, "bin", "grok"), join(dir, "cursor-agent"));
    expect(await one("cursor-agent")).toMatchObject({ grokBuild: true, readings: [{ usedPct: 80 }] });
    expect(log("second")[0]).toBe("--help");
  });

  it("ends a program that hangs, with what it has started, and calls rubbish and too much output a failed check", async () => {
    const pid = join(dir, "child.pid");
    install("claude", `if (all === "auth status") process.exit(0);
      const child = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" });
      fs.writeFileSync(${JSON.stringify(pid)}, String(child.pid)); process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);`);
    const began = Date.now(), found = one("claude", AbortSignal.timeout(1500));
    expect(await found).toMatchObject({ failed: true, readings: [] });
    expect(Date.now() - began).toBeLessThan(6000);
    await vi.waitFor(() => expect(alive(Number(readFileSync(pid, "utf8")))).toBe(false));

    for (const body of ['console.log("Welcome! <html>");', 'process.stdout.write("x".repeat(200000)); setInterval(() => {}, 1000);', "process.exit(3);", 'say({ type: "control_response", response: { subtype: "error", request_id: "usage", error: "Unknown" } });']) {
      install("claude", `if (all === "auth status") process.exit(0); ${body}`);
      expect(await one("claude")).toMatchObject({ signedIn: true, failed: true, readings: [], supported: false });
    }
    cursor('console.log("not json");');
    expect(await one("cursor-agent")).toMatchObject({ failed: true });
    install("codex", 'if (all === "login status") process.exit(0); console.log("hello");');
    expect(await one("codex")).toMatchObject({ failed: true, readings: [] });
    install("agy", 'if (all === "login --status") process.exit(0); process.exit(1);');
    expect(await one("agy")).toMatchObject({ failed: true, readings: [] });
  });

  it("does not take an old number of Claude Code for a new one where the user has switched off what it sends", async () => {
    claude({ five_hour: { utilization: 1, resets_at: later(1) } });
    vi.stubEnv("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
    expect(await one("claude")).toMatchObject({ signedIn: true, readings: [], supported: false });
    expect(log("claude")).toEqual(["auth status"]);
  });
});

describe("a form that is not the known one", () => {
  const now = new Date("2030-01-01T12:00:00Z"), soon = "2030-01-03T12:00:00.123456+00:00";
  const read = (parse: typeof claudeQuota, value: unknown) => { let whole = true; const rows = parse(value, now, () => { whole = false; }); return { rows: rows.map(({ window, usedPct, reached, resetsAt }) => [window, usedPct, reached, resetsAt]), whole }; };

  it("gives no number for Claude Code, also for a part of 1", () => {
    const of = (five_hour: unknown) => read(claudeQuota, { rate_limits: { five_hour, seven_day: { utilization: 40, resets_at: null } } });
    const rest = ["seven_day", 40, false, undefined];
    for (const utilization of [0.4, "40", null, -1, NaN, undefined]) expect(of({ utilization, resets_at: soon })).toEqual({ rows: [rest], whole: false });
    expect(of(null)).toEqual({ rows: [rest], whole: true });
    expect(of({ utilization: 0, resets_at: null })).toEqual({ rows: [["five_hour", 0, false, undefined], rest], whole: true });
    expect(of({ utilization: 103, resets_at: 1893672000 })).toEqual({ rows: [["five_hour", 100, false, undefined], rest], whole: true });
    // The higher one, when two places say something about the same week.
    expect(read(claudeQuota, { rate_limits: { seven_day_opus: { utilization: 20 }, model_scoped: [{ display_name: "Opus", utilization: 60 }] } }).rows).toEqual([["seven_day_opus", 60, false, undefined]]);
  });

  it("takes what Grok leaves out for zero only beside a period that is as it should be, and never for a proof of room", () => {
    const end = "2030-01-03T12:00:00Z", of = (config: object) => read(grokQuota, { config });
    expect(of({ currentPeriod: { end } })).toEqual({ rows: [["billing_period", 0, false, "2030-01-03T12:00:00.000Z"]], whole: false });
    for (const config of [{}, { currentPeriod: { end: "2029-01-01T00:00:00Z" } }, { currentPeriod: { end }, creditUsagePercent: null }, { currentPeriod: { end }, prepaidBalance: { val: 500 } }, { monthlyLimit: { val: 100 }, usage: { totalUsed: { val: 3 } } }]) {
      expect(of(config)).toEqual({ rows: [], whole: false });
    }
  });

  it("believes Cursor when it says that all is used", () => {
    expect(read(cursorQuota, { usedPercent: 99.7, resetsAt: soon, status: "limit_reached" }).rows).toEqual([["billing_period", 99.7, true, "2030-01-03T12:00:00.123Z"]]);
    expect(read(cursorQuota, { usedPercent: 10, resetsAt: "tomorrow" }).rows).toEqual([["billing_period", 10, false, undefined]]);
  });
});
