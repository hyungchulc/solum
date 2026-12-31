import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import type { HomeConversationState, HomeLive } from "@solum/core";
import { runnable } from "../../../scripts/testing/stand-in.mjs";
import { surroundings } from "../../../scripts/testing/stoppable.mjs";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

/** What the slow stand-in says to a message that has these words. The words of the message to answer count, not those of earlier ones. */
export interface Part { when: string; say?: string[]; /** Waits before this piece until the test lets it go on. */ holdAt?: number; error?: string; /** What the planner says in place of an answer. */ raw?: string; /** The plan of a Task, when the planner is asked for one. */ task?: object; /** The service is out of reach, and with `true` it is certain that nobody got it. */ refused?: true | string; dies?: boolean; /** What the model says when it is asked to which earlier message this one adds. */ addsTo?: number }

/**
 * A workspace with a real solumd and a slow program in the place of Claude. It writes piece by piece as Claude does, writes down what
 * it got, and stops where a test wants to look.
 */
export class HomeDesk {
  readonly dir = mkdtempSync(path.join(tmpdir(), "solum-home-turns-"));
  readonly workspace = path.join(this.dir, "workspace");
  ctx?: SolumContext;
  child?: ChildProcess;
  private server?: http.Server;
  private port = 0;
  key = "";

  constructor() {
    mkdirSync(path.join(this.dir, "bin"));
    this.play([]);
    this.program("claude");
  }

  program(name: string) {
    const file = path.join(this.dir, "bin", name);
    writeFileSync(file, `#!${process.execPath}
const fs = require("node:fs"), args = process.argv.slice(2), dir = ${JSON.stringify(this.dir)};
if (args[0] === "--version") { console.log("2.1.300 (Claude Code)"); process.exit(0); }
if (args[0] === "--help") { console.log('Options:\\n  --permission-mode <mode>  Permission mode (choices: "auto", "bypassPermissions", "dontAsk")\\n  --model <model>  Model\\n'); process.exit(0); }
if (args[0] === "auth") process.exit(0);
const input = fs.readFileSync(0, "utf8"), system = fs.readFileSync("instructions.txt", "utf8"), plans = input.startsWith('{"question"');
const asked = plans ? JSON.parse(input).question : input.split("The message to answer:\\n").at(-1);
const judged = input.startsWith('{"earlier"') && JSON.parse(input);
if (judged) {
  const part = JSON.parse(fs.readFileSync(dir + "/play.json", "utf8")).find((one) => judged.last.includes(one.when));
  fs.appendFileSync(dir + "/judged.jsonl", input + "\\n");
  console.log(JSON.stringify({ type: "result", is_error: false, result: JSON.stringify({ adds_to: part?.addsTo ?? 0 }), usage: { input_tokens: 5, output_tokens: 2 } }));
  process.exit(0);
}
fs.appendFileSync(dir + "/runs.jsonl", JSON.stringify({ program: ${JSON.stringify(name)}, pid: process.pid, plans, asked, input, system, locked: args.includes("--tools"), shown: args.includes("--include-partial-messages") }) + "\\n");
const part = JSON.parse(fs.readFileSync(dir + "/play.json", "utf8")).find((one) => asked.includes(one.when)) ?? { say: ["Fine."] };
if (plans && JSON.parse(input).offer?.tool === "plan_task") { console.log(JSON.stringify({ type: "result", is_error: false, result: JSON.stringify(part.task ?? { done: true }), usage: { input_tokens: 5, output_tokens: 2 } })); process.exit(0); }
const line = (value) => fs.writeSync(1, JSON.stringify(value) + "\\n"), wait = (ms) => new Promise((next) => setTimeout(next, ms));
(async () => {
  if (part.refused) { line({ type: "result", is_error: true, result: part.refused === true ? "API Error: Unable to connect to API (ENOTFOUND)" : part.refused }); process.exit(1); }
  line({ type: "system", subtype: "init", tools: [] });
  const say = part.say ?? ["Fine."], raw = plans && part.raw, coded = plans && !raw;
  const pieces = raw ? [raw] : coded ? say.map((text, index) => (index ? "" : '{"answer":"') + JSON.stringify(text).slice(1, -1) + (index === say.length - 1 ? '"}' : "")) : say;
  if (args.includes("--include-partial-messages")) line({ type: "stream_event", event: { type: "message_start" } });
  for (const [index, text] of pieces.entries()) {
    if (part.holdAt === index) { fs.appendFileSync(dir + "/held", part.when + "\\n"); while (!fs.existsSync(dir + "/go")) await wait(10); }
    if (args.includes("--include-partial-messages")) line({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
  }
  if (part.dies) process.exit(3);
  line(part.error ? { type: "result", is_error: true, result: part.error, api_error_status: 500 } : { type: "result", is_error: false, result: pieces.join(""), usage: { input_tokens: 10, output_tokens: 5 }, total_cost_usd: 0.01 });
})();`);
    runnable(file);
  }

