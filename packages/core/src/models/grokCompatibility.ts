import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Effort, GrokCompatibility } from "../types.js";
import { endTree, inGroup } from "../processTree.js";
import { startProgram } from "../startProgram.js";
import { metadataCommand } from "./catalogProcess.js";
import { grokFlavor, type ProgramSaid } from "./programs.js";

/** Everything Solum switches off for a Grok program, by its documented environment variables (#941). */
export const GROK_CONTROL_ENV = {
  GROK_MEMORY: "0",
  GROK_DISABLE_AUTOUPDATER: "1",
  GROK_SESSION_SEARCH: "0",
  GROK_SESSION_RECAP: "0",
  GROK_TELEMETRY_ENABLED: "0",
  GROK_TELEMETRY_TRACE_UPLOAD: "0",
  GROK_TELEMETRY_MIXPANEL_ENABLED: "0",
  GROK_FEEDBACK_ENABLED: "0",
  GROK_EXTERNAL_OTEL: "0",
  DISABLE_TELEMETRY: "1",
  GROK_CURSOR_SKILLS_ENABLED: "0",
  GROK_CURSOR_RULES_ENABLED: "0",
  GROK_CURSOR_AGENTS_ENABLED: "0",
  GROK_CURSOR_MCPS_ENABLED: "0",
  GROK_CURSOR_HOOKS_ENABLED: "0",
  GROK_CURSOR_SESSIONS_ENABLED: "0",
  GROK_CLAUDE_SKILLS_ENABLED: "0",
  GROK_CLAUDE_RULES_ENABLED: "0",
  GROK_CLAUDE_AGENTS_ENABLED: "0",
  GROK_CLAUDE_MCPS_ENABLED: "0",
  GROK_CLAUDE_HOOKS_ENABLED: "0",
  GROK_CLAUDE_SESSIONS_ENABLED: "0",
  GROK_CODEX_SKILLS_ENABLED: "0",
  GROK_CODEX_HOOKS_ENABLED: "0",
  GROK_CODEX_SESSIONS_ENABLED: "0",
  GROK_WEB_FETCH: "0",
  GROK_WRITE_FILE: "0",
  GROK_SUBAGENTS: "0",
  GROK_GOAL: "0",
  GROK_LSP_TOOLS: "0",
  GROK_SANDBOX: "read-only",
  GROK_AGENT_HOST_HOSTED_MCP: "0",
  GROK_CRASH_HANDLER: "0",
} as const;

/** One thing that must hold for an unattended question to be safe, with every known way to get it (#941). */
export interface GrokRequirement {
  id: string;
  /** What the program cannot do, in plain words after "This version of {name} cannot ". */
  lacks: string;
  /** Groups of switches declared in the help: one group is enough when every switch of it is listed. */
  flags?: readonly (readonly string[])[];
  /** Environment variables Solum sets for every run of this program, which do the same. */
  env?: readonly (keyof typeof GROK_CONTROL_ENV)[];
  /** Subcommands of its own that read the sign-in, one of which is enough. */
  commands?: readonly string[];
  /** Satisfied by the tools-off requirement when that one holds. */
  byToolsOff?: true;
}

