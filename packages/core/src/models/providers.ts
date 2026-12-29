import { spawn } from "node:child_process";
import { access, constants, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { ModelProviderInfo } from "../types.js";
import { inEnglish, reasonOf, told, withText } from "../texts.js";
import { afterAnswer, claudeLimits, codexLimits, hitLimit, limitText, type LimitReading } from "./limits.js";
import type { SentPlace } from "./sentLog.js";

export interface ModelRequest {
  /** Standing instructions. */
  system: string;
  prompt: string;
  /** How long to think before answering. Models in Ollama have no such choice. Missing leaves it to the provider. */
  effort?: "low" | "medium" | "high";
  /** Lets the model search the web and use nothing else. What it searches for can hold any part of the request, so nothing private may be in it. */
  web?: boolean;
  /** Lets the model use the tools of one server that Solum runs for this request alone, and nothing else. Not together with `web`. */
  tools?: ToolServer;
}

export interface ToolServer {
  name: string;
  /** On this computer. */
  url: string;
  /** Only the program that is started for this request knows it. */
  token: string;
  names: string[];
  /** Where the program can hold itself to that. */
  maxUsd?: number;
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
  /** What it cost all the same, where the provider has said so. */
  usage?: ModelAnswer["usage"];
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
  effort(level: string): string[];
  /** Asks the command itself whether an account is signed in. It exits with 0 when one is. */
  signInStatus: string[];
  input(request: ModelRequest): string;
  /** Used where the user has not set the variable. */
  env?: Record<string, string>;
  /**
   * What is different for a search of the web. `words` tells what an event of the output searched for, or that
   * it did something that is not known to be harmless. That comes too late to prevent it, which is up to `args`.
   */
  web: { args(args: string[]): string[]; words(event: Json): (string | typeof OTHER_TOOL)[] };
  /**
   * What is different with a tool server. `stray` names whatever an event says that it has, or did, beside the tools of that server.
   * `args` has to prevent it. When it is seen, the program is ended and nothing that came of it counts. `lists` is the event that
   * names everything it has, for a program that has one. Without it, nothing counts either.
   */
  tools: { args(args: string[], server: ToolServer): string[]; files?(server: ToolServer): Record<string, string>; env?: Record<string, string>; lists?(event: Json): boolean; stray(event: Json, server: ToolServer): string | undefined };
  /** Throws a ModelError when the output reports a failure. Returns null when it holds no answer. */
  parse(stdout: string): ModelAnswer | null;
  /** What the output says about limits. A form that is not known gives nothing. `began` is when the command was started. */
  limits(events: Json[], began: Date, now: Date): LimitReading[];
}

const SYSTEM_FILE = "instructions.txt", SERVER_FILE = "tools.json", TOKEN = "SOLUM_TOOLS_TOKEN";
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

/** Its tools as Claude names them. */
const claudeNames = ({ name, names }: ToolServer) => names.map((tool) => `mcp__${name}__${tool}`);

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
    // Its built-in tools stay off, so it has no shell, no file and no web. It denies whatever nobody has allowed in advance.
    tools: {
      args: (args, server) => [
        ...args.map((arg, index) => (args[index - 1] === "--output-format" ? "stream-json" : arg)),
        "--verbose", "--mcp-config", SERVER_FILE, "--allowedTools", claudeNames(server).join(","),
        ...(server.maxUsd === undefined ? [] : ["--max-budget-usd", server.maxUsd.toFixed(2)]),
      ],
      files: ({ name, url }) => ({ [SERVER_FILE]: JSON.stringify({ mcpServers: { [name]: { type: "http", url, headers: { Authorization: `Bearer \${${TOKEN}}` } } } }) }),
      // Each of these could add a tool of its own. Without the search for tools, ours are there from the start.
      env: { ENABLE_TOOL_SEARCH: "false", ENABLE_CLAUDEAI_MCP_SERVERS: "false", CLAUDE_CODE_DISABLE_ARTIFACT: "1", CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: "0", CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
      lists: ({ type, subtype, tools }) => type === "system" && subtype === "init" && Array.isArray(tools),
      stray({ type, subtype, tools, message }, server) {
        // A name that our server does not have is refused there. The other one lets a model end a conversation, and does nothing else.
        const isOurs = (name: string) => name.startsWith(`mcp__${server.name}__`) || name === "EndConversation";
        const used = type === "system" && subtype === "init" ? (Array.isArray(tools) ? tools : [])
          : type === "assistant" && Array.isArray(message?.content) ? message.content.filter((part: Json) => /tool_use$/.test(part?.type)).map((part: Json) => part.name) : [];
        return used.map(String).find((name: string) => !isOurs(name));
      },
    },
    // The default keeps retrying for minutes, also when the sign-in is wrong.
    env: { CLAUDE_CODE_MAX_RETRIES: "2" },
    parse(stdout) {
      const result = parseJson(stdout) ?? eventsOf(stdout).findLast(({ type }) => type === "result");
      const counted = result?.usage;
      const usage = counted && {
        inputTokens: count(counted.input_tokens) + count(counted.cache_creation_input_tokens) + count(counted.cache_read_input_tokens),
        cachedInputTokens: count(counted.cache_read_input_tokens),
        outputTokens: count(counted.output_tokens),
        ...(typeof result.total_cost_usd === "number" && { costUsd: result.total_cost_usd }),
      };
      // Failures such as a missing sign-in or a rate limit arrive as the result text, and one of its own limits as a kind alone.
      const failure = result?.subtype === "error_max_budget_usd" ? told(ModelError, "It stopped, because what is left of this month's budget is used up.")
        : result?.is_error ? new ModelError(String(result.result ?? result.subtype)) : undefined;
      if (failure) throw Object.assign(failure, usage && { usage });
      return typeof result?.result === "string" ? { text: result.result, ...(usage && { usage }) } : null;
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
    // The same as always: no shell, and a sandbox of the system that lets nothing write or reach the network. Our server is outside of it.
    tools: {
      args: (args, { name, url, names }) => args.toSpliced(-1, 0, ...[
        `mcp_servers.${name}.url=${JSON.stringify(url)}`, `mcp_servers.${name}.bearer_token_env_var="${TOKEN}"`, `mcp_servers.${name}.required=true`,
        `mcp_servers.${name}.enabled_tools=${JSON.stringify(names)}`, `mcp_servers.${name}.tool_timeout_sec=600`,
        // Without that, it refuses every tool that changes something, because nobody is there to ask.
        `mcp_servers.${name}.default_tools_approval_mode="approve"`,
        "skills.include_instructions=false", "features.goals=false", "features.memories=false",
      ].flatMap((setting) => ["-c", setting])),
      stray({ type, item }, { name }) {
        if (!String(type).startsWith("item.") || ["agent_message", "reasoning", "todo_list", "error"].includes(item?.type)) return undefined;
        return item?.type === "mcp_tool_call" && item.server === name ? undefined : [item?.type, item?.server, item?.tool].filter(Boolean).join(" ");
      },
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
};

/** Commands Solum can find but not run yet. */
const UNSUPPORTED = { grok: "Grok", agy: "Gemini", "cursor-agent": "Cursor" };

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

/** A program goes to this computer directly, also when it goes elsewhere through a proxy. */
const LOOPBACK = "127.0.0.1";
const direct = (env: NodeJS.ProcessEnv) => Object.fromEntries(["NO_PROXY", "no_proxy"].map((name) => [name, [env[name] ?? env.NO_PROXY ?? env.no_proxy, LOOPBACK].filter(Boolean).join(",")]));

async function runCli(id: string, provider: CliProvider, request: ModelRequest, signal: AbortSignal, check: () => void): Promise<ModelAnswer> {
  const { tools } = request;
  const path = await findExecutable(id);
  if (!path) throw told(ModelError, "The {command} command was not found on PATH.", { command: id });
  const cwd = await mkdtemp(join(tmpdir(), "solum-model-"));
  let limits: LimitReading[] | undefined, began = new Date(), stdout = "";
  try {
    if (provider.systemFile) await writeFile(join(cwd, SYSTEM_FILE), request.system);
    for (const [name, text] of Object.entries(tools ? provider.tools.files?.(tools) ?? {} : {})) await writeFile(join(cwd, name), text, { mode: 0o600 });
    check();
    began = new Date();
    const { code, stderr } = await new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
      // After "exec" or "-p", because the last argument of Codex stands for its input.
      const base = tools ? provider.tools.args(provider.args, tools) : request.web ? provider.web.args(provider.args) : provider.args;
      const args = request.effort ? base.toSpliced(1, 0, ...provider.effort(request.effort)) : base;
      const child = spawn(path, args, {
        cwd, signal, stdio: "pipe", windowsHide: true, env: { ...provider.env, ...process.env, ...(tools && { ...provider.tools.env, ...direct(process.env), [TOKEN]: tools.token }) },
        // Some of these commands only start another program, which would go on when the command alone is ended.
        ...(tools && { signal: undefined, detached: process.platform !== "win32" }),
      });
      const endAll = () => {
        try { if (process.platform === "win32") child.kill("SIGKILL"); else process.kill(-child.pid!, "SIGKILL"); } catch { /* Nobody is left. */ }
      };
      const cut = () => { endAll(); reject(signal.reason); };
      if (tools && child.pid !== undefined) {
        signal.addEventListener("abort", cut, { once: true });
        child.on("close", () => signal.removeEventListener("abort", cut));
        child.on("exit", endAll);
        if (signal.aborted) cut();
      }
      let seen = 0;
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        stdout += chunk;
        if (!tools) return;
        const end = stdout.lastIndexOf("\n") + 1, stray = eventsOf(stdout.slice(seen, end)).map((event) => provider.tools.stray(event, tools)).find(Boolean);
        seen = end;
        if (!stray) return;
        endAll();
        reject(told(ModelError, "It has another tool than those of Solum ({tool}), so it was stopped and nothing of its work was kept.", { tool: stray.slice(0, 80) }));
      });
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-2000); });
      child.on("error", (error) => reject(child.pid === undefined ? Object.assign(error, { unsent: true }) : error));
      child.on("close", (code) => resolve({ code, stderr }));
      // A command that exits before reading its input closes the pipe. Its exit code says why.
      child.stdin.on("error", () => {});
      child.stdin.end(provider.input(request));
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
      const lists = tools && provider.tools.lists;
      if (lists && !events.some(lists)) throw told(ModelError, "It did not say which tools it has, so nothing of its work was kept. An older version may not be able to.");
      const left = afterAnswer(limits), said = left.length ? { limits: left } : {};
      if (!request.web) return { ...answer, ...said };
      const used = events.flatMap(provider.web.words);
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
    await rm(cwd, { recursive: true, force: true });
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