  play(parts: Part[]) { writeFileSync(path.join(this.dir, "play.json"), JSON.stringify(parts)); }
  /** Lets everything that waits go on, now and from now on. */
  go() { writeFileSync(path.join(this.dir, "go"), ""); }
  hold() { rmSync(path.join(this.dir, "go"), { force: true }); }
  runs() {
    const file = path.join(this.dir, "runs.jsonl");
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { program: string; pid: number; plans: boolean; asked: string; input: string; system: string; locked: boolean; shown: boolean }) : [];
  }
  /** What was asked about messages that wait. */
  judged() {
    const file = path.join(this.dir, "judged.jsonl");
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { earlier: { number: number; message: string }[]; last: string }) : [];
  }
  /** Which messages a program has got to answer. */
  asked() { return this.runs().map(({ asked }) => asked); }
  log(text: string) { appendFileSync(path.join(this.dir, "log.txt"), text); }
  get env() { return { ...surroundings, PATH: path.join(this.dir, "bin"), HOME: this.dir, USERPROFILE: this.dir, TMPDIR: this.dir, TEMP: this.dir, OLLAMA_HOST: "127.0.0.1:9" }; }

  /** In this process. PATH has to be stubbed. */
  async open() {
    this.ctx = await createSolumContext({ workspaceDir: this.workspace, port: 0, seedDemo: false, cliPlace: { home: this.dir, env: { PATH: this.env.PATH } } });
    // This computer may have no network where the tests run.
    Object.assign(this.ctx.chatQueue, { network: () => "10.0.0.2" });
    this.server = createSolumServer(this.ctx);
    this.port = await new Promise((resolve) => this.server!.listen(0, "127.0.0.1", () => resolve((this.server!.address() as { port: number }).port)));
    this.key = this.ctx.workspaceKey;
  }

  /** A solumd of its own, that can be killed. */
  async start() {
    // Below the numbers that a system gives to connections by itself. In those, another test can have the same one at that moment.
    this.port = 12_000 + Math.floor(Math.random() * 20_000);
    const child = this.child = spawn(process.execPath, ["--no-warnings", "--import", "tsx", "src/server.ts"], { cwd: path.join(import.meta.dirname, ".."), env: { ...this.env, SOLUM_PORT: String(this.port), SOLUM_WORKSPACE_DIR: this.workspace }, stdio: ["ignore", "ignore", "pipe"] });
    child.stderr!.on("data", (chunk) => this.log(String(chunk)));
    await until(async () => {
      if (child.exitCode !== null) throw new Error("solumd has ended: " + readFileSync(path.join(this.dir, "log.txt"), "utf8"));
      const { data } = await this.send("GET", "/api/bootstrap").catch(() => ({ data: undefined }));
      return data && (this.key = data.workspaceKey);
    }, 40_000);
  }
  async kill() {
    const ended = new Promise((resolve) => this.child!.once("exit", resolve));
    this.child!.kill("SIGKILL");
    await ended;
    // A crash leaves the programs, and they end with their answer.
    for (const { pid } of this.runs()) try { process.kill(pid, "SIGKILL"); } catch { /* It is over. */ }
  }
  async close() {
    this.ctx?.closing?.abort();
    this.go();
    if (this.child && this.child.exitCode === null && this.child.signalCode === null) await this.kill();
    if (this.server) { this.server.closeAllConnections(); await new Promise((resolve) => this.server!.close(resolve)); this.server = undefined; }
    await new Promise((resolve) => setTimeout(resolve, 50));
    this.ctx?.db.close();
    // A message that waited can have started its program at the last moment. Windows gives a folder away only when nobody has anything in it
    // open, and this process has to go on meanwhile, because it can be the one that has.
    try { await rm(this.dir, { recursive: true, force: true, maxRetries: 8 }); } catch (error) {
      const { execFileSync } = await import("node:child_process"), { readdirSync } = await import("node:fs");
      const left = readdirSync(this.dir, { recursive: true });
      const all = execFileSync("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $($_.CreationDate) $($_.CommandLine)\" }"], { encoding: "utf8", maxBuffer: 1 << 26 });
      console.error("STUCK", String(error), "me", process.pid, "left", JSON.stringify(left), "runs", JSON.stringify(this.runs().map(({ pid, asked }) => [pid, asked])), "\n" + all.split("\n").filter((line) => /node|claude|solum/i.test(line)).map((line) => "PROC " + line.slice(0, 400)).join("\n"), "\nHANDLES", (process as any).getActiveResourcesInfo().join(" "));
      throw error;
    }
  }

  send(method: string, route: string, body?: unknown, signal?: AbortSignal): Promise<{ status: number; data: any }> {
    const text = body === undefined ? undefined : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: this.port, path: route, method, signal, headers: { "X-Solum-Request": "1", ...(this.key && { "X-Solum-Workspace": this.key }), ...(text && { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(text)) }) } }, (res) => {
        let raw = "";
        res.setEncoding("utf8").on("data", (chunk) => { raw += chunk; }).on("end", () => resolve({ status: res.statusCode!, data: raw ? JSON.parse(raw) : undefined }));
      });
      req.on("error", reject);
      req.end(text);
    });
  }
  async state(): Promise<HomeConversationState> { return (await this.send("GET", "/api/home/conversation")).data; }
  async live(turn: string, after = 0): Promise<HomeLive> { return (await this.send("GET", `/api/home/live?turn=${turn}&after=${after}`)).data; }
  /** Writes the draft and sends it, as the app does. The answer of the request comes when the turn is over. */
  async ask(message: string, more: { onDevice?: boolean; modelId?: string; effort?: string; attachmentIds?: string[]; web?: string; tools?: string; toolsGrant?: string } = {}) {
    const { modelId = "claude", onDevice = false, attachmentIds = [], effort } = more, { draft } = await this.state();
    const saved = await this.send("PATCH", "/api/home/draft", { value: message, onDevice, modelId, effort: effort ?? null, attachmentIds, expectedRevision: draft.revision });
    if (saved.status !== 200) throw new Error(JSON.stringify(saved.data));
    const reply = this.send("POST", "/api/home/ask", { message, attachmentIds, expectedRevision: saved.data.draft.revision, ...more, modelId, onDevice });
    void reply.catch(() => {});
    return { reply };
  }
}

export async function until<T>(what: () => Promise<T> | T, ms = 10_000): Promise<Exclude<T, false | null | undefined | "" | 0>> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await what();
    if (found) return found as Exclude<T, false | null | undefined | "" | 0>;
    if (Date.now() > end) throw new Error(`It did not come: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}
