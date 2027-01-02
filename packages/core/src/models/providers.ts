import { writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { isIPv6 } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FORGETTING_CLIS } from "../incognito/clis.js";
import type { Effort, ModelProviderInfo, GrokCompatibility } from "../types.js";
import { inEnglish, reasonOf, told, withText, GROK_COMPATIBILITY_NOTES, type SolumText } from "../texts.js";
import { afterAnswer, claudeLimits, codexLimits, hitLimit, limitText, type LimitReading } from "./limits.js";
import { OPENCODE_CONFIG, OPENCODE_MODELS, OPENCODE_NOTES, openCodeEnv } from "./openCode.js";
import type { SentPlace } from "./sentLog.js";
import { reporter, type AnswerLive, type Written } from "./liveAnswer.js";
import { endTree, inGroup, QUIET_MS } from "../processTree.js";
import { startProgram } from "../startProgram.js";
import { API_VENDORS, apiChoice } from "./apiVendors.js";
import type { CliStart, CliTurn } from "./cliStart.js";
import { namedChoice, providerOfChoice, providerCatalog, verifyMetadataChoice } from "./namedChoices.js";
import { ollamaCapabilities, parseOllamaTags } from "./ollamaInventory.js";
import {findExecutable,catalogIdentity,metadataCommand,type CatalogIdentity} from "./catalogProcess.js";
import {cleanProbeText,CLI_PROBE_HELP_MAX_LENGTH} from "./cliCapabilityProbe.js";
import { accountIn, OWN_LOGIN, withoutAccount } from "./accountIds.js";
import { codexDiagnostic, codexSearchArgs, codexSignedOut } from "./codexSearch.js";
import { accountById, accountIsThere, accountPlace, accountRun, useAccount, type AccountRun } from "./aiAccounts.js";
import { accountProblem, accountSignIn, forgetAccountCheck } from "./accountStatus.js";
import {GROK_CONTROL_ENV,cachedGrok,grokArgsFor,grokEnvironment,grokIdentity,grokLoginPath,probeGrok,seenGrok,signedInFromGrok,type GrokEvidence} from "./grokCompatibility.js";
import {grokCompatibilityText} from "./grokCompatibilityText.js";
export {GROK_COMPATIBILITY_TTL_MS} from "./grokCompatibility.js";
export {findExecutable};
import {askedProgram,goneProgram,isOther,programProblem,programSaid,type ProgramSaid} from "./programs.js";
import {programName} from "./programNames.js";
import { APPLE_NAME, appleModels, runApple } from "./appleModel.js";
import { APPLE_MODEL } from "./modelsHere.js";

export interface ModelRequest {
  /** Standing instructions. */
  system: string;
  prompt: string;
  /** Pictures of marked parts of a screen that the user asked about (#520). Only a model whose own metadata says it sees pictures is given them: an Ollama model whose `/api/show` lists `vision`, an official API model whose company's model list says it takes images, or Claude Code or Codex when the program's own help declares the picture input (#954). */
  images?: readonly ModelImage[];
  /** The user answered "this time only" for the picture of this message: a picture outside this computer goes once, and the next message asks again (#520). */
  pictureOnce?: true;
  /** How long to think before answering. Models in Ollama have no such choice. Missing leaves it to the provider. */
  effort?: Effort;
  /** The program's own name of the model. Missing leaves it to the program. */
  model?: string;
  /** Explicit cost-bearing service tier, never inferred. */
  serviceTier?: "fast";
  /** Lets the model search the web and use nothing else. What it searches for can hold any part of the request, so nothing private may be in it. With "pages" it may open public pages too. */
  web?: boolean | "pages";
  /** Lets the model use the tools of one server that Solum runs for this request alone, and nothing else. Not together with `web`. */
  tools?: ToolServer;
}

/** One picture that goes with a request to a model that positively sees pictures (#520). */
export interface ModelImage {
  /** Only a JPEG: what the app cuts out of a marked part of a Timeline picture. */
  mimeType: "image/jpeg";
  /** The picture itself, in standard Base64. */
  dataBase64: string;
}

/** Most pictures one request may carry, and the most bytes of one: the same bound that the app accepts for a marked part. Two go when the whole screen accompanies the marked part (#954). */
export const MODEL_IMAGE_LIMITS = { count: 2, bytes: 1_500_000 } as const;

/** Whether a model can positively be given pictures here, and whether it positively runs on this computer. */
export interface ModelPictureSupport {
  /** True only when the model's own metadata says it sees pictures (Ollama's `vision`, an API company's image input, or Claude Code's and Codex's own help declaring the picture input); never inferred from a name. */
  seesPictures: boolean;
  /** True only when the model positively runs on this computer. */
  onThisComputer: boolean;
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
  /** What it has searched the web for, and the addresses that it opened. */
  searched?: string[];
  /** What the program said about its limits on the way. */
  limits?: LimitReading[];
  /** How its program ended, when that was not in good order although this was complete. For the search of a cause. */
  ended?: string;
}

/** A model that could not answer. The message is written for the user. */
export class ModelError extends Error {
  /** It is certain that nobody got the request: it did not go out, the program never started, or nobody took the connection. */
  unsent?: true;
  /** The service itself said this, so it was reached. */
  answered?: true;
  /** It went out and may have been answered, and nobody can tell. So Solum neither repeats it nor gives it to another model by itself. */
  uncertain?: true;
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
  /** Other files that it needs in its folder. Nothing of a request goes in them. */
  files?: Record<string, string>;
  /** Empty when the level depends on the model in a way that Solum cannot know. */
  effort(level: string): string[];
  /** The levels that it has, from the least to the most. Low, medium and high where none are named. */
  efforts?: readonly Effort[];
  /** For a program that serves several models. Without it, the program answers with the one that is set there. */
  model?(name: string): string[];
  /** Asks the command itself whether an account is signed in. It exits with 0 when one is. Missing when it needs none. */
  signInStatus?: string[];
  /**
   * When the command exits 0 both signed in and signed out, this reads only the yes or no.
   * The rest of the output can name the account, so it is not kept.
   */
  signedIn?: (stdout: string) => boolean | null;
  /** The prompt goes in PROMPT_FILE. The command does not read it from its input or its arguments. */
  promptFile?: boolean;
  /** `raised`: the user lets this start do more, see `raise`. */
  input(request: ModelRequest, raised: boolean): string;
  /** Used where the user has not set the variable. */
  env?: Record<string, string>;
  /**
   * Variables of the user that the program must not see, and what it gets instead, whatever the user has set. With `keep`, only
   * those variables of the whole environment are passed on, so no HOME, cache, API key, proxy or SSH agent reaches it.
   */
  sealed?: { drop: RegExp; keep?: readonly string[]; env(cwd: string): Record<string, string> };
  /** Wins over the environment of this process, for a limit that the user's own setting must not lift. */
  lockEnv?: Record<string, string>;
  /**
   * How to prove that nobody got a request. A command that tries again by itself names only its last failure, and an earlier try may
   * have arrived. So `env` makes it try once, whatever the user has set, and `refused` knows the output of a try that nobody took.
   * Missing when the command leaves no such proof.
   */
  once?: { env: Record<string, string>; refused(stdout: string): boolean };
  /**
   * How the picture of a marked part goes with a request (#954). Missing for a program that cannot take one: only Claude
   * Code and Codex have a documented way, and only when their own help declares it (`declared`). Missing keeps the
   * program out of pictures altogether.
   */
  picture?: {
    /** True only when this program's own help output declares the documented picture input; anything else is false. */
    declared(help: unknown): boolean;
    /** The arguments added to the command for a request that carries `count` pictures. */
    args(count: number): string[];
    /** Where the picture at `index` is written in the folder of this run (0600, removed right after the run). Missing when it goes in the input. */
    file?(index: number): string;
    /** The message written to the program's input for a request that carries a picture (base64 JPEG). Missing keeps `input`. */
    input?(request: ModelRequest, pictures: readonly string[]): string;
  };
  /**
   * What is different for a search of the web. `words` tells what an event of the output searched for, or that
   * it did something that is not known to be harmless. That comes too late to prevent it, which is up to `args`.
   * Missing when it cannot search.
   */
  web?: { args(args: string[], pages: boolean): string[]; words(event: Json, pages: boolean): (string | typeof OTHER_TOOL)[] };
  /**
   * What is different with a tool server. `stray` names whatever an event says that it has, or did, beside the tools of that server.
   * `args` has to prevent it. When it is seen, the program is ended and nothing that came of it counts. `lists` is the event that
   * names everything it has, for a program that has one. Without it, nothing counts either.
   */
  tools?: { args(args: string[], server: ToolServer): string[]; files?(server: ToolServer): Record<string, string>; env?: Record<string, string>; lists?(event: Json): boolean; stray(event: Json, server: ToolServer): string | undefined };
  /**
   * For a start that the user lets do more, see `CliStart`: which of `args` keep it locked down, each as it stands there, and where the
   * flags of the choice take their place. Whatever else is in `args` stays. Missing for a program that never gets more.
   */
  raise?: { out: readonly (readonly string[])[]; at?: number };
  /**
   * For an answer that is shown while it is written: `args` makes the program report its pieces, `extra` are the events that come only
   * because of that, and `read` takes one event. None of it decides about the answer, which is what `parse` makes of the same output as
   * always. Missing for a program that is only waited for.
   */
  live?: { args?: string[]; extra?(event: Json): boolean; read(event: Json, written: Written): void };
  /** An event that proves that the program did something it must not do here, such as call a tool. The run is stopped. */
  guard?(event: Json): boolean;
  /** Throws a ModelError when the output reports a failure. Returns null when it holds no answer. */
  parse(stdout: string): ModelAnswer | null;
  /** Whether the output ends with a result that the program itself calls final and successful. Then its exit code says nothing about the answer. */
  isFinal(events: Json[]): boolean;
  /** What the output says that was used, also in one that failed or was cut off. */
  usage(events: Json[]): ModelAnswer["usage"];
  /** What the output says about limits. A form that is not known gives nothing. `began` is when the command was started. */
  limits(events: Json[], began: Date, now: Date): LimitReading[];
}

const SYSTEM_FILE = "instructions.txt";
const PROMPT_FILE = "prompt.txt";
const SERVER_FILE = "tools.json", TOKEN = "SOLUM_TOOLS_TOKEN";
/** The picture of a marked part in the folder of one run: only its user can read it, and it is removed right after the run. */
const PICTURE_FILE = "picture.jpg";
/** The file of the picture at `index` in the folder of one run: the marked part keeps its name, a second (the whole screen) adds its number (#954). */
const codexPictureFile = (index: number) => index === 0 ? PICTURE_FILE : `picture-${index + 1}.jpg`;
const OTHER_TOOL = Symbol();

