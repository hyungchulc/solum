import { spawn } from "node:child_process";
import { access, constants, mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { Effort, ModelProviderInfo, GrokCompatibility } from "../types.js";
import { inEnglish, reasonOf, told, withText, GROK_COMPATIBILITY_NOTES, type SolumText } from "../texts.js";
import { afterAnswer, claudeLimits, codexLimits, hitLimit, limitText, type LimitReading } from "./limits.js";
import type { SentPlace } from "./sentLog.js";
import { namedChoice, providerOfChoice, codexCatalog } from "./namedChoices.js";
import { parseOllamaTags } from "./ollamaInventory.js";

export interface ModelRequest {
  /** Standing instructions. */
  system: string;
  prompt: string;
  /** How long to think before answering. Models in Ollama have no such choice. Missing leaves it to the provider. */
  effort?: Effort;
  /** The program's own name of the model. Missing leaves it to the program. */
  model?: string;
  /** Explicit cost-bearing service tier, never inferred. */
  serviceTier?: "fast";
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
  /** It is certain that nobody got the request: it did not go out, the program never started, or nobody took the connection. */
  unsent?: true;
  /** The service itself said this, so it was reached. */
  answered?: true;
  /** What it cost all the same, where the provider has said so. */
  usage?: ModelAnswer["usage"];
  /** What the program said about its limits before it gave up. */
  limits?: LimitReading[];

  /** "offline" means that the service was not reached. Why, such as whether this computer has a connection at all, is not known. */
  constructor(message: string, readonly kind: "failed" | "limit" | "timeout" | "stopped" | "offline" = "failed") {
    super(message);
  }
}

/** Commands report a used-up limit only in words. */
const LIMIT_REPORT = /\b(rate|usage|session|weekly|daily|monthly|5-hour|spend(ing)?) limit|limit reached|hit your [\w -]*limit|quota|too many requests|\b429\b/i;

/**
 * What commands write when nobody took their connection. One that broke off later is not among it, because the service may have the
 * request by then, and neither is a vague "network error".
 */
const NOT_REACHED = new RegExp([
  "\\b(ENOTFOUND|EAI_AGAIN|EAI_NONAME|ECONNREFUSED|ENETUNREACH|ENETDOWN|EHOSTUNREACH|EHOSTDOWN|UND_ERR_CONNECT_TIMEOUT|connect ETIMEDOUT)\\b", "getaddrinfo",
  "could(n['’]t| not) resolve host", "failed to lookup address", "no such host", "nodename nor servname", "failure in name resolution",
  "(network is|network) (unreachable|down|unavailable)", "no route to host", "connection refused", "error sending request for url", "unable to connect to API",
  "(^|API Error:? \\(?)connection error\\b", "\\bno (internet|network) connection\\b", "\\bcheck your (internet|network)\\b", "\\b(you are|you['’]re|you (appear|seem) to be|(computer|device) is) offline\\b",
].join("|"), "i");
/** What only the service can have said, what is wrong with the sign-in, or a connection that was there. That is the reason then, whatever stands next to it. */
const REACHED = /\b(ECONNRESET|EPIPE)\b|socket hang up|\b(status|error|code|HTTP(\/[\d.]+)?)[\s:(]*[45]\d\d\b|\b(log|sign|signed|logged)[ -]?in\b|unauthori[sz]ed|forbidden|authenticat|credential|api key|expired|certificate/i;
/** Something that should run on this computer does not, such as a proxy. A connection to the world would not help. */
const HERE_REFUSED = /(127(\.\d+){3}|localhost|\[?::1\]?)[^\n]{0,80}refused|ECONNREFUSED[^\n]{0,20}(127(\.\d+){3}|localhost|::1)/i;

/** By the words of a command, because it gives no other sign. In doubt, it is an ordinary failure. It is no proof that nobody got the request. */
export function saysNotReached(words: string): boolean {
  // An address can have any word in it.
  const said = words.replace(/https?:\/\/(?!127\.|localhost|\[::1\])[^\s"')]+/g, "");
  return NOT_REACHED.test(said) && !REACHED.test(said) && !LIMIT_REPORT.test(said) && !HERE_REFUSED.test(said);
}

/** Whether a message may go out again by itself: the service was out of reach, and it is proven that nobody has got it. */
export const nobodyGot = (error: unknown): error is ModelError => error instanceof ModelError && error.kind === "offline" && error.unsent === true;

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
  /**
   * When the command exits 0 both signed in and signed out, this reads only the yes or no.
   * The rest of the output can name the account, so it is not kept.
   */
  signedIn?: (stdout: string) => boolean | null;
  /** The prompt goes in PROMPT_FILE. The command does not read it from its input or its arguments. */
  promptFile?: boolean;
  input(request: ModelRequest): string;
  /** Used where the user has not set the variable. */
  env?: Record<string, string>;
  /** Wins over the environment of this process, for a limit that the user's own setting must not lift. */
  lockEnv?: Record<string, string>;
  /**
   * How to prove that nobody got a request. A command that tries again by itself names only its last failure, and an earlier try may
   * have arrived. So `env` makes it try once, whatever the user has set, and `refused` knows the output of a try that nobody took.
   * Missing when the command leaves no such proof.
   */
  once?: { env: Record<string, string>; refused(stdout: string): boolean };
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
  tools?: { args(args: string[], server: ToolServer): string[]; files?(server: ToolServer): Record<string, string>; env?: Record<string, string>; lists?(event: Json): boolean; stray(event: Json, server: ToolServer): string | undefined };
  /** Throws a ModelError when the output reports a failure. Returns null when it holds no answer. */
  parse(stdout: string): ModelAnswer | null;
  /** What the output says about limits. A form that is not known gives nothing. `began` is when the command was started. */
  limits(events: Json[], began: Date, now: Date): LimitReading[];
}

const SYSTEM_FILE = "instructions.txt";
const PROMPT_FILE = "prompt.txt";
const SERVER_FILE = "tools.json", TOKEN = "SOLUM_TOOLS_TOKEN";
const OTHER_TOOL = Symbol();
/** Deny every tool class Antigravity documents. `--settings` lasts for this run only and is not saved. */
const AGY_NO_TOOLS = JSON.stringify({
  agentMode: "",
  toolPermission: "strict",
  permissions: { deny: ["command(*)", "read_file(*)", "write_file(*)", "mcp(*)", "read_url(*)", "execute_url(*)", "download_url(*)"] },
});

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
/** Whether anything in it was counted, such as tokens, time or money. */
const counted = (value: unknown): boolean => typeof value === "object" && value !== null ? Object.values(value).some(counted) : count(value) > 0;

/**
 * What Claude says when a name was not found or a connection was refused, before anything went over it. Other codes, such as those of
 * a lost route or a timeout, can also come from a connection that was there.
 */
const CLAUDE_REFUSED = /^(API Error: )?(Unable to connect to API|Connection refused — [^()]*|Can['’]t reach the API server — [^()]*) ?\((ECONNREFUSED|ConnectionRefused|ENOTFOUND|EAI_AGAIN|FailedToOpenSocket)\)$/;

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
    once: {
      env: { CLAUDE_CODE_MAX_RETRIES: "0", CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: "1", CLAUDE_CODE_NONSTREAMING_TIMEOUT_RETRIES: "0", CLAUDE_CODE_RETRY_WATCHDOG: "" },
      // The result has to be all that it wrote. Events before it, such as those of a search of the web, may belong to an answer.
      refused(stdout) {
        const { type, is_error, result, api_error_status, usage, modelUsage, total_cost_usd, duration_api_ms } = parseJson(stdout) ?? {};
        return type === "result" && is_error === true && typeof result === "string" && CLAUDE_REFUSED.test(result.trim())
          && !counted([api_error_status, usage, modelUsage, total_cost_usd, duration_api_ms]);
      },
    },
    parse(stdout) {
      const result = parseJson(stdout) ?? eventsOf(stdout).findLast(({ type }) => type === "result");
      const raw = result?.usage;
      const usage = raw && {
        inputTokens: count(raw.input_tokens) + count(raw.cache_creation_input_tokens) + count(raw.cache_read_input_tokens),
        cachedInputTokens: count(raw.cache_read_input_tokens),
        outputTokens: count(raw.output_tokens),
        ...(typeof result.total_cost_usd === "number" && { costUsd: result.total_cost_usd }),
      };
      // Failures such as a missing sign-in or a rate limit arrive as the result text, and one of its own limits as a kind alone.
      const failure = result?.subtype === "error_max_budget_usd" ? told(ModelError, "It stopped, because what is left of this month's budget is used up.")
        : result?.is_error ? Object.assign(new ModelError(String(result.result ?? result.subtype)), typeof result.api_error_status === "number" && { answered: true }) : undefined;
      if (failure) throw usage ? Object.assign(failure, { usage }) : failure;
      return typeof result?.result === "string" ? { text: result.result, ...(usage && { usage }) } : null;
    },
    limits: (events, _began, now) => claudeLimits(events, now),
  },
  // It has no `once`: it always tries again by itself, begins its turn before it connects, and says the same of a connection that broke off.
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
  grok: {
    name: "Grok",
    promptFile: true,
    // An empty --tools list is ignored, so one allowed name is denied again. MCP dispatchers survive an allowlist unless denied.
    args: [
      "--no-auto-update", "--prompt-file", PROMPT_FILE, "--output-format", "json", "--verbatim",
      "--tools", "read_file",
      "--disallowed-tools", "read_file,grep,list_dir,search_replace,run_terminal_cmd,web_search,web_fetch,todo_write,task,search_tool,use_tool,Agent",
      "--no-subagents", "--no-plan", "--no-memory", "--disable-web-search", "--max-turns", "1",
      "--sandbox", "read-only", "--permission-mode", "default",
    ],
    effort: (level) => ["--effort", level],
    // The flag is not enough on every version. The environment variable is the documented force-disable.
    lockEnv: { GROK_MEMORY: "0", GROK_DISABLE_AUTOUPDATER: "1" },
    signInStatus: ["whoami", "--format", "json"],
    // whoami exits 0 when nobody is signed in. Only the boolean is read.
    signedIn(stdout) {
      const value = parseJson(stdout.trim())?.isAuthenticated;
      return typeof value === "boolean" ? value : null;
    },
    input: () => "",
    web: { args: (args) => args, words: () => [] },
    parse(stdout) {
      const result = parseJson(stdout.trim()) ?? eventsOf(stdout).findLast((event) => typeof event.text === "string" || event.type === "error");
      if (result?.type === "error" && typeof result.message === "string") throw new ModelError(result.message);
      if (typeof result?.text !== "string") return null;
      const usage = result.usage;
      return {
        text: result.text,
        ...(usage && {
          usage: {
            inputTokens: count(usage.input_tokens) + count(usage.cache_read_input_tokens) + count(usage.cache_creation_input_tokens),
            cachedInputTokens: count(usage.cache_read_input_tokens),
            outputTokens: count(usage.output_tokens),
            ...(typeof result.total_cost_usd === "number" && { costUsd: result.total_cost_usd }),
          },
        }),
      };
    },
    limits: () => [],
  },
  agy: {
    name: "Gemini",
    args: [
      "--disable-slash-commands", "--no-server", "--sandbox",
      "--input-format", "stream-json", "--output-format", "stream-json",
      "--settings", AGY_NO_TOOLS,
    ],
    effort: (level) => ["--effort", level],
    signInStatus: ["login", "--status"],
    input: ({ system, prompt }) => `${JSON.stringify({ event: "user", message: { content: `${system}\n\n${prompt}` } })}\n`,
    web: { args: (args) => args, words: () => [] },
    parse(stdout) {
      const events = eventsOf(stdout);
      const result = events.findLast((event) => event.event === "result")?.result ?? parseJson(stdout.trim());
      if (result?.status && result.status !== "SUCCESS") throw new ModelError(String(result.error || result.status));
      if (typeof result?.response !== "string") return null;
      const usage = result.usage;
      return {
        text: result.response,
        ...(usage && {
          usage: {
            // Antigravity's total is input plus output. Cached and thinking tokens are already inside those two.
            inputTokens: count(usage.input_tokens),
            cachedInputTokens: count(usage.cache_read_tokens),
            outputTokens: count(usage.output_tokens),
          },
        }),
      };
    },
    limits: () => [],
  },
};

/** Commands Solum can find but not run yet. */
const UNSUPPORTED = { "cursor-agent": "Cursor", opencode: "OpenCode" };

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
  /** Throws when the request may not go out any more. Asked right before that, after everything that takes time, with who gets it. */
  check?: (to: Destination) => void;
}

/** A model, and where a request to it goes. */
export interface Destination {
  model: string;
  place: SentPlace;
}

/** Of one call. `once` is for a request that Solum may send again itself: the command must not, so that a failure can be proof. */
export interface AskOptions extends Omit<CallOptions, "check"> {
  check?: () => void;
  once?: boolean;
  /** The selected model must still be positively verified on this computer immediately before the call. */
  localOnly?: boolean;
}

/** A local CLI's help contract is checked only on an explicit model/sign-in request.
 * Do not send a prompt, create a prompt file, or relax the safety flags to make an
 * incompatible Grok build work. Help is compatibility evidence, not a proof of isolation.
 */
async function grokHelp(path: string, signal?: AbortSignal): Promise<string | null> {
  const timeout = AbortSignal.timeout(3_000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  if (combined.aborted) return null;
  return new Promise((resolve) => {
    const child = spawn(path, ["--help"], {
      cwd: tmpdir(), signal: combined, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "ignore"], windowsHide: true,
      env: { ...process.env, GROK_MEMORY: "0", GROK_DISABLE_AUTOUPDATER: "1" },
    });
    let stdout = "", oversized = false;
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (oversized) return;
      if (stdout.length + chunk.length > 64 * 1024) { oversized = true; child.kill("SIGKILL"); return; }
      stdout += chunk;
    });
    child.on("error", () => resolve(null));
    child.on("close", (code) => resolve(code === 0 && !oversized && !combined.aborted ? stdout : null));
  });
}

