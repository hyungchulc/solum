import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QUIET_MS, TERM_MS } from "./ownGroup.js";
import { askModel, CODEX_OFF } from "./providers.js";
import { QUOTA_PROGRAMS, refreshQuotaStatus } from "./quotaStatus.js";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-starts-")); vi.stubEnv("PATH", dir); vi.stubEnv("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", ""); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

const file = (name: string) => join(dir, name), text = (name: string) => existsSync(file(name)) ? readFileSync(file(name), "utf8") : "";
/** A stand-in that notes with which words it was started. */
function install(name: string, body: string) {
  writeFileSync(file(name), `#!${process.execPath}
    const fs = require("node:fs"), args = process.argv.slice(2), all = args.join(" ");
    fs.appendFileSync(${JSON.stringify(file(`${name}.args`))}, JSON.stringify(args) + "\\n");
    const say = (line) => console.log(JSON.stringify(line)), note = (what) => fs.appendFileSync(${JSON.stringify(file(`${name}.log`))}, what + "\\n");
    ${body}`);
  chmodSync(file(name), 0o755);
}
/** Codex, which says 40% and then does as `end` says. */
const codex = (end = "", start = "") => install("codex", `
  if (all === "login status") process.exit(0);
  if (args[0] === "exec") { fs.readFileSync(0); say({ type: "item.completed", item: { type: "agent_message", text: "Hi" } }); say({ type: "turn.completed" }); process.exit(0); }
  ${start}
  require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const { id } = JSON.parse(line);
    if (id === 1) say({ id, result: {} });
    if (id === 2) say({ id, result: { rateLimits: { limitId: "codex", primary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: ${Math.floor(Date.now() / 1000) + 86_400} } } } });
  }).on("close", () => { note("input closed"); ${end} });`);
const alive = (pid: number) => {
  try { process.kill(pid, 0); } catch { return false; }
  try { return !/ Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return !existsSync("/proc"); }
};
const look = async (signal?: AbortSignal) => (await refreshQuotaStatus(signal, { only: ["codex"] }))[0]!;

it("starts every program with exactly these words, and Codex without its plugins, apps and hooks, as for every other request", async () => {
  codex();
  install("claude", "if (all === 'auth status') process.exit(0); process.exit(1);");
  install("agy", "if (all === 'login --status') process.exit(0); say({ status: 'SUCCESS' });");
  install("grok", "if (all === '--help') { console.log('Commands:\\n  agent   Run'); process.exit(0); } process.exit(1);");
  install("cursor-agent", "if (all === '--version') { console.log('2026.12.18-abc'); process.exit(0); } if (all === '--help') { console.log('Commands:\\n  usage   Show'); process.exit(0); } say({});");
  await refreshQuotaStatus();
  const starts = Object.fromEntries(QUOTA_PROGRAMS.map((name) => [name, text(`${name}.args`).trim().split("\n").map((line) => (JSON.parse(line) as string[]).join(" "))]));
  expect(starts).toEqual({
    codex: ["login status", "app-server --listen stdio:// -c features.shell_tool=false -c features.unified_exec=false -c features.view_image=false -c features.apps=false -c features.plugins=false -c features.hooks=false -c features.multi_agent=false -c features.browser_use=false -c features.computer_use=false -c features.image_generation=false"],
    claude: ["auth status", "-p --input-format stream-json --output-format stream-json --verbose --tools  --strict-mcp-config --setting-sources  --disable-slash-commands --no-session-persistence"],
    agy: ["login --status", "usage --json"],
    grok: ["--help", "agent --no-leader stdio"],
    "cursor-agent": ["--version", "--help", "usage --json"],
  });
  await askModel("codex", { system: "", prompt: "Hi" });
  expect(text("codex.args").trim().split("\n").at(-1)).toContain(CODEX_OFF.map((word) => JSON.stringify(word)).join(","));
});

it("lets a program end by itself after its answer", async () => {
  codex('setTimeout(() => note("tidied up"), 1000);', 'process.on("SIGTERM", () => note("told to end"));');
  expect((await look()).readings).toMatchObject([{ window: "seven_day", usedPct: 40 }]);
  expect(text("codex.log")).toBe("input closed\ntidied up\n");
});

it("ends one that goes on, first in good order and then with all that it has started", async () => {
  codex("setInterval(() => {}, 1000);", `
    process.on("SIGTERM", () => note("told to end"));
    const child = require("node:child_process").spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: "inherit" });
    fs.writeFileSync(${JSON.stringify(file("pids"))}, process.pid + " " + child.pid);`);
  const began = Date.now();
  expect((await look()).readings).toHaveLength(1);
  expect(Date.now() - began).toBeGreaterThanOrEqual(QUIET_MS + TERM_MS);
  expect(text("codex.log")).toBe("input closed\ntold to end\n");
  await vi.waitFor(() => expect(text("pids").split(" ").map(Number).filter(alive)).toEqual([]));
});

it("leaves no process when it is stopped in the middle of a check, and does not wait for one that would go on", async () => {
  install("codex", `if (all === "login status") process.exit(0); fs.writeFileSync(${JSON.stringify(file("pids"))}, String(process.pid)); setInterval(() => {}, 1000);`);
  const stop = new AbortController(), asked = look(stop.signal);
  await vi.waitFor(() => expect(text("pids")).not.toBe(""), 5000);
  const began = Date.now();
  stop.abort();
  expect((await asked).readings).toEqual([]);
  expect(Date.now() - began).toBeLessThan(QUIET_MS);
  await vi.waitFor(() => expect(alive(Number(text("pids")))).toBe(false));
});
