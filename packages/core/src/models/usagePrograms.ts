import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { endsWithAll, inGroup } from "../processTree.js";
import { startProgram } from "../startProgram.js";
import { catalogIdentity } from "./catalogProcess.js";
import { helpHasCommand } from "./grokCompatibility.js";
import { recognizeProgram } from "./programs.js";

// How Claude Code, Cursor and Grok are asked for their usage. None of these sends a prompt, and none opens a file with a sign-in.

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};

/** What came of asking. With nothing in it, the program was asked and gave no number, or cannot be asked in this version. */
export interface UsageAnswer {
  data?: unknown;
  signedOut?: true;
  /** It did not end, ended with an error, or wrote what nobody can read. */
  failed?: true;
  /** The command is called cursor-agent, and Grok Build answered. */
  grokBuild?: true;
  /** The plan command has a different schema from the ACP billing extension. */
  grokPlan?: true;
}

const MAX_BYTES = 128 * 1024, FAILED: UsageAnswer = { failed: true };

interface Ran { code: number | null; stdout: string; stderr: string; answer?: UsageAnswer }
/** Gets each line of a program as JSON, and says when that is enough. */
type Talk = (send: (line: Json) => void) => (line: Json) => UsageAnswer | undefined;

/** Undefined when it did not end in time, could not be started, or wrote too much or no JSON where it should. */
async function run(path: string, args: string[], signal: AbortSignal, env: NodeJS.ProcessEnv = process.env, talk?: Talk): Promise<Ran | undefined> {
  if (signal.aborted) return undefined;
  const cwd = await mkdtemp(join(tmpdir(), "solum-quota-"));
  try {
    return await new Promise<Ran | undefined>((resolve) => {
      const own = Object.fromEntries(Object.entries(env).filter(([name]) => !/^SOLUM_/i.test(name)));
      const child = startProgram(path, args, { cwd, stdio: "pipe", windowsHide: true, detached: inGroup(), env: own });
      const end = endsWithAll(child);
      let stdout = "", stderr = "", bytes = 0, over = false, answer: UsageAnswer | undefined;
      const stop = (found?: UsageAnswer, soon = false) => {
        if (soon) end(true);
        if (over) return;
        over = true; answer = found;
        end(soon);
      };
      const aborted = () => stop(undefined, true);
      signal.addEventListener("abort", aborted, { once: true });
      if (signal.aborted) aborted();
      child.once("error", () => { signal.removeEventListener("abort", aborted); resolve(undefined); });
      child.once("close", (code) => {
        signal.removeEventListener("abort", aborted);
        resolve(over && !answer ? undefined : { code, stdout, stderr, ...(answer && { answer }) });
      });
      child.stdin.on("error", () => {});
      const hear = talk?.((line) => { if (!over) child.stdin.write(`${JSON.stringify(line)}\n`); });
      if (!hear) child.stdin.end();
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-2000); });
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        if (over) return;
        if ((bytes += Buffer.byteLength(chunk)) > MAX_BYTES) return stop();
        stdout += chunk;
        for (let at: number; hear && !over && (at = stdout.indexOf("\n")) >= 0;) {
          const line = stdout.slice(0, at);
          stdout = stdout.slice(at + 1);
          if (!line.trim()) continue;
          let found: UsageAnswer | undefined;
          try { found = hear(obj(JSON.parse(line))); } catch { return stop(); }
          if (found) stop(found);
        }
      });
      // Windows throws at once when the file is no program.
    }).catch(() => undefined);
  } finally { await rm(cwd, { recursive: true, force: true }); }
}

const isOn = (value: string | undefined) => !!value && !/^(0|false|no|off)$/i.test(value.trim());

/**
 * One request for its numbers and no message, so no model gets anything. The rest is what every request of Solum has: without the user's own
 * setup, servers, commands and tools. Its documented `-p /usage` is not used, because a version without that command sends it to the model as text.
 */
export async function askClaudeUsage(path: string, signal: AbortSignal, env?: NodeJS.ProcessEnv): Promise<UsageAnswer> {
  // With this, Claude Code repeats what it knew before. It is the user's own switch, so it holds for every account, and an old number is none.
  if (isOn(process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC)) return {};
  const ran = await run(path, [
    "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
    "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--disable-slash-commands", "--no-session-persistence",
  ], signal, env, (send) => {
    send({ type: "control_request", request_id: "usage", request: { subtype: "get_usage", skip_behaviors: true } });
    return ({ type, response }) => {
      const { request_id: id, subtype, response: data } = obj(response);
      return type !== "control_response" || id !== "usage" ? undefined : subtype === "success" ? { data } : FAILED;
    };
  });
  return ran?.answer ?? FAILED;
}

const UNKNOWN_METHOD = -32601;
/** As in every start of Grok by Solum. */
const GROK_ENV = { GROK_MEMORY: "0", GROK_DISABLE_AUTOUPDATER: "1" };