/** The block of one option in a program's help: its declaration and the indented lines under it, or undefined when absent. */
function helpOptionBlock(help: string, option: string): string | undefined {
  const lines = help.split(/\r?\n/);
  const declaration = (line: string) => line.trimStart().match(/^(?:-[A-Za-z0-9](?:,\s*|\s+))?(--[A-Za-z0-9-]+)(?:\s|,|$)/)?.[1];
  const start = lines.findIndex((line) => declaration(line) === option);
  if (start < 0) return undefined;
  const block = [lines[start]!];
  for (let i = start + 1; i < Math.min(lines.length, start + 12); i++) {
    const line = lines[i]!;
    if (!line.trim() || declaration(line) || !/^\s{4,}/.test(line)) break;
    block.push(line);
  }
  return block.join(" ");
}

/**
 * Whether Claude Code's own help declares the stream-json input that carries a picture block (#954): the `--input-format`
 * option and `stream-json` among its values. Anything else, including help that could not be read, is false.
 */
export function claudePictureInput(help: unknown): boolean {
  const block = helpOptionBlock(cleanProbeText(help, CLI_PROBE_HELP_MAX_LENGTH), "--input-format");
  return block !== undefined && /\bstream-json\b/.test(block);
}

/**
 * Whether `codex exec`'s own help declares `--image` for attaching image files to the initial prompt (#954). Anything
 * else, including help that could not be read, is false.
 */
export function codexPictureInput(help: unknown): boolean {
  const block = helpOptionBlock(cleanProbeText(help, CLI_PROBE_HELP_MAX_LENGTH), "--image");
  return block !== undefined && /\bimage\b/i.test(block);
}
/** Deny every tool class Antigravity documents. `--settings` lasts for this run only and is not saved. */
const AGY_NO_TOOLS = JSON.stringify({
  agentMode: "",
  toolPermission: "strict",
  permissions: { deny: ["command(*)", "read_file(*)", "write_file(*)", "mcp(*)", "read_url(*)", "execute_url(*)", "download_url(*)"] },
});

/**
 * Antigravity has no switch that leaves out the user's own rules and servers, and such a rule can ask it to look something up before
 * every answer. Without this it tries the tools one after the other, each is refused, and it thinks again after each.
 */
const AGY_ANSWER_AT_ONCE = "No tool works in this run: every call is refused and only costs time. So call none, also where a rule asks for one. All that you need is in this message. Answer it at once.";

type Json = Record<string, any>;

function parseJson(text: string): Json | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" ? (value as Json | null) : null;
  } catch {
    return null;
  }
}

/** One that is not there would leave two rules for one thing, so then nothing starts. */
function without(args: readonly string[], groups: readonly (readonly string[])[]): string[] {
  const left = [...args];
  for (const group of groups) {
    const at = left.findIndex((_, index) => group.every((arg, offset) => left[index + offset] === arg));
    if (at < 0) throw new Error(`The arguments no longer have ${group[0]}.`);
    left.splice(at, group.length);
  }
  return left;
}
const setting = (name: string) => ["-c", name];

const eventsOf = (stdout: string) => stdout.split("\n").flatMap((line) => parseJson(line) ?? []);
const isResult = ({ type }: Json) => type === "result";
/** Of OpenCode. */
const partsOf = (events: Json[], of: string) => events.flatMap(({ type, part }) => (type === of && part ? [part as Json] : []));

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
/** A first try that got no answer is given up after 180 seconds or more, and may be repeated outside of the number of tries. A refusal takes no such time. */
const CLAUDE_STALLED_MS = 100_000;
/**
 * What Claude writes before the result of a request that failed: that it has started, with its model and tools, and the error once
 * more in the form of a message. Neither is of the service. Everything else is, or may be, also a line that nobody can read.
 */
function claudeOnlyFailed(before: (Json | null)[], result: string): boolean {
  const left = [...before];
  if (left[0]?.type === "system" && left[0].subtype === "init") left.shift();
  const { type, error, message } = left[0] ?? {}, content = message?.content;
  if (type === "assistant" && ["unknown", "server_error"].includes(error) && Array.isArray(content) && content.length === 1
    && content[0]?.type === "text" && String(content[0].text).trim() === result.trim() && !counted(message.usage)) left.shift();
  return !left.length;
}

// Notes and captures in a prompt can hold text written by others. Each command therefore runs without tools, without
// the user's own agent setup and in an empty folder, so that text can shape an answer but cannot act.
/** What a sealed program still gets of its environment: only what it needs to start on each system. Nothing of the user's accounts. */
const SEALED_KEEP = [
  "PATH", "Path", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "TERM",
  "SystemRoot", "SYSTEMROOT", "windir", "WINDIR", "ComSpec", "COMSPEC", "PATHEXT", "Pathext", "OS", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS",
] as const;

/** For every start of Codex. It has no single switch for its tools. What a newer version adds still meets the read-only sandbox. */
export const CODEX_OFF: readonly string[] = ["shell_tool", "unified_exec", "view_image", "apps", "plugins", "hooks", "multi_agent", "browser_use",
  "computer_use", "image_generation"].flatMap((feature) => ["-c", `features.${feature}=false`]);

/** The arguments of both Grok programs. All tools are named, then taken away again, with a deny rule on top (#941). */
export const GROK_TOOL_DENYLIST = "read_file,grep,list_dir,search_replace,run_terminal_cmd,web_search,web_fetch,todo_write,task,search_tool,use_tool,Agent";
const GROK_ARGS: readonly string[] = [
  "--no-auto-update", "--prompt-file", PROMPT_FILE, "--output-format", "streaming-json", "--verbatim",
  "--tools", "read_file",
  "--disallowed-tools", GROK_TOOL_DENYLIST,
  "--deny", "*",
  "--no-subagents", "--no-plan", "--no-memory", "--disable-web-search", "--max-turns", "1",
  "--sandbox", "read-only", "--permission-mode", "default",
];
/** A tool event in any of the shapes that Grok can print, although it has no tool here. */
const grokToolEvent = (event: Json): boolean => event.type === "tool_call" || event.type === "tool_call_update"
  || (event.type === "assistant" && Array.isArray(event.message?.content) && event.message.content.some((part: Json) => part?.type === "tool_use"))
  || (event.type === "user" && Array.isArray(event.message?.content) && event.message.content.some((part: Json) => part?.type === "tool_result"));