/** Whether askModel knows how to run this model. It may still not be installed. "ollama" stands for all of its models. */
export const canAsk = (modelId: string) =>
  Object.hasOwn(CLI_PROVIDERS, modelId) || modelId === "ollama" || (modelId.startsWith(OLLAMA_PREFIX) && modelId.slice(OLLAMA_PREFIX.length).trim() !== "");

/** Whether a model can search the web here. The same list is in the app, where it says who can be chosen. */
export const canSearchWeb = (modelId: string) => Object.hasOwn(CLI_PROVIDERS, modelId);

/** Whether a model can work with a tool server of Solum: its program can be kept to that server and nothing else. */
export const canUseTools = (modelId: string) => Object.hasOwn(CLI_PROVIDERS, modelId);

/** Asks one model once. It never falls back to another, because each one sends the user's text somewhere else. */
export async function askModel(
  modelId: string,
  request: ModelRequest,
  { signal, timeoutMs = 300_000, check: mayGo }: CallOptions = {},
): Promise<ModelAnswer> {
  const cli = Object.hasOwn(CLI_PROVIDERS, modelId) ? CLI_PROVIDERS[modelId]! : undefined;
  if (!cli && !modelId.startsWith(OLLAMA_PREFIX)) throw told(ModelError, "Solum cannot run the model \"{model}\".", { model: modelId });
  if (request.web && !cli) throw cannotSearch();
  if (request.tools && !cli) throw new TypeError("This model cannot use tools here.");
  const name = cli?.name ?? "Ollama";
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let refused: { error: unknown } | undefined;
  const check = () => {
    try { mayGo?.(); } catch (error) { refused = { error }; throw error; }
  };
  try {
    return cli
      ? await runCli(modelId, cli, request, combined, check)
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
      throw error.usage ? Object.assign(failure, { usage: error.usage }) : failure;
    }
    const failure = cli ? told(ModelError, "{name} could not start: {reason}", { name, reason: (error as Error).message }) : told(ModelError, "Ollama is not running. Open it and try again.");
    if (wasUnsent(error)) failure.unsent = true;
    throw failure;
  }
}

