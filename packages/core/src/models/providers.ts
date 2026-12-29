import { spawn } from "node:child_process";
import { access, constants, mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import type { ModelProviderInfo } from "../types.js";
import { inEnglish, reasonOf, told, withText } from "../texts.js";
import { afterAnswer, claudeLimits, codexLimits, hitLimit, limitText, type LimitReading } from "./limits.js";
import { OPENCODE_CONFIG, OPENCODE_MODELS, OPENCODE_NOTES, openCodeEnv } from "./openCode.js";
import type { SentPlace } from "./sentLog.js";

export interface ModelRequest {
  /** Standing instructions. */
  system: string;
  prompt: string;
  /** How long to think before answering. Models in Ollama have no such choice. Missing leaves it to the provider. */
  effort?: "low" | "medium" | "high";
  /** Lets the model search the web and use nothing else. What it searches for can hold any part of the request, so nothing private may be in it. */
  web?: boolean;
}

export interface ModelAnswer {
  text: string;
  /** As reported by the provider. Missing when it reports nothing. */
  usage?: { inputTokens: number; cachedInputTokens: number; outputTokens: number; costUsd?: number };
  /** What it has searched the web for. */
  searched?: string[];
  /** What the program said about its limits on the way. */
  limits?: LimitReading[];
}

/** A model that could not answer. The message is written for the user. */
export class ModelError extends Error {
  /** It is certain that nobody got the request: the program never started, or nobody took the connection. */
  unsent?: true;
  /** What the program said about its limits before it gave up. */
  limits?: LimitReading[];

  constructor(message: string, readonly kind: "failed" | "limit" | "timeout" | "stopped" = "failed") {
    super(message);
  }
}

/** Commands report a used-up limit only in words. */
const LIMIT_REPORT = /\b(rate|usage|session|weekly|daily|monthly|5-hour|spend(ing)?) limit|limit reached|hit your [\w -]*limit|quota|too many requests|\b429\b/i;

interface CliProvider {
  name: string;
  args: string[];
  /** Whether the instructions go in SYSTEM_FILE. Arguments are limited in length and visible to other programs. */
  systemFile?: boolean;
  /** Other files that it needs in its folder. Nothing of a request goes in them. */
  files?: Record<string, string>;
  /** Empty when the level depends on the model in a way that Solum cannot know. */
  effort(level: string): string[];
  /** For a program that serves several models. Without it, the program answers with the one that is set there. */
  model?(model: string): string[];
  /** Asks the command itself whether an account is signed in. It exits with 0 when one is. Missing when it needs none. */
  signInStatus?: string[];
  input(request: ModelRequest): string;
  /** Used where the user has not set the variable. */
  env?: Record<string, string>;
  /** Variables of the user that the program must not see, and what it gets instead, whatever the user has set. */
  sealed?: { drop: RegExp; env(cwd: string): Record<string, string> };
  /**
   * What is different for a search of the web. `words` tells what an event of the output searched for, or that
   * it did something that is not known to be harmless. That comes too late to prevent it, which is up to `args`.
   * Missing when it cannot search.
   */
  web?: { args(args: string[]): string[]; words(event: Json): (string | typeof OTHER_TOOL)[] };
  /** Throws a ModelError when the output reports a failure. Returns null when it holds no answer. */
  parse(stdout: string): ModelAnswer | null;
  /** What the output says about limits. A form that is not known gives nothing. `began` is when the command was started. */
  limits(events: Json[], began: Date, now: Date): LimitReading[];
}

const SYSTEM_FILE = "instructions.txt";
const OTHER_TOOL = Symbol();

type Json = Record<string, any>;

function parseJson(text: string): Json | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" ? (value as Json | null) : null;
  } catch {
    return null;
  }
}

const eventsOf = (stdout: string) => stdout.split("\n").flatMap((line) => parseJson(line) ?? []);

const count = (value: unknown) => (typeof value === "number" && value > 0 ? value : 0);

