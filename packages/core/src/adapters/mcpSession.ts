import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { textOf, told, withText } from "../texts.js";
import { bearerChallenge, type McpChallenge } from "./mcpOauth.js";
import { McpError } from "./mcpReach.js";

export const MCP_CLIENT_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const MCP_CLIENT_VERSION = "0.1.0";

const MAX_RESPONSE_BYTES = 1_000_000;
const MAX_TOOLS = 200;
const MAX_TOOL_PAGES = 5;
const MAX_TOOL_DESCRIPTION = 500;
const MAX_RESULT = 20_000;
const INVALID_MESSAGE = "The server sent an invalid JSON-RPC message.";
const INVALID_INITIALIZE = "The server sent an invalid initialize result.";
const INVALID_TOOLS = "The server sent an invalid tools/list result.";

type JsonObject = Record<string, unknown>;

const asObject = (value: unknown): JsonObject | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonObject) : undefined;

/** Signs the requests with what a sign-in of the user has given, when none of the headers does that. Every McpError in it is for the user. */
export interface McpAuth {
  /** Gets a new token when the one that is there ends soon. */
  ready(signal: AbortSignal): Promise<void>;
  /** The one for a request that goes out at this moment. Nothing when there was never a sign-in. Throws when there is none any more. */
  token(): string | undefined;
  /** The server did not take a request with this token. True when it is worth one more try. `again` when this was that. */
  refused(status: 401 | 403, challenge: McpChallenge | undefined, token: string | undefined, again: boolean, signal: AbortSignal): Promise<boolean>;
  /** Everything that the server must not repeat. */
  secrets(): string[];
}

/** Where a server is. A command gets no shell, so nothing in it is expanded. */
export type McpPlace = { url: URL; headers?: Record<string, string>; auth?: McpAuth } | { command: string[]; env?: Record<string, string> };

export interface McpTool {
  name: string;
  description?: string;
  inputSchema: JsonObject;
  /** The server says so. Nobody has checked it. */
  readOnly: boolean;
  /** Changes with everything that the server says about the tool. */
  digest: string;
}

export interface McpResult {
  /** What the tool answered, as text. Data by somebody else. */
  text: string;
  /** The tool says that it failed. */
  failed: boolean;
}

export interface McpSession {
  protocolVersion: string;
  server: { name: string; version: string };
  capabilities: JsonObject;
  tools: McpTool[];
  /** The server lists more tools or pages than Solum reads. */
  toolsTruncated: boolean;
  /** Tools that are left out, because the server has put a secret of the user into what cannot be changed: their name or input. */
  toolsWithheld: number;
  /**
   * Whether the server did what the tool does is not known when this fails, except with an McpError: then it did not. `check` is called
   * right before every try, because a new token can be needed first. What it throws ends the call.
   */
  call(name: string, input: JsonObject, signal?: AbortSignal, check?: () => void): Promise<McpResult>;
  close(): void;
}

/** A shorter one is in many texts by chance, so it could not be taken out of what a server says. */
export const SHORTEST_SECRET = 6;

/** What a server must not repeat: the whole value, also without the space around it, the token after a word like Bearer, and the password in an address. */
export function secretParts(secret: string): string[] {
  const parts = [secret, secret.trim()], token = /^(?:bearer|basic|token|key|api-?key)\s+(\S+)$/i.exec(secret.trim())?.[1];
  if (token) parts.push(token);
  const password = URL.canParse(secret) ? new URL(secret).password : "";
  if (password) parts.push(password);
  try { if (password) parts.push(decodeURIComponent(password)); } catch { /* It is not encoded. */ }
  return parts;
}

/**
 * Takes the secrets of the user out of what a server says, before anything else sees it: the database, the app, a log or a model.
 * The server may have them, but it can repeat them, by accident too. Not found is a secret that it writes in another way.
 */