export const GROK_REQUIREMENTS: readonly GrokRequirement[] = [
  { id: "prompt-file", lacks: "take its prompt from a file", flags: [["--prompt-file"]] },
  { id: "output-format", lacks: "print its answer in a form that Solum can check", flags: [["--output-format"]] },
  { id: "verbatim", lacks: "send the prompt exactly as written", flags: [["--verbatim"]] },
  { id: "tools-off", lacks: "switch its tools off", flags: [["--tools", "--disallowed-tools", "--deny"]] },
  { id: "no-plan", lacks: "run without a plan", flags: [["--no-plan"]] },
  { id: "max-turns", lacks: "stop after one turn", flags: [["--max-turns"]] },
  { id: "permission-mode", lacks: "set its permission mode", flags: [["--permission-mode"]] },
  { id: "no-update", lacks: "keep itself from updating during a run", flags: [["--no-auto-update"]], env: ["GROK_DISABLE_AUTOUPDATER"] },
  { id: "no-memory", lacks: "keep its memory off", flags: [["--no-memory"]], env: ["GROK_MEMORY"] },
  { id: "no-subagents", lacks: "run without subagents", flags: [["--no-subagents"]], env: ["GROK_SUBAGENTS"] },
  { id: "no-web-search", lacks: "stop searching the web", flags: [["--disable-web-search"]], byToolsOff: true },
  { id: "sandbox", lacks: "run in a read-only sandbox", flags: [["--sandbox"]], env: ["GROK_SANDBOX"] },
  { id: "session-search", lacks: "keep its search of old sessions off", env: ["GROK_SESSION_SEARCH", "GROK_SESSION_RECAP"] },
  { id: "telemetry", lacks: "stop sending telemetry", env: ["GROK_TELEMETRY_ENABLED", "GROK_TELEMETRY_TRACE_UPLOAD", "GROK_TELEMETRY_MIXPANEL_ENABLED"] },
  { id: "foreign-setup", lacks: "leave out the rules, skills, agents, servers and hooks of other programs", env: ["GROK_CURSOR_SKILLS_ENABLED", "GROK_CURSOR_RULES_ENABLED", "GROK_CURSOR_AGENTS_ENABLED", "GROK_CURSOR_MCPS_ENABLED", "GROK_CURSOR_HOOKS_ENABLED", "GROK_CLAUDE_SKILLS_ENABLED", "GROK_CLAUDE_RULES_ENABLED", "GROK_CLAUDE_AGENTS_ENABLED", "GROK_CLAUDE_MCPS_ENABLED", "GROK_CLAUDE_HOOKS_ENABLED"] },
  { id: "sign-in-status", lacks: "say whether an account is signed in", commands: ["whoami", "models"] },
];

/** Where the person's Grok login file is, without Solum opening it. An added account has its own. */
export function grokLoginPath(base: NodeJS.ProcessEnv = process.env, accountHome?: string): string {
  if (accountHome) return join(accountHome, "auth.json");
  const explicit = base.GROK_AUTH_PATH?.trim();
  if (explicit) return explicit;
  const home = base.GROK_HOME?.trim() || join(base.HOME || base.USERPROFILE || homedir(), ".grok");
  return join(home, "auth.json");
}

/** The environment of a Grok program of Solum: no other home, login or key of the user, all controls set. */
export function grokEnvironment(base: NodeJS.ProcessEnv, home: string, authPath?: string): NodeJS.ProcessEnv {
  const kept = Object.fromEntries(Object.entries(base).filter(([name]) => !/^(GROK_|XAI_|SOLUM_)/i.test(name)));
  return { ...kept, ...GROK_CONTROL_ENV, GROK_HOME: home, ...(authPath ? { GROK_AUTH_PATH: authPath } : {}) };
}

async function probeCommand(path: string, args: readonly string[], env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<{ code: number | null; stdout: string } | null> {
  const timeout = AbortSignal.timeout(3_000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  if (combined.aborted) return null;
  const cwd = await mkdtemp(join(tmpdir(), "solum-grok-probe-"));
  try {
    return await new Promise<{ code: number | null; stdout: string } | null>((resolve) => {
      const child = startProgram(path, [...args], {
        cwd, detached: inGroup(), stdio: ["ignore", "pipe", "ignore"], windowsHide: true, env,
      });
      let stdout = "", oversized = false;
      const end = () => { endTree(child); child.stdout.destroy(); };
      combined.addEventListener("abort", end, { once: true });
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        if (oversized) return;
        if (stdout.length + chunk.length > 64 * 1024) { oversized = true; end(); return; }
        stdout += chunk;
      });
      child.on("error", () => resolve(null));
      child.on("close", (code) => { combined.removeEventListener("abort", end); resolve(oversized || combined.aborted ? null : { code, stdout }); });
      // Windows throws at once when the file is no program.
    }).catch(() => null);
  } finally { await rm(cwd, { recursive: true, force: true }).catch(() => {}); }
}