// Notes and captures in a prompt can hold text written by others. Each command therefore runs without tools, without
// the user's own agent setup and in an empty folder, so that text can shape an answer but cannot act.
const CLI_PROVIDERS: Record<string, CliProvider> = {
  claude: {
    name: "Claude",
    systemFile: true,
    args: [
      // Only this output has the events about limits. It needs --verbose.
      "-p", "--output-format", "stream-json", "--verbose", "--system-prompt-file", SYSTEM_FILE,
      "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--disable-slash-commands",
      "--permission-mode", "dontAsk", "--no-session-persistence",
    ],
    effort: (level) => ["--effort", level],
    signInStatus: ["auth", "status"],
    input: ({ prompt }) => prompt,
    web: {
      args: (args) => [
        ...args.map((arg, index) => (args[index - 1] === "--tools" ? "WebSearch" : arg)), "--allowedTools", "WebSearch",
      ],
      words: ({ message }) => (!Array.isArray(message?.content) ? [] : message.content.flatMap((part: Json) =>
        ["text", "thinking", "redacted_thinking", "tool_result"].includes(part?.type) ? []
          : part?.type === "tool_use" && part.name === "WebSearch" ? [String(part.input?.query ?? "")] : [OTHER_TOOL])),
    },
    // The default keeps retrying for minutes, also when the sign-in is wrong.
    env: { CLAUDE_CODE_MAX_RETRIES: "2" },
    parse(stdout) {
      const result = parseJson(stdout) ?? eventsOf(stdout).findLast(({ type }) => type === "result");
      if (typeof result?.result !== "string") return null;
      // Failures such as a missing sign-in or a rate limit arrive as the result text.
      if (result.is_error) throw new ModelError(result.result);
      const usage = result.usage;
      return {
        text: result.result,
        ...(usage && {
          usage: {
            inputTokens: count(usage.input_tokens) + count(usage.cache_creation_input_tokens) + count(usage.cache_read_input_tokens),
            cachedInputTokens: count(usage.cache_read_input_tokens),
            outputTokens: count(usage.output_tokens),
            ...(typeof result.total_cost_usd === "number" && { costUsd: result.total_cost_usd }),
          },
        }),
      };
    },
    limits: (events, _began, now) => claudeLimits(events, now),
  },
  codex: {
    name: "Codex",
    args: [
      "exec", "--json", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules",
      "--sandbox", "read-only", "-c", 'web_search="disabled"',
      // Codex has no single switch for its tools. What a newer version adds still meets the read-only sandbox.
      ...["shell_tool", "unified_exec", "view_image", "apps", "plugins", "hooks", "multi_agent", "browser_use",
        "computer_use", "image_generation"].flatMap((feature) => ["-c", `features.${feature}=false`]),
      "-",
    ],
    effort: (level) => ["-c", `model_reasoning_effort="${level}"`],
    signInStatus: ["login", "status"],
    input: ({ system, prompt }) => `${system}\n\n${prompt}`,
    web: {
      args: (args) => args.map((arg) => (arg === 'web_search="disabled"' ? 'web_search="live"' : arg)),
      words: ({ type, item }) => (!String(type).startsWith("item.") || ["agent_message", "reasoning", "todo_list", "error"].includes(item?.type) ? []
        : item?.type !== "web_search" ? [OTHER_TOOL] : type === "item.completed" ? [String(item.query ?? "")] : []),
    },
    parse(stdout) {
      const events = eventsOf(stdout);
      const done = events.findLast((event) => event.type === "turn.completed");
      const text = events.findLast((event) => event.type === "item.completed" && event.item?.type === "agent_message")?.item.text;
      if (done && typeof text === "string") {
        return {
          text,
          ...(done.usage && {
            usage: {
              inputTokens: count(done.usage.input_tokens),
              cachedInputTokens: count(done.usage.cached_input_tokens),
              outputTokens: count(done.usage.output_tokens),
            },
          }),
        };
      }
      const failed = events.findLast((event) => event.type === "turn.failed")?.error?.message
        ?? events.findLast((event) => event.type === "error")?.message;
      if (failed) throw new ModelError(String(failed));
      return null;
    },
    limits: codexLimits,
  },
  // Version 2. Version 1 knows no --standalone and stops there, before it reads the message.
  opencode: {
    name: "OpenCode",
    // A private server, and not the one in the background with the user's own setup. A title that is given is not asked from a model.
    args: ["run", "--standalone", "--format", "json", "--title", "Solum", "--agent", "solum"],
    files: { "config/opencode.json": OPENCODE_CONFIG },
    effort: () => [],
    model: (model) => ["--model", `opencode/${model}`],
    input: ({ system, prompt }) => `${system}\n\n${prompt}`,
    sealed: { drop: /^(OPENCODE|OTEL)_/i, env: openCodeEnv },
    parse(stdout) {
      const events = eventsOf(stdout), parts = (type: string) => events.flatMap((event) => (event.type === type && event.part ? [event.part as Json] : []));
      if (parts("tool_use").length !== events.filter(({ type }) => type === "tool_use").length || !parts("tool_use").every(madeUp)) {
        throw told(ModelError, "It used a tool although it has none here, so its answer was thrown away.");
      }
      const failed = events.findLast(({ type }) => type === "error")?.error;
      if (failed) {
        // Its words for a limit offer paid plans. What `limits` reads says it without them.
        if (OPENCODE_LIMITS.has(failed.type) || typeof failed.message !== "string") return null;
        throw new ModelError(failed.message);
      }
      // Something new there, like work that goes on in the background, can be a tool under another name.
      if (stdout.split("\n").some((line) => line.trim() && !OPENCODE_EVENTS.has(parseJson(line)?.type))) {
        throw told(ModelError, "It reported something that Solum does not know, so its answer was thrown away.");
      }
      const steps = parts("step_finish").flatMap(({ tokens, cost }) => (tokens && typeof tokens === "object" ? [{ tokens: tokens as Json, cost }] : []));
      const sum = (of: (tokens: Json) => number) => steps.reduce((all, { tokens }) => all + of(tokens), 0);
      const cached = sum(({ cache }) => count(cache?.read));
      return {
        // A later event of the same part holds only what the one before it did not.
        text: parts("text").map(({ text }) => (typeof text === "string" ? text : "")).join(""),
        ...(steps.length && {
          usage: {
            inputTokens: sum(({ input, cache }) => count(input) + count(cache?.write)) + cached,
            cachedInputTokens: cached,
            outputTokens: sum(({ output, reasoning }) => count(output) + count(reasoning)),
            ...(steps.every(({ cost }) => typeof cost === "number") && { costUsd: steps.reduce((all, { cost }) => all + count(cost), 0) }),
          },
        }),
      };
    },
    // It says that a limit was reached, and neither how much is used nor when it resets.
    limits: (events) => (events.some(({ type, error }) => (type === "error" || type === "retry") && OPENCODE_LIMITS.has(error?.type)) ? [{ reached: true }] : []),
  },
};