function grokHasOption(help: string, option: string): boolean {
  // Only an option's own declaration, not an example or prose mention.
  return help.split(/\r?\n/).some((line) => {
    const declared = line.trimStart().match(/^(?:-[a-zA-Z],\s+)?(--[a-zA-Z0-9-]+)(?:\s|$)/)?.[1];
    return declared === option;
  });
}
function grokCanRun(help: string): boolean {
  return ["--no-auto-update", "--no-memory", "--prompt-file", "--output-format", "--verbatim",
    "--tools", "--disallowed-tools", "--no-subagents", "--no-plan", "--disable-web-search",
    "--max-turns", "--sandbox", "--permission-mode"].every((flag) => grokHasOption(help, flag));
}
function grokHasWhoami(help: string): boolean {
  const commands = help.split(/\r?\nCommands:\s*\r?\n/)[1];
  return !!commands?.split(/\r?\n\s*Options:/)[0]?.split(/\r?\n/).some((line) => /^  whoami(?:\s|$)/.test(line));
}

/** Passive inventory does not execute Grok or claim an account is signed in. A current bounded explicit help
 * probe is the only compatibility evidence; a changed executable or old observation must be checked again.
 * Help is a required contract, not proof of complete CLI isolation. */
export const GROK_COMPATIBILITY_TTL_MS=5*60_000;
interface GrokIdentity { key:string; executable:string }
interface GrokEvidence { identity:GrokIdentity;status:Exclude<GrokCompatibility,"unchecked">;whoami:boolean;effort:boolean;checkedAt:number }
let grokEvidence:GrokEvidence|undefined;