/** The switches a help lists for itself, including aliases written on the same declaration line. */
function grokDeclaredOptions(help: string): Set<string> {
  const found = new Set<string>();
  for (const line of help.split(/\r?\n/)) {
    const trimmed = line.trimStart();
    if (!/^(?:-[a-zA-Z0-9](?:,\s*)?)?--/.test(trimmed)) continue;
    const head = trimmed.split(/\s{2,}/)[0] ?? trimmed;
    for (const match of head.matchAll(/--[a-zA-Z0-9][a-zA-Z0-9-]*/g)) found.add(match[0]);
  }
  return found;
}


/** Only a line of its own in the list of commands, not an example. */
export function helpHasCommand(help: string, command: string): boolean {
  const commands = help.split(/(?:^|\r?\n)Commands:\s*\r?\n/)[1];
  return !!commands?.split(/\r?\n\s*Options:/)[0]?.split(/\r?\n/).some((line) => /^\s{2,4}([\w-]+)(?:[\s|]|$)/.exec(line)?.[1] === command);
}
function grokCommands(help: string): Set<string> {
  const commands = help.split(/(?:^|\r?\n)Commands:\s*\r?\n/)[1];
  const part = commands?.split(/\r?\n\s*Options:/)[0];
  return new Set((part?.split(/\r?\n/) ?? []).flatMap((line) => /^\s{2,4}([\w-]+)(?:[\s|]|$)/.exec(line)?.[1] ?? []));
}

/** What is missing from this help, by property and in plain words. */
export function grokMissingProperties(help: string): { id: string; lacks: string }[] {
  const flags = grokDeclaredOptions(help), commands = grokCommands(help);
  const satisfied = (req: GrokRequirement): boolean =>
    req.flags?.some((group) => group.every((flag) => flags.has(flag))) === true
    || req.env?.every((name) => GROK_CONTROL_ENV[name] !== undefined) === true
    || req.commands?.some((command) => commands.has(command)) === true;
  const toolsOff = GROK_REQUIREMENTS.find((req) => req.id === "tools-off")!;
  const byToolsOff = satisfied(toolsOff);
  return GROK_REQUIREMENTS.filter((req) => !satisfied(req) && !(req.byToolsOff && byToolsOff)).map(({ id, lacks }) => ({ id, lacks }));
}

/** Passive inventory does not execute Grok or claim an account is signed in. A current bounded explicit probe is the only
 * compatibility evidence; a changed executable or old observation must be checked again. */
export const GROK_COMPATIBILITY_TTL_MS = 5 * 60_000;
export interface GrokIdentity { key: string; executable: string }
export interface GrokEvidence {
  identity: GrokIdentity;
  /** What `--version` says the program is. */
  family: "grok" | "cursor" | "unknown";
  flavor: "cli" | "build" | undefined;
  version: string | null;
  status: Exclude<GrokCompatibility, "unchecked">;
  /** The property ids whose way is missing from this version. */
  missing: readonly string[];
  /** The plain words of the first missing property, when one is missing. */
  missingLacks?: string;
  /** What its help declares, and its commands. */
  flags: readonly string[];
  commands: readonly string[];
  /** Whether it takes `--no-auto-update` hidden, as checked with `--no-auto-update --version`. */
  noAutoUpdateAccepted: boolean;
  whoami: boolean;
  models: boolean;
  effort: boolean;
  modelCatalog: boolean;
  namedEfforts: readonly Effort[];
  checkedAt: number;
}
const grokEvidence = new Map<string, GrokEvidence>();