const OPENCODE = "opencode";
const OPENCODE_LIMITS = new Set(["provider.free-limit", "provider.go-active", "provider.quota", "provider.rate-limit"]);
const OPENCODE_EVENTS = new Set<unknown>(["step_start", "step_finish", "text", "reasoning", "retry", "tool_use", "error"]);
/** A model can call a tool that it does not have. Only in these words does OpenCode say that nothing ran. Any other error can come from one that did. */
const madeUp = ({ state }: Json) => state?.status === "error"
  && /^(No tool named "|Tool is not available for this request|Tools are not available for this request)/.test(String(state.error));

/** Commands Solum can find but does not ask, and why. What was read about them is in docs/research/cli-programs.md. */
const UNSUPPORTED = {
  grok: { name: "Grok", why: "Installed, but Solum does not ask it yet: a message that names a file with @ makes it read that file, and no documented switch prevents that." },
  agy: { name: "Antigravity", why: "Installed, but Solum does not ask it yet: it has no documented switch that turns off all of its tools, your rules and your hooks." },
  "cursor-agent": { name: "Cursor", why: "Installed, but Solum does not ask it yet: no documented way was found to run it locked down, without your plugins and hooks." },
} as const;

interface Runner {
  command: string;
  cli: CliProvider;
  /** Which of its models. */
  model?: string;
}

/** The program that answers for a model id. Of OpenCode only the models whose terms are known. */
function runnerOf(modelId: string): Runner | undefined {
  const [command, model] = modelId.startsWith(`${OPENCODE}/`) ? [OPENCODE, modelId.slice(OPENCODE.length + 1)] : [modelId, undefined];
  if (model !== undefined ? !Object.hasOwn(OPENCODE_MODELS, model) : command === OPENCODE || !Object.hasOwn(CLI_PROVIDERS, command)) return undefined;
  return { command, cli: CLI_PROVIDERS[command]!, ...(model !== undefined && { model }) };
}

export async function findExecutable(command: string): Promise<string | undefined> {
  const extensions = process.platform === "win32"
    ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    for (const ext of extensions) {
      const path = join(dir, command + ext);
      try {
        await access(path, constants.X_OK);
        if ((await stat(path)).isFile()) return path;
      } catch {
        // Continue to later PATH entries.
      }
    }
  }
  return undefined;
}

