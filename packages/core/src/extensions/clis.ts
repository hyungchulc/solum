import { existsSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { findExecutable } from "../models/catalogProcess.js";
import { hasCursorCli, hasGrokBuildCli } from "../models/programs.js";
import { scrubSecrets } from "../security/scrubSecrets.js";
import { askInstalled } from "../startProgram.js";
import { told } from "../texts.js";
import { ConfigError, type ConfigFormat } from "./configFile.js";
import { memberOf } from "./json.js";
import { addressHasSecret, hasSecret, isReference, isSecretWord, looksSecret, variableFor, type SecretRef, type ServerSpec } from "./server.js";
import { isTable, own, type Plain, type Table } from "./values.js";

/** Whose settings these are. Always given, so that a test never meets the ones of a person. */
export interface CliPlace { home: string; env: NodeJS.ProcessEnv }

export const CLI_IDS = ["claude", "codex", "cursor", "grok", "gemini", "antigravity", "opencode"] as const;
export type CliId = (typeof CLI_IDS)[number];

/**
 * How one CLI keeps its MCP servers. All of it is from its own documentation, read on 2026-12-29:
 * claude       https://code.claude.com/docs/en/mcp and /claude-directory
 * codex        https://learn.chatgpt.com/docs/extend/mcp and https://learn.chatgpt.com/docs/config-file/environment-variables
 * cursor, grok https://docs.grok.com/build/agents-window/mcp, /build/features/mcp-servers and /build/settings/reference
 * gemini       https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md and /docs/reference/configuration.md
 * antigravity  https://antigravity.google/docs/mcp
 * opencode     https://opencode.ai/docs/mcp-servers, /docs/config and /docs/migrate-v1
 */
export interface Cli {
  id: CliId;
  name: string;
  command: string;
  format: ConfigFormat;
  file(place: CliPlace): string;
  /** Shows that it is used here when its command is not on the path of Solum. An app that is opened from the dock has a short one. */
  trace?(place: CliPlace): string;
  /** Where its servers stand. The first is the one to write to. */
  tables(root: Table): string[][];
  /** What it reads a secret by. Without one it takes no server with a secret. */
  reference?: { write(variable: string): string; read: RegExp };
  entry(spec: ServerSpec): Table;
  /** The address of a server that speaks Streamable HTTP. */
  address: string[];
  /**
   * Changes go through its own command. Claude Code writes the same file all the time, with its sign-in and its projects in it. A file
   * that Solum puts there could take back what a session has written a moment ago, or be lost to the next write of one.
   */
  byCommand?: true;
}

const DOLLAR = { write: (variable: string) => `\${${variable}}`, read: /^\$\{([A-Za-z_]\w*)\}$/ };
const header = ({ prefix = "" }: SecretRef, reference: string) => prefix + reference;
const filled = (key: string, table: Table): Table => (Object.keys(table).length ? { [key]: table } : {});

function plainEntry(cli: Pick<Cli, "reference">, { url, command = [], settings, secrets }: ServerSpec, names: { url: string; type?: { url: string; command: string } }): Table {
  const { write } = cli.reference ?? DOLLAR, given = { ...settings, ...Object.fromEntries(secrets.map((secret) => [secret.name, header(secret, write(secret.variable))])) };
  if (url !== undefined) return { ...(names.type?.url && { type: names.type.url }), [names.url]: url, ...filled("headers", given) };
  return { ...(names.type?.command && { type: names.type.command }), command: command[0]!, args: command.slice(1), ...filled("env", given) };
}

const refuse = (cli: Cli) => told(ConfigError, "{cli} has no documented way to read a secret from a variable, and Solum writes none into its file.", { cli: cli.name });

export const CLIS: Record<CliId, Cli> = {
  claude: {
    id: "claude", name: "Claude Code", command: "claude", format: "json", byCommand: true,
    file: ({ home, env }) => join(env.CLAUDE_CONFIG_DIR || home, ".claude.json"),
    tables: () => [["mcpServers"]], reference: DOLLAR, address: ["url"],
    entry: (spec) => plainEntry(CLIS.claude, spec, { url: "url", type: { url: "http", command: "stdio" } }),
  },
  codex: {
    id: "codex", name: "Codex", command: "codex", format: "toml",
    file: ({ home, env }) => join(env.CODEX_HOME || join(home, ".codex"), "config.toml"),
    trace: (place) => dirname(CLIS.codex.file(place)),
    tables: () => [["mcp_servers"]], address: ["url"],
    entry: ({ url, command = [], settings, secrets }) => {
      if (url === undefined) {
        const other = secrets.find(({ name, variable }) => name !== variable);
        if (other) throw told(ConfigError, "{cli} passes a variable on only under its own name, and here {variable} should become {name}.", { cli: "Codex", variable: other.variable, name: other.name });
        return { command: command[0]!, args: command.slice(1), ...filled("env", settings), ...(secrets.length && { env_vars: secrets.map(({ name }) => name) }) };
      }
      const token = secrets.find(({ name, prefix }) => /^authorization$/i.test(name) && prefix === "Bearer "), rest = secrets.filter((secret) => secret !== token);
      if (rest.some(({ prefix }) => prefix)) throw told(ConfigError, "{cli} cannot put a word like \"Basic\" in front of a secret.", { cli: "Codex" });
      return { url, ...(token && { bearer_token_env_var: token.variable }), ...filled("http_headers", settings), ...filled("env_http_headers", Object.fromEntries(rest.map(({ name, variable }) => [name, variable]))) };
    },
  },
  cursor: {
    id: "cursor", name: "Cursor", command: "cursor-agent", format: "json",
    file: ({ home }) => join(home, ".cursor", "mcp.json"), trace: (place) => dirname(CLIS.cursor.file(place)),
    tables: () => [["mcpServers"]], reference: { write: (variable) => `\${env:${variable}}`, read: /^\$\{env:([A-Za-z_]\w*)\}$/ }, address: ["url"],
    entry: (spec) => plainEntry(CLIS.cursor, spec, { url: "url", type: { url: "", command: "stdio" } }),
  },
  grok: {
    id: "grok", name: "Grok CLI", command: "grok", format: "toml",
    file: ({ home, env }) => join(env.GROK_HOME || join(home, ".grok"), "config.toml"), trace: (place) => dirname(CLIS.grok.file(place)),
    tables: () => [["mcp_servers"]], reference: DOLLAR, address: ["url"],
    entry: (spec) => plainEntry(CLIS.grok, spec, { url: "url" }),
  },
  gemini: {
    id: "gemini", name: "Gemini CLI", command: "gemini", format: "json",
    // The folder alone says nothing, because Antigravity uses it too.
    file: ({ home, env }) => join(env.GEMINI_CLI_HOME || home, ".gemini", "settings.json"), trace: (place) => CLIS.gemini.file(place),
    tables: () => [["mcpServers"]], reference: { write: DOLLAR.write, read: /^\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))$/ }, address: ["httpUrl"],
    entry: (spec) => plainEntry(CLIS.gemini, spec, { url: "httpUrl" }),
  },
  antigravity: {
    id: "antigravity", name: "Antigravity CLI", command: "agy", format: "json",
    file: ({ home }) => join(home, ".gemini", "config", "mcp_config.json"), trace: (place) => dirname(CLIS.antigravity.file(place)),
    tables: () => [["mcpServers"]], address: ["serverUrl", "url"],
    entry: (spec) => {
      if (spec.secrets.length) throw refuse(CLIS.antigravity);
      return plainEntry(CLIS.antigravity, spec, { url: "serverUrl" });
    },
  },
  opencode: {
    id: "opencode", name: "OpenCode", command: "opencode", format: "json",
    file: ({ home }) => {
      const base = join(home, ".config", "opencode", "opencode.json");
      return existsSync(base + "c") ? base + "c" : base;
    },
    trace: ({ home }) => join(home, ".config", "opencode"),
    // Version 2 keeps them one level deeper and still reads the older place. Version 1 knows only that one.
    tables: (root) => {
      const deeper = memberOf(root, ["mcp", "servers"]), isServer = isTable(deeper) && typeof own(deeper, "type") === "string";
      return isTable(deeper) && !isServer ? [["mcp", "servers"], ["mcp"]] : [["mcp"]];
    },
    reference: { write: (variable) => `{env:${variable}}`, read: /^\{env:([A-Za-z_]\w*)\}$/ }, address: ["url"],
    entry: (spec) => {
      const { type: _, args: __, env, ...entry } = plainEntry(CLIS.opencode, spec, { url: "url" });
      return spec.url === undefined ? { type: "local", command: spec.command!, ...(env && { environment: env }) } : { type: "remote", ...entry };
    },
  },
};