async function grokIdentity(lexical:string):Promise<GrokIdentity|undefined>{
  try{
    const executable=await realpath(lexical);
    const info=await stat(executable,{bigint:true}),current=await stat(lexical,{bigint:true});
    const keyOf=(value:typeof info)=>[value.dev,value.ino,value.size,value.mode,value.mtimeNs,value.ctimeNs].map(String);
    const fingerprint=JSON.stringify(keyOf(info));
    if(!info.isFile()||fingerprint!==JSON.stringify(keyOf(current))||await realpath(lexical)!==executable)return;
    return {key:JSON.stringify([lexical,executable,fingerprint]),executable};
  }catch{return;}
}
async function cachedGrok(path:string):Promise<GrokEvidence|undefined>{
  const observed=await grokIdentity(path),cached=grokEvidence,age=cached?performance.now()-cached.checkedAt:Infinity;
  return observed&&cached?.identity.key===observed.key&&age>=0&&age<GROK_COMPATIBILITY_TTL_MS?cached:undefined;
}
async function probeGrok(path:string,signal?:AbortSignal):Promise<GrokEvidence|undefined>{
  const identity=await grokIdentity(path);
  if(!identity)return;
  const help=await grokHelp(identity.executable,signal);
  const after=await grokIdentity(path);
  if(after?.key!==identity.key){
    // The path changed during the local help probe; no evidence applies to the replacement.
    return;
  }
  const evidence:GrokEvidence={identity,status:help===null||!help.trim()?"unknown":grokCanRun(help)?"compatible":"incompatible",
    whoami:help!==null&&grokHasWhoami(help),effort:help!==null&&grokHasOption(help,"--effort"),checkedAt:performance.now()};
  grokEvidence=evidence;
  return evidence;
}