export interface CallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Throws when the request may not go out any more. Asked right before that, after everything that takes time. */
  check?: () => void;
}

/** Far more than an answer with all its events. A program that never stops writing would otherwise fill the memory. */
const MAX_OUTPUT = 20_000_000;

function environment({ env, sealed }: CliProvider, cwd: string): NodeJS.ProcessEnv {
  const all = { ...env, ...process.env };
  if (!sealed) return all;
  return { ...Object.fromEntries(Object.entries(all).filter(([name]) => !sealed.drop.test(name))), ...sealed.env(cwd) };
}

/** How long a stopped program has to end by itself. OpenCode gives its own server three seconds of them. */
const STOP_MS = 5000;
/** Programs run in a group of their own, so that what they have started can be ended with them. They would outlive Solum without this. */
const GROUPS = process.platform !== "win32";
const running = new Set<() => void>();
process.on("exit", () => { for (const kill of running) kill(); });

interface Run {
  cwd: string;
  env: NodeJS.ProcessEnv;
  input: string;
  signal: AbortSignal;
  /** Gets the output while it comes. An error from here stops the program. */
  read(chunk: string): void;
}

/** Runs a program to its end. Also when it was stopped, nothing of it writes into its folder any more once this returns. */
function runProgram(path: string, args: string[], { cwd, env, input, signal, read }: Run): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(path, args, { cwd, stdio: "pipe", windowsHide: true, env, detached: GROUPS });
    let failed: Error | undefined, stderr = "", late: NodeJS.Timeout | undefined;
    const kill = () => {
      try {
        if (GROUPS && child.pid) process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL");
      } catch { /* Nothing of it is left. */ }
    };
    const stop = (error: Error) => {
      if (failed) return;
      failed = error;
      // First only the program itself, because it ends in good order what it has started.
      child.kill();
      late = setTimeout(sweep, STOP_MS);
    };
    const sweep = () => {
      kill();
      // What has left the group could keep them open for ever.
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const aborted = () => stop(new Error("It was stopped."));
    running.add(kill);
    const done = () => { clearTimeout(late); running.delete(kill); signal.removeEventListener("abort", aborted); };
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (failed) return;
      try { read(chunk); } catch (error) { stop(error as Error); }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-2000); });
    child.on("error", (error) => {
      if (child.pid !== undefined) return stop(error);
      done();
      reject(Object.assign(error, { unsent: true }));
    });
    child.on("exit", () => { if (failed) sweep(); });
    child.on("close", (code) => {
      done();
      if (failed) reject(failed); else resolve({ code, stderr });
    });
    // A command that exits before reading its input closes the pipe. Its exit code says why.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    signal.addEventListener("abort", aborted, { once: true });
  });
}

const RUN_FOLDER = "solum-model-";