function hiding(place: McpPlace): <T>(value: T) => T {
  const fixed = Object.values(("url" in place ? place.headers : place.env) ?? {});
  let count = -1, words = new Set<string>(), longestFirst: string[] = [];
  /** A sign-in gets new ones on the way, and none is taken out of the list. */
  const learn = () => {
    const signedIn = "url" in place ? place.auth?.secrets() ?? [] : [];
    if (signedIn.length === count) return;
    count = signedIn.length;
    words = new Set([...fixed, ...signedIn].flatMap(secretParts).filter((part) => part.length >= SHORTEST_SECRET).flatMap((part) => [part, encodeURIComponent(part)]));
    longestFirst = [...words].sort((a, b) => b.length - a.length);
  };
  const inText = (text: string) => longestFirst.reduce((left, word) => left.replaceAll(word, "[secret]"), text);
  const hide = (value: unknown): unknown => {
    if (typeof value === "string") return inText(value);
    if (typeof value === "number") return words.has(String(value)) ? "[secret]" : value;
    if (Array.isArray(value)) return value.map(hide);
    return value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [inText(key), hide(inner)])) : value;
  };
  return <T,>(value: T) => { learn(); return words.size ? hide(value) as T : value; };
}

interface Transport {
  /** Without an id, nothing comes back. */
  send(message: JsonObject, signal: AbortSignal, check?: () => void): Promise<unknown>;
  /** From now on, as the protocol wants it. */
  agreed(protocolVersion: string): void;
  close(): void;
}