/** A program goes to this computer directly, also when it goes elsewhere through a proxy. */
const LOOPBACK = "127.0.0.1";
const direct = (env: NodeJS.ProcessEnv) => Object.fromEntries(["NO_PROXY", "no_proxy"].map((name) => [name, [env[name] ?? env.NO_PROXY ?? env.no_proxy, LOOPBACK].filter(Boolean).join(",")]));

async function runCli(id: string, provider: CliProvider, request: ModelRequest, signal: AbortSignal, check: () => void, once: CliProvider["once"]): Promise<ModelAnswer> {
  const { tools } = request;
  const path = await findExecutable(id);
  if (!path) throw told(ModelError, "The {command} command was not found on PATH.", { command: id });
  let executable=path,grok:GrokEvidence|undefined;
  if (id === "grok") {
    grok=await probeGrok(path,signal);
    if(!grok||grok.status==="unknown")throw told(ModelError,"Grok compatibility could not be verified. Solum did not send your request.");
    if(grok.status!=="compatible")throw told(ModelError,"This Grok CLI version does not advertise all required no-tools, no-memory and no-update controls. Solum did not send your request.");
    if(request.effort&&!grok.effort)throw told(ModelError,"This Grok CLI version does not advertise a thinking-level option. Solum did not send your request.");
    executable=grok.identity.executable;
  }
  const cwd = await mkdtemp(join(tmpdir(), "solum-model-"));
  let limits: LimitReading[] | undefined, began = new Date(), stdout = "";
  try {
    if (provider.systemFile) await writeFile(join(cwd, SYSTEM_FILE), request.system);
    if (provider.promptFile) await writeFile(join(cwd, PROMPT_FILE), `${request.system}\n\n${request.prompt}`);
    for (const [name, text] of Object.entries(tools ? provider.tools?.files?.(tools) ?? {} : {})) await writeFile(join(cwd, name), text, { mode: 0o600 });
    if(grok&&(await grokIdentity(path))?.key!==grok.identity.key)throw told(ModelError,"The Grok executable changed after compatibility was checked. Solum did not send your request.");
    check();
    began = new Date();
    const { code, stderr } = await new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
      // After the first argument, because the last argument of Codex stands for its input. Each provider starts with one that takes no value.
      const base = tools ? provider.tools!.args(provider.args, tools) : request.web ? provider.web.args(provider.args) : provider.args;
      const args = base.toSpliced(1, 0, ...(request.effort ? provider.effort(request.effort) : []), ...(request.model && provider.model ? provider.model(request.model) : []), ...(request.serviceTier==="fast"?["-c",'service_tier="fast"']:[]));
      const child = spawn(executable, args, {
        cwd, ...(tools ? { detached: process.platform !== "win32" } : { signal }), stdio: "pipe", windowsHide: true,
        env: { ...provider.env, ...process.env, ...once?.env, ...provider.lockEnv, ...(tools && { ...provider.tools?.env, ...direct(process.env), [TOKEN]: tools.token }) },
      });
      // A program with tools starts others of its own, which go on when the program alone is ended.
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
        // A tool of its own ends the run at once, and nothing that came before it counts.
        const end = stdout.lastIndexOf("\n") + 1, stray = eventsOf(stdout.slice(seen, end)).map((event) => provider.tools!.stray(event, tools)).find(Boolean);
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
      if (!hit || LIMIT_REPORT.test((error as Error).message)) throw once?.refused(stdout) ? Object.assign(error as Error, { unsent: true }) : error;
    }
    if (code === 0 && answer?.text.trim()) {
      const lists = tools && provider.tools?.lists;
      if (lists && !events.some(lists)) throw told(ModelError, "It did not say which tools it has, so nothing of its work was kept. An older version may not be able to.");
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
  // The name of this computer is the address that only ever means this computer, whatever a resolver says.
  if (url.hostname === "localhost") url.hostname = "127.0.0.1";
  return new URL(path, url);
}

/** Snapshot a literal loopback destination. Never resolve a host or use credentials for a local-only request. */
function localOllamaUrl(url: URL): URL | undefined {
  if (url.username || url.password || !["http:", "https:"].includes(url.protocol)) return undefined;
  if (url.hostname === "localhost") url.hostname = "127.0.0.1";
  return /^(127(?:\.\d+){3}|\[::1\])$/.test(url.hostname) ? url : undefined;
}

async function localTagAt(url: URL, model: string, signal: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch(new URL("/api/tags", url), { redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]) });
    if (!response.ok) return false;
    const found = parseOllamaTags(await response.json(), "this-computer")?.models.filter(({ name }) => name === model || name === `${model}:latest`);
    return found?.length === 1 && found[0]?.location === "this-computer";
  } catch { return false; }
}