/** Throws when this CLI cannot have such a server. */
export function entryFor(cli: Cli, name: string, spec: ServerSpec): Table {
  if (cli.id === "gemini" && name.includes("_")) throw told(ConfigError, "Gemini CLI mixes up the rights of a server with \"_\" in its name. Use a hyphen.");
  return cli.entry(spec);
}

/** Why Solum cannot tell what a CLI reads here. */
export function unsure(cli: Cli, { home, env }: CliPlace): Error | undefined {
  if (cli.id !== "opencode") return undefined;
  const folder = join(home, ".config", "opencode");
  if (env.OPENCODE_CONFIG || env.OPENCODE_CONFIG_DIR || (env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME !== join(home, ".config")))
    return told(ConfigError, "OpenCode has its settings in another folder here, and its documentation does not say which one counts.");
  return existsSync(join(folder, "opencode.json")) && existsSync(join(folder, "opencode.jsonc")) ? told(ConfigError, "OpenCode has two files with settings here, opencode.json and opencode.jsonc. Put them together first.") : undefined;
}

/** The program of a CLI, the one that Solum uses also for a message. */
export const commandOf = (cli: Pick<Cli, "command">, { env }: CliPlace): Promise<string | undefined> => findExecutable(cli.command, env);

/** Whether a CLI is used here. The command of Cursor counts only when it says that it is Cursor, because Grok Build can have it too. */
export async function isUsedHere(cli: Cli, place: CliPlace): Promise<boolean> {
  const trace = cli.trace?.(place);
  return (trace !== undefined && existsSync(trace)) || (cli.id === "cursor" ? hasCursorCli(place.env) : !!(await commandOf(cli, place)));
}

