import { spawn } from "node:child_process";
import { access, constants, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { Effort, ModelProviderInfo } from "../types.js";
import { inEnglish, reasonOf, told, withText } from "../texts.js";
import { afterAnswer, claudeLimits, codexLimits, hitLimit, limitText, type LimitReading } from "./limits.js";
import type { SentPlace } from "./sentLog.js";

export interface ModelRequest {
  /** Standing instructions. */
  system: string;
  prompt: string;
  /** How long to think before answering. Models in Ollama have no such choice. Missing leaves it to the provider. */
  effort?: Effort;
  /** The program's own name of the model. Missing leaves it to the program. */
  model?: string;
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
  effort(level: string): string[];
  /** The levels that it has, from the least to the most. Low, medium and high where none are named. */
  efforts?: readonly Effort[];
  /** Tells it which of its models to use. Missing where Solum cannot. */
  model?(name: string): string[];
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
    // A model that lacks one takes the next lower one by itself.
    efforts: ["low", "medium", "high", "xhigh", "max"],
    model: (name) => ["--model", name],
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
    // Some of its models have more, but it refuses a level that its model does not have.
    efforts: ["low", "medium", "high", "xhigh"],
    model: (name) => ["--model", name],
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

async function runCli(id: string, provider: CliProvider, request: ModelRequest, signal: AbortSignal, check: () => void): Promise<ModelAnswer> {
  const path = await findExecutable(id);
  if (!path) throw told(ModelError, "The {command} command was not found on PATH.", { command: id });
  const cwd = await mkdtemp(join(tmpdir(), "solum-model-"));
  let limits: LimitReading[] | undefined, began = new Date(), stdout = "";
  try {
    if (provider.systemFile) await writeFile(join(cwd, SYSTEM_FILE), request.system);
    check();
    began = new Date();
    const { code, stderr } = await new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
      // After "exec" or "-p", because the last argument of Codex stands for its input.
      const base = request.web ? provider.web.args(provider.args) : provider.args;
      const args = base.toSpliced(1, 0, ...(request.effort ? provider.effort(request.effort) : []), ...(request.model && provider.model ? provider.model(request.model) : []));
      const child = spawn(path, args, {
        cwd, signal, stdio: "pipe", windowsHide: true, env: { ...provider.env, ...process.env },
      });
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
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
      const left = afterAnswer(limits, request.model), said = left.length ? { limits: left } : {};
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

/** How long a model can be told to think. Empty for one that has no such choice. */
export const effortsOf = (modelId: string): readonly Effort[] => Object.hasOwn(CLI_PROVIDERS, modelId) ? CLI_PROVIDERS[modelId]!.efforts ?? ["low", "medium", "high"] : [];

/** Whether Solum can tell a program which of its models to use. A name for any other would only look as if it did something. */
export const takesModel = (modelId: string) => Object.hasOwn(CLI_PROVIDERS, modelId) && !!CLI_PROVIDERS[modelId]!.model;

/** Whether a model can search the web here. The same list is in the app, where it says who can be chosen. */
export const canSearchWeb = (modelId: string) => Object.hasOwn(CLI_PROVIDERS, modelId);

/** Asks one model once. It never falls back to another, because each one sends the user's text somewhere else. */
export async function askModel(
  modelId: string,
  request: ModelRequest,
  { signal, timeoutMs = 300_000, check: mayGo }: CallOptions = {},
): Promise<ModelAnswer> {
  const cli = Object.hasOwn(CLI_PROVIDERS, modelId) ? CLI_PROVIDERS[modelId]! : undefined;
  if (!cli && !modelId.startsWith(OLLAMA_PREFIX)) throw told(ModelError, "Solum cannot run the model \"{model}\".", { model: modelId });
  if (request.web && !cli) throw cannotSearch();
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
      throw failure;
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
      ...(supported && { efforts: effortsOf(id), takesModel: takesModel(id) }),
    };
  });
  return [
    { id: "solum-local", name: "Solum Local", kind: "builtin", available: true,
      note: "Offline workspace search and live dashboards." },
    ...(await Promise.all(clis)),
    ...(includeOllama ? await ollamaModels() : []),
  ];
}