async function runOllama(model: string, { system, prompt }: ModelRequest, signal: AbortSignal, check: () => void, localOnly: boolean): Promise<ModelAnswer> {
  const configured = ollamaUrl("/api/chat"), destination = localOnly ? localOllamaUrl(configured) : configured;
  // Verify the selected tag at the exact origin about to receive the text. Unknown, changed, malformed and remote-only
  // tags are not proof of locality. No body is sent before this metadata-only probe and the caller's final check.
  if (!destination || (localOnly && !(await localTagAt(destination, model, signal))))
    throw told(ModelError, "It does not run on this computer.");
  signal.throwIfAborted();
  check();
  const response = await fetch(destination, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model, stream: false, messages: [{ role: "system", content: system }, { role: "user", content: prompt }],
    }),
    signal,
    // Another address would get the text too, and its refusal would say nothing about the first one.
    redirect: "error",
  });
  const body = parseJson(await response.text());
  const text = body?.message?.content;
  if (!response.ok || typeof text !== "string" || !text.trim()) {
    // One on this computer may only pass on that its cloud was not reached.
    throw typeof body?.error === "string" ? Object.assign(new ModelError(body.error), ollamaElsewhere() && { answered: true })
      : told(ModelError, "It returned no answer ({status}).", { status: response.status });
  }
  return {
    text,
    usage: { inputTokens: count(body!.prompt_eval_count), cachedInputTokens: 0, outputTokens: count(body!.eval_count) },
  };
}