async function askGrok(path: string, signal: AbortSignal, env: NodeJS.ProcessEnv): Promise<UsageAnswer> {
  const ran = await run(path, ["agent", "--no-leader", "stdio"], signal, { ...env, ...GROK_ENV }, (send) => {
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } } });
    let began = false;
    // What it asks for by itself gets no answer.
    return ({ id, method, result, error }) => {
      if (method !== undefined || (id !== 1 && id !== 2)) return undefined;
      if (error !== undefined) {
        const { code, message } = obj(error);
        return /^authentication required\b/i.test(String(message)) ? { signedOut: true } : code === UNKNOWN_METHOD && id === 2 ? {} : FAILED;
      }
      if (id === 2) return began ? { data: result } : FAILED;
      if (!began) send({ jsonrpc: "2.0", id: 2, method: "_x.ai/billing", params: {} });
      began = true;
      return undefined;
    };
  });
  return ran?.answer ?? FAILED;
}

/** What a program is and can be asked. Looked up again when the file changes. A word that a program does not know as a command could be a prompt for it. */
type Reader = "grok" | "grok-with-plan" | "grok-plan" | "cursor" | "neither";
const known = new Map<string, Reader>();
async function kindOf(command: "grok" | "cursor-agent", path: string, signal: AbortSignal, env: NodeJS.ProcessEnv): Promise<{ executable: string; kind: Reader } | undefined> {
  const identity = await catalogIdentity(path);
  if (!identity) return undefined;
  const { executable, key } = identity, before = known.get(key);
  if (before) return { executable, kind: before };
  const look = async (): Promise<Reader | undefined> => {
    // Grok Build installs itself as cursor-agent, too. What the name leads to and its version tell the two apart.
    const version = command === "grok" || /^grok\b/i.test(basename(executable)) ? undefined : await run(executable, ["--version"], signal, env);
    if (version && version.code !== 0 || signal.aborted) return undefined;
    const is = version ? recognizeProgram(command, version.stdout).is : "grok", isGrok = is === "grok";
    if (!isGrok && is !== "cursor") return "neither";
    const help = await run(executable, ["--help"], signal, isGrok ? { ...env, ...GROK_ENV } : env);
    if (!help || help.code !== 0) return undefined;
    const usage = helpHasCommand(help.stdout, "usage");
    if (!isGrok) return usage ? "cursor" : "neither";
    if (helpHasCommand(help.stdout, "agent")) return usage ? "grok-with-plan" : "grok";
    return usage ? "grok-plan" : "neither";
  };
  const kind = await look();
  if (!kind) return undefined;
  if (known.size > 20) known.clear();
  known.set(key, kind);
  return { executable, kind };
}

/** Of Grok, and of whatever the command cursor-agent is. `env` is that of one account. */
export async function askGrokOrCursorUsage(command: "grok" | "cursor-agent", path: string, signal: AbortSignal, env: NodeJS.ProcessEnv = process.env): Promise<UsageAnswer> {
  const found = await kindOf(command, path, signal, env);
  if (!found) return FAILED;
  if (found.kind === "neither") return {};
  if (found.kind === "cursor") return askUsage(found.executable, signal, env);
  const build = command === "cursor-agent" ? { grokBuild: true as const } : {};
  // Unified Build omits the billing extension. Only try a second interface for an unsupported
  // method, never after an authentication failure, an abort or a transient transport error.
  if (found.kind !== "grok-plan") {
    const billing = await askGrok(found.executable, signal, env);
    if (found.kind === "grok" || billing.failed || billing.signedOut || billing.data !== undefined || signal.aborted)
      return { ...billing, ...build };
  }
  const own = { ...env, ...GROK_ENV };
  const help = await run(found.executable, ["usage", "--help"], signal, own);
  if (!help || help.code !== 0) return { ...FAILED, ...build };
  // Older versions only count tokens in a session. Never pass a session or fall back to a prompt.
  if (!/^\s+--json(?:\s|$)/m.test(help.stdout) || !/\bplan['’]s usage limit\b/i.test(help.stdout)) return build;
  const plan = await askUsage(found.executable, signal, own);
  if (plan.data === undefined) return { ...plan, ...build };
  const { status, partialFailure, usedPercent, resetsAt } = obj(plan.data);
  if (partialFailure != null || (status !== "ok" && status !== "limit_reached")) return { ...FAILED, ...build };
  return { ...build, grokPlan: true, data: { status, usedPercent, resetsAt } };
}

async function askUsage(path: string, signal: AbortSignal, env: NodeJS.ProcessEnv): Promise<UsageAnswer> {
  const ran = await run(path, ["usage", "--json"], signal, env);
  if (!ran) return FAILED;
  // It says so only there. Nothing else of it is read.
  if (ran.code !== 0) return !ran.stdout.trim() && /\bnot (signed|logged) in\b/i.test(ran.stderr) ? { signedOut: true } : FAILED;
  try { return { data: JSON.parse(ran.stdout) }; } catch { return FAILED; }
}