/** Where a request to this model goes, as far as can be known from here. */
export async function placeOf(modelId: string): Promise<SentPlace> {
  if (Object.hasOwn(CLI_PROVIDERS, modelId)) return { at: "provider", name: CLI_PROVIDERS[modelId]!.name };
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
  if (!Object.hasOwn(CLI_PROVIDERS, modelId)) return null;
  const { name, signInStatus, env } = CLI_PROVIDERS[modelId]!;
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

export async function detectAvailableModels({ includeOllama = true }: { includeOllama?: boolean } = {}): Promise<ModelProviderInfo[]> {
  const commands = [
    ...Object.entries(CLI_PROVIDERS).map(([id, { name }]) => ({ id, name, supported: true })),
    ...Object.entries(UNSUPPORTED).map(([id, name]) => ({ id, name, supported: false })),
  ];
  const clis = commands.map(async ({ id, name, supported }): Promise<ModelProviderInfo> => {
    const found = (await findExecutable(id)) !== undefined;
    return {
      id, name, kind: "cli", command: id, available: found && supported,
      note: !found ? "Command unavailable on PATH."
        : supported ? `Runs through the ${id} command, with the account signed in there. It receives your message and matching notes.`
        : "Installed, but Solum cannot use it yet.",
    };
  });
  return [
    { id: "solum-local", name: "Solum Local", kind: "builtin", available: true,
      note: "Offline workspace search and live dashboards." },
    ...(await Promise.all(clis)),
    ...(includeOllama ? await ollamaModels() : []),
  ];
}