/** A start under the sandbox can fail when another run starts at the same moment without one; one more try solves it. */
const GROK_START_RACE = /sandbox|background service|another program|leader|Couldn[’']t (?:create|start) session/i;
function grokCompatibilityError(name: string, status: GrokCompatibility, missing?: string) {
  const text = grokCompatibilityText(name, status, missing);
  return Object.assign(withText(new ModelError(inEnglish(text)), text), { unsent: true as const });
}

function grokParse(stdout: string): ModelAnswer | null {
  const whole = parseJson(stdout.trim());
  if (whole) {
    if (whole.type === "error" && typeof whole.message === "string") throw new ModelError(whole.message);
    if (grokToolEvent(whole)) throw told(ModelError, "It used a tool although it has none here, so its answer was thrown away.");
    if (typeof whole.text === "string") {
      const usage = grokUsage([whole]);
      return { text: whole.text, ...(usage && { usage }) };
    }
  }
  const events = eventsOf(stdout);
  if (events.some(grokToolEvent)) throw told(ModelError, "It used a tool although it has none here, so its answer was thrown away.");
  const error = events.findLast((event) => event.type === "error");
  if (error) throw new ModelError(String(error.message ?? error.error ?? "Grok reported an error."));
  const text = events.filter((event) => event.type === "text" && typeof event.data === "string").map((event) => String(event.data)).join("")
    || (events.findLast((event) => typeof event.text === "string")?.text ?? "");
  if (!text) return null;
  const usage = grokUsage(events);
  return { text, ...(usage && { usage }) };
}
function grokUsage(events: Json[]): ModelAnswer["usage"] {
  const holder = events.findLast(({ usage }) => usage && typeof usage === "object");
  const raw = holder?.usage;
  const costUsd = events.findLast(({ total_cost_usd }) => typeof total_cost_usd === "number")?.total_cost_usd;
  return raw && {
    inputTokens: count(raw.input_tokens) + count(raw.cache_read_input_tokens) + count(raw.cache_creation_input_tokens),
    cachedInputTokens: count(raw.cache_read_input_tokens),
    outputTokens: count(raw.output_tokens),
    ...(typeof costUsd === "number" && { costUsd }),
  };
}
function grokProvider(name: string): CliProvider {
  return {
    name,
    model: (model) => ["--model", model],
    promptFile: true,
    args: [...GROK_ARGS],
    effort: (level) => ["--effort", level],
    // Memory, search of old sessions, telemetry, updates and other programs' setup stay off by environment too.
    lockEnv: { ...GROK_CONTROL_ENV },
    input: () => "",
    web: { args: (args) => args, words: () => [] },
    guard: grokToolEvent,
    parse: grokParse,
    isFinal: (events) => events.findLast(({ type }) => type === "end")?.stopReason === "end_turn",
    usage: grokUsage,
    limits: () => [],
  };
}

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
    // A picture of a marked part goes as a picture block of its stream-json input (#954), and only when its own help
    // declares `--input-format` with `stream-json`. The system prompt still goes in its file beside it.
    picture: {
      declared: claudePictureInput,
      args: () => ["--input-format", "stream-json"],
      input: ({ prompt }, pictures) => `${JSON.stringify({ type: "user", message: { role: "user", content: [
        { type: "text", text: prompt },
        ...pictures.map((data) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } })),
      ] } })}\n`,
    },
    web: {
      args(args, pages) {
        const tools = pages ? "WebSearch,WebFetch" : "WebSearch";
        return [...args.map((arg, index) => (args[index - 1] === "--tools" ? tools : arg)), "--allowedTools", tools];
      },
      words: ({ message }, pages) => (!Array.isArray(message?.content) ? [] : message.content.flatMap((part: Json) =>
        ["text", "thinking", "redacted_thinking", "tool_result"].includes(part?.type) ? []
          : part?.type === "tool_use" && part.name === "WebSearch" ? [String(part.input?.query ?? "")]
            : pages && part?.type === "tool_use" && part.name === "WebFetch" ? [String(part.input?.url ?? "")] : [OTHER_TOOL])),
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
    // Without the user's own setup, servers and commands, as always.
    raise: { out: [["--tools", ""], ["--permission-mode", "dontAsk"]] },
    // The default keeps retrying for minutes, also when the sign-in is wrong.
    env: { CLAUDE_CODE_MAX_RETRIES: "2" },
    // The documented switches for keeping no transcript, no history of prompts and no memory of its own.
    lockEnv: { CLAUDE_CODE_SKIP_PROMPT_HISTORY: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
    once: {
      env: { CLAUDE_CODE_MAX_RETRIES: "0", CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: "1", CLAUDE_CODE_NONSTREAMING_TIMEOUT_RETRIES: "0", CLAUDE_CODE_RETRY_WATCHDOG: "" },
      // Any other event, such as a second try (`api_retry`) or a search of the web, means that something may have arrived before.
      refused(stdout) {
        const whole = parseJson(stdout), events = whole ? [whole] : stdout.split("\n").filter((line) => line.trim()).map(parseJson);
        const { type, is_error, result, api_error_status, usage, modelUsage, total_cost_usd, duration_api_ms, ttft_ms, duration_ms } = events.pop() ?? {};
        return type === "result" && is_error === true && typeof result === "string" && CLAUDE_REFUSED.test(result.trim()) && claudeOnlyFailed(events, result)
          && !counted([api_error_status, usage, modelUsage, total_cost_usd, duration_api_ms, ttft_ms]) && count(duration_ms) < CLAUDE_STALLED_MS;
      },
    },
    parse(stdout) {
      const result = parseJson(stdout) ?? eventsOf(stdout).findLast(isResult), usage = this.usage(result ? [result] : []);
      // Failures such as a missing sign-in or a rate limit arrive as the result text, and one of its own limits as a kind alone.
      const failure = result?.subtype === "error_max_budget_usd" ? told(ModelError, "It stopped, because what is left of this month's budget is used up.")
        : result?.is_error ? Object.assign(new ModelError(String(result.result ?? result.subtype)), typeof result.api_error_status === "number" && { answered: true }) : undefined;
      if (failure) throw usage ? Object.assign(failure, { usage }) : failure;
      return typeof result?.result === "string" ? { text: result.result, ...(usage && { usage }) } : null;
    },
    isFinal(events) {
      const { subtype, is_error } = events.findLast(isResult) ?? {};
      return subtype === "success" && is_error === false;
    },
    usage(events) {
      const { usage: raw, total_cost_usd: costUsd } = events.findLast(({ usage }) => usage && typeof usage === "object") ?? {};
      return raw && {
        inputTokens: count(raw.input_tokens) + count(raw.cache_creation_input_tokens) + count(raw.cache_read_input_tokens),
        cachedInputTokens: count(raw.cache_read_input_tokens),
        outputTokens: count(raw.output_tokens),
        ...(typeof costUsd === "number" && { costUsd }),
      };
    },
    limits: (events, _began, now) => claudeLimits(events, now),
    live: {
      args: ["--include-partial-messages"],
      extra: ({ type }) => type === "stream_event",
      read({ type, event }, written) {
        if (type !== "stream_event") return;
        const { content_block: block, delta } = (event ?? {}) as Json;
        // Its answer is the last text that it writes, and not what it says between two tools.
        if (event?.type === "message_start" || block?.type === "text") written.text = "";
        if (/thinking/.test(block?.type)) written.doing = { kind: "thinking" };
        else if (block?.type === "tool_use") written.doing = ["WebSearch", "WebFetch"].includes(block.name) ? { kind: "web" } : { kind: "tool", name: String(block.name) };
        if (delta?.type === "text_delta" && typeof delta.text === "string") written.text += delta.text;
      },
    },
  },
  // It has no `once`: it always tries again by itself, begins its turn before it connects, and says the same of a connection that broke off.
  codex: {
    name: "Codex",
    args: [
      "exec", "--json", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules",
      "--sandbox", "read-only", "--web-search", "disabled",
      ...CODEX_OFF,
      "-",
    ],
    effort: (level) => ["-c", `model_reasoning_effort="${level}"`],
    // Some of its models have more, but it refuses a level that its model does not have.
    efforts: ["low", "medium", "high", "xhigh"],
    model: (name) => ["--model", name],
    signInStatus: ["login", "status"],
    input: ({ system, prompt }) => `${system}\n\n${prompt}`,
    // A picture of a marked part is attached to the first message as a file in the folder of this run (#954), and only
    // when `codex exec --help` declares `--image <FILE>...`. Each picture is its own file, named with the bound form
    // `--image=<name>`, which keeps the last `-` as the prompt. Two go when the whole screen accompanies the mark.
    picture: {
      declared: codexPictureInput,
      args: (count) => Array.from({ length: count }, (_, index) => `--image=${codexPictureFile(index)}`),
      file: codexPictureFile,
    },
    web: {
      args: (args) => args.map((arg, index) => args[index - 1] === "--web-search" ? "live" : arg),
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
    // Its shell and its files. The web, its apps, plugins, hooks and the rest stay off. The last argument stands for its input.
    raise: { out: [["--sandbox", "read-only"], ...["shell_tool", "unified_exec", "view_image"].map((feature) => setting(`features.${feature}=false`))], at: -1 },
    parse(stdout) {
      const events = eventsOf(stdout);
      const done = events.findLast((event) => event.type === "turn.completed");
      const text = events.findLast((event) => event.type === "item.completed" && event.item?.type === "agent_message")?.item.text;
      if (done && typeof text === "string") {
        const usage = this.usage(events);
        return { text, ...(usage && { usage }) };
      }
      const failed = events.findLast((event) => event.type === "turn.failed")?.error?.message
        ?? events.findLast((event) => event.type === "error")?.message;
      if (failed) throw new ModelError(String(failed));
      return null;
    },
    // An "error" is about the program and not about the turn, but for one that a limit was hit. The words of the answer have to be of this turn.
    isFinal(events) {
      const turn = events.slice(events.findLastIndex(({ type }) => type === "turn.started") + 1), end = turn.findIndex(({ type }) => type === "turn.completed" || type === "turn.failed");
      return turn[end]?.type === "turn.completed" && turn.slice(0, end).some(({ type, item }) => type === "item.completed" && item?.type === "agent_message")
        && !codexLimits(events, new Date(), new Date()).length;
    },
    usage(events) {
      const { usage: raw } = events.findLast(({ type, usage }) => type === "turn.completed" && usage) ?? {};
      return raw && { inputTokens: count(raw.input_tokens), cachedInputTokens: count(raw.cached_input_tokens), outputTokens: count(raw.output_tokens) };
    },
    limits: codexLimits,
    // It reports whole items, so its steps are shown as they come, and its text only when it is there.
    live: {
      read({ type, item }, written) {
        if (item?.type === "agent_message") { if (type === "item.completed" && typeof item.text === "string") written.text = item.text; return; }
        const step = item?.type === "web_search" ? { kind: "web" } as const : item?.type === "mcp_tool_call" ? { kind: "tool", name: String(item.tool) } as const
          : ["command_execution", "file_change"].includes(item?.type) ? { kind: "tool" } as const : item?.type === "reasoning" ? { kind: "thinking" } as const : undefined;
        if (step) written.doing = type === "item.completed" && step.kind !== "thinking" ? undefined : step;
      },
    },
  },
  grok: grokProvider("Grok CLI"),
  agy: {
    name: "Antigravity CLI",
    model: (name) => ["--model", name],
    args: [
      "--disable-slash-commands", "--no-server", "--sandbox",
      "--input-format", "stream-json", "--output-format", "stream-json",
      "--settings", AGY_NO_TOOLS,
    ],
    effort: (level) => ["--effort", level],
    signInStatus: ["login", "--status"],
    input: ({ system, prompt }, raised) => `${JSON.stringify({ event: "user", message: { content: [...(raised ? [] : [AGY_ANSWER_AT_ONCE]), system, prompt].join("\n\n") } })}\n`,
    web: { args: (args) => args, words: () => [] },
    raise: { out: [["--sandbox"], ["--settings", AGY_NO_TOOLS]] },
    parse(stdout) {
      const events = eventsOf(stdout);
      const result = events.findLast((event) => event.event === "result")?.result ?? parseJson(stdout.trim());
      if (result?.status && result.status !== "SUCCESS") throw new ModelError(String(result.error || result.status));
      if (typeof result?.response !== "string") return null;
      const usage = this.usage([{ result }]);
      return { text: result.response, ...(usage && { usage }) };
    },
    isFinal: (events) => events.findLast(({ event }) => event === "result")?.result?.status === "SUCCESS",
    usage(events) {
      const raw = events.findLast(({ result }) => result?.usage)?.result.usage;
      // Antigravity's total is input plus output. Cached and thinking tokens are already inside those two.
      return raw && { inputTokens: count(raw.input_tokens), cachedInputTokens: count(raw.cache_read_tokens), outputTokens: count(raw.output_tokens) };
    },
    limits: () => [],
    live: {
      read({ event, step_update: step }, written) {
        if (event !== "step_update" || !step) return;
        if (step.step_type === "tool") written.doing = step.state === "DONE" ? undefined : { kind: "tool", ...(typeof step.tool_name === "string" && { name: step.tool_name }) };
        if (step.step_type !== "agent_response") return;
        if (written.step !== step.step_index) { written.step = step.step_index; written.text = ""; }
        // The last piece of a step is only the rest of it.
        if (typeof step.text_delta === "string") written.text += step.text_delta;
      },
    },
  },
  // Grok Build 2.x is its own program with its own sign-in, models and limit (#941).
  "cursor-agent": grokProvider("Grok Build"),
  opencode: {
    name: "OpenCode",
    // A private server, and not the one in the background with the user's own setup. A title that is given is not asked from a model.
    args: ["run", "--standalone", "--format", "json", "--title", "Solum", "--agent", "solum"],
    files: { "config/opencode.json": OPENCODE_CONFIG },
    effort: () => [],
    model: (model) => ["--model", `opencode/${model}`],
    input: ({ system, prompt }) => `${system}\n\n${prompt}`,
    sealed: { drop: /^(OPENCODE|OTEL)_/i, keep: SEALED_KEEP, env: openCodeEnv },
    parse(stdout) {
      const events = eventsOf(stdout), parts = (type: string) => partsOf(events, type);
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
      const usage = this.usage(events);
      // A later event of the same part holds only what the one before it did not.
      return { text: parts("text").map(({ text }) => (typeof text === "string" ? text : "")).join(""), ...(usage && { usage }) };
    },
    // A step can also end to call a tool, or because it got too long.
    isFinal: (events) => { const last = events.findLast(({ type }) => type !== "retry"); return last?.type === "step_finish" && last.part?.reason === "stop"; },
    usage(events) {
      const steps = partsOf(events, "step_finish").flatMap(({ tokens, cost }) => (tokens && typeof tokens === "object" ? [{ tokens: tokens as Json, cost }] : []));
      const sum = (of: (tokens: Json) => number) => steps.reduce((all, { tokens }) => all + of(tokens), 0);
      const cached = sum(({ cache }) => count(cache?.read));
      return steps.length ? {
        inputTokens: sum(({ input, cache }) => count(input) + count(cache?.write)) + cached,
        cachedInputTokens: cached,
        outputTokens: sum(({ output, reasoning }) => count(output) + count(reasoning)),
        ...(steps.every(({ cost }) => typeof cost === "number") && { costUsd: steps.reduce((all, { cost }) => all + count(cost), 0) }),
      } : undefined;
    },
    // It says that a limit was reached, and neither how much is used nor when it resets.
    limits: (events) => (events.some(({ type, error }) => (type === "error" || type === "retry") && OPENCODE_LIMITS.has(error?.type)) ? [{ reached: true }] : []),
    live: {
      read({ type, part }, written) {
        if (type === "reasoning") written.doing = { kind: "thinking" };
        if (type === "text" && typeof part?.text === "string") written.text += part.text;
      },
    },
  },
};

const OPENCODE = "opencode";
const OPENCODE_LIMITS = new Set(["provider.free-limit", "provider.go-active", "provider.quota", "provider.rate-limit"]);
const OPENCODE_EVENTS = new Set<unknown>(["step_start", "step_finish", "text", "reasoning", "retry", "tool_use", "error"]);
/** A model can call a tool that it does not have. Only in these words does OpenCode say that nothing ran. Any other error can come from one that did. */
const madeUp = ({ state }: Json) => state?.status === "error"
  && /^(No tool named "|Tool is not available for this request|Tools are not available for this request)/.test(String(state.error));

/** The old Cursor CLI has the same command as Grok Build 2.x, and Solum still asks it nothing (#941). */
const CURSOR_UNSUPPORTED_WHY = "Installed, but Solum does not ask this old Cursor CLI: it has no documented way to run locked down, without your plugins and hooks.";
/** Commands Solum can find but does not ask, and why. What was read about them is in docs/research/cli-programs.md. */
const UNSUPPORTED: Record<string, { name: string; why: string }> = {};

/** Whose program a command is that Cursor and Grok Build both can have. Only what it says itself counts. */
const UNASKED = {
  unknown: "Installed, but Solum does not ask it yet, and it does not say whose program it is.",
  unseen: "Installed, but Solum does not ask it yet, and has not looked whose program it is.",
} as const;
const GONE = "The program that you chose for this is not there any more. Choose one in Settings → Models.";
const OTHER = "The program with this name says that it is another one, so Solum sends nothing to it.";
const OLD_OPENCODE = "Solum can ask OpenCode from version 2 on. The one on this computer is older, so nothing is sent to it.";
/** Version 1 has neither the switches that Solum starts it with nor the rules that keep its tools away. It prints its help and ends before it has read anything. */
const isOldOpenCode = (said: ProgramSaid | undefined) => said?.is === "opencode" && Number(/^\d+/.exec(said.version ?? "")?.[0] ?? 2) < 2;

interface Runner {
  command: string;
  cli: CliProvider;
  /** Which of its models. */
  model?: string;
}

/** The program that answers for a model id. Of OpenCode only the models whose terms are known. */
function runnerOf(id: string): Runner | undefined {
  const modelId = withoutAccount(id);
  const [command, model] = modelId.startsWith(`${OPENCODE}/`) ? [OPENCODE, modelId.slice(OPENCODE.length + 1)] : [modelId, undefined];
  if (model !== undefined ? !Object.hasOwn(OPENCODE_MODELS, model) : command === OPENCODE || !Object.hasOwn(CLI_PROVIDERS, command)) return undefined;
  return { command, cli: CLI_PROVIDERS[command]!, ...(model !== undefined && { model }) };
}


export interface CallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Throws when the request may not go out any more. Asked right before that, after everything that takes time, with who gets it. */
  check?: (to: Destination) => void;
  /** It belongs to an incognito chat, so the logs get only their minimum. See `IncognitoChats`. A session asks for that by itself. */
  incognito?: boolean;
  /** The user has sent this in the chat just now, so what they let the program do counts. Everything else starts it locked down. */
  turn?: CliTurn;
  /** Its text is shown while it is written. Only for the request whose text becomes the answer. */
  live?: AnswerLive;
}

/** A model, and where a request to it goes. */
export interface Destination {
  model: string;
  place: SentPlace;
}

/** Of one call. `once` is for a request that Solum may send again itself: the command must not, so that a failure can be proof. */
export interface AskOptions extends Omit<CallOptions, "check" | "turn"> {
  check?: () => void;
  start?: CliStart;
  once?: boolean;
  /** The selected model must still be positively verified on this computer immediately before the call. */
  localOnly?: boolean;
  /**
   * Right before a body that carries a picture of a marked part is sent, with the model's own support and locality as
   * they are at the address that gets the body (#520). Throws a ModelError (unsent) when the picture may no longer go.
   */
  pictureCheck?: (support: ModelPictureSupport) => void;
}

/** Far more than an answer with all its events. A program that never stops writing would otherwise fill the memory. */
const MAX_OUTPUT = 20_000_000;

function environment({ env, sealed, lockEnv }: CliProvider, cwd: string, onceEnv?: Record<string, string>, extraEnv?: Record<string, string>, own: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const all = { ...env, ...own, ...onceEnv, ...lockEnv, ...extraEnv };
  if (!sealed) return all;
  // With `keep`, nothing of the user's is passed on: no HOME, cache, API key, token, proxy or SSH agent.
  const base = sealed.keep ? Object.fromEntries(Object.entries(all).filter(([name]) => sealed.keep!.includes(name))) : all;
  return {
    ...Object.fromEntries(Object.entries(base).filter(([name]) => !sealed.drop.test(name))),
    // Solum's own additions for this request, such as the token of its tools server, are not a setting of the user.
    ...(sealed.keep ? extraEnv : {}),
    ...sealed.env(cwd),
  };
}

function raisedArgs({ args, raise }: CliProvider, more: readonly string[]): string[] {
  if (!raise) throw new Error("This program never gets more than Manual.");
  const left = without(args, raise.out);
  return left.toSpliced(raise.at ?? left.length, 0, ...more);
}

/** A program that can run commands can read its environment. What is only for solumd is none of its business. */
const withoutOurs = (env: NodeJS.ProcessEnv) => Object.fromEntries(Object.entries(env).filter(([name]) => !/^SOLUM_/i.test(name)));

/** How long a stopped program has to end by itself. OpenCode gives its own server three seconds of them. */
const STOP_MS = 5000;
/** Programs run in a group of their own, so that what they have started can be ended with them. They would outlive Solum without this. */
const GROUPS = inGroup();
const running = new Set<(atExit: boolean) => void>();
process.on("exit", () => { for (const kill of running) kill(true); });

interface Run {
  cwd: string;
  env: NodeJS.ProcessEnv;
  input: string;
  signal: AbortSignal;
  /** Gets the output while it comes, and says whether all of the answer is there now. An error from here stops the program. */
  read(chunk: string): boolean;
}
/** Without a `code`, it had answered and was still at work. `gone` is when it is not any more. */
interface Ran { code?: number | null; stderr: string; gone: Promise<void> }

/**
 * Runs a program until it ends, or until all of its answer is there: some need most of a second after that for things of their own, and
 * nobody waits for those. It gets a moment for them and is ended then. Once it has ended, also when it was stopped, nothing of it writes
 * into its folder any more. What has left the process group (a group or session of its own) is out of reach and can go on. On Windows, so
 * is what a program has left behind that ended by itself.
 */
function runProgram(path: string, args: string[], { cwd, env, input, signal, read }: Run): Promise<Ran> {
  let over!: () => void;
  const gone = new Promise<void>((resolve) => { over = resolve; });
  return new Promise((resolve, reject) => {
    // One that was stopped before it starts sends nothing at all.
    if (signal.aborted) { reject(new Error("It was stopped.")); return; }
    let child;
    // Windows says at once when a file is no program, and the other systems a moment later (`error` below).
    try { child = startProgram(path, args, { cwd, stdio: "pipe", windowsHide: true, env, detached: GROUPS }); } catch (error) { reject(Object.assign(error as Error, { unsent: true })); return; }
    let failed: Error | undefined, answered = false, stderr = "", late: NodeJS.Timeout | undefined;
    // The group is ours only until the program has ended. After that, the same number can belong to another one.
    let owned = true;
    const kill = (atExit = false) => { if (owned) endTree(child, { atExit }); };
    const stop = (error: Error) => {
      if (failed) return;
      failed = error;
      // First only the program itself, because it ends in good order what it has started.
      // Windows cannot ask, and would find nothing of that once the program is gone. So there all of it ends now.
      if (GROUPS) child.kill(); else kill();
      // It gets nothing more of the request, also when it goes on reading.
      child.stdin.destroy();
      if (owned) late = setTimeout(sweep, STOP_MS); else sweep();
    };
    const sweep = () => {
      kill();
      // What has left the group could keep them open for ever.
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const aborted = () => stop(new Error("It was stopped."));
    running.add(kill);
    const done = () => { owned = false; clearTimeout(late); running.delete(kill); signal.removeEventListener("abort", aborted); };
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (failed || answered) return;
      // One that is stopped while it is read has no answer.
      try { answered = read(chunk) && !failed; } catch (error) { return stop(error as Error); }
      if (!answered) return;
      signal.removeEventListener("abort", aborted);
      late = setTimeout(() => stop(new Error("It went on after its answer.")), QUIET_MS);
      resolve({ stderr, gone });
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-2000); });
    child.on("error", (error) => {
      if (child.pid !== undefined) return stop(error);
      done();
      reject(Object.assign(error, { unsent: true }));
    });
    child.on("exit", () => {
      // What the program has started in its group goes with it, also after an answer. Node has collected the program right before this, in
      // the same turn of its loop, and the system gives its number to nobody else while one of its group is left. Later that is not
      // certain, so this is the last signal to it.
      if (GROUPS) kill();
      owned = false;
      running.delete(kill);
      if (failed || answered) sweep();
    });
    child.on("close", (code) => {
      done();
      over();
      if (failed) reject(failed); else resolve({ code, stderr, gone });
    });
    // A command that exits before reading its input closes the pipe. Its exit code says why.
    child.stdin.on("error", () => {});
    // Nothing of the request goes in before the listener is there. One that was stopped by now never sends it.
    if (signal.aborted) aborted();
    else { signal.addEventListener("abort", aborted, { once: true }); child.stdin.end(input); }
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


/** A program goes to this computer directly, also when it goes elsewhere through a proxy. */
const LOOPBACK = "127.0.0.1";
const direct = (env: NodeJS.ProcessEnv) => Object.fromEntries(["NO_PROXY", "no_proxy"].map((name) => [name, [env[name] ?? env.NO_PROXY ?? env.no_proxy, LOOPBACK].filter(Boolean).join(",")]));

async function runCli({ command, cli: provider, model }: Runner, request: ModelRequest, signal: AbortSignal, check: () => void, once: CliProvider["once"], namedMetadataProvider?: "claude" | "agy", start?: CliStart, account?: AccountRun, live?: AnswerLive, pictureCheck?: AskOptions["pictureCheck"]): Promise<ModelAnswer> {
  const { tools } = request, shown = live && provider.live;
  const wrong = await programProblem(command);
  if (wrong) throw Object.assign(withText(new ModelError(inEnglish(wrong)), wrong), { unsent: true as const });
  const path = await findExecutable(command);
  if (!path) throw told(ModelError, "The {command} command was not found on PATH.", { command });
  if (command === OPENCODE && isOldOpenCode(await programSaid(path))) throw Object.assign(told(ModelError, OLD_OPENCODE), { unsent: true as const });
  // The picture of a marked part goes only to a program whose own help declares the documented picture input here, with
  // a check that it may still go (a model at its company is never on this computer). Anything else gets no picture.
  let pictures: string[] = [], pictureProof: CatalogIdentity | undefined;
  if (request.images?.length) {
    if (!provider.picture || !pictureCheck) throw Object.assign(told(ModelError, "The picture of the marked part cannot be used."), { unsent: true as const });
    pictureProof = await cliPictureProof(command, path);
    if (!pictureProof) throw Object.assign(told(ModelError, "The picture of the marked part cannot be used."), { unsent: true as const });
    pictures = picturesOf(request.images);
  }
  let metadata:CatalogIdentity|undefined;
  if (command === "codex") {
    metadata = await catalogIdentity(path);
    if (!metadata) throw Object.assign(told(ModelError, "The model executable changed after catalog verification. No request was sent."), { unsent: true as const });
  }
  const grokCommand = command === "grok" || command === "cursor-agent";
  let grokEvidence: GrokEvidence | undefined;
  if (grokCommand) {
    grokEvidence = await cachedGrok(path) ?? await probeGrok(path, signal);
    if (!grokEvidence || grokEvidence.family === "unknown") throw grokCompatibilityError(command === "cursor-agent" ? "Grok Build" : "Grok CLI", "unknown");
    if (grokEvidence.family !== "grok" || command === "cursor-agent" && grokEvidence.flavor !== "build") {
      // An old Cursor CLI under the name cursor-agent gets nothing, as before (#941).
      if (command === "cursor-agent" && grokEvidence.family === "cursor") throw Object.assign(new ModelError("This cursor-agent is the old Cursor CLI. Solum sends nothing to it: no documented way was found to run it locked down, without your plugins and hooks."), { unsent: true as const });
      throw Object.assign(new ModelError(OTHER), { unsent: true as const });
    }
    if (grokEvidence.status !== "compatible") throw grokCompatibilityError(grokEvidence.flavor === "build" ? "Grok Build" : "Grok CLI", grokEvidence.status, grokEvidence.missingLacks);
    if (request.model) {
      const choices = await providerCatalog(command, true, account?.id ?? `${command}@${OWN_LOGIN}`);
      if (!choices.some(choice => choice.model === request.model)) throw Object.assign(told(ModelError, "The selected model is no longer in the provider catalog. No request was sent."), { unsent: true as const });
    }
  }
  if((namedMetadataProvider==="claude"||namedMetadataProvider==="agy"||command==="agy")&&request.model){
    metadata=await verifyMetadataChoice(namedMetadataProvider==="claude"?"claude":"agy",path,request.model);
    if(!metadata)throw Object.assign(told(ModelError,"The selected model is no longer in the provider catalog. No request was sent."),{unsent:true as const});
    // A listed AGY slug already specifies any model-level effort; never
    // add an independent flag that could silently select another variant.
    if(command==="agy"&&request.effort)throw Object.assign(told(ModelError,"The selected Antigravity model already specifies its listed mode. No request was sent."),{unsent:true as const});
  }
  const problem = account && await accountProblem(account.id, path, signal);
  if (problem) throw Object.assign(withText(new ModelError(inEnglish(problem)), problem), { unsent: true as const });
  if (start && provider.raise && !tools && !request.web) {
    const seen = await start.measure(path, signal);
    // What was measured is what starts, and not whatever is found under that name by then.
    if (seen && metadata && seen.key !== metadata.key) throw Object.assign(told(ModelError, "The model executable changed after catalog verification. No request was sent."), { unsent: true as const });
    if (seen) metadata = seen;
  }
  await clearLeftovers();
  const cwd = await mkdtemp(join(tmpdir(), `${RUN_FOLDER}${process.pid}-`));
  // Each Grok program runs in its own home folder, with the person's login file only read by the program itself (#941).
  let grokHome: string | undefined;
  if (grokCommand) grokHome = await mkdtemp(join(tmpdir(), `solum-grok-${grokEvidence?.flavor ?? "cli"}-`));
  const over = account && useAccount(account.id);
  let limits: LimitReading[] | undefined, began = new Date(), stdout = "", atWork: Promise<void> | undefined;
  try {
    if (provider.systemFile) await writeFile(join(cwd, SYSTEM_FILE), request.system);
    if (provider.promptFile) await writeFile(join(cwd, PROMPT_FILE), `${request.system}\n\n${request.prompt}`);
    // Each picture of a marked part is written only for a program that reads it from files of this folder, for its user
    // alone (0600), and is removed right after the run below.
    const pictureFiles = pictures.length && provider.picture?.file ? pictures.map((_, index) => join(cwd, provider.picture!.file!(index))) : [];
    for (const [index, file] of pictureFiles.entries()) await writeFile(file, Buffer.from(pictures[index]!, "base64"), { mode: 0o600 });
    for (const [file, text] of Object.entries(provider.files ?? {})) {
      await mkdir(dirname(join(cwd, file)), { recursive: true });
      await writeFile(join(cwd, file), text);
    }
    for (const [name, text] of Object.entries(tools ? provider.tools?.files?.(tools) ?? {} : {})) await writeFile(join(cwd, name), text, { mode: 0o600 });
    if(metadata&&(await catalogIdentity(path))?.key!==metadata.key)throw Object.assign(told(ModelError,"The model executable changed after catalog verification. No request was sent."),{unsent:true as const});
    if (grokEvidence && (await grokIdentity(path))?.key !== grokEvidence.identity.key)
      throw Object.assign(told(ModelError, "The model executable changed after catalog verification. No request was sent."), { unsent: true as const });
    // From here to the start nothing waits, so one that was stopped by now, or by the check itself, never starts.
    signal.throwIfAborted();
    if (account && !accountIsThere(account)) throw Object.assign(told(ModelError, "The account that is to answer is not on this computer any more. Choose another one in the settings, under Models."), { unsent: true as const });
    // Looked at again right before the call, with the settings and the program as they are now (#520, #954).
    if (pictures.length) {
      if ((await catalogIdentity(path))?.key !== pictureProof!.key)
        throw Object.assign(told(ModelError, "The model executable changed after catalog verification. No request was sent."), { unsent: true as const });
      pictureCheck!({ seesPictures: true, onThisComputer: false });
    }
    start?.decide();
    check();
    signal.throwIfAborted();
    const raised = start?.raised;
    if (raised) {
      request = { ...request, system: start.system(request.system) };
      if (provider.systemFile) writeFileSync(join(cwd, SYSTEM_FILE), request.system);
      start.start(cwd);
      live?.acts();
    }
    began = new Date();
    // After the first argument, because the last argument of Codex stands for its input. Each provider starts with one that takes no value.
    const rawBase = tools ? provider.tools!.args(provider.args, tools) : request.web ? provider.web!.args(provider.args, request.web === "pages") : raised ? raisedArgs(provider, raised.args) : provider.args;
    // What this Grok version does not declare, and what its environment covers instead, is left out of the command (#941).
    const base = command === "codex" && metadata ? codexSearchArgs(rawBase, metadata)
      : grokCommand && grokEvidence ? grokArgsFor(grokEvidence, rawBase) : rawBase;
    const chosen = model ?? request.model;
    const insertAt = grokCommand ? 0 : 1;
    const pictureArgs = pictures.length && provider.picture ? provider.picture.args(pictures.length) : [];
    const args = base.toSpliced(insertAt, 0, ...account?.args ?? [], ...pictureArgs, ...(request.effort ? provider.effort(request.effort) : []), ...(chosen && provider.model ? provider.model(chosen) : []), ...(request.serviceTier==="fast"?["-c",'service_tier="fast"']:[]), ...(shown?.args ?? []));
    const extra = tools ? { ...provider.tools?.env, ...direct(process.env), [TOKEN]: tools.token } : undefined;
    const grokAuth = grokCommand ? grokLoginPath(account?.env ?? process.env, account?.home ?? grokEvidence?.identity.profile) : undefined;
    const runEnv = grokCommand ? grokEnvironment(account?.env ?? process.env, grokHome!, grokAuth)
      : raised ? withoutOurs(environment(provider, cwd, once?.env)) : environment(provider, cwd, once?.env, extra, account?.env);
    let seen = 0, wrote = 0, said: Json[] = [];
    // What comes only because the pieces are shown is taken out again, so that the answer, its usage and its limits are read from the same output as without.
    const pieces = shown && live && linesOf(shown, live);
    let outcome: Ran | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      stdout = ""; seen = 0; wrote = 0; said = [];
      if (attempt && grokEvidence && (await grokIdentity(path))?.key !== grokEvidence.identity.key)
        throw told(ModelError, "The model executable changed after catalog verification. No request was sent.");
      outcome = await runProgram(grokEvidence?.identity.executable ?? path, args, {
        cwd, env: runEnv,
        input: pictures.length && provider.picture?.input ? provider.picture.input(request, pictures) : provider.input(request, !!raised),
        signal,
        read: (chunk) => {
          wrote += chunk.length;
          if ((stdout += pieces ? pieces.read(chunk) : chunk).length + (pieces?.size() ?? 0) > MAX_OUTPUT) throw told(ModelError, "It wrote more than Solum can take in, so it was stopped.");
          const end = stdout.lastIndexOf("\n") + 1, now = eventsOf(stdout.slice(seen, end));
          seen = end;
          if (provider.guard && now.some(provider.guard)) throw told(ModelError, "It used a tool although it has none here, so its answer was thrown away.");
          // A tool of its own ends the run at once, and nothing that came before it counts.
          const stray = tools && now.map((event) => provider.tools!.stray(event, tools)).find(Boolean);
          if (stray) throw told(ModelError, "It has another tool than those of Solum ({tool}), so it was stopped and nothing of its work was kept.", { tool: stray.slice(0, 80) });
          said.push(...now);
          // One with tools of its own can still be at work on the computer after its answer, and that is no time to end it.
          return !raised && !!now.length && provider.isFinal(said);
        },
      });
      // A sandboxed start can fail when another run starts without one at the same moment. One more try solves it (#941).
      if (attempt === 0 && grokCommand && outcome.code !== 0 && GROK_START_RACE.test(outcome.stderr + "\n" + stdout)
        && !eventsOf(stdout).some((event) => event.type === "text" || event.type === "end")) continue;
      break;
    }
    // The pictures of a marked part are removed as soon as the answer is there; a run that threw removes the folder below.
    for (const file of pictureFiles) await rm(file, { force: true }).catch(() => {});
    const { code, stderr: diagnostics, gone } = outcome!;
    if (code === undefined) atWork = gone;
    const stderr = command === "codex" ? codexDiagnostic(diagnostics) : diagnostics;
    if (pieces) stdout += pieces.rest();
    if (start) start.exitCode = code;
    const events = eventsOf(stdout);
    limits = provider.limits(events, began, new Date());
    const hit = hitLimit(limits);
    let answer: ModelAnswer | null = null;
    try {
      answer = provider.parse(stdout);
    } catch (error) {
      // Pieces of an answer were taken out of the output, and they are no refusal.
      // What it reported about its limit counts, whatever its error says. Words that are about a limit too can say more, so they stay.
      if (!hit || LIMIT_REPORT.test((error as Error).message)) throw once?.refused(stdout) && wrote === stdout.length ? Object.assign(error as Error, { unsent: true }) : error;
    }
    if ((code === 0 || provider.isFinal(events)) && answer?.text.trim()) {
      const lists = tools && provider.tools?.lists;
      if (lists && !events.some(lists)) throw told(ModelError, "It did not say which tools it has, so nothing of its work was kept. An older version may not be able to.");
      const left = afterAnswer(limits, request.model), more: Partial<ModelAnswer> = { ...(left.length && { limits: left }), ...(code !== 0 && code !== undefined && { ended: endOf(code, stderr) }) };
      if (!request.web) return { ...answer, ...more };
      const used = events.flatMap((event) => provider.web!.words(event, request.web === "pages"));
      if (used.includes(OTHER_TOOL)) throw told(ModelError, "It used something else than a search of the web, so its answer was thrown away.");
      return { ...answer, ...more, searched: [...new Set(used.filter((words) => typeof words === "string" && words.trim() !== "") as string[])] };
    }
    if (hit) throw withText(new ModelError(inEnglish(limitText(hit)), "limit"), limitText(hit));
    if (stderr.trim()) throw new ModelError(stderr.trim());
    throw code === 0 || code === undefined ? told(ModelError, "It returned no answer.") : told(ModelError, "It stopped with exit code {code}.", { code: String(code) });
  } catch (error) {
    // One that was stopped can have reported a limit before, or what it has used. That it was stopped stays the reason.
    limits ??= provider.limits(eventsOf(stdout), began, new Date());
    // It can have been signed out elsewhere, so the next one asks again.
    if (account) forgetAccountCheck(account.id);
    const usage = provider.usage(eventsOf(stdout));
    if (error instanceof Error) Object.assign(error, limits.length && { limits }, usage && { usage });
    throw error;
  } finally {
    const clear = async () => {
      over?.();
      // Windows keeps files locked for a moment after a program has ended, and a folder as long as something runs in it that the program has
      // left behind. The answer counts all the same, and the next Solum removes the folder (`clearLeftovers`).
      if (grokHome) await rm(grokHome, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
      await rm(cwd, { recursive: true, force: true, maxRetries: 5 }).catch((error: unknown) => { if (GROUPS && !atWork) throw error; });
    };
    if (atWork) void atWork.then(clear); else await clear();
  }
}

/** Reads the output of a program line by line while it comes, and gives back what it would have been without the pieces. */
function linesOf({ extra, read }: NonNullable<CliProvider["live"]>, live: AnswerLive) {
  const report = reporter(live), { written } = report;
  let part = "";
  return {
    size: () => part.length + written.text.length,
    rest: () => part,
    read(chunk: string): string {
      part += chunk;
      let kept = "", at = 0;
      for (let end = part.indexOf("\n"); end >= 0; end = part.indexOf("\n", at)) {
        const line = part.slice(at, end + 1), event = parseJson(line);
        at = end + 1;
        if (!event || !extra?.(event)) kept += line;
        if (event) { read(event, written); report.tell(); }
      }
      part = part.slice(at);
      return kept;
    },
  };
}

/** The exit code, and the last line that the program wrote about it. */
function endOf(code: number | null, stderr: string): string {
  const [line] = stderr.trim().split("\n").slice(-1), ended = code === null ? "It had answered in full, and then something ended it." : `It had answered in full, and then it ended with exit code ${code}.`;
  return line ? `${ended} ${line.slice(0, 300)}` : ended;
}

/** The one address of Ollama that Solum talks to. */
export function ollamaUrl(path: string) {
  const set = process.env.OLLAMA_HOST?.trim() || "127.0.0.1:11434";
  const [, scheme, host] = /^(.*?:\/\/)?([^/]*)/.exec(set) as unknown as [string, string | undefined, string], bare = isIPv6(host);
  // Ollama takes a port alone and an IPv6 address without brackets as well.
  const url = new URL((scheme ?? "http://") + (bare ? `[${host}]` : host.replace(/^(?=:\d*$)/, "127.0.0.1")));
  if (!scheme && (bare || !/:\d+$/.test(host))) url.port = "11434";
  // Ollama uses these addresses to listen everywhere. They are none to connect to.
  if (url.hostname === "0.0.0.0" || url.hostname === "[::]") url.hostname = "127.0.0.1";
  // The name of this computer is the address that only ever means this computer, whatever a resolver says.
  if (url.hostname === "localhost") url.hostname = "127.0.0.1";
  return new URL(path, url);
}

/** Snapshot a literal loopback destination. Never resolve a host or use credentials for a local-only request. */
export function localOllamaUrl(url: URL): URL | undefined {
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

/**
 * Whether Ollama's model can positively be given pictures here (#520): `/api/show` lists `vision` in its capabilities,
 * and — when the configured address is this computer — `/api/tags` names the tag as one of this computer. A
 * metadata-only probe: no text, question or picture is sent, only the model tag. Anything not positively established is
 * false; an offline, older or different server therefore gets no picture.
 */
export async function ollamaPictureSupport(model: string, signal: AbortSignal = new AbortController().signal): Promise<ModelPictureSupport> {
  const configured = ollamaUrl("/api/show"), local = localOllamaUrl(configured);
  const onThisComputer = local !== undefined && await localTagAt(local, model, signal);
  const destination = local ?? configured;
  try {
    const response = await fetch(destination, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model }), redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]),
    });
    if (!response.ok) return { seesPictures: false, onThisComputer };
    return { seesPictures: ollamaCapabilities(await response.json())?.includes("vision") === true, onThisComputer };
  } catch { return { seesPictures: false, onThisComputer }; }
}