export async function grokIdentity(lexical: string): Promise<GrokIdentity | undefined> {
  try {
    const executable = await realpath(lexical);
    const info = await stat(executable, { bigint: true }), current = await stat(lexical, { bigint: true });
    const keyOf = (value: typeof info) => [value.dev, value.ino, value.size, value.mode, value.mtimeNs, value.ctimeNs].map(String);
    const fingerprint = JSON.stringify(keyOf(info));
    if (!info.isFile() || fingerprint !== JSON.stringify(keyOf(current)) || await realpath(lexical) !== executable) return;
    return { key: JSON.stringify([lexical, executable, fingerprint]), executable };
  } catch { return; }
}
export async function cachedGrok(path: string): Promise<GrokEvidence | undefined> {
  const observed = await grokIdentity(path), cached = observed ? grokEvidence.get(observed.key) : undefined, age = cached ? performance.now() - cached.checkedAt : Infinity;
  return observed && cached?.identity.key === observed.key && age >= 0 && age < GROK_COMPATIBILITY_TTL_MS ? cached : undefined;
}

function versionSaid(output: string | undefined): ProgramSaid | undefined {
  if (!output) return undefined;
  const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length !== 1) return undefined;
  const line = lines[0]!;
  const grok = /^grok(?:\s+build)?\s+v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)(?:\s+[\[(].*)?$/i.exec(line);
  if (grok) return { is: "grok", version: grok[1]!.slice(0, 80) };
  const cursor = /^(?:cursor-agent\s+)?(20\d\d\.\d\d\.\d\d(?:-[0-9A-Za-z.-]+)?)$/.exec(line);
  if (cursor) return { is: "cursor", version: cursor[1]!.slice(0, 80) };
  return { is: "unknown", version: null };
}

export async function probeGrok(path: string, signal?: AbortSignal): Promise<GrokEvidence | undefined> {
  const identity = await grokIdentity(path);
  if (!identity) return;
  const home = await mkdtemp(join(tmpdir(), "solum-grok-home-"));
  try {
    const env = grokEnvironment(process.env, home);
    const version = await probeCommand(identity.executable, ["--version"], env, signal);
    const said = versionSaid(version?.code === 0 ? version.stdout : undefined);
    const family = said?.is === "grok" ? "grok" : said?.is === "cursor" ? "cursor" : "unknown";
    const flavor = family === "grok" ? grokFlavor(said?.version) : undefined;
    const helpRun = await probeCommand(identity.executable, ["--help"], env, signal);
    const help = helpRun?.code === 0 && helpRun.stdout.trim() ? helpRun.stdout : null;
    const after = await grokIdentity(path);
    if (after?.key !== identity.key) {
      // The path changed during the local help probe; no evidence applies to the replacement.
      return;
    }
    const flags = help ? [...grokDeclaredOptions(help)] : [];
    const commands = help ? [...grokCommands(help)] : [];
    let noAutoUpdateAccepted = flags.includes("--no-auto-update");
    if (family === "grok" && help && !noAutoUpdateAccepted && !signal?.aborted) {
      const again = await probeCommand(identity.executable, ["--no-auto-update", "--version"], env, signal);
      noAutoUpdateAccepted = again?.code === 0 && again.stdout.trim() === version?.stdout.trim();
      if ((await grokIdentity(path))?.key !== identity.key) return;
    }
    const missingProperties = family === "grok" && help ? grokMissingProperties(help) : [];
    const missing = missingProperties.map(({ id }) => id);
    const status: GrokEvidence["status"] = family === "unknown" || !help ? "unknown"
      : family === "cursor" ? "incompatible" : missing.length ? "incompatible" : "compatible";
    const checkedAt = performance.now();
    const evidence: GrokEvidence = {
      identity, family, flavor, version: said?.version ?? null, status, missing, ...(missingProperties[0] && { missingLacks: missingProperties[0].lacks }),
      flags, commands, noAutoUpdateAccepted,
      whoami: help !== null && commands.includes("whoami"),
      models: help !== null && commands.includes("models"),
      effort: help !== null && flags.includes("--effort"),
      modelCatalog: help !== null && flags.includes("--model") && commands.includes("models"),
      namedEfforts: help && flags.includes("--effort") ? grokNamedEfforts(help) : [], checkedAt,
    };
    grokEvidence.set(identity.key, evidence);
    return evidence;
  } finally { await rm(home, { recursive: true, force: true }).catch(() => {}); }
}

function grokNamedEfforts(help: string): readonly Effort[] {
  const block = help.split(/\r?\n/), start = block.findIndex((line) => /^(?:-[a-zA-Z],\s+)?--effort(?:\s|$)/.test(line.trimStart()));
  if (start < 0) return [];
  let text = block[start]!;
  for (let i = start + 1; i < Math.min(block.length, start + 8); i++) {
    const line = block[i]!;
    if (!/^\s{4,}/.test(line) || /^\s*(?:-[a-zA-Z],\s+)?--[a-zA-Z]/.test(line)) break;
    text += " " + line;
  }
  return (["low", "medium", "high", "xhigh", "max"] as const).filter((level) => new RegExp("\\b" + level + "\\b").test(text));
}

/** Only data tokens from actual catalogue rows, no raw metadata or account details. */
export function parseGrokModels(output: string): string[] {
  const ids = new Set<string>(), duplicates = new Set<string>();
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/^\s*[-*]\s+(grok-[A-Za-z0-9][A-Za-z0-9._-]{0,94})(?:\s|$)/);
    if (!match) continue;
    const id = match[1]!;
    if (ids.has(id)) duplicates.add(id); else ids.add(id);
    if (ids.size > 250) return [];
  }
  return [...ids].filter((id) => !duplicates.has(id));
}