/** Which program a path leads to at this moment. An update of the CLI, or a link to another program, makes it another one. */
export function programIdentity(path: string): string {
  try {
    const real = realpathSync(path), { dev, ino, size, mtimeMs, ctimeMs } = statSync(real);
    return JSON.stringify([path, real, dev, ino, size, mtimeMs, ctimeMs]);
  } catch {
    return "";
  }
}

const COMMAND_MS = 60_000;

/** Runs a CLI in the home folder, where it finds no settings of a project. */
export function runCli(path: string, args: string[], { home, env }: CliPlace): Promise<void> {
  return new Promise((done, fail) => {
    askInstalled(path, args, { cwd: home, env: { ...env, HOME: home }, timeout: COMMAND_MS, maxBuffer: 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (!error) return done();
      const words = scrubSecrets((stderr.trim() || stdout.trim() || String(error.code ?? error.signal ?? "?")).slice(0, 300));
      fail(told(ConfigError, "The command of the CLI has failed: {reason}", { reason: words }));
    });
  });
}

/** What Solum shows of an entry that others have written. Values that may be secrets are left out, and `problem` says why it cannot be taken over. */
export interface SeenServer extends ServerSpec {
  problem?: Error;
  /** A value that may be a secret stands there itself. */
  bare?: true;
  /** What else it says, by name. Solum neither knows nor takes it. */
  more: string[];
}

const KNOWN = new Set(["type", "command", "args", "url", "httpUrl", "serverUrl", "env", "environment", "headers", "http_headers", "env_vars", "bearer_token_env_var", "env_http_headers"]);