/**
 * Whether the program of this command, at this path, declares the documented picture input in its own help right now
 * (#954). Anything not positively shown — no such option, help unreadable, or the file behind the path changed while
 * the help was read — is false.
 */
async function cliPictureProof(command: string, path: string): Promise<CatalogIdentity | undefined> {
  const picture = CLI_PROVIDERS[command]?.picture;
  if (!picture) return undefined;
  const before = await catalogIdentity(path);
  if (!before) return undefined;
  const help = await metadataCommand(path, command === "claude" ? "claude-help" : "codex-help");
  if (!help || (await catalogIdentity(path))?.key !== before.key) return undefined;
  try { return picture.declared(help.stdout) === true ? before : undefined; } catch { return undefined; }
}

/**
 * Whether the model's program — Claude Code or Codex — can be given the picture of a marked part here (#954): only when
 * the program is there and its own help declares the documented picture input right now (`--input-format` with
 * `stream-json` for Claude Code; `--image` on `codex exec` for Codex). Anything not positively shown is false, and so is
 * every other model. Both programs answer at their company, never on this computer.
 */
export async function cliPictureSupport(modelId: string): Promise<ModelPictureSupport> {
  const provider = providerOfChoice(modelId);
  if (provider !== "claude" && provider !== "codex") return { seesPictures: false, onThisComputer: false };
  const path = await findExecutable(provider);
  return { seesPictures: path !== undefined && (await cliPictureProof(provider, path)) !== undefined, onThisComputer: false };
}