function isRunning(pid: number): boolean {
  try { return process.kill(pid, 0); } catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

/** Removes the folders of a Solum that was ended in the middle of a request. They can hold rules of the user and logs of the program. */
async function clearLeftovers(): Promise<void> {
  for (const name of await readdir(tmpdir()).catch(() => [])) {
    const owner = name.startsWith(RUN_FOLDER) && Number(/^(\d+)-/.exec(name.slice(RUN_FOLDER.length))?.[1]);
    // One that cannot be removed now, like that of another account, is not worth failing for.
    if (owner && !isRunning(owner)) await rm(join(tmpdir(), name), { recursive: true, force: true }).catch(() => {});
  }
}

async function runCli({ command, cli: provider, model }: Runner, request: ModelRequest, signal: AbortSignal, check: () => void): Promise<ModelAnswer> {
  const path = await findExecutable(command);
  if (!path) throw told(ModelError, "The {command} command was not found on PATH.", { command });
  await clearLeftovers();
  const cwd = await mkdtemp(join(tmpdir(), `${RUN_FOLDER}${process.pid}-`));
  let limits: LimitReading[] | undefined, began = new Date(), stdout = "";
  try {
    if (provider.systemFile) await writeFile(join(cwd, SYSTEM_FILE), request.system);
    for (const [file, text] of Object.entries(provider.files ?? {})) {
      await mkdir(dirname(join(cwd, file)), { recursive: true });
      await writeFile(join(cwd, file), text);
    }
    // From here to the start nothing waits, so one that was stopped by now never starts.
    signal.throwIfAborted();
    check();
    began = new Date();
    // After "exec" or "-p", because the last argument of Codex stands for its input.
    const base = request.web ? provider.web!.args(provider.args) : provider.args;
    const args = base.toSpliced(1, 0, ...(model === undefined ? [] : provider.model!(model)), ...(request.effort ? provider.effort(request.effort) : []));
    const { code, stderr } = await runProgram(path, args, {
      cwd, env: environment(provider, cwd), input: provider.input(request), signal,
      read: (chunk) => { if ((stdout += chunk).length > MAX_OUTPUT) throw told(ModelError, "It wrote more than Solum can take in, so it was stopped."); },
    });
    const events = eventsOf(stdout);
    limits = provider.limits(events, began, new Date());
    const hit = hitLimit(limits);
    let answer: ModelAnswer | null = null;
    try {
      answer = provider.parse(stdout);
    } catch (error) {
      // What it reported about its limit counts, whatever its error says. Words that are about a limit too can say more, so they stay.
      if (!hit || LIMIT_REPORT.test((error as Error).message)) throw error;
    }
    if (code === 0 && answer?.text.trim()) {
      const left = afterAnswer(limits), said = left.length ? { limits: left } : {};
      if (!request.web) return { ...answer, ...said };
      const used = events.flatMap(provider.web!.words);
      if (used.includes(OTHER_TOOL)) throw told(ModelError, "It used something else than a search of the web, so its answer was thrown away.");
      return { ...answer, ...said, searched: [...new Set(used.filter((words) => typeof words === "string" && words.trim() !== "") as string[])] };
    }
    if (hit) throw withText(new ModelError(inEnglish(limitText(hit)), "limit"), limitText(hit));
    if (stderr.trim()) throw new ModelError(stderr.trim());
    throw code === 0 ? told(ModelError, "It returned no answer.") : told(ModelError, "It stopped with exit code {code}.", { code: String(code) });
  } catch (error) {
    // One that was stopped can have reported a limit before. That it was stopped stays the reason.
    limits ??= provider.limits(eventsOf(stdout), began, new Date());
    if (error instanceof Error && limits.length) (error as ModelError).limits = limits;
    throw error;
  } finally {
    // Windows keeps files locked for a moment after a program has ended.
    await rm(cwd, { recursive: true, force: true, maxRetries: 5 });
  }
}

function ollamaUrl(path: string) {
  const host = process.env.OLLAMA_HOST || "127.0.0.1:11434";
  const url = new URL(host.includes("://") ? host : `http://${host}`);
  if (!url.port && !host.includes("://")) url.port = "11434";
  // Ollama uses this address to listen everywhere. It is not one to connect to.
  if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1";
  return new URL(path, url);
}

async function runOllama(model: string, { system, prompt }: ModelRequest, signal: AbortSignal, check: () => void): Promise<ModelAnswer> {
  check();
  const response = await fetch(ollamaUrl("/api/chat"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model, stream: false, messages: [{ role: "system", content: system }, { role: "user", content: prompt }],
    }),
    signal,
  });
  const body = parseJson(await response.text());
  const text = body?.message?.content;
  if (!response.ok || typeof text !== "string" || !text.trim()) {
    throw typeof body?.error === "string" ? new ModelError(body.error)
      : told(ModelError, "It returned no answer ({status}).", { status: response.status });
  }
  return {
    text,
    usage: { inputTokens: count(body!.prompt_eval_count), cachedInputTokens: 0, outputTokens: count(body!.eval_count) },
  };
}