/** The JSON-RPC messages of one server-sent event. Keep-alive comments and non-JSON data are ignored. */
function parseSseEvent(event: string): unknown[] {
  const data = event
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n")
    .trim();
  if (!data) return [];
  try {
    const parsed: unknown = JSON.parse(data);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

function nextEventBoundary(text: string): { index: number; length: number } | undefined {
  const lf = text.indexOf("\n\n");
  const crlf = text.indexOf("\r\n\r\n");
  if (lf === -1 && crlf === -1) return undefined;
  if (lf !== -1 && (crlf === -1 || lf < crlf)) return { index: lf, length: 2 };
  return { index: crlf, length: 4 };
}

async function readLimited(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw told(Error, "The server's answer is too large.");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const buffer = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(buffer);
}

/** Finds the JSON-RPC answer with our id in a list of messages. */
function findAnswer(messages: unknown[], wantId: unknown): JsonObject | undefined {
  for (const item of messages) {
    for (const message of Array.isArray(item) ? item : [item]) {
      const object = asObject(message);
      if (object && object.id === wantId && ("result" in object || "error" in object)) return object;
    }
  }
  return undefined;
}

/** Validates the JSON-RPC envelope and returns `result`, or throws the server's error message. */
function resultOf(message: JsonObject): unknown {
  if (message.jsonrpc !== "2.0" || (typeof message.id !== "string" && typeof message.id !== "number")) throw told(Error, INVALID_MESSAGE);
  const hasResult = Object.hasOwn(message, "result");
  const hasError = Object.hasOwn(message, "error");
  if (hasResult === hasError) throw told(Error, INVALID_MESSAGE);
  if (hasError) {
    const detail = asObject(message.error);
    if (!detail) throw told(Error, INVALID_MESSAGE);
    throw typeof detail.message === "string" && detail.message ? new Error(detail.message)
      : told(Error, "The server refused the MCP request.");
  }
  return message.result;
}

function validInitialize(result: unknown): { protocolVersion: string; server: { name: string; version: string }; capabilities: JsonObject } {
  const object = asObject(result);
  if (!object) throw told(Error, INVALID_INITIALIZE);
  const { protocolVersion, capabilities, serverInfo } = object;
  if (typeof protocolVersion !== "string" || !(MCP_CLIENT_PROTOCOL_VERSIONS as readonly string[]).includes(protocolVersion)) {
    throw typeof protocolVersion === "string" && protocolVersion
      ? told(Error, "The server chose protocol version {version}, which Solum does not support.", { version: protocolVersion })
      : told(Error, INVALID_INITIALIZE);
  }
  const caps = asObject(capabilities);
  const info = asObject(serverInfo);
  if (!caps || !info || typeof info.name !== "string" || !info.name.trim() || typeof info.version !== "string") {
    throw told(Error, INVALID_INITIALIZE);
  }
  return { protocolVersion, server: { name: info.name, version: info.version }, capabilities: caps };
}

/** The server wants to know who asks, or lets this one not in. */
export class McpRefused extends Error {
  constructor(message: string, readonly status: number, readonly challenge?: McpChallenge) { super(message); }
}

/** Streamable HTTP, with plain JSON or server-sent events as answers. */
function overHttp({ url, headers = {}, auth }: Extract<McpPlace, { url: URL }>, fetchImpl: typeof fetch = fetch): Transport {
  let sessionId: string | undefined, negotiated: string | undefined;
  const signed = (token: string | undefined): Record<string, string> => (token === undefined ? headers : { ...headers, Authorization: `Bearer ${token}` });

  async function send(message: JsonObject, signal: AbortSignal, check?: () => void, again = false): Promise<unknown> {
    if (!again) await auth?.ready(signal);
    check?.();
    const token = auth?.token();
    // Nothing from here to the request may wait.
    const all: Record<string, string> = {
      ...signed(token),
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
      // Required on every request after initialize (MCP 2025-06-18 lifecycle).
      ...(negotiated ? { "MCP-Protocol-Version": negotiated } : {}),
    };
    const res = await fetchImpl(url.href, {
      method: "POST",
      headers: all,
      body: JSON.stringify(message),
      signal,
      // A redirect could send the request or the session header to another server.
      redirect: "manual",
    });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => undefined);
      throw told(Error, "The server redirected to another address. Use its final address.");
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      const { status } = res, challenge = status === 401 || status === 403 ? bearerChallenge(res.headers.get("www-authenticate")) : undefined;
      // Refused before it did anything, so the same request can go once more.
      if ((status === 401 || status === 403) && await auth?.refused(status, challenge, token, again, signal)) return send(message, signal, check, true);
      throw told(McpRefused, "The server answered with HTTP {status}.", { status }, status, challenge);
    }
    sessionId ??= res.headers.get("mcp-session-id") ?? undefined;
    // A notification or any response without an id needs no answer.
    if (message.id === undefined) {
      await res.body?.cancel().catch(() => undefined);
      return undefined;
    }
    const wantId = message.id;
    const type = res.headers.get("content-type") ?? "";
    if (type.includes("text/event-stream")) {
      const reader = res.body?.getReader();
      if (!reader) throw told(Error, "The server sent an empty answer.");
      const decoder = new TextDecoder();
      let buffer = "";
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) throw told(Error, "The server sent no answer to the MCP request.");
          size += value.byteLength;
          if (size > MAX_RESPONSE_BYTES) throw told(Error, "The server's answer is too large.");
          buffer += decoder.decode(value, { stream: true });
          for (let boundary = nextEventBoundary(buffer); boundary; boundary = nextEventBoundary(buffer)) {
            const event = buffer.slice(0, boundary.index);
            buffer = buffer.slice(boundary.index + boundary.length);
            const answer = findAnswer([parseSseEvent(event)], wantId);
            // The stream may stay open after the answer; stop reading it now.
            if (answer) return resultOf(answer);
          }
        }
      } finally {
        await reader.cancel().catch(() => undefined);
      }
    }
    const text = await readLimited(res, MAX_RESPONSE_BYTES);
    let parsed: unknown;
    try {
      parsed = text.trim() ? JSON.parse(text) : null;
    } catch {
      throw told(Error, "The server did not answer with JSON-RPC.");
    }
    const answer = findAnswer(Array.isArray(parsed) ? parsed : [parsed], wantId);
    if (!answer) throw told(Error, "The server sent no answer to the MCP request.");
    return resultOf(answer);
  }

  return {
    send,
    agreed: (version) => { negotiated = version; },
    close: () => {
      if (!sessionId) return;
      let token: string | undefined;
      try { token = auth?.token(); } catch { return; }
      // A server may refuse it, or not know it.
      void fetchImpl(url.href, { method: "DELETE", redirect: "manual", signal: AbortSignal.timeout(2000),
        headers: { ...signed(token), "Mcp-Session-Id": sessionId, ...(negotiated && { "MCP-Protocol-Version": negotiated }) } })
        .then((res) => res.body?.cancel(), () => undefined);
    },
  };
}

/** What a program needs to run. Keys of other services that Solum was started with stay out of it. */
const PASSED_ON = ["HOME", "LOGNAME", "PATH", "SHELL", "TERM", "USER", "LANG", "TMPDIR",
  "APPDATA", "HOMEDRIVE", "HOMEPATH", "LOCALAPPDATA", "PATHEXT", "PROCESSOR_ARCHITECTURE", "SYSTEMDRIVE", "SYSTEMROOT", "TEMP", "USERNAME", "USERPROFILE", "PROGRAMFILES"];
const STOP_MS = 2000;
/** What is shown of the errors that a program has printed. */
const COMPLAINT = 500;
/** What still runs. It has a group of its own, so it would outlive Solum. */
const running = new Set<() => void>();
process.on("exit", () => { for (const kill of running) kill(); });