/** Codes of a connection that nobody has taken, so nothing went over it. */
const NO_CONNECTION = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "EHOSTDOWN", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);

const wasUnsent = (error: unknown) => {
  const { unsent, cause: { code = "", syscall = "connect" } = {} } = error as { unsent?: true; cause?: { code?: string; syscall?: string } };
  // A connection that was there can lose its route too.
  return unsent === true || (NO_CONNECTION.has(code) && ["connect", "getaddrinfo"].includes(syscall));
};

const notReached = (name: string, reason: string | SolumText) => told(ModelError, "Solum could not reach the service of {name}. {reason}", { name, reason }, "offline");

export const cannotSearch = () => told(ModelError, "This model cannot search the web here. Choose Claude or Codex, or switch the search off.");

const OLLAMA_PREFIX = "ollama/";

/** Whether askModel knows how to run this model. It may still not be installed. "ollama" stands for all of its models. */
export const canAsk = (modelId: string) =>
  Object.hasOwn(CLI_PROVIDERS, providerOfChoice(modelId)) || modelId === "ollama" || (modelId.startsWith(OLLAMA_PREFIX) && modelId.slice(OLLAMA_PREFIX.length).trim() !== "");

/** How long a model can be told to think. Empty for one that has no such choice. */
export const effortsOf = (modelId: string): readonly Effort[] => Object.hasOwn(CLI_PROVIDERS, modelId) ? CLI_PROVIDERS[modelId]!.efforts ?? ["low", "medium", "high"] : [];

/** Whether Solum can tell a program which of its models to use. A name for any other would only look as if it did something. */
export const takesModel = (modelId: string) => Object.hasOwn(CLI_PROVIDERS, modelId) && !!CLI_PROVIDERS[modelId]!.model;

/** Whether a model can search the web here. The same list is in the app, where it says who can be chosen. */
export const canSearchWeb = (modelId: string) => providerOfChoice(modelId) === "claude" || providerOfChoice(modelId) === "codex";

/** Whether a model can work with a tool server of Solum: its program can be kept to that server and nothing else. */
export const canUseTools = (modelId: string) => CLI_PROVIDERS[providerOfChoice(modelId)]?.tools !== undefined;

