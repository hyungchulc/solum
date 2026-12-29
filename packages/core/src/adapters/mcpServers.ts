import { createHash, randomUUID } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";
import { Credentials } from "../security/credentials.js";
import { textOf, told, withText } from "../texts.js";
import { parseMcpEndpoint, type McpServerCheck } from "./mcpClient.js";
import { openMcp, secretParts, SHORTEST_SECRET, type McpPlace, type McpSession, type McpTool } from "./mcpSession.js";

const TABLE = `
CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  -- The address, or the program and its arguments as JSON.
  url TEXT,
  command TEXT,
  -- The names of what is kept in the file with the secret. Its values are only there.
  secrets TEXT NOT NULL,
  secret_file TEXT,
  enabled INTEGER NOT NULL,
  -- What the server said about its tools when the user looked, with what the user allowed.
  tools TEXT NOT NULL,
  -- How the last look went. It says nothing about what is allowed.
  last_check TEXT NOT NULL,
  -- How often the user has switched it or one of its tools off.
  offs INTEGER NOT NULL DEFAULT 0
);`;

/** `ask` shows the user each call before it happens. `free` calls without a question: a tool that acts only after a warning. */
export type McpToolMode = "off" | "ask" | "free";
export const MCP_TOOL_MODES: readonly McpToolMode[] = ["off", "ask", "free"];

export interface McpToolChoice extends McpTool {
  mode: McpToolMode;
  /** It was allowed, and the server says something else about it since. So it is off. */
  changed?: boolean;
  /** The user has let it act without a question, after the warning that says what this means. */
  warned?: true;
}

/** What a server says are hints, so a tool acts unless its server says clearly that it only reads and stays inside. */
export const acts = ({ readOnly, outside }: Pick<McpTool, "readOnly" | "outside">) => !readOnly || !!outside;

/** By the workspace, because each request has an McpServers of its own. */
const watchers = new WeakMap<OneDb, Set<() => void>>();
/** Told at once when a server or what the user allows it has changed, for a call that is under way. */
export function watchMcpServers(db: OneDb, watcher: () => void): () => void {
  const all = watchers.get(db) ?? new Set();
  watchers.set(db, all.add(watcher));
  return () => { all.delete(watcher); };
}
const tell = (db: OneDb) => { for (const watcher of [...watchers.get(db) ?? []]) watcher(); };

/** How the last look went. One that failed leaves the tools as they were, with what the user allowed. */
export type McpLook = Pick<McpServerCheck, "ok" | "latencyMs" | "protocolVersion" | "server" | "toolsTruncated" | "error" | "errorText"> & {
  /** Names only. */
  capabilities?: string[];
  /** Tools that are left out, because the server has put a secret of the user into their name or input. */
  toolsWithheld?: number;
  checkedAt: string;
};

export interface McpServerInfo {
  id: string;
  name: string;
  url?: string;
  command?: string[];
  /** Names only. */
  secrets: string[];
  enabled: boolean;
  tools: McpToolChoice[];
  check: McpLook;
  /** How often the user has switched it or one of its tools off. A yes to a call from before the last time does not count any more. */
  offs: number;
}

export interface McpGrants { chat: string; meeting: string }

export interface NewMcpServer {
  name: string;
  url?: string;
  /** As in a terminal, but no shell reads it. */
  command?: string;
  /** Headers for an address, variables for a program. */
  secrets?: Record<string, string>;
  /** Also when it does not answer now, like an agent on a VM that is off. */
  keep?: boolean;
}

/** A server that did not do its part. The message is for the user. */
export class McpError extends Error {}

/** Long enough for a program that is downloaded when it starts, like with npx. */
const START_MS = 90_000;
const isHere = ({ hostname }: URL) => /^(localhost|127(\.\d+){3}|\[::1\])$/.test(hostname);