/** Reads whether an account is signed in from the output of its own status command. */
export function signedInFromGrok(flavor: "cli" | "build", stdout: string): boolean | null {
  if (flavor === "build") {
    try {
      const value = JSON.parse(stdout.trim())?.isAuthenticated;
      return typeof value === "boolean" ? value : null;
    } catch { return null; }
  }
  return /^You are logged in with /m.test(stdout) ? true : /^You are not authenticated/m.test(stdout) ? false : null;
}

/** For composing the command: the switches that this version does not declare, and which the environment covers instead, are left out. */
export function grokArgsFor(evidence: GrokEvidence, args: readonly string[]): string[] {
  const optional: Record<string, boolean | "value"> = {
    "--no-auto-update": true, "--disable-web-search": true, "--no-memory": true, "--no-subagents": true, "--sandbox": "value",
  };
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const kind = optional[arg];
    if (kind !== undefined) {
      const keep = evidence.flags.includes(arg) || arg === "--no-auto-update" && evidence.noAutoUpdateAccepted;
      if (kind === "value") { if (keep) out.push(arg, args[++i]!); else i++; continue; }
      if (keep) out.push(arg);
      continue;
    }
    out.push(arg);
  }
  return out;
}

type Listing = { key: string; models: string[]; efforts: readonly Effort[]; at: number };
let listed: Listing | undefined;
const listingInFlight = new Map<string, Promise<Listing | undefined>>();
/** Never probe compatibility here. A still-current explicit help observation is
 * a prerequisite, and only the exact declared read-only models command is run.
 * Revalidate the same binary and positive evidence once it returns. */
export async function listedGrokModels(path: string, refresh = false): Promise<Listing | undefined> {
  const evidence = await cachedGrok(path);
  if (evidence?.status !== "compatible" || !evidence.modelCatalog) return;
  const key = evidence.identity.key, age = listed ? performance.now() - listed.at : Infinity;
  if (!refresh && listed?.key === key && age >= 0 && age < GROK_COMPATIBILITY_TTL_MS) return listed;
  let operation = refresh ? undefined : listingInFlight.get(key);
  if (!operation) {
    operation = (async () => {
      const output = await metadataCommand(evidence.identity.executable, "grok-models");
      const current = await cachedGrok(path);
      if (!output || current?.status !== "compatible" || !current.modelCatalog || current.identity.key !== key) { if (listed?.key === key) listed = undefined; return; }
      const result = { key, models: parseGrokModels(output.stdout), efforts: current.namedEfforts, at: performance.now() };
      listed = result; return result;
    })();
    if (!refresh) listingInFlight.set(key, operation);
  }
  try { return await operation; } finally { if (listingInFlight.get(key) === operation) listingInFlight.delete(key); }
}