/** Codes of a connection that nobody has taken, so nothing went over it. */
const NO_CONNECTION = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "EHOSTDOWN", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);

const wasUnsent = (error: unknown) => (error as { unsent?: true }).unsent === true || NO_CONNECTION.has((error as { cause?: { code?: string } }).cause?.code ?? "");

export const cannotSearch = () => told(ModelError, "This model cannot search the web here. Choose Claude or Codex, or switch the search off.");

const OLLAMA_PREFIX = "ollama/";

/** Whether askModel knows how to run this model. It may still not be installed. "ollama" and "opencode" stand for all of their models. */
export const canAsk = (modelId: string) =>
  runnerOf(modelId) !== undefined || modelId === OPENCODE || modelId === "ollama" || (modelId.startsWith(OLLAMA_PREFIX) && modelId.slice(OLLAMA_PREFIX.length).trim() !== "");

/** Whether a model can search the web here. The same list is in the app, where it says who can be chosen. */
export const canSearchWeb = (modelId: string) => runnerOf(modelId)?.cli.web !== undefined;

/** Asks one model once. It never falls back to another, because each one sends the user's text somewhere else. */
export async function askModel(
  modelId: string,
  request: ModelRequest,
  { signal, timeoutMs = 300_000, check: mayGo }: CallOptions = {},
): Promise<ModelAnswer> {
  const runner = runnerOf(modelId), cli = runner?.cli;
  if (!cli && !modelId.startsWith(OLLAMA_PREFIX)) throw told(ModelError, "Solum cannot run the model \"{model}\".", { model: modelId });
  if (request.web && !cli?.web) throw cannotSearch();
  const name = cli?.name ?? "Ollama";
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let refused: { error: unknown } | undefined;
  const check = () => {
    try { mayGo?.(); } catch (error) { refused = { error }; throw error; }
  };
  try {
    return runner
      ? await runCli(runner, request, combined, check)
      : await runOllama(modelId.slice(OLLAMA_PREFIX.length), request, combined, check);
  } catch (error) {
    // Not the fault of the model.
    if (refused) throw refused.error;
    const { limits } = error as ModelError;
    if (timeout.aborted) throw Object.assign(told(ModelError, "{name} did not answer within {seconds} seconds.", { name, seconds: Math.round(timeoutMs / 1000) }, "timeout"), limits && { limits });
    if (signal?.aborted) throw Object.assign(told(ModelError, "{name} was stopped.", { name }, "stopped"), limits && { limits });
    if (error instanceof ModelError) {
      const isLimit = error.kind === "limit" || LIMIT_REPORT.test(error.message), hit = isLimit ? hitLimit(limits) : undefined;
      // With a time that is known, in the words of Solum. Those of the program can hold offers to buy more.
      const failure = told(ModelError, "{name}: {reason}", { name, reason: hit?.resetsAt ? limitText(hit) : reasonOf(error) }, isLimit ? "limit" : "failed");
      failure.limits = limits;
      throw failure;
    }
    const failure = cli ? told(ModelError, "{name} could not start: {reason}", { name, reason: (error as Error).message }) : told(ModelError, "Ollama is not running. Open it and try again.");
    if (wasUnsent(error)) failure.unsent = true;
    throw failure;
  }
}

