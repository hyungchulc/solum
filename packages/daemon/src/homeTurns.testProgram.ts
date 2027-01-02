import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import type { HomeActive, HomeConversationState, HomeLive } from "@solum/core";
import { ending, removeProgram, runnable } from "../../../scripts/testing/stand-in.mjs";
import { surroundings } from "../../../scripts/testing/stoppable.mjs";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

/** The last one is there only when its program has written all of it. */
const linesOf = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").slice(0, -1) : []);

/** What the slow stand-in says to a message that has these words. The words of the message to answer count, not those of earlier ones. */
export interface Part { when: string; /** Only when it is told this too, such as a line of the work list. */ sees?: string; say?: string[]; /** Waits before this piece until the test lets it go on. */ holdAt?: number; error?: string; /** What the planner says in place of an answer. */ raw?: string; /** The plan of a Task, when the planner is asked for one. */ task?: object; /** The service is out of reach, and with `true` it is certain that nobody got it. */ refused?: true | string; dies?: boolean; /** What the model says when it is asked what this message does with the earlier ones: to which it adds, or which it stops. */ addsTo?: number; stops?: number[] }

const GROK_SWITCHES = ["--no-memory", "--prompt-file <PATH>", "--output-format <FORMAT> [possible values: plain, json, streaming-json]", "--verbatim", "--tools <TOOLS>", "--disallowed-tools <TOOLS>", "--deny <RULE>", "--no-subagents", "--no-plan", "--disable-web-search", "--max-turns <N>", "--sandbox <PROFILE>", "--permission-mode <MODE>", "--effort <LEVEL>", "--model <MODEL>"];
const grokHelp = (...more: string[]) => `Usage: grok [OPTIONS] [PROMPT] [COMMAND]\n\nCommands:\n${["login", "logout", "models", ...more].map((name) => `  ${name}  Does it\n`).join("")}\nOptions:\n${GROK_SWITCHES.map((name) => `      ${name}  Does it\n`).join("")}`;
/** What each program says of itself when Solum looks at it. */
const SELF: Record<string, { version: string; help?: string }> = {
  claude: { version: "2.1.300 (Claude Code)", help: 'Options:\n  --permission-mode <mode>  Permission mode (choices: "auto", "bypassPermissions", "dontAsk")\n  --model <model>  Model, or an alias such as \'opus\', \'sonnet\' or \'haiku\'\n  --input-format <format>  Input format (choices: "text", "stream-json")\n' },
  codex: { version: "codex-cli 0.190.0" },
  agy: { version: "1.9.0" },
  grok: { version: "grok 1.0.122 (abc1234) [stable]", help: grokHelp() },
  "cursor-agent": { version: "grok 2.0.31 (def5678, public 1.0.122) [unified]", help: grokHelp("whoami") },
  opencode: { version: "opencode v2.2.6" },
  // Only looked at, to see that it is there. It answers over HTTP.
  ollama: { version: "ollama version is 0.12.0" },
};
/** The programs that a desk can have, as the models that answer. */
export const ENGINES = ["claude", "codex", "agy", "grok", "cursor-agent", "opencode/deepseek-v4.1-flash-free"];