/** Asks one model once. It never falls back to another, because each one sends the user's text somewhere else. */
export async function askModel(
  modelId: string,
  request: ModelRequest,
  { signal, timeoutMs = 300_000, check: mayGo, once = false, localOnly = false }: AskOptions = {},
): Promise<ModelAnswer> {
  const exact=namedChoice(modelId);
  if(exact){
    const row=exact.provider==="codex"?(await codexCatalog()).find(row=>row.model===exact.model&&row.serviceTier===exact.serviceTier):exact;
    if(!row||request.model!==undefined&&request.model!==exact.model||request.serviceTier!==undefined&&request.serviceTier!==exact.serviceTier)
      throw Object.assign(new ModelError("The selected model or Fast mode is no longer available. No request was sent."),{unsent:true as const});
    if(row.efforts&&request.effort&&!row.efforts.includes(request.effort))
      throw Object.assign(new ModelError("This model does not support the selected thinking level. No request was sent."),{unsent:true as const});
    request={...request,model:exact.model,serviceTier:exact.serviceTier};
    modelId=exact.provider;
  }else if(request.serviceTier)throw Object.assign(new ModelError("Fast requires an explicit supported named model. No request was sent."),{unsent:true as const});
  const cli = Object.hasOwn(CLI_PROVIDERS, modelId) ? CLI_PROVIDERS[modelId]! : undefined;
  if (!cli && !modelId.startsWith(OLLAMA_PREFIX)) throw told(ModelError, "Solum cannot run the model \"{model}\".", { model: modelId });
  if (request.web && !canSearchWeb(modelId)) throw cannotSearch();
  if (request.tools && !cli?.tools) throw new TypeError("This model cannot use tools here.");
  const name = cli?.name ?? "Ollama";
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let refused: { error: unknown } | undefined, out = false;
  const check = () => {
    try { mayGo?.(); } catch (error) { refused = { error }; throw error; }
    out = true;
  };
  try {
    if (localOnly && cli) throw told(ModelError, "It does not run on this computer.");
    return cli
      ? await runCli(modelId, cli, request, combined, check, once ? cli.once : undefined)
      : await runOllama(modelId.slice(OLLAMA_PREFIX.length), request, combined, check, localOnly);
  } catch (error) {
    // Not the fault of the model.
    if (refused) throw refused.error;
    const failure = failed(error), { limits } = error as ModelError;
    if (!out || wasUnsent(error)) failure.unsent = true;
    if (limits) failure.limits = limits;
    throw failure;
  }

  function failed(error: unknown): ModelError {
    if (timeout.aborted) return told(ModelError, "{name} did not answer within {seconds} seconds.", { name, seconds: Math.round(timeoutMs / 1000) }, "timeout");
    if (signal?.aborted) return told(ModelError, "{name} was stopped.", { name }, "stopped");
    if (error instanceof ModelError) {
      const isLimit = error.kind === "limit" || LIMIT_REPORT.test(error.message), hit = isLimit ? hitLimit(error.limits) : undefined;
      // With a time that is known, in the words of Solum. Those of the program can hold offers to buy more.
      const failure = !isLimit && !error.answered && saysNotReached(error.message) ? notReached(name, reasonOf(error))
        : told(ModelError, "{name}: {reason}", { name, reason: hit?.resetsAt ? limitText(hit) : reasonOf(error) }, isLimit ? "limit" : "failed");
      // What it cost all the same, where the provider has said so.
      return error.usage ? Object.assign(failure, { usage: error.usage }) : failure;
    }
    const code = (error as { cause?: { code?: string } }).cause?.code ?? "";
    if (!cli && NO_CONNECTION.has(code) && ollamaElsewhere()) return notReached(name, `${ollamaUrl("/").hostname}: ${code}`);
    return cli ? told(ModelError, "{name} could not start: {reason}", { name, reason: (error as Error).message }) : told(ModelError, "Ollama is not running. Open it and try again.");
  }
}