/** Where a request to this model goes, as far as can be known from here. */
export async function placeOf(modelId: string): Promise<SentPlace> {
  const cli = runnerOf(modelId)?.cli;
  if (cli) return { at: "provider", name: cli.name };
  if (ollamaElsewhere()) return { at: "host", name: ollamaUrl("/").hostname };
  try {
    const { models } = await (await fetch(ollamaUrl("/api/tags"), { signal: AbortSignal.timeout(1500) })).json() as { models?: Json[] };
    const name = modelId.slice(OLLAMA_PREFIX.length), known = models?.find((model) => model.name === name || model.name === `${name}:latest`);
    if (known) return known.remote_host ? { at: "provider", name: "Ollama" } : { at: "here" };
  } catch {
    // The request itself will say what is wrong.
  }
  return { at: "unknown" };
}

function ollamaElsewhere(): string | undefined {
  const { hostname } = ollamaUrl("/");
  return /^(localhost|127(\.\d+){3}|\[::1\])$/.test(hostname) ? undefined : `Runs on ${hostname}, not on this computer.`;
}

/** An inventory-only probe for doctor. Do not send texts, resolve arbitrary hosts, or follow redirects. */
export async function checkLocalEmbeddingInventory(model: string): Promise<"local" | "remote-host" | "missing-or-remote" | "unavailable"> {
  try {
    const url = ollamaUrl("/api/tags");
    if (ollamaElsewhere() || url.username || url.password || !["http:", "https:"].includes(url.protocol)) return "remote-host";
    // Keep the diagnostic strictly loopback, even if a local resolver has overridden localhost.
    if (url.hostname === "localhost") url.hostname = "127.0.0.1";
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(1500) });
    if (!response.ok) return "unavailable";
    const { models } = await response.json() as { models?: Array<{ name: string; remote_host?: string }> };
    const found = models?.find(({ name }) => name === model || name === `${model}:latest`);
    return found && !found.remote_host ? "local" : "missing-or-remote";
  } catch { return "unavailable"; }
}