/** A program that reads and writes one message on each line. It runs with the rights of the user until it is closed. */
function overStdio([command = "", ...args]: string[], env: Record<string, string> = {}, hide = (text: string) => text): Transport {
  const passed = Object.fromEntries(PASSED_ON.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]!]])));
  const group = process.platform !== "win32";
  // A group of its own, because programs like npx start the server as another one.
  const child = spawn(command, args, { cwd: homedir(), env: { ...passed, ...env }, stdio: "pipe", windowsHide: true, detached: group });
  const waiting = new Map<unknown, { resolve(value: JsonObject): void; reject(error: Error): void }>();
  let ended: Error | undefined, gone = false, buffer = "", complaint = "";
  const kill = (signal: NodeJS.Signals) => {
    // Its number may belong to another program by then.
    if (gone) return;
    try {
      if (group && child.pid) process.kill(-child.pid, signal); else child.kill(signal);
    } catch { /* It has ended. */ }
  };
  const killNow = () => kill("SIGKILL");
  running.add(killNow);
  const end = (error: Error) => {
    ended ??= error;
    for (const { reject } of waiting.values()) reject(ended);
    waiting.clear();
  };
  const close = () => {
    end(told(Error, "The program was stopped."));
    child.stdin.end();
    kill("SIGTERM");
    setTimeout(() => kill("SIGKILL"), STOP_MS).unref();
  };
  const write = (message: JsonObject) => { if (!ended) child.stdin.write(JSON.stringify(message) + "\n"); };
  const read = (line: string) => {
    let message: JsonObject | undefined;
    // Some print other things there too, although they should not.
    try { message = asObject(JSON.parse(line)); } catch { return; }
    if (!message) return;
    if (typeof message.method === "string") {
      // Solum offers nothing to a server but to say that it is there.
      if (message.id !== undefined) write({ jsonrpc: "2.0", id: message.id, ...(message.method === "ping" ? { result: {} } : { error: { code: -32601, message: "Method not found" } }) });
      return;
    }
    const asked = waiting.get(message.id);
    waiting.delete(message.id);
    asked?.resolve(message);
  };
  child.stdin.on("error", () => {});
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { complaint = (complaint + chunk).slice(-10 * COMPLAINT); });
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    if (ended) return;
    const lines = (buffer + chunk).split("\n");
    buffer = lines.pop()!;
    lines.forEach(read);
    if (buffer.length > MAX_RESPONSE_BYTES) { end(told(Error, "The server's answer is too large.")); close(); }
  });
  child.on("error", (error: NodeJS.ErrnoException) => {
    if (!child.pid) running.delete(killNow);
    end(error.code === "ENOENT" ? told(Error, "The program {command} was not found.", { command }) : error);
  });
  // Its helpers may still run.
  child.on("close", (code) => {
    // Before it is cut, so that no part of a secret is left.
    const said = hide(complaint).slice(-COMPLAINT).trim();
    end(said ? new Error(said) : told(Error, "The program has ended with exit code {code}.", { code: String(code) }));
    kill("SIGKILL");
    gone = true;
    running.delete(killNow);
  });
  return {
    agreed: () => {}, close,
    send: async (message, signal, check) => {
      if (ended) throw ended;
      signal.throwIfAborted();
      check?.();
      if (message.id === undefined) return void write(message);
      const answer = await new Promise<JsonObject>((resolve, reject) => {
        const stop = () => {
          waiting.delete(message.id);
          write({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: message.id } });
          reject(signal.reason as Error);
        };
        signal.addEventListener("abort", stop, { once: true });
        const done = <T,>(then: (value: T) => void) => (value: T) => { signal.removeEventListener("abort", stop); then(value); };
        waiting.set(message.id, { resolve: done(resolve), reject: done(reject) });
        write(message);
      });
      return resultOf(answer);
    },
  };
}

function toTool(item: unknown): McpTool {
  const tool = asObject(item);
  if (!tool || typeof tool.name !== "string" || !tool.name.trim()) throw told(Error, INVALID_TOOLS);
  if (tool.description !== undefined && typeof tool.description !== "string") throw told(Error, INVALID_TOOLS);
  const description = tool.description?.trim().slice(0, MAX_TOOL_DESCRIPTION);
  const digest = createHash("sha256").update(JSON.stringify([tool.name, tool.description, tool.inputSchema, tool.outputSchema, tool.annotations])).digest("hex");
  return {
    name: tool.name, ...(description && { description }), inputSchema: asObject(tool.inputSchema) ?? { type: "object" },
    readOnly: asObject(tool.annotations)?.readOnlyHint === true, digest,
  };
}