/** Where a request to this model goes, as far as can be known from here. */
export async function placeOf(modelId: string): Promise<SentPlace> {
  modelId=providerOfChoice(modelId);
  if (Object.hasOwn(CLI_PROVIDERS, modelId)) return { at: "provider", name: CLI_PROVIDERS[modelId]!.name };
  if (ollamaElsewhere()) return { at: "host", name: ollamaUrl("/").hostname };
  try {
    const url = ollamaUrl("/api/tags");
    // Only a plain address of this computer can say that a model runs here. One with a name and password, or another scheme, cannot.
    if (url.username || url.password || !["http:", "https:"].includes(url.protocol)) return { at: "unknown" };
    // Another address would get the question too, and could answer as if it were this computer.
    const { models } = await (await fetch(url, { redirect: "error", signal: AbortSignal.timeout(1500) })).json() as { models?: Json[] };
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
  compatibility?:GrokCompatibility;
  compatibilityNote?:string;
}

/**
 * Whether the command of a model has an account signed in, without asking the model anything. Null for a model that needs none.
 * Only the exit code is used: the output can name the account, which Solum has no reason to read.
 */
export async function checkSignIn(modelId: string, { signal, timeoutMs = 15_000 }: CallOptions = {}): Promise<SignInCheck | null> {
  if (!Object.hasOwn(CLI_PROVIDERS, modelId)) return null;
  const { name, signInStatus, env, signedIn } = CLI_PROVIDERS[modelId]!;
  const path = await findExecutable(modelId);
  if (!path) return { signedIn: null, note: `The ${modelId} command was not found on PATH.` };
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let executable=path,verifiedIdentity:GrokIdentity|undefined;
  let compatibility:Pick<SignInCheck,"compatibility"|"compatibilityNote">={};
  if (modelId === "grok") {
    const evidence=await probeGrok(path,combined),status=evidence?.status??"unknown";
    compatibility={compatibility:status,compatibilityNote:GROK_COMPATIBILITY_NOTES[status]};
    if(!evidence||status==="unknown"||combined.aborted)
      return {signedIn:null,note:"Grok's account status could not be checked. Solum did not start sign-in.",...compatibility};
    if((await grokIdentity(path))?.key!==evidence.identity.key)
      return {signedIn:null,note:"Grok's account status could not be checked. Solum did not start sign-in.",compatibility:"unchecked",compatibilityNote:GROK_COMPATIBILITY_NOTES.unchecked};
    if(!evidence.whoami)return {signedIn:null,note:"This Grok CLI version does not advertise a read-only account status command. Solum did not start sign-in.",...compatibility};
    executable=evidence.identity.executable;verifiedIdentity=evidence.identity;
  }
  const { code, stdout } = await new Promise<{ code: number | null; stdout: string }>((resolve) => {
    const child = spawn(executable, signInStatus, {
      cwd: tmpdir(), signal: combined, ...(modelId === "grok" && { killSignal: "SIGKILL" }),
      stdio: signedIn ? ["ignore", "pipe", "ignore"] : "ignore", windowsHide: true, env: { ...env, ...process.env, ...(modelId === "grok" && { GROK_MEMORY: "0", GROK_DISABLE_AUTOUPDATER: "1" }) },
    });
    let stdout = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => { stdout = (stdout + chunk).slice(0, 4000); });
    child.on("error", () => resolve({ code: null, stdout: "" }));
    child.on("close", (code) => resolve({ code, stdout }));
  });
  if(verifiedIdentity&&(await grokIdentity(path))?.key!==verifiedIdentity.key)return {signedIn:null,note:"Grok's account status could not be checked. Solum did not start sign-in.",compatibility:"unchecked",compatibilityNote:GROK_COMPATIBILITY_NOTES.unchecked};
  const known = signedIn ? (code === 0 ? signedIn(stdout) : null) : code === 0 ? true : code === 1 ? false : null;
  if (known === true) return { signedIn: true, note: `${name} is signed in.`, ...compatibility };
  if (known === false) return { signedIn: false, note: `${name} is not signed in. Run "${modelId}" in a terminal and sign in there.`, ...compatibility };
  return { signedIn: null, note: `${name} did not say whether an account is signed in. An older version may not be able to.`, ...compatibility };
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
    const executable=await findExecutable(id),found=executable!==undefined;
    if(id==="grok"){
      const evidence=executable?await cachedGrok(executable):undefined;
      const compatibility=found?evidence?.status??"unchecked":undefined;
      return {id,name,kind:"cli",command:id,installed:found,available:compatibility==="compatible",
        ...(compatibility&&{compatibility}),note:compatibility?GROK_COMPATIBILITY_NOTES[compatibility]:"Command unavailable on PATH.",
        ...(evidence?.status==="compatible"&&{efforts:evidence.effort?effortsOf(id):[],takesModel:false})};
    }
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
      note: "Offline workspace tools; no language model." },
    ...(await Promise.all(clis)),
    ...(includeOllama ? await ollamaModels() : []),
  ];
}