/** Turns texts into vectors with a model in Ollama. Refuses one that runs anywhere else, because the texts are the user's notes. */
export async function embedOnDevice(model: string, texts: string[]): Promise<number[][]> {
  const elsewhere = ollamaElsewhere();
  if (elsewhere) throw new ModelError(`Ollama: ${elsewhere}`);
  const ask = async (path: string, body?: Json) => {
    try {
      const response = await fetch(ollamaUrl(path), {
        ...(body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
        // Another address could be another computer.
        redirect: "error",
        signal: AbortSignal.timeout(60_000),
      });
      return parseJson(await response.text()) ?? {};
    } catch (error) {
      if ((error as Error).name === "TimeoutError") throw told(ModelError, "Ollama did not answer within 60 seconds.", undefined, "timeout");
      throw told(ModelError, "Ollama is not running. Open it and try again.");
    }
  };
  const known = ((await ask("/api/tags")).models as Json[] | undefined)?.find(({ name }) => name === model || name === `${model}:latest`);
  if (!known) throw told(ModelError, "Ollama has no model \"{model}\". Download it with: ollama pull {model}", { model });
  if (known.remote_host) throw told(ModelError, "\"{model}\" runs on Ollama's servers, not on this computer.", { model });
  const { embeddings, error } = await ask("/api/embed", { model, input: texts });
  if (!Array.isArray(embeddings) || embeddings.length !== texts.length) {
    throw told(ModelError, "{name}: {reason}", {
      name: "Ollama", reason: typeof error === "string" ? error : { key: "\"{model}\" cannot compare texts.", params: { model } },
    });
  }
  return embeddings as number[][];
}

export interface SignInCheck {
  /** Null when the command gave no clear answer. */
  signedIn: boolean | null;
  note: string;
}

/**
 * Whether the command of a model has an account signed in, without asking the model anything. Null for a model that needs none.
 * Only the exit code is used: the output can name the account, which Solum has no reason to read.
 */
export async function checkSignIn(modelId: string, { signal, timeoutMs = 15_000 }: CallOptions = {}): Promise<SignInCheck | null> {
  const { cli } = runnerOf(modelId) ?? {};
  if (!cli?.signInStatus) return null;
  const { name, signInStatus, env } = cli;
  const path = await findExecutable(modelId);
  if (!path) return { signedIn: null, note: `The ${modelId} command was not found on PATH.` };
  const timeout = AbortSignal.timeout(timeoutMs);
  const code = await new Promise<number | null>((resolve) => {
    const child = spawn(path, signInStatus, {
      cwd: tmpdir(), signal: signal ? AbortSignal.any([signal, timeout]) : timeout, stdio: "ignore", windowsHide: true, env: { ...env, ...process.env },
    });
    child.on("error", () => resolve(null));
    child.on("close", resolve);
  });
  if (code === 0) return { signedIn: true, note: `${name} is signed in.` };
  if (code === 1) return { signedIn: false, note: `${name} is not signed in. Run "${modelId}" in a terminal and sign in there.` };
  return { signedIn: null, note: `${name} did not say whether an account is signed in. An older version may not be able to.` };
}

async function ollamaModels(): Promise<ModelProviderInfo[]> {
  const entry = { id: "ollama", name: "Ollama", kind: "local", command: "ollama", available: false } as const;
  if (!(await findExecutable("ollama"))) return [{ ...entry, note: "Command unavailable on PATH." }];
  let models: Json[];
  try {
    const response = await fetch(ollamaUrl("/api/tags"), { signal: AbortSignal.timeout(1500) });
    models = ((await response.json()) as Json).models ?? [];
  } catch {
    return [{ ...entry, note: "Installed but not running. Open Ollama to use its models." }];
  }
  if (!models.length) return [{ ...entry, note: "Running, but no model is downloaded yet." }];
  const elsewhere = ollamaElsewhere();
  return models.map(({ name, remote_host }) => {
    const note = remote_host ? "Runs on Ollama's servers, not on this computer." : elsewhere;
    return {
      id: OLLAMA_PREFIX + name, name: `${name} (Ollama)`, kind: note ? "api" : "local", command: "ollama", model: name, available: true,
      note: note ?? "Runs on this computer.",
    };
  });
}

/** Its models by name when it is installed. Which of them are free changes there, and one that is gone says so when it is asked. */
async function openCodeModels(): Promise<ModelProviderInfo[]> {
  const entry = { kind: "cli", command: OPENCODE } as const;
  if (!(await findExecutable(OPENCODE))) return [{ ...entry, id: OPENCODE, name: "OpenCode", available: false, note: "Command unavailable on PATH." }];
  return Object.entries(OPENCODE_MODELS).map(([model, { name, terms }]) => ({
    ...entry, id: `${OPENCODE}/${model}`, name: `${name} (OpenCode)`, model, available: true, note: OPENCODE_NOTES[terms], ...(terms === "learns" && { learns: true }),
  }));
}

export async function detectAvailableModels({ includeOllama = true }: { includeOllama?: boolean } = {}): Promise<ModelProviderInfo[]> {
  const commands = [
    ...Object.entries(CLI_PROVIDERS).filter(([id]) => id !== OPENCODE).map(([id, { name }]) => ({ id, name, why: undefined })),
    ...Object.entries(UNSUPPORTED).map(([id, { name, why }]) => ({ id, name, why })),
  ];
  const clis = commands.map(async ({ id, name, why }): Promise<ModelProviderInfo> => {
    const found = (await findExecutable(id)) !== undefined;
    return {
      id, name, kind: "cli", command: id, available: found && !why,
      note: !found ? "Command unavailable on PATH."
        : why ?? `Runs through the ${id} command, with the account signed in there. It receives your message and matching notes.`,
    };
  });
  return [
    { id: "solum-local", name: "Solum Local", kind: "builtin", available: true,
      note: "Offline workspace search and live dashboards." },
    ...(await Promise.all(clis)),
    ...(await openCodeModels()),
    ...(includeOllama ? await ollamaModels() : []),
  ];
}