/** The same as the whole answer of Ollama: its text in one, with what the last piece says. An error can also come in the middle. */
async function piecesOf(response: Response, live: AnswerLive): Promise<Json | null> {
  const report = reporter(live), { written } = report, decoder = new TextDecoder();
  let rest = "", size = 0, last: Json | undefined;
  const take = (line: string) => {
    const piece = parseJson(line);
    if (!piece || last) return;
    const { content, thinking } = (piece.message ?? {}) as Json;
    if (thinking) written.doing = { kind: "thinking" };
    if (typeof content === "string") written.text += content;
    // Every piece but the last one says that it is not the last.
    if (piece.done !== false) last = piece;
    report.tell();
  };
  for await (const chunk of (response.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    if ((size += chunk.length) > MAX_OUTPUT) throw told(ModelError, "It wrote more than Solum can take in, so it was stopped.");
    const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop()!;
    lines.forEach(take);
  }
  take(rest);
  if (!last) throw new TypeError("The answer has no end.");
  return typeof last.error === "string" ? last : { ...last, message: { content: written.text } };
}

/** The pictures of a request as the bare Base64 that every provider takes; anything over the bound or not a JPEG is refused before anything is sent. */
export function picturesOf(images: readonly ModelImage[] | undefined): string[] {
  if (!images?.length) return [];
  if (images.length > MODEL_IMAGE_LIMITS.count) throw Object.assign(told(ModelError, "The picture of the marked part cannot be used."), { unsent: true as const });
  return images.map(({ mimeType, dataBase64 }) => {
    const bytes = typeof dataBase64 === "string" && mimeType === "image/jpeg" ? Buffer.from(dataBase64, "base64") : Buffer.alloc(0);
    if (bytes.length < 2 || bytes.length > MODEL_IMAGE_LIMITS.bytes || bytes[0] !== 0xff || bytes[1] !== 0xd8)
      throw Object.assign(told(ModelError, "The picture of the marked part cannot be used."), { unsent: true as const });
    return bytes.toString("base64");
  });
}

async function runOllama(model: string, { system, prompt, images }: ModelRequest, signal: AbortSignal, check: () => void, localOnly: boolean, live?: AnswerLive, pictureCheck?: AskOptions["pictureCheck"]): Promise<ModelAnswer> {
  const configured = ollamaUrl("/api/chat"), destination = localOnly ? localOllamaUrl(configured) : configured;
  // Pictures go only to a model that Ollama itself names as seeing pictures, checked again at the address that gets the
  // body right before the call, together with whether that tag is one of this computer and what the user chose (#520).
  const pictures = picturesOf(images);
  if (pictures.length) {
    const support = await ollamaPictureSupport(model, signal);
    if (!support.seesPictures) throw Object.assign(told(ModelError, "The picture of the marked part cannot be used."), { unsent: true as const });
    // Nobody to say whether a picture may leave: a model that is not certainly on this computer gets none.
    if (pictureCheck) pictureCheck(support);
    else if (!support.onThisComputer) throw Object.assign(told(ModelError, "The picture of the marked part cannot be used."), { unsent: true as const });
  }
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
      model, stream: !!live, messages: [{ role: "system", content: system }, { role: "user", content: prompt, ...(pictures.length && { images: pictures }) }],
    }),
    signal,
    // Another address would get the text too, and its refusal would say nothing about the first one.
    redirect: "error",
  });
  const body = live && response.ok ? await piecesOf(response, live) : parseJson(await response.text());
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

