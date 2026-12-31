import { createHash, randomUUID } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";
import { Credentials } from "../security/credentials.js";
import { lockedAs } from "../security/passwordGate.js";
import type { ToolReach } from "../models/toolFit.js";
import { textOf, told } from "../texts.js";
import { canSignIn, McpAccounts, McpSignInNeeded, type McpSignIn, type McpSignInState } from "./mcpAccounts.js";
import { COUNT_MS, parseMcpEndpoint, type McpServerCheck } from "./mcpClient.js";
import type { McpChallenge } from "./mcpOauth.js";
import { isHere, McpError } from "./mcpReach.js";
import { MCP_CLIENT_MODERN_VERSION, McpRefused, openMcp, secretParts, SHORTEST_SECRET, toMcpError, type McpPlace, type McpSession, type McpTool } from "./mcpSession.js";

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
  -- How often the user has switched it or one of its tools off, or signed in or out.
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
  /**
   * For a tool that acts: the exact calls the user allowed, each a digest of the tool, its input and the message that was current
   * when the user allowed it. Another input or another message asks again. A tool that changes nothing without reaching outside
   * has none here and goes ahead with any input.
   */
  targets?: string[];
  /**
   * For a tool that acts: what a yes for good covers, in every later message. `any` is any input, a list only calls that go to nobody but
   * these. A yes from before this existed has none and stays as narrow as it was. See `toolFit.ts` for what is asked all the same.
   */
  reach?: ToolReach;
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
export type McpLook = Pick<McpServerCheck, "ok" | "latencyMs" | "protocolVersion" | "server" | "toolsTruncated" | "toolsUnusable" | "offers" | "error" | "errorText"> & {
  /** Names only. */
  capabilities?: string[];
  /** Tools that are left out, because the server has put a secret of the user into their name or input. */
  toolsWithheld?: number;
  checkedAt: string;
};

