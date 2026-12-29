import { randomUUID } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";
import { Credentials } from "../security/credentials.js";
import { textOf, told, withText } from "../texts.js";
import { parseMcpEndpoint } from "./mcpClient.js";
import { openMcp, type McpPlace, type McpSession, type McpTool } from "./mcpSession.js";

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
  checked_at TEXT NOT NULL
);`;

/** `ask` shows the user each call before it happens. `free` calls without a question, only for tools that say they change nothing. */
export type McpToolMode = "off" | "ask" | "free";
export const MCP_TOOL_MODES: readonly McpToolMode[] = ["off", "ask", "free"];

export interface McpToolChoice extends McpTool {
  mode: McpToolMode;
  /** It was allowed, and the server says something else about it since. So it is off. */
  changed?: boolean;
}

export interface McpServerInfo {
  id: string;
  name: string;
  url?: string;
  command?: string[];
  /** Names only. */
  secrets: string[];
  enabled: boolean;
  tools: McpToolChoice[];
  checkedAt: string;
}

export interface NewMcpServer {
  name: string;
  url?: string;
  /** As in a terminal, but no shell reads it. */
  command?: string;
  /** Headers for an address, variables for a program. */
  secrets?: Record<string, string>;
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

  get(id: string): McpServerInfo | null {
    const row = this.db.sqlite.prepare("SELECT * FROM mcp_servers WHERE id = ?").get(id);
    return row ? toInfo(row) : null;
  }

  /** Starts or asks it once. Saves nothing when that fails. Every tool is off at first. */
  async add({ name, url: address, command: line, secrets = {} }: NewMcpServer, signal?: AbortSignal): Promise<McpServerInfo> {
    const title = name.trim();
    if (!title || title.length > 80) throw told(TypeError, "Give it a name with 80 characters at most.");
    if ((address === undefined) === (line === undefined)) throw new TypeError("Give either url or command.");
    const url = address === undefined ? undefined : parseMcpEndpoint(address), command = line === undefined ? undefined : splitCommand(line);
    if (command && !command[0]) throw told(TypeError, "Write the program that starts the server.");
    for (const [key, value] of Object.entries(secrets)) {
      if (!/^[A-Za-z_][\w-]*$/.test(key) || !value || /[\r\n\0]/.test(value)) throw told(TypeError, "Write each secret as NAME=value on a line of its own.");
    }
    const names = Object.keys(secrets);
    if (url && names.length && url.protocol !== "https:" && !isHere(url)) throw told(TypeError, "A secret goes only to an address with https, or to this computer.");
    const session = await this.start(url ? { url, headers: secrets } : { command: command!, env: secrets }, signal);
    session.close();
    const id = randomUUID(), file = names.length ? randomUUID() : null;
    // Also what a stop in the middle of this has left behind.
    this.credentials.removeUnused(this.db.sqlite.prepare("SELECT secret_file FROM mcp_servers").all().map((row) => row.secret_file as string));
    if (file) this.credentials.add(file, JSON.stringify(secrets));
    try {
      this.db.sqlite.prepare("INSERT INTO mcp_servers (id, name, url, command, secrets, secret_file, enabled, tools, checked_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)")
        .run(id, title, url?.href ?? null, command ? JSON.stringify(command) : null, JSON.stringify(names), file, JSON.stringify(session.tools.map((tool) => choice(tool))), this.now().toISOString());
    } catch (error) {
      if (file) this.credentials.delete(file);
      throw error;
    }
    return this.get(id)!;
  }

  /** Looks again at what it offers. What has changed is off until the user has seen it. */
  async refresh(id: string, signal?: AbortSignal): Promise<McpServerInfo | null> {
    if (!this.get(id)) return null;
    const session = await this.start(this.place(id), signal);
    session.close();
    return this.db.transaction(() => {
      const known = this.get(id);
      if (!known) return null;
      const tools = session.tools.map((tool) => choice(tool, known.tools.find(({ name }) => name === tool.name)));
      this.db.sqlite.prepare("UPDATE mcp_servers SET tools = ?, checked_at = ? WHERE id = ?").run(JSON.stringify(tools), this.now().toISOString(), id);
      return this.get(id);
    });
  }

  /** `digest` is of the tool that the user saw. */
  allow(id: string, tool: { name: string; digest: string }, mode: McpToolMode): McpServerInfo | null {
    return this.db.transaction(() => {
      const known = this.get(id);
      if (!known) return null;
      const found = known.tools.find(({ name }) => name === tool.name);
      if (!found || found.digest !== tool.digest) throw told(Error, "Stale tool: the server says something else about it now. Look at it again.");
      if (mode === "free" && !found.readOnly) throw told(TypeError, "Only a tool that says it changes nothing can be used without a question.");
      found.mode = mode;
      delete found.changed;
      this.db.sqlite.prepare("UPDATE mcp_servers SET tools = ? WHERE id = ?").run(JSON.stringify(known.tools), id);
      return known;
    });
  }

  setEnabled(id: string, on: boolean): McpServerInfo | null {
    this.db.sqlite.prepare("UPDATE mcp_servers SET enabled = ? WHERE id = ?").run(Number(on), id);
    return this.get(id);
  }

  remove(id: string): boolean {
    const row = this.db.sqlite.prepare("DELETE FROM mcp_servers WHERE id = ? RETURNING secret_file").get(id);
    if (row?.secret_file) this.credentials.delete(row.secret_file as string);
    return !!row;
  }

  /** For a task of the user. Close it in the end. */
  open(id: string, signal?: AbortSignal): Promise<McpSession> {
    return this.start(this.place(id), signal);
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

const choice = (tool: McpTool, before?: McpToolChoice): McpToolChoice => {
  if (before?.digest === tool.digest) return { ...tool, mode: before.mode, ...(before.changed && { changed: true }) };
  return { ...tool, mode: "off", ...(before && (before.mode !== "off" || before.changed) && { changed: true }) };
};

const toInfo = (row: Record<string, unknown>): McpServerInfo => ({
  id: row.id as string, name: row.name as string,
  ...(row.url !== null && { url: row.url as string }), ...(row.command !== null && { command: JSON.parse(row.command as string) as string[] }),
  secrets: JSON.parse(row.secrets as string) as string[], enabled: row.enabled === 1,
  tools: JSON.parse(row.tools as string) as McpToolChoice[], checkedAt: row.checked_at as string,
});