export const wasUnsent = (error: unknown) => {
  const { unsent, cause: { code = "", syscall = "connect" } = {} } = error as { unsent?: true; cause?: { code?: string; syscall?: string } };
  // A connection that was there can lose its route too.
  return unsent === true || (NO_CONNECTION.has(code) && ["connect", "getaddrinfo"].includes(syscall));
};

const notReached = (name: string, reason: string | SolumText) => told(ModelError, "Solum could not reach the service of {name}. {reason}", { name, reason }, "offline");

export const cannotSearch = () => told(ModelError, "This model cannot search the web here. Choose Claude or Codex, or switch the search off.");

export const OLLAMA_PREFIX = "ollama/";

/** Whether askModel knows how to run this model. It may still not be installed. "ollama" and "opencode" stand for all of their models. */
export const canAsk = (modelId: string) =>
  modelId === APPLE_MODEL || runnerOf(modelId) !== undefined || apiChoice(modelId) !== undefined || Object.hasOwn(CLI_PROVIDERS, providerOfChoice(modelId)) || modelId === OPENCODE || modelId === "ollama" || (modelId.startsWith(OLLAMA_PREFIX) && modelId.slice(OLLAMA_PREFIX.length).trim() !== "");

/**
 * Whether an incognito chat may go to this model. Ollama has no history of its API, only a log. What keeps a history is the program, so it
 * counts for each of its models too, such as "agy/…" and "opencode/…", also for one that Solum does not know.
 */