/**
 * A workspace with a real solumd and a slow program in the place of Claude, or of another one. It writes piece by piece as that does,
 * writes down what it got, and stops where a test wants to look.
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
const fs = require("node:fs"), name = ${JSON.stringify(name)}, args = process.argv.slice(2), dir = ${JSON.stringify(this.dir)};
if (args.includes("--version")) { console.log(${JSON.stringify(SELF[name]!.version)}); process.exit(0); }
if (args[0] === "--help") { console.log(${JSON.stringify(SELF[name]!.help ?? "")}); process.exit(0); }
if (["auth", "login", "models", "whoami"].includes(args[0])) { console.log(args[0] === "whoami" ? '{"isAuthenticated":true}' : "You are logged in with user@example.com"); process.exit(0); }
// Claude gets the instructions in a file, and the others in front of the prompt.
const all = fs.existsSync("prompt.txt") ? fs.readFileSync("prompt.txt", "utf8") : fs.readFileSync(0, "utf8"), blocks = args.includes("--input-format") && name === "claude" ? JSON.parse(all).message.content : undefined;
const whole = name === "agy" ? JSON.parse(all).message.content : blocks ? blocks[0].text : all, pictures = (blocks ?? []).slice(1).map(({ source }) => source.data);
const at = name === "claude" ? -2 : Math.max(...['{"question"', '{"earlier"'].map((start) => whole.lastIndexOf("\\n\\n" + start)));
const input = whole.slice(at + 2), system = name === "claude" ? fs.readFileSync("instructions.txt", "utf8") : whole.slice(0, Math.max(0, at)), plans = input.startsWith('{"question"');
const line = (value) => fs.writeSync(1, JSON.stringify(value) + "\\n"), wait = (ms) => new Promise((next) => setTimeout(next, ms)), usage = { input_tokens: 10, output_tokens: 5 };
const shown = args.includes("--include-partial-messages");
const voice = {
  claude: {
    begin: () => { line({ type: "system", subtype: "init", tools: [] }); if (shown) line({ type: "stream_event", event: { type: "message_start" } }); },
    piece: (text) => { if (shown) line({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } }); },
    end: (text) => line({ type: "result", subtype: "success", is_error: false, result: text, usage, total_cost_usd: 0.01 }),
    fail: (error) => line({ type: "result", is_error: true, result: error, api_error_status: 500 }),
  },
  // It writes nothing of its answer before it has all of it.
  codex: {
    begin: () => { line({ type: "thread.started", thread_id: "t" }); line({ type: "turn.started" }); },
    end: (text) => { line({ type: "item.completed", item: { id: "1", type: "agent_message", text } }); line({ type: "turn.completed", usage }); },
    fail: (message) => line({ type: "turn.failed", error: { message } }),
  },
  agy: {
    begin: () => line({ event: "init", init: { tools: [] } }),
    piece: (text_delta) => line({ event: "step_update", step_update: { step_type: "agent_response", step_index: 0, text_delta } }),
    end: (response) => line({ event: "result", result: { status: "SUCCESS", response, usage } }),
    fail: (error) => line({ event: "result", result: { status: "ERROR", error } }),
  },
  grok: {
    piece: (data) => line({ type: "text", data }),
    end: () => line({ type: "end", stopReason: "end_turn", usage }),
    fail: (message) => line({ type: "error", message }),
  },
  opencode: {
    begin: () => line({ type: "step_start", part: {} }),
    piece: (text) => line({ type: "text", part: { id: "p", type: "text", text } }),
    end: () => line({ type: "step_finish", part: { reason: "stop", cost: 0, tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } } } }),
    fail: (message) => line({ type: "error", error: { type: "unknown", message } }),
  },
}[name === "cursor-agent" ? "grok" : name];
const only = (value) => { voice.begin?.(); voice.piece?.(JSON.stringify(value)); voice.end(JSON.stringify(value)); process.exit(0); };
const asked = plans ? JSON.parse(input).question : input.split("The message to answer:\\n").at(-1);
const judged = input.startsWith('{"earlier"') ? JSON.parse(input) : undefined;
// Whether a call of a tool that is allowed for good is what the user has asked for.
if (judged?.call) only({ fits: true });
if (judged) {
  const part = JSON.parse(fs.readFileSync(dir + "/play.json", "utf8")).find((one) => judged.last.includes(one.when));
  fs.appendFileSync(dir + "/judged.jsonl", input + "\\n");
  only(part?.stops ? { stops: part.stops } : { adds_to: part?.addsTo ?? 0 });
}
fs.appendFileSync(dir + "/runs.jsonl", JSON.stringify({ program: name, pid: process.pid, plans, asked, input, system, pictures, args, locked: args.includes("--tools"), shown }) + "\\n");
const part = JSON.parse(fs.readFileSync(dir + "/play.json", "utf8")).find((one) => asked.includes(one.when) && (!one.sees || (plans ? system : system + input).includes(one.sees))) ?? { say: ["Fine."] };
if (plans && JSON.parse(input).offer?.tool === "plan_task") only(part.task ?? { done: true });
const held = async (index) => {
  if (part.holdAt !== index) return;
  fs.appendFileSync(dir + "/held", part.when + "\\n");
  while (!fs.existsSync(dir + "/go") && !fs.existsSync(dir + "/go." + encodeURIComponent(part.when))) { if (!fs.existsSync(dir + "/play.json")) process.exit(0); await wait(10); }
};
(async () => {
  if (part.refused) { await held(0); line({ type: "result", is_error: true, result: part.refused === true ? "API Error: Unable to connect to API (ENOTFOUND)" : part.refused }); process.exit(1); }
  voice.begin?.();
  const say = part.say ?? ["Fine."], raw = plans && part.raw, coded = plans && !raw;
  const pieces = raw ? [raw] : coded ? say.map((text, index) => (index ? "" : '{"answer":"') + JSON.stringify(text).slice(1, -1) + (index === say.length - 1 ? '"}' : "")) : say;
  for (const [index, text] of pieces.entries()) {
    await held(index);
    voice.piece?.(text);
  }
  if (part.dies) process.exit(3);
  if (part.error) voice.fail(part.error); else voice.end(pieces.join(""));
})();`);
    runnable(file);
  }

  without(name: string) { removeProgram(path.join(this.dir, "bin", name + ending)); }

  play(parts: Part[]) { writeFileSync(path.join(this.dir, "play.json"), JSON.stringify(parts)); }
  /** Lets everything that waits go on, now and from now on, or only the part with these words. */
  go(when?: string) { writeFileSync(path.join(this.dir, when === undefined ? "go" : "go." + encodeURIComponent(when)), ""); }
  hold() { rmSync(path.join(this.dir, "go"), { force: true }); }
  runs() {
    const file = path.join(this.dir, "runs.jsonl");
    return linesOf(file).map((line) => JSON.parse(line) as { program: string; pid: number; plans: boolean; asked: string; input: string; system: string; /** In Base64. */ pictures: string[]; args: string[]; locked: boolean; shown: boolean });
  }
  /** What was asked about messages that wait. */
  judged() {
    const file = path.join(this.dir, "judged.jsonl");
    return linesOf(file).map((line) => JSON.parse(line) as { earlier: { number: number; message: string }[]; last: string });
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
    // A message that waited can have started its program at the last moment. It ends when what it plays is gone. Windows gives a folder away
    // only when nobody has anything in it open, and this process has to go on meanwhile, because it can be the one that has.
    // Windows can also hold a file of a program that has just ended for a moment. The folder is temporary, so a retry that still fails is no reason to fail the test.
    try { await rm(this.dir, { recursive: true, force: true, maxRetries: 20 }); }
    catch (error) { if (!["EPERM", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error; }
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
  /** What is answered now and what has no answer, the one that began first in front. */
  async running(): Promise<HomeActive[]> { const { active, beside = [] } = await this.state(); return [...beside, ...(active ? [active] : [])]; }
  async turns() { return (await this.state()).turns.map(({ message, reply, unfinished }) => [message, reply, ...(unfinished ? [unfinished] : [])]); }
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
  /** Asks one that is slow, and waits until its first words are there. */
  async slow({ when, say }: Part, more?: Parameters<HomeDesk["ask"]>[1]) {
    const { reply } = await this.ask(when, more), { id } = await until(async () => (await this.running()).find(({ message, partial }) => message === when && partial === say![0]));
    return { reply, id };
  }

  /** A service of the user with one tool, which is asked about each time or allowed for good. Gives what a message needs to use it. */
  async service(name: string, mode: "ask" | "free" = "ask") {
    const file = path.join(this.dir, "service.mjs");
    writeFileSync(file, `import readline from "node:readline"; import fs from "node:fs";
for await (const line of readline.createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line), say = (result) => console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
  if (method === "initialize") say({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "t", version: "1" } });
  else if (method === "tools/list") say({ tools: [{ name: ${JSON.stringify(name)}, description: "Does it.", inputSchema: { type: "object" } }] });
  else if (method === "tools/call") { fs.appendFileSync(${JSON.stringify(path.join(this.dir, "calls.jsonl"))}, JSON.stringify(params.arguments) + "\\n"); say({ content: [{ type: "text", text: "Done" }] }); }
  else if (id !== undefined) console.log(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } }));
}`);
    const { server } = (await this.send("POST", "/api/mcp/servers", { name: "Service", command: `"${process.execPath}" "${file}"` })).data, { digest } = server.tools[0];
    if (mode === "ask") await this.send("PATCH", `/api/mcp/servers/${server.id}`, { tool: name, digest, mode });
    else this.ctx!.mcpServers.allow(server.id, { name, digest }, "free", true, { reach: "any" });
    return { tools: "claude", toolsGrant: this.ctx!.mcpServers.grants().chat };
  }
  /** What the service was asked to do. */
  calls() { return linesOf(path.join(this.dir, "calls.jsonl")).map((line) => JSON.parse(line) as unknown); }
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