const texts = (value: Plain | undefined): [string, string][] => (isTable(value) ? Object.entries(value).filter((pair): pair is [string, string] => typeof pair[1] === "string") : []);
const HIDDEN = "•••";

export function readEntry(cli: Cli, name: string, entry: Plain): SeenServer {
  const settings: Record<string, string> = {}, secrets: SecretRef[] = [];
  const text = (key: string) => { const value = own(entry, key); return typeof value === "string" ? value : undefined; };
  const strange = () => told(ConfigError, "This entry has something that Solum does not know, so it leaves it as it is.");
  let problem: Error | undefined, bare = false as boolean;
  const url = cli.address.map(text).find((value) => value !== undefined), started = own(entry, "command"), more = own(entry, "args") ?? [];
  let command = Array.isArray(started) ? started : typeof started === "string" && Array.isArray(more) ? [started, ...more] : undefined;
  if (!command?.every((word) => typeof word === "string") || !command.length) command = undefined;
  if (["sse", "ws", "sdk"].includes(text("type") ?? "") || (url === undefined && command === undefined && ["url", "sseUrl"].some((key) => text(key) !== undefined)))
    problem = told(ConfigError, "This server uses an older way to connect, which not every CLI and not Solum itself can use.");
  else if ((url === undefined) === (command === undefined)) problem = strange();
  const take = (key: string, value: string) => {
    const [, prefix, rest] = /^([A-Za-z][\w-]{0,19} )?(.*)$/s.exec(value)!, found = cli.reference?.read.exec(rest!), variable = found?.slice(1).find(Boolean);
    if (variable && (!prefix || url !== undefined)) secrets.push({ name: key, variable, ...(prefix && { prefix }) });
    else if (looksSecret(key, value)) bare = !!secrets.push({ name: key, variable: url === undefined ? key : variableFor(name, key), ...(prefix && url !== undefined && { prefix }) });
    else {
      settings[key] = value;
      if (isReference(value)) problem ??= strange();
    }
  };
  for (const group of ["env", "environment", "headers", "http_headers"]) {
    const given = own(entry, group), pairs = texts(given);
    for (const [key, value] of pairs) take(key, value);
    // A number or something else, which would be lost on the way to another CLI.
    if (given !== undefined && (!isTable(given) || pairs.length < Object.keys(given).length)) problem ??= strange();
  }
  const passed = own(entry, "env_vars"), token = text("bearer_token_env_var");
  if (Array.isArray(passed)) for (const key of passed) if (typeof key === "string") secrets.push({ name: key, variable: key }); else problem ??= strange();
  if (token) secrets.push({ name: "Authorization", variable: token, prefix: "Bearer " });
  for (const [key, variable] of texts(own(entry, "env_http_headers"))) secrets.push({ name: key, variable });
  if (own(entry, "cwd") !== undefined || own(entry, "envFile") !== undefined || own(entry, "http_headers_helper") !== undefined || own(entry, "headersHelper") !== undefined) problem ??= strange();
  const said = () => { bare = true; return told(ConfigError, "There seems to be a secret in its command or address. Solum does not take that over."); };
  if (command) {
    const words = command as string[];
    if (hasSecret(words)) {
      problem = said();
      command = words.map((word, index) => (hasSecret([words[index - 1] ?? "", word]) ? HIDDEN : word));
    } else if (words.some(isReference)) problem ??= strange();
  }
  let address = url;
  if (url !== undefined && !URL.canParse(url)) { problem ??= strange(); address = isSecretWord(url) ? HIDDEN : url; }
  else if (url !== undefined && addressHasSecret(url)) { problem = said(); address = `${new URL(url).origin}/${HIDDEN}`; }
  return { ...(address !== undefined && { url: address }), ...(command && { command: command as string[] }), settings, secrets, more: isTable(entry) ? Object.keys(entry).filter((key) => !KNOWN.has(key)) : [], ...(problem && { problem }), ...(bare && { bare: true as const }) };
}