export interface McpServerInfo extends McpSignInState {
  id: string;
  name: string;
  url?: string;
  command?: string[];
  /** Names only. */
  secrets: string[];
  enabled: boolean;
  tools: McpToolChoice[];
  check: McpLook;
  /** How often the user has switched it or one of its tools off, or signed in or out. A yes to a call from before the last time does not count any more. */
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

/** Long enough for a program that is downloaded when it starts, like with npx. */
const START_MS = 90_000;
/** For one read of a resource or a prompt, or a list of them. */
const READ_MS = 30_000;

/** The words of a command. Quotes keep words together, as a backslash before a space does, and nothing is expanded. */
export function splitCommand(text: string): string[] {
  const words: string[] = [];
  let word: string | undefined, quote = "";
  // The other backslashes stay, because they are in the paths of Windows.
  for (const [letter] of text.matchAll(/\\[ \t]|[^]/gu)) {
    if (letter.length > 1 && letter[0] === "\\") {
      word = (word ?? "") + (quote ? letter : letter[1]);
    } else if (quote) {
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

/** What a sign-in has ended, before it had an answer. */
class McpEnded extends McpError {}

/**
 * The MCP servers that the user has added. Only the user can add one, because a program runs with all the user's rights.
 * solumd has one of these, because it knows which sign-in waits, which token is on its way and what uses a server now.
 */
export class McpServers {
  private readonly credentials: Credentials;
  private readonly accounts: McpAccounts;
  /** Ends what uses a server now. */
  private readonly running = new Map<string, Set<() => void>>();
  /** One after the other, so that the same server is not added twice while the keychain is asked. */
  private adding: Promise<unknown> = Promise.resolve();

  constructor(private readonly db: OneDb, private readonly now: () => Date = () => new Date(), /** For tests. */ signInMs?: number) {
    db.sqlite.exec(TABLE);
    this.credentials = new Credentials(db.workspaceDir, "credentials-mcp");
    this.accounts = new McpAccounts(db, this.credentials, {
      probe: (id, signal) => this.challenge(id, signal), end: (id) => { for (const end of [...this.running.get(id) ?? []]) end(); }, look: (id, signal) => this.refresh(id, signal),
    }, signInMs);
  }

  list(): McpServerInfo[] {
    return this.db.sqlite.prepare("SELECT * FROM mcp_servers ORDER BY name COLLATE NOCASE, id").all().map((row) => this.info(row));
  }

  private info(row: Record<string, unknown>): McpServerInfo {
    return { ...toInfo(row), ...this.accounts.state(row.id as string) };
  }

  /**
   * Stand for the tools that are on now. The user lets a model use exactly these: after one was switched on or off, or says something
   * else, it is another grant, also when everything looks the same again. In a meeting only the ones count that change nothing.
   */
  grants(): McpGrants {
    const of = (meeting: boolean) => createHash("sha256").update(JSON.stringify(this.list().filter(({ enabled }) => enabled)
      .map(({ id, offs, tools }) => [id, offs, tools.filter(({ mode, readOnly }) => mode !== "off" && (readOnly || !meeting)).map(({ name, digest, mode, targets, reach }) => [name, digest, mode, ...(targets?.length ? [targets] : []), ...(reach ? [{ reach }] : [])])] as const)
      .filter(([, , tools]) => tools.length))).digest("hex");
    return { chat: of(false), meeting: of(true) };
  }

  get(id: string): McpServerInfo | null {
    const row = this.db.sqlite.prepare("SELECT * FROM mcp_servers WHERE id = ?").get(id);
    return row ? this.info(row) : null;
  }

  /** Starts or asks it once. When that fails it saves only what it should `keep`, or what only waits for a sign-in. Every tool is off at first. */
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
    const assertNew = () => this.assertNew(url?.href ?? null, command ? JSON.stringify(command) : null, secrets);
    await assertNew();
    const { check, tools, problem } = await this.look(url ? { url, headers: secrets, ...(canSignIn(url, names) && { auth: this.accounts.auth(!names.length) }) } : { command: command!, env: secrets }, signal);
    const wanted = problem instanceof McpSignInNeeded;
    if (problem && !keep && !wanted) throw problem;
    const id = randomUUID(), file = names.length ? randomUUID() : null;
    const mine = this.adding.then(async () => {
      await assertNew();
      // Also what a stop in the middle of this has left behind.
      await this.credentials.removeUnused([...this.db.sqlite.prepare("SELECT secret_file FROM mcp_servers").all().map((row) => row.secret_file as string), ...this.accounts.files()]);
      if (file) await this.credentials.add(file, JSON.stringify(secrets));
      try {
        this.db.sqlite.prepare("INSERT INTO mcp_servers (id, name, url, command, secrets, secret_file, enabled, tools, last_check) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)")
          .run(id, title, url?.href ?? null, command ? JSON.stringify(command) : null, JSON.stringify(names), file, JSON.stringify(tools.map((tool) => choice(tool))), JSON.stringify(check));
      } catch (error) {
        if (file) await this.credentials.forget(file);
        throw error;
      }
    });
    this.adding = mine.catch(() => {});
    await mine;
    if (wanted) this.accounts.write(id, { state: "needed" });
    return this.get(id)!;
  }

  /** Looks again at what it offers. What has changed is off until the user has seen it. A look that fails is an answer too. */
  async refresh(id: string, signal?: AbortSignal): Promise<McpServerInfo | null> {
    if (!this.get(id)) return null;
    // Without the secret, there is nothing to ask with.
    await this.place(id, signal);
    const { check, tools: offered, problem } = await this.look(id, signal);
    const info = this.db.transaction(() => {
      const known = this.get(id);
      // It was asked as somebody else, so it says nothing about now.
      if (!known || problem instanceof McpEnded) return known;
      // It wants none any more, and there never was one.
      if (!problem && known.account?.state === "needed" && !known.account.issuer) this.accounts.write(id, null);
      const tools = problem ? known.tools : offered.map((tool) => choice(tool, known.tools.find(({ name }) => name === tool.name)));
      // One that is away for now still is a modern server, and must not be asked in the old way because of that.
      const { protocolVersion } = known.check, kept = problem && protocolVersion === MCP_CLIENT_MODERN_VERSION ? { ...check, protocolVersion } : check;
      this.db.sqlite.prepare("UPDATE mcp_servers SET tools = ?, last_check = ? WHERE id = ?").run(JSON.stringify(tools), JSON.stringify(kept), id);
      return this.get(id);
    });
    tell(this.db);
    return info;
  }

  /**
   * `digest` is of the tool that the user saw. `warned` means that they were told what it means to let a tool act by itself. A tool
   * that acts needs `what` was said yes to: its `reach`, or one exact call as a digest of the tool, its input and the message of the user
   * that asked for it. A tool that changes nothing without reaching outside needs none and goes ahead with any input.
   */
  allow(id: string, tool: { name: string; digest: string }, mode: McpToolMode, warned = false, what?: string | { reach: ToolReach }): McpServerInfo | null {
    const info = this.db.transaction(() => {
      const known = this.get(id);
      if (!known) return null;
      const found = known.tools.find(({ name }) => name === tool.name);
      if (!found || found.digest !== tool.digest) throw told(Error, "Stale tool: the server says something else about it now. Look at it again.");
      if (mode === "free" && acts(found) && !warned) throw told(TypeError, "Only a tool that says it changes nothing can be used without a question.");
      const wasFree = found.mode === "free", { targets, reach } = wasFree ? found : {};
      found.mode = mode;
      delete found.changed;
      delete found.warned;
      delete found.targets;
      delete found.reach;
      if (mode === "free" && warned) found.warned = true;
      if (mode === "free" && acts(found) && !what) throw told(TypeError, "Only for the exact call that was shown can a tool that acts be allowed without a question.");
      if (mode === "free" && what) {
        // A second yes adds to the first one. A tool that was free for any input before Solum kept this has only what was said yes to now.
        const calls = [...new Set([...targets ?? [], ...(typeof what === "string" ? [what] : [])])], next = typeof what === "object" ? what.reach : undefined;
        if (calls.length) found.targets = calls;
        if (next ?? reach) found.reach = next === "any" || reach === "any" ? "any" : [...new Set([...reach ?? [], ...next ?? []])];
      }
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
      for (const tool of known.tools) if (name === undefined || tool.name === name) { tool.mode = "off"; delete tool.warned; delete tool.targets; delete tool.reach; }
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
    if (!on) this.accounts.cancel(id);
    tell(this.db);
    return this.get(id);
  }

  /** Gives an address for the browser of the user. What comes of it is in `account`, `signingIn` and `signInProblem`. */
  async signIn(id: string, given: { clientId?: string; clientSecret?: string } = {}, signal?: AbortSignal): Promise<McpSignIn | null> {
    const known = this.get(id);
    if (!known) return null;
    const url = known.url === undefined ? undefined : new URL(known.url);
    if (!url || !canSignIn(url, known.secrets)) throw told(TypeError, "Solum can sign in only at a server with https or on this computer, and only without an access token of your own.");
    if (!known.enabled) throw told(TypeError, "Switch this server on before you sign in.");
    return this.accounts.start(id, url, given, signal);
  }

  /** Ends a sign-in that waits, or takes away why the last one did not work. */
  cancelSignIn(id: string): McpServerInfo | null {
    this.accounts.cancel(id);
    return this.get(id);
  }

  /** Forgets the tokens and ends what uses them. `revoked` is false when the service has not said that they are worth nothing now. */
  async signOut(id: string): Promise<{ server: McpServerInfo; revoked: boolean } | null> {
    if (!this.get(id)) return null;
    const { revoked } = await this.accounts.signOut(id), server = this.get(id);
    return server && { server, revoked };
  }

  /** Before the database is closed. */
  close(): Promise<void> {
    return this.accounts.close();
  }

  async remove(id: string): Promise<boolean> {
    // What uses it ends and its row goes at once, whatever the keychain says.
    const removed = this.accounts.remove(id), row = this.db.sqlite.prepare("DELETE FROM mcp_servers WHERE id = ? RETURNING secret_file").get(id);
    tell(this.db);
    await removed;
    if (row?.secret_file) await this.credentials.forget(row.secret_file as string);
    return !!row;
  }

  /**
   * For a task of the user. Close it in the end. It asks in the version that the server spoke the last time. Only a look (`anew`) finds
   * out without that, and the user sees what came of it.
   */
  async open(id: string, signal?: AbortSignal, anew = false): Promise<McpSession> {
    const ended = new AbortController(), both = (other?: AbortSignal) => (other ? AbortSignal.any([other, ended.signal]) : ended.signal);
    let session: McpSession | undefined;
    const over = () => {
      this.running.get(id)?.delete(end);
      session?.close();
    }, end = () => {
      // While there still is a token for it.
      over();
      ended.abort(told(Error, "This server was signed out, signed in anew or removed meanwhile. Whether it did something is not known."));
    };
    const users = this.running.get(id) ?? new Set();
    this.running.set(id, users.add(end));
    try {
      const place = await this.place(id, both(signal)), known = anew ? undefined : this.get(id)?.check.protocolVersion;
      session = await this.start(place, both(signal), known);
      ended.signal.throwIfAborted();
      const opened = session, { protocolVersion } = session, read = (during = signal) => both(AbortSignal.any([AbortSignal.timeout(READ_MS), ...(during ? [during] : [])]));
      // Else each use would find it out again.
      if (!anew && protocolVersion !== known) this.db.sqlite.prepare("UPDATE mcp_servers SET last_check = json_set(last_check, '$.protocolVersion', ?) WHERE id = ?").run(protocolVersion, id);
      return {
        ...opened, close: over,
        call: (name, input, during = signal, check) => opened.call(name, input, both(during), check),
        listResources: (during) => opened.listResources(read(during)), listResourceTemplates: (during) => opened.listResourceTemplates(read(during)), readResource: (uri, during) => opened.readResource(uri, read(during)),
        listPrompts: (during) => opened.listPrompts(read(during)), getPrompt: (name, args, during) => opened.getPrompt(name, args, read(during)), count: (during) => opened.count(read(during)),
      };
    } catch (error) {
      over();
      signal?.throwIfAborted();
      throw ended.signal.aborted ? told(McpEnded, "This server was signed out, signed in anew or removed meanwhile.") : error;
    }
  }

  /** Asks without a token, for what the server says about signing in. Nothing when it lets everybody in or does not say it. */
  private async challenge(id: string, signal: AbortSignal): Promise<McpChallenge | undefined> {
    const { auth: _, ...place } = await this.place(id, signal) as Extract<McpPlace, { url: URL }>, late = AbortSignal.timeout(START_MS);
    try {
      (await openMcp(place, AbortSignal.any([signal, late]))).close();
    } catch (error) {
      signal.throwIfAborted();
      if (late.aborted || error instanceof TypeError) throw told(McpError, "Could not reach the server.");
      if (error instanceof McpRefused) return error.challenge;
    }
    return undefined;
  }

  /** The same place with another secret is another server, like two accounts of one service. */
  private async assertNew(url: string | null, command: string | null, secrets: Record<string, string>): Promise<void> {
    const same = (kept: string) => {
      const known = JSON.parse(kept) as Record<string, string>, names = Object.keys(known);
      return names.length === Object.keys(secrets).length && names.every((name) => known[name] === secrets[name]);
    };
    for (const { secret_file: file } of this.db.sqlite.prepare("SELECT secret_file FROM mcp_servers WHERE url IS ? AND command IS ?").all(url, command)) {
      const kept = file ? await this.credentials.get(file as string) : "{}";
      if (kept !== undefined && same(kept)) throw told(TypeError, "This server is in the list already.");
    }
  }

  /** Asks what it is and which tools it has, and calls none. Throws only when it was called off. */
  private async look(place: McpPlace | string, signal?: AbortSignal): Promise<{ check: McpLook; tools: McpTool[]; problem?: McpError }> {
    const began = performance.now(), took = () => ({ latencyMs: Math.round(performance.now() - began), checkedAt: this.now().toISOString() });
    try {
      const session = await (typeof place === "string" ? this.open(place, signal, true) : this.start(place, signal)), at = took();
      const late = AbortSignal.timeout(COUNT_MS), offers = await session.count(signal ? AbortSignal.any([signal, late]) : late);
      session.close();
      signal?.throwIfAborted();
      const { protocolVersion, server, capabilities, toolsTruncated, toolsWithheld, toolsUnusable, tools } = session;
      return { check: { ok: true, ...at, protocolVersion, server, capabilities: Object.keys(capabilities).filter((name) => capabilities[name]), toolsTruncated, ...(toolsWithheld && { toolsWithheld }), ...(toolsUnusable && { toolsUnusable }), ...(Object.keys(offers).length && { offers }) }, tools };
    } catch (error) {
      if (!(error instanceof McpError)) throw error;
      const errorText = textOf(error);
      return { check: { ok: false, ...took(), error: error.message, ...(errorText && { errorText }) }, tools: [], problem: error };
    }
  }

  private async place(id: string, signal?: AbortSignal): Promise<McpPlace> {
    const row = this.db.sqlite.prepare("SELECT url, command, secret_file FROM mcp_servers WHERE id = ?").get(id);
    if (!row) throw told(McpError, "This server was removed meanwhile.");
    const kept = row.secret_file ? await this.credentials.get(row.secret_file as string, signal).catch((error: unknown) => { throw lockedAs(error, (key) => told(McpError, key)); }) : "{}";
    if (kept === undefined) throw told(McpError, "The saved secret is gone. Remove this server and add it again.");
    const secrets = JSON.parse(kept) as Record<string, string>;
    const url = row.url ? new URL(row.url as string) : undefined;
    return url ? { url, headers: secrets, ...(canSignIn(url, Object.keys(secrets)) && { auth: this.accounts.auth(!Object.keys(secrets).length, id) }) } : { command: JSON.parse(row.command as string) as string[], env: secrets };
  }

  private async start(place: McpPlace, signal?: AbortSignal, known?: string): Promise<McpSession> {
    const late = AbortSignal.timeout(START_MS);
    try {
      return await openMcp(place, signal ? AbortSignal.any([signal, late]) : late, undefined, known);
    } catch (error) {
      signal?.throwIfAborted();
      if (late.aborted) throw told(McpError, "The server did not answer within {seconds}s.", { seconds: START_MS / 1000 });
      if (error instanceof TypeError && "url" in place) throw told(McpError, "Could not reach the server.");
      throw toMcpError(error);
    }
  }
}

function cleanName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, " ");
  if (!name || name.length > 80) throw told(TypeError, "Give it a name with 80 characters at most.");
  return name;
}

const choice = (tool: McpTool, before?: McpToolChoice): McpToolChoice => {
  if (before?.digest === tool.digest) return { ...tool, mode: before.mode, ...(before.changed && { changed: true }), ...(before.warned && { warned: true as const }), ...(before.targets?.length && { targets: before.targets }), ...(before.reach && { reach: before.reach }) };
  return { ...tool, mode: "off", ...(before && (before.mode !== "off" || before.changed) && { changed: true }) };
};

const toInfo = (row: Record<string, unknown>): McpServerInfo => ({
  id: row.id as string, name: row.name as string,
  ...(row.url !== null && { url: row.url as string }), ...(row.command !== null && { command: JSON.parse(row.command as string) as string[] }),
  secrets: JSON.parse(row.secrets as string) as string[], enabled: row.enabled === 1,
  tools: JSON.parse(row.tools as string) as McpToolChoice[], check: JSON.parse(row.last_check as string) as McpLook, offs: row.offs as number,
});