export const forgets = (modelId: string) => {
  const program = withoutAccount(modelId).split("/", 1)[0]!;
  return !Object.hasOwn(CLI_PROVIDERS, program) || FORGETTING_CLIS.includes(program);
};

/** How long a model can be told to think. Empty for one that has no such choice. */
export const effortsOf = (modelId: string): readonly Effort[] => Object.hasOwn(CLI_PROVIDERS, withoutAccount(modelId)) ? CLI_PROVIDERS[withoutAccount(modelId)]!.efforts ?? ["low", "medium", "high"] : [];

/** Whether Solum can tell a program which of its models to use. A name for any other would only look as if it did something. */
// AGY supports only verified account-catalog IDs in the explicit picker.
 // Do not enable arbitrary names in provider-level tier settings.
export const takesModel = (modelId: string) => modelId!=="agy"&&modelId!=="grok"&&modelId!=="cursor-agent"&&Object.hasOwn(CLI_PROVIDERS, modelId) && !!CLI_PROVIDERS[modelId]!.model;

/** Whether a model can search the web here. The same list is in the app, where it says who can be chosen. */
export const canSearchWeb = (modelId: string) => providerOfChoice(modelId) === "claude" || providerOfChoice(modelId) === "codex";

/** Whether a model can work with a tool server of Solum: its program can be kept to that server and nothing else. */
export const canUseTools = (modelId: string) => CLI_PROVIDERS[providerOfChoice(modelId)]?.tools !== undefined;

/** Asks one model once. It never falls back to another, because each one sends the user's text somewhere else. */
export async function askModel(
  modelId: string,
  request: ModelRequest,
  { signal, timeoutMs = 300_000, check: mayGo, once = false, localOnly = false, start, live, pictureCheck }: AskOptions = {},
): Promise<ModelAnswer> {
  // A plain name is the login of this computer here. Which account is chosen has been decided by `atAccount` before.
  const exact=namedChoice(modelId), account=accountRun(modelId), at=accountIn(modelId)?modelId:undefined;
  modelId=withoutAccount(modelId);
  if(exact&&localOnly)throw Object.assign(told(ModelError,"It does not run on this computer."),{unsent:true as const});
  if(exact){
    const row=(await providerCatalog(exact.provider,true,at??`${exact.provider}@${OWN_LOGIN}`)).find(row=>row.model===exact.model&&row.serviceTier===exact.serviceTier);
    if(!row||request.model!==undefined&&request.model!==exact.model||request.serviceTier!==undefined&&request.serviceTier!==exact.serviceTier)
      throw Object.assign(told(ModelError,"The selected model or Fast mode is no longer available. No request was sent."),{unsent:true as const});
    if(row.efforts&&request.effort&&!row.efforts.includes(request.effort))
      throw Object.assign(told(ModelError,"This model does not support the selected thinking level. No request was sent."),{unsent:true as const});
    request={...request,model:exact.model,serviceTier:exact.serviceTier};
    modelId=exact.provider;
  }else if(request.serviceTier)throw Object.assign(told(ModelError,"Fast requires an explicit supported named model. No request was sent."),{unsent:true as const});
  const runner = runnerOf(modelId), cli = runner?.cli;
  const apple = modelId === APPLE_MODEL;
  // A picture of a marked part goes to Ollama here (checked in runOllama), and to the Claude Code and Codex programs whose own help declares the picture input (checked in runCli). A model of a company's API with a key goes through `ApiKeys.ask`, which refuses it unless that company's model list says it takes images. Anything else is refused before anything is sent.
  const pictureCli = runner?.command === "claude" || runner?.command === "codex";
  if (request.images?.length && !modelId.startsWith(OLLAMA_PREFIX) && !pictureCli) throw Object.assign(told(ModelError, "The picture of the marked part cannot be used."), { unsent: true as const });
  if (!cli && !apple && !modelId.startsWith(OLLAMA_PREFIX)) throw told(ModelError, "Solum cannot run the model \"{model}\".", { model: modelId });
  if (request.web && !canSearchWeb(modelId)) throw cannotSearch();
  if (request.tools && !cli?.tools) throw new TypeError("This model cannot use tools here.");
  const name = cli?.name ?? (apple ? APPLE_NAME : "Ollama");
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = AbortSignal.any([timeout, ...(signal ? [signal] : []), ...(start ? [start.signal] : [])]);
  let refused: { error: unknown } | undefined, out = false;
  const check = () => {
    try { mayGo?.(); } catch (error) { refused = { error }; throw error; }
    out = true;
  };
  try {
    if (localOnly && runner) throw told(ModelError, "It does not run on this computer.");
    const answer = runner
      ? await runCli(runner, request, combined, check, once ? runner.cli.once : undefined, exact?.provider==="claude"||exact?.provider==="agy"?exact.provider:undefined, start, account, live, pictureCheck)
      : apple ? await runApple(request, combined, check, live)
      : await runOllama(modelId.slice(OLLAMA_PREFIX.length), request, combined, check, localOnly, live, pictureCheck);
    // Who has stopped it gets no answer any more, also not one that was complete by then.
    if (signal?.aborted || start?.signal.aborted) throw Object.assign(new Error("It was stopped."), { usage: answer.usage, limits: answer.limits });
    return answer;
  } catch (error) {
    // Not the fault of the model.
    if (refused) throw refused.error;
    const failure = failed(error), { limits, usage } = error as ModelError;
    if (!out || wasUnsent(error)) failure.unsent = true;
    if (limits) failure.limits = limits;
    // What it cost all the same, where the provider has said so.
    if (usage) failure.usage = usage;
    throw failure;
  }

  function failed(error: unknown): ModelError {
    if (timeout.aborted) return told(ModelError, "{name} did not answer within {seconds} seconds.", { name, seconds: Math.round(timeoutMs / 1000) }, "timeout");
    if (signal?.aborted) return told(ModelError, "{name} was stopped.", { name }, "stopped");
    if (start?.signal.aborted) return told(ModelError, "{name} was stopped, because you took back what it may do. What it had done until then stays.", { name }, "stopped");
    if (error instanceof ModelError) {
      const isLimit = error.kind === "limit" || LIMIT_REPORT.test(error.message), hit = isLimit ? hitLimit(error.limits) : undefined;
      if (modelId === "codex" && !isLimit && !error.answered && codexSignedOut(error.message)) return account
        ? told(ModelError, "Nobody is signed in to the account “{name}”. Sign in to it in the settings, under Models.", { name: accountById(account.id)?.name ?? name })
        : told(ModelError, "{name} is not signed in. Run \"{command}\" in a terminal and sign in there.", { name, command: "codex login" });
      // With a time that is known, in the words of Solum. Those of the program can hold offers to buy more.
      return !isLimit && !error.answered && saysNotReached(error.message) ? notReached(name, reasonOf(error))
        : told(ModelError, "{name}: {reason}", { name, reason: hit?.resetsAt ? limitText(hit) : reasonOf(error) }, isLimit ? "limit" : "failed");
    }
    const code = (error as { cause?: { code?: string } }).cause?.code ?? "";
    if (!cli && NO_CONNECTION.has(code) && ollamaElsewhere()) return notReached(name, `${ollamaUrl("/").hostname}: ${code}`);
    return cli || apple ? told(ModelError, "{name} could not start: {reason}", { name, reason: (error as Error).message }) : told(ModelError, "Ollama is not running. Open it and try again.");
  }
}