function toResult(value: unknown): McpResult {
  const result = asObject(value);
  if (!result || (result.content !== undefined && !Array.isArray(result.content))) throw told(Error, INVALID_MESSAGE);
  const parts = ((result.content ?? []) as unknown[]).map((item) => {
    const part = asObject(item), inner = asObject(part?.resource);
    if (typeof part?.text === "string") return part.text;
    return typeof inner?.text === "string" ? inner.text : `[${String(part?.type ?? "?").slice(0, 40)}]`;
  });
  const text = parts.join("\n") || (result.structuredContent === undefined ? "" : JSON.stringify(result.structuredContent));
  return { text: text.length > MAX_RESULT ? text.slice(0, MAX_RESULT) + "\n[…]" : text, failed: result.isError === true };
}

/** The handshake and the list of tools. Calls none of them and sends nothing about the workspace. Close it in the end. */
export async function openMcp(place: McpPlace, signal: AbortSignal, fetchImpl?: typeof fetch): Promise<McpSession> {
  const hide = hiding(place), transport = "url" in place ? overHttp(place, fetchImpl) : overStdio(place.command, place.env, hide);
  let lastId = 0;
  const send = async (message: JsonObject, during: AbortSignal, check?: () => void) => {
    try {
      return await transport.send(message, during, check);
    } catch (error) {
      if (!(error instanceof Error) || textOf(error) || hide(error.message) === error.message) throw error;
      throw new Error(hide(error.message));
    }
  };
  /** As the server wrote it. */
  const raw = (method: string, params: JsonObject, during: AbortSignal, check?: () => void) => send({ jsonrpc: "2.0", id: ++lastId, method, params }, during, check);
  const request = async (method: string, params: JsonObject, during: AbortSignal, check?: () => void) => hide(await raw(method, params, during, check));
  try {
    const { protocolVersion, server, capabilities } = validInitialize(await request("initialize", {
      protocolVersion: MCP_CLIENT_PROTOCOL_VERSIONS[0], capabilities: {}, clientInfo: { name: "solum", version: MCP_CLIENT_VERSION },
    }, signal));
    transport.agreed(protocolVersion);
    // The lifecycle requires this notification. A refusal (HTTP error) ends it here.
    await send({ jsonrpc: "2.0", method: "notifications/initialized" }, signal);

    const tools: McpTool[] = [];
    let toolsTruncated = false, toolsWithheld = 0, cursor: string | undefined;
    for (let page = 1; capabilities.tools; page++) {
      const list = asObject(await raw("tools/list", cursor ? { cursor } : {}, signal));
      if (!list || !Array.isArray(list.tools)) throw told(Error, INVALID_TOOLS);
      const more = (list.tools as unknown[]).slice(0, MAX_TOOLS - tools.length);
      for (const item of more) {
        // The digest is of what is shown, so it says nothing about the secret either.
        const shown = toTool(hide(item)), own = toTool(item);
        if (shown.name === own.name && JSON.stringify(shown.inputSchema) === JSON.stringify(own.inputSchema)) tools.push(shown);
        else toolsWithheld++;
      }
      const next = list.nextCursor ?? undefined;
      if (next !== undefined && (typeof next !== "string" || !next)) throw told(Error, INVALID_TOOLS);
      toolsTruncated = more.length < list.tools.length || (next !== undefined && page === MAX_TOOL_PAGES);
      if (toolsTruncated || next === undefined) break;
      cursor = next;
    }
    return {
      protocolVersion, server, capabilities, tools, toolsTruncated, toolsWithheld,
      call: async (name, input, during = signal, check) => toResult(await request("tools/call", { name, arguments: input }, during, check)),
      close: () => transport.close(),
    };
  } catch (error) {
    transport.close();
    throw error;
  }
}

/** For the user, in the words that it has. */
export function toMcpError(error: unknown): McpError {
  if (error instanceof McpError) return error;
  const text = textOf(error), problem = new McpError(error instanceof Error ? error.message : String(error));
  return text ? withText(problem, text) : problem;
}