/** The words of a command. Quotes keep words together, and nothing is expanded. */
export function splitCommand(text: string): string[] {
  const words: string[] = [];
  let word: string | undefined, quote = "";
  for (const letter of text.trim()) {
    if (quote) {
      if (letter === quote) quote = ""; else word += letter;
    } else if (letter === '"' || letter === "'") {
      quote = letter; word ??= "";
    } else if (/\s/.test(letter)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else word = (word ?? "") + letter;
  }
  if (quote) throw told(TypeError, "A quote in the command is not closed.");
  if (word !== undefined) words.push(word);
  return words;
}

/** The MCP servers that the user has added. Only the user can add one, because a program runs with all the user's rights. */
export class McpServers {
  private readonly credentials: Credentials;

  constructor(private readonly db: OneDb, private readonly now: () => Date = () => new Date()) {
    db.sqlite.exec(TABLE);
    this.credentials = new Credentials(db.workspaceDir, "credentials-mcp");
  }

  list(): McpServerInfo[] {
    return this.db.sqlite.prepare("SELECT * FROM mcp_servers ORDER BY name COLLATE NOCASE, id").all().map(toInfo);
  }

  /**
   * Stand for the tools that are on now. The user lets a model use exactly these: after one was switched on or off, or says something
   * else, it is another grant, also when everything looks the same again. In a meeting only the ones count that change nothing.
   */
  grants(): McpGrants {
    const of = (meeting: boolean) => createHash("sha256").update(JSON.stringify(this.list().filter(({ enabled }) => enabled)
      .map(({ id, offs, tools }) => [id, offs, tools.filter(({ mode, readOnly }) => mode !== "off" && (readOnly || !meeting)).map(({ name, digest, mode }) => [name, digest, mode])] as const)
      .filter(([, , tools]) => tools.length))).digest("hex");
    return { chat: of(false), meeting: of(true) };
  }

  get(id: string): McpServerInfo | null {
    const row = this.db.sqlite.prepare("SELECT * FROM mcp_servers WHERE id = ?").get(id);
    return row ? toInfo(row) : null;
  }

  /** Starts or asks it once. When that fails it saves only what it should `keep`. Every tool is off at first. */
  async add({ name, url: address, command: line, secrets: given = {}, keep }: NewMcpServer, signal?: AbortSignal): Promise<McpServerInfo> {
    // A header goes without the space around it, so it is kept like that too. A program gets exactly what was written.
    const secrets = address === undefined ? given : Object.fromEntries(Object.entries(given).map(([key, value]) => [key, value.trim()]));
    const title = cleanName(name);
    if ((address === undefined) === (line === undefined)) throw new TypeError("Give either url or command.");
    const url = address === undefined ? undefined : parseMcpEndpoint(address), command = line === undefined ? undefined : splitCommand(line);
    if (command && !command[0]) throw told(TypeError, "Write the program that starts the server.");
    for (const [key, value] of Object.entries(secrets)) {
      if (!/^[A-Za-z_][\w-]*$/.test(key) || !value || /[\r\n\0]/.test(value)) throw told(TypeError, "Write each secret as NAME=value on a line of its own.");
      // Solum could not find it again in what the server says.
      if (secretParts(value).some((part) => part.length < SHORTEST_SECRET)) throw told(TypeError, "A secret needs at least {count} characters. A short setting that is no secret can be a part of the command.", { count: SHORTEST_SECRET });
    }
    const names = Object.keys(secrets);
    if (url && names.length && url.protocol !== "https:" && !isHere(url)) throw told(TypeError, "A secret goes only to an address with https, or to this computer.");
    this.assertNew(url?.href ?? null, command ? JSON.stringify(command) : null, secrets);
    const { check, tools, problem } = await this.look(url ? { url, headers: secrets } : { command: command!, env: secrets }, signal);
    if (problem && !keep) throw problem;
    this.assertNew(url?.href ?? null, command ? JSON.stringify(command) : null, secrets);
    const id = randomUUID(), file = names.length ? randomUUID() : null;
    // Also what a stop in the middle of this has left behind.
    this.credentials.removeUnused(this.db.sqlite.prepare("SELECT secret_file FROM mcp_servers").all().map((row) => row.secret_file as string));
    if (file) this.credentials.add(file, JSON.stringify(secrets));
    try {
      this.db.sqlite.prepare("INSERT INTO mcp_servers (id, name, url, command, secrets, secret_file, enabled, tools, last_check) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)")
        .run(id, title, url?.href ?? null, command ? JSON.stringify(command) : null, JSON.stringify(names), file, JSON.stringify(tools.map((tool) => choice(tool))), JSON.stringify(check));
    } catch (error) {
      if (file) this.credentials.delete(file);
      throw error;
    }
    return this.get(id)!;
  }

  /** Looks again at what it offers. What has changed is off until the user has seen it. A look that fails is an answer too. */
  async refresh(id: string, signal?: AbortSignal): Promise<McpServerInfo | null> {
    if (!this.get(id)) return null;
    const { check, tools: offered, problem } = await this.look(this.place(id), signal);
    const info = this.db.transaction(() => {
      const known = this.get(id);
      if (!known) return null;
      const tools = problem ? known.tools : offered.map((tool) => choice(tool, known.tools.find(({ name }) => name === tool.name)));
      this.db.sqlite.prepare("UPDATE mcp_servers SET tools = ?, last_check = ? WHERE id = ?").run(JSON.stringify(tools), JSON.stringify(check), id);
      return this.get(id);
    });
    tell(this.db);
    return info;
  }

  /** `digest` is of the tool that the user saw. `warned` means that they were told what it means to let a tool act by itself. */
  allow(id: string, tool: { name: string; digest: string }, mode: McpToolMode, warned = false): McpServerInfo | null {
    const info = this.db.transaction(() => {
      const known = this.get(id);
      if (!known) return null;
      const found = known.tools.find(({ name }) => name === tool.name);
      if (!found || found.digest !== tool.digest) throw told(Error, "Stale tool: the server says something else about it now. Look at it again.");
      if (mode === "free" && acts(found) && !warned) throw told(TypeError, "Only a tool that says it changes nothing can be used without a question.");
      found.mode = mode;
      delete found.changed;
      delete found.warned;
      if (mode === "free" && warned) found.warned = true;
      this.db.sqlite.prepare("UPDATE mcp_servers SET tools = ?, offs = offs + ? WHERE id = ?").run(JSON.stringify(known.tools), Number(mode === "off"), id);
      return this.get(id);
    });
    tell(this.db);
    return info;
  }

  /** One tool, or the server with all that its tools were allowed. Whatever the server says about them by now, because off wins. */
  takeBack(id: string, name?: string): void {
    this.db.transaction(() => {
      const known = this.get(id);
      if (!known) return;
      for (const tool of known.tools) if (name === undefined || tool.name === name) { tool.mode = "off"; delete tool.warned; }
      this.db.sqlite.prepare("UPDATE mcp_servers SET tools = ?, enabled = ?, offs = offs + 1 WHERE id = ?").run(JSON.stringify(known.tools), Number(known.enabled && name !== undefined), id);
    });
    tell(this.db);
  }

  /** Only the name. Another address or program is another server. */
  rename(id: string, name: string): McpServerInfo | null {
    this.db.sqlite.prepare("UPDATE mcp_servers SET name = ? WHERE id = ?").run(cleanName(name), id);
    return this.get(id);
  }

  setEnabled(id: string, on: boolean): McpServerInfo | null {
    this.db.sqlite.prepare("UPDATE mcp_servers SET enabled = ?, offs = offs + ? WHERE id = ?").run(Number(on), Number(!on), id);
    tell(this.db);
    return this.get(id);
  }

  remove(id: string): boolean {
    const row = this.db.sqlite.prepare("DELETE FROM mcp_servers WHERE id = ? RETURNING secret_file").get(id);
    tell(this.db);
    if (row?.secret_file) this.credentials.delete(row.secret_file as string);
    return !!row;
  }

  /** For a task of the user. Close it in the end. */
  open(id: string, signal?: AbortSignal): Promise<McpSession> {
    return this.start(this.place(id), signal);
  }

  /** The same place with another secret is another server, like two accounts of one service. */
  private assertNew(url: string | null, command: string | null, secrets: Record<string, string>): void {
    const same = (kept: string) => {
      const known = JSON.parse(kept) as Record<string, string>, names = Object.keys(known);
      return names.length === Object.keys(secrets).length && names.every((name) => known[name] === secrets[name]);
    };
    for (const { secret_file: file } of this.db.sqlite.prepare("SELECT secret_file FROM mcp_servers WHERE url IS ? AND command IS ?").all(url, command)) {
      const kept = file ? this.credentials.get(file as string) : "{}";
      if (kept !== undefined && same(kept)) throw told(TypeError, "This server is in the list already.");
    }
  }

  /** Asks what it is and which tools it has, and calls none. Throws only when it was called off. */
  private async look(place: McpPlace, signal?: AbortSignal): Promise<{ check: McpLook; tools: McpTool[]; problem?: McpError }> {
    const began = performance.now(), took = () => ({ latencyMs: Math.round(performance.now() - began), checkedAt: this.now().toISOString() });
    try {
      const session = await this.start(place, signal), at = took();
      session.close();
      const { protocolVersion, server, capabilities, toolsTruncated, toolsWithheld, tools } = session;
      return { check: { ok: true, ...at, protocolVersion, server, capabilities: Object.keys(capabilities).filter((name) => capabilities[name]), toolsTruncated, ...(toolsWithheld && { toolsWithheld }) }, tools };
    } catch (error) {
      if (!(error instanceof McpError)) throw error;
      const errorText = textOf(error);
      return { check: { ok: false, ...took(), error: error.message, ...(errorText && { errorText }) }, tools: [], problem: error };
    }
  }

  private place(id: string): McpPlace {
    const row = this.db.sqlite.prepare("SELECT url, command, secret_file FROM mcp_servers WHERE id = ?").get(id);
    if (!row) throw told(McpError, "This server was removed meanwhile.");
    const kept = row.secret_file ? this.credentials.get(row.secret_file as string) : "{}";
    if (kept === undefined) throw told(McpError, "The saved secret is gone. Remove this server and add it again.");
    const secrets = JSON.parse(kept) as Record<string, string>;
    return row.url ? { url: new URL(row.url as string), headers: secrets } : { command: JSON.parse(row.command as string) as string[], env: secrets };
  }

  private async start(place: McpPlace, signal?: AbortSignal): Promise<McpSession> {
    const late = AbortSignal.timeout(START_MS);
    try {
      return await openMcp(place, signal ? AbortSignal.any([signal, late]) : late);
    } catch (error) {
      signal?.throwIfAborted();
      if (late.aborted) throw told(McpError, "The server did not answer within {seconds}s.", { seconds: START_MS / 1000 });
      if (error instanceof TypeError && "url" in place) throw told(McpError, "Could not reach the server.");
      const text = textOf(error), problem = new McpError((error as Error).message);
      throw text ? withText(problem, text) : problem;
    }
  }
}

function cleanName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, " ");
  if (!name || name.length > 80) throw told(TypeError, "Give it a name with 80 characters at most.");
  return name;
}

const choice = (tool: McpTool, before?: McpToolChoice): McpToolChoice => {
  if (before?.digest === tool.digest) return { ...tool, mode: before.mode, ...(before.changed && { changed: true }), ...(before.warned && { warned: true as const }) };
  return { ...tool, mode: "off", ...(before && (before.mode !== "off" || before.changed) && { changed: true }) };
};

const toInfo = (row: Record<string, unknown>): McpServerInfo => ({
  id: row.id as string, name: row.name as string,
  ...(row.url !== null && { url: row.url as string }), ...(row.command !== null && { command: JSON.parse(row.command as string) as string[] }),
  secrets: JSON.parse(row.secrets as string) as string[], enabled: row.enabled === 1,
  tools: JSON.parse(row.tools as string) as McpToolChoice[], check: JSON.parse(row.last_check as string) as McpLook, offs: row.offs as number,
});