/** Where a request to this model goes, as far as can be known from here. */
export async function placeOf(modelId: string): Promise<SentPlace> {
  const account=modelId;
  modelId=providerOfChoice(modelId);
  const cli = runnerOf(modelId)?.cli, api = apiChoice(modelId);
  if (api) return { at: "provider", name: API_VENDORS[api.vendor].name };
  if (cli) {
    let name = cli.name;
    if (modelId === "grok" || modelId === "cursor-agent") {
      const path = await findExecutable(modelId), evidence = path ? await cachedGrok(path) : undefined;
      if (evidence?.family === "grok") name = evidence.flavor === "build" ? "Grok Build" : "Grok CLI";
    }
    return { at: "provider", name: accountPlace(account, name) };
  }
  if (modelId === APPLE_MODEL) return { at: "here" };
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

export function ollamaElsewhere(): string | undefined {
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
/** Whether a Grok CLI (1.x) or Grok Build (2.x) has a signed-in account, by its own status command only. */
async function checkGrokSignIn(modelId: "grok" | "cursor-agent", path: string | undefined, { signal, timeoutMs, exactly }: {
  signal?: AbortSignal; timeoutMs: number; exactly?: { program: string; env: NodeJS.ProcessEnv };
}): Promise<SignInCheck> {
  if (!path) return { signedIn: null, note: await goneProgram(modelId) ? GONE : `The ${modelId} command was not found on PATH.` };
  const timeout = AbortSignal.timeout(timeoutMs), combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const baseEnv = exactly?.env ?? process.env;
  const evidence = await probeGrok(path, combined, baseEnv);
  const label = evidence?.family === "grok" ? evidence.flavor === "build" ? "Grok Build" : "Grok CLI"
    : modelId === "cursor-agent" ? "Grok Build" : "Grok CLI";
  if (modelId === "cursor-agent" && evidence && evidence.flavor !== "build")
    return { signedIn: null, note: evidence.family === "cursor" ? "This cursor-agent is the old Cursor CLI. Solum sends nothing to it." : "cursor-agent did not say that it is Grok Build. Solum sends nothing to it." };
  const status = evidence?.status ?? "unknown";
  const compatibility: Pick<SignInCheck, "compatibility" | "compatibilityNote"> = {
    compatibility: status, compatibilityNote: inEnglish(grokCompatibilityText(label, status, evidence?.missingLacks)),
  };
  if (!evidence || evidence.family !== "grok" || status === "unknown" || combined.aborted)
    return { signedIn: null, note: `${label}'s account status could not be checked. Solum did not start sign-in.`, ...compatibility };
  if ((await grokIdentity(path, baseEnv))?.key !== evidence.identity.key)
    return { signedIn: null, note: `${label}'s account status could not be checked. Solum did not start sign-in.`, compatibility: "unchecked", compatibilityNote: inEnglish(grokCompatibilityText(label, "unchecked")) };
  const build = evidence.flavor === "build";
  // 2.x has whoami --format json; 1.x begins its models listing with the sign-in. Either known way is enough.
  const method = build ? evidence.whoami ? "whoami" : evidence.models ? "models" : undefined
    : evidence.models ? "models" : evidence.whoami ? "whoami" : undefined;
  if (!method) return { signedIn: null, note: inEnglish(grokCompatibilityText(label, evidence.missingLacks ? "incompatible" : "unknown", evidence.missingLacks)), ...compatibility };
  const home = await mkdtemp(join(tmpdir(), "solum-grok-status-"));
  try {
    const env = grokEnvironment(baseEnv, home, grokLoginPath(baseEnv, evidence.identity.profile));
    const args = method === "whoami" ? ["whoami", "--format", "json"] : ["models"];
    const stdout = await new Promise<string>((resolve) => {
      const child = startProgram(evidence.identity.executable, args, {
        cwd: home, detached: inGroup(), stdio: ["ignore", "pipe", "ignore"], windowsHide: true, env,
      });
      let text = "";
      // With all that it has started, and not only asked to end. The answer waits until it is gone.
      const end = () => { endTree(child); child.stdout.destroy(); };
      if (combined.aborted) end(); else combined.addEventListener("abort", end, { once: true });
      const over = (value: string) => { combined.removeEventListener("abort", end); resolve(value); };
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => { text = (text + chunk).slice(0, 8000); });
      child.on("error", () => over(""));
      child.on("close", (code) => over(combined.aborted || code === null ? "" : text));
      // Windows throws at once when the file is no program.
    }).catch(() => "");
    if ((await grokIdentity(path, baseEnv))?.key !== evidence.identity.key)
      return { signedIn: null, note: `${label}'s account status could not be checked. Solum did not start sign-in.`, compatibility: "unchecked", compatibilityNote: inEnglish(grokCompatibilityText(label, "unchecked")) };
    const known = signedInFromGrok(method === "whoami" ? "build" : "cli", stdout);
    if (known === true) return { signedIn: true, note: `${label} is signed in.`, ...compatibility };
    if (known === false) return { signedIn: false, note: `${label} is not signed in. Run "${modelId} login" in a terminal and sign in there.`, ...compatibility };
    return { signedIn: null, note: `${label} did not say whether an account is signed in. An older version may not be able to.`, ...compatibility };
  } finally { await rm(home, { recursive: true, force: true }).catch(() => {}); }
}

export async function checkSignIn(modelId: string, { signal, timeoutMs = 15_000, exactly }: CallOptions & {
  /** This file with this environment and nothing else, instead of what is on the PATH with the environment of solumd. */
  exactly?: { program: string; env: NodeJS.ProcessEnv };
} = {}): Promise<SignInCheck | null> {
  if (accountRun(modelId)) return accountSignIn(modelId, { signal, timeoutMs });
  modelId = providerOfChoice(modelId);
  const grokPath = exactly?.program ?? await findExecutable(modelId);
  if (modelId === "grok" || modelId === "cursor-agent") return checkGrokSignIn(modelId, grokPath, { signal, timeoutMs, exactly });
  const { cli } = runnerOf(modelId) ?? {};
  if (!cli?.signInStatus) return null;
  const { name, signInStatus, env, signedIn } = cli;
  const path = grokPath;
  if (!path) return { signedIn: null, note: await goneProgram(modelId) ? GONE : `The ${modelId} command was not found on PATH.` };
  if (!exactly && isOther(modelId, await programSaid(path))) return { signedIn: null, note: OTHER };
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const { code, stdout } = await new Promise<{ code: number | null; stdout: string }>((resolve) => {
    const child = startProgram(path, signInStatus, {
      cwd: tmpdir(), detached: inGroup(),
      stdio: signedIn ? ["ignore", "pipe", "ignore"] : "ignore", windowsHide: true, env: exactly ? { ...env, ...exactly.env } : { ...env, ...process.env },
    });
    let stdout = "";
    // With all that it has started, and not only asked to end. The answer waits until it is gone.
    const end = () => { endTree(child); child.stdout?.destroy(); };
    if (combined.aborted) end(); else combined.addEventListener("abort", end, { once: true });
    const over = (result: { code: number | null; stdout: string }) => { combined.removeEventListener("abort", end); resolve(result); };
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => { stdout = (stdout + chunk).slice(0, 4000); });
    child.on("error", () => over({ code: null, stdout: "" }));
    // One that was ended says nothing. Windows gives it the code 1 then, which would be a no.
    child.on("close", (code) => over({ code: combined.aborted ? null : code, stdout }));
    // Windows throws at once when the file is no program.
  }).catch(() => ({ code: null, stdout: "" }));
  const known = signedIn ? (code === 0 ? signedIn(stdout) : null) : code === 0 ? true : code === 1 ? false : null;
  if (known === true) return { signedIn: true, note: `${name} is signed in.` };
  if (known === false) return { signedIn: false, note: `${name} is not signed in. Run "${modelId}" in a terminal and sign in there.` };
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
async function openCodeModels(look: boolean): Promise<ModelProviderInfo[]> {
  const entry = { kind: "cli", command: OPENCODE } as const;
  const path = await findExecutable(OPENCODE);
  if (!path) return [{ ...entry, id: OPENCODE, name: "OpenCode", available: false, note: await goneProgram(OPENCODE) ? GONE : "Command unavailable on PATH." }];
  const said = await (look ? askedProgram(OPENCODE, path) : programSaid(path)), why = isOther(OPENCODE, said) ? OTHER : isOldOpenCode(said) ? OLD_OPENCODE : undefined;
  if (why) return [{ ...entry, id: OPENCODE, name: "OpenCode", installed: true, available: false, note: why }];
  return Object.entries(OPENCODE_MODELS).map(([model, { name, terms }]) => ({
    ...entry, id: `${OPENCODE}/${model}`, name: `${name} (OpenCode)`, model, available: true, note: OPENCODE_NOTES[terms], ...(terms === "learns" && { learns: true }),
  }));
}

/**
 * Where a request to Ollama goes, from what `detectAvailableModels` has found. One model on the servers of Ollama is enough to name them.
 * An address elsewhere counts even while nothing answers there, because it is what a request would go to.
 */
export function ollamaPlace(models: readonly ModelProviderInfo[]): "absent" | "this-computer" | "another-computer" | "ollama-cloud" {
  const found = models.filter(({ command, available }) => command === "ollama" && available);
  try {
    if (ollamaElsewhere()) return "another-computer";
  } catch {
    return "absent"; // That is no address, so nothing can be sent there.
  }
  return !found.length ? "absent" : found.some(({ kind }) => kind !== "local") ? "ollama-cloud" : "this-computer";
}

export async function detectAvailableModels({ includeOllama = true, look = false }: {
  includeOllama?: boolean;
  /** After Setup only. Ask Grok and OpenCode for their version, and Grok for its controls, without a login or a prompt. "once" does that only for a file that was never inspected. */
  look?: boolean | "once";
} = {}): Promise<ModelProviderInfo[]> {
  const commands = [
    ...Object.entries(CLI_PROVIDERS).filter(([id]) => id !== OPENCODE).map(([id, { name }]) => ({ id, name, why: undefined as string | undefined })),
    ...Object.entries(UNSUPPORTED).map(([id, { name, why }]) => ({ id, name, why: why as string | undefined })),
  ];
  const clis = commands.map(async ({ id, name, why }): Promise<ModelProviderInfo> => {
    const executable=await findExecutable(id),found=executable!==undefined,said=executable?await programSaid(executable):undefined;
    const absent=!found&&await goneProgram(id)?GONE:"Command unavailable on PATH.";
    if (executable && (id === "grok" || id === "cursor-agent")) {
      const evidence = await (look === "once" ? seenGrok : cachedGrok)(executable) ?? (look ? await probeGrok(executable) : undefined);
      const family = evidence?.family ?? said?.is, version = evidence ? evidence.version : said?.version;
      if (isOther(id, { is: family ?? "unknown", version: version ?? null })) return { id, name: id, kind: "cli", command: id, installed: true, available: false, note: OTHER };
      if (id === "cursor-agent" && family !== "grok") {
        const oldCursor = family === "cursor";
        return { id, name: oldCursor ? "Cursor CLI" : id, kind: "cli", command: id, installed: true, available: false,
          note: oldCursor ? CURSOR_UNSUPPORTED_WHY : family ? UNASKED.unknown : UNASKED.unseen };
      }
      const product = family === "unknown" ? id : programName("grok", version), compatibility = evidence?.status ?? "unchecked";
      const available = evidence?.family === "grok" && compatibility === "compatible";
      return { id, name: product, kind: "cli", command: id, installed: true, available, compatibility,
        ...(evidence?.missingLacks && { compatibilityMissing: evidence.missingLacks }),
        note: inEnglish(grokCompatibilityText(product, compatibility, evidence?.missingLacks)),
        ...(available && { efforts: evidence.effort ? effortsOf(id) : [], takesModel: false }) };
    }
    if(isOther(id,said))return {id,name,kind:"cli",command:id,installed:true,available:false,note:OTHER};
    if (id === "grok" || id === "cursor-agent") return { id, name: id === "cursor-agent" ? "Cursor CLI" : name, kind: "cli", command: id, installed: false, available: false, note: absent };
    return {
      id, name, kind: "cli", command: id, available: found && !why,
      note: !found ? absent
        : why ?? `Runs through the ${id} command, with the account signed in there. It receives your message and matching notes.`,
      ...(!why && { efforts: effortsOf(id), takesModel: takesModel(id) }),
    };
  });
  return [
    { id: "solum-local", name: "Solum Local", kind: "builtin", available: true,
      note: "Offline workspace tools; no language model." },
    ...(await Promise.all(clis)),
    ...(await openCodeModels(!!look)),
    // Apple's last, because it is the smallest.
    ...(includeOllama ? [...await ollamaModels(), ...await appleModels()] : []),
  ];
}