/** The words that an entry starts, as they stand there. For a comparison only, because one of them can be a secret. */
export function startedBy(entry: Plain): string[] {
  const command = own(entry, "command"), args = own(entry, "args");
  return [...(Array.isArray(command) ? command : [command]), ...(Array.isArray(args) ? args : [])].filter((word): word is string => typeof word === "string");
}

/**
 * Solum itself, into the settings of one program, by the command that its maker documents for that and in the scope for all projects:
 * docs/research/local-agents.md. Neither has a secret in it, because the list of processes shows both.
 */
export const OWN_ENTRY = {
  claude: { add: (name: string, command: string[]) => ["mcp", "add", "--scope", "user", name, "--", ...command], remove: (name: string) => ["mcp", "remove", "--scope", "user", name] },
  codex: { add: (name: string, command: string[]) => ["mcp", "add", name, "--", ...command], remove: (name: string) => ["mcp", "remove", name] },
} as const satisfies Partial<Record<OwnCli, object>>;

/**
 * The programs that can use Solum over its tool server (#947): the two that are added by their own command, and the ones whose
 * settings file Solum changes. Grok CLI (1.x, the command grok) and Grok Build (2.x, which installs itself as cursor-agent) are
 * two programs of their own, each with its own settings.
 */
export const OWN_CLI_IDS = ["claude", "codex", "grok", "grokBuild", "antigravity", "opencode"] as const;
export type OwnCli = (typeof OWN_CLI_IDS)[number];
export const OWN_CLIS: readonly OwnCli[] = OWN_CLI_IDS;
export const OWN_CLI_NAMES: Record<OwnCli, string> = {
  claude: "Claude Code", codex: "Codex", grok: "Grok CLI", grokBuild: "Grok Build", antigravity: "Antigravity CLI", opencode: "OpenCode",
};
/** What the list of agents on this computer needs of a program: its settings, how it is added, and how it is seen here. */
export type AgentCli = Omit<Cli, "id"> & { id: OwnCli; /** Whether it is installed here. */ here?(place: CliPlace): Promise<boolean> };
const cursorStyle = {
  reference: { write: (variable: string) => `\${env:${variable}}`, read: /^\$\{env:([A-Za-z_]\w*)\}$/ }, address: ["url"],
} satisfies Partial<Cli>;
export const AGENT_CLIS: Record<OwnCli, AgentCli> = {
  claude: { ...CLIS.claude, id: "claude", name: OWN_CLI_NAMES.claude, byCommand: true },
  codex: { ...CLIS.codex, id: "codex", name: OWN_CLI_NAMES.codex, byCommand: true },
  grok: {
    ...CLIS.grok, id: "grok", name: OWN_CLI_NAMES.grok,
    // The folder ~/.grok is used by Grok Build too, so only its own command or its settings file says that Grok CLI is here.
    here: async (place) => existsSync(CLIS.grok.file(place)) || !!(await commandOf(CLIS.grok, place)),
  },
  grokBuild: {
    id: "grokBuild", name: OWN_CLI_NAMES.grokBuild, command: "cursor-agent", format: "json",
    file: ({ home }) => join(home, ".cursor", "mcp.json"),
    tables: () => [["mcpServers"]], ...cursorStyle,
    entry: (spec) => plainEntry({ ...cursorStyle }, spec, { url: "url", type: { url: "", command: "stdio" } }),
    here: ({ env }) => hasGrokBuildCli(env),
  },
  antigravity: { ...CLIS.antigravity, id: "antigravity", name: OWN_CLI_NAMES.antigravity },
  opencode: { ...CLIS.opencode, id: "opencode", name: OWN_CLI_NAMES.opencode },
};

/** For a CLI that is changed through its own command. */
export const commandLines = (name: string, value: Table | undefined, there: boolean): string[][] => [
  ...(there ? [["mcp", "remove", "--scope", "user", name]] : []),
  ...(value ? [["mcp", "add-json", "--scope", "user", name, JSON.stringify(value)]] : []),
];
