import { textOf, told, type SolumText } from "../texts.js";

/**
 * A small, read-only MCP client used to check an external agent service before the user relies on it.
 *
 * It performs the MCP handshake (`initialize`, `notifications/initialized`, `tools/list`) over
 * Streamable HTTP, validates the lifecycle messages and reports the server's name, protocol version,
 * capabilities, latency and tools. It never calls a tool, sends no workspace data, stores nothing,
 * refuses redirects (so the chosen endpoint and session header never move elsewhere) and stops
 * reading a server-sent-events answer as soon as the correlated response arrives.
 */

export const MCP_CLIENT_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const MCP_CLIENT_VERSION = "0.1.0";

const MAX_RESPONSE_BYTES = 1_000_000;
const MAX_TOOLS = 200;
const MAX_TOOL_PAGES = 5;
const MAX_TOOL_DESCRIPTION = 500;
const DEFAULT_TIMEOUT_MS = 5_000;
const INVALID_MESSAGE = "The server sent an invalid JSON-RPC message.";
const INVALID_INITIALIZE = "The server sent an invalid initialize result.";
const INVALID_TOOLS = "The server sent an invalid tools/list result.";

export interface McpToolSummary {
  name: string;
  description?: string;
}

/** The result of a handshake with one MCP endpoint. `ok` is false when the server could not be reached or refused the handshake. */
export interface McpServerCheck {
  ok: boolean;
  endpoint: string;
  latencyMs: number;
  protocolVersion?: string;
  server?: { name: string; version: string };
  capabilities?: Record<string, unknown>;
  tools?: McpToolSummary[];
  /** True when the server lists more tools or pages than this check reads. */
  toolsTruncated?: boolean;
  /** A message for the user when `ok` is false. */
  error?: string;
  /** For the app, when the error is in Solum's own words. */
  errorText?: SolumText;
}

export interface CheckMcpServerOptions {
  /** Whole handshake limit. Defaults to 5 seconds. */
  timeoutMs?: number;
  /** For tests. */
  fetch?: typeof fetch;
  signal?: AbortSignal;
}

type JsonObject = Record<string, unknown>;

const asObject = (value: unknown): JsonObject | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonObject) : undefined;

/** Accepts only http(s) endpoints without embedded credentials. Throws a TypeError for anything else. */
export function parseMcpEndpoint(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw told(TypeError, "MCP endpoint must be an http or https URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw told(TypeError, "MCP endpoint must be an http or https URL.");
  }
  if (url.username || url.password) {
    throw told(TypeError, "MCP endpoint must not contain a user name or password.");
  }
  url.hash = "";
  return url;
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

/**
 * Connects to an MCP endpoint over Streamable HTTP (plain JSON or SSE answers), validates the
 * lifecycle handshake and reads its protocol version, server info, capabilities and tools.
 * Invalid endpoints throw; every network or protocol failure is returned as `{ ok: false, error }`.
 */
export async function checkMcpServer(rawEndpoint: string, options: CheckMcpServerOptions = {}): Promise<McpServerCheck> {
  const endpoint = parseMcpEndpoint(rawEndpoint);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new RangeError("timeoutMs must be more than zero.");
  const fetchImpl = options.fetch ?? fetch;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const started = performance.now();
  let sessionId: string | undefined;
  let negotiated: string | undefined;

  async function send(message: JsonObject): Promise<{ result?: unknown; session?: string }> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
      // Required on every request after initialize (MCP 2025-06-18 lifecycle).
      ...(negotiated ? { "MCP-Protocol-Version": negotiated } : {}),
    };
    const res = await fetchImpl(endpoint.href, {
      method: "POST",
      headers,
      body: JSON.stringify(message),
      signal,
      // A redirect could send the request or the session header to another server.
      redirect: "manual",
    });
    const session = res.headers.get("mcp-session-id") ?? undefined;
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => undefined);
      throw told(Error, "The server redirected to another address. Use its final address.");
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw told(Error, "The server answered with HTTP {status}.", { status: res.status });
    }
    // A notification or any response without an id needs no answer.
    if (message.id === undefined) {
      await res.body?.cancel().catch(() => undefined);
      return { session };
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
            if (answer) return { result: resultOf(answer), session };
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
    return { result: resultOf(answer), session };
  }

  try {
    const init = await send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: MCP_CLIENT_PROTOCOL_VERSIONS[0],
        capabilities: {},
        clientInfo: { name: "solum", version: MCP_CLIENT_VERSION },
      },
    });
    sessionId = init.session ?? sessionId;
    const { protocolVersion, server, capabilities } = validInitialize(init.result);
    negotiated = protocolVersion;

    // The lifecycle requires this notification; a refusal (HTTP error) fails the check.
    await send({ jsonrpc: "2.0", method: "notifications/initialized" });

    const tools: McpToolSummary[] = [];
    let toolsTruncated = false;
    if (capabilities.tools) {
      let cursor: string | undefined;
      for (let page = 0; page < MAX_TOOL_PAGES; page++) {
        const list = await send({
          jsonrpc: "2.0",
          id: 2 + page,
          method: "tools/list",
          params: cursor ? { cursor } : {},
        });
        const listResult = asObject(list.result);
        if (!listResult || !Array.isArray(listResult.tools)) throw told(Error, INVALID_TOOLS);
        let full = false;
        for (const item of listResult.tools) {
          const tool = asObject(item);
          if (!tool || typeof tool.name !== "string" || !tool.name.trim()) throw told(Error, INVALID_TOOLS);
          if (tool.description !== undefined && typeof tool.description !== "string") throw told(Error, INVALID_TOOLS);
          if (tools.length >= MAX_TOOLS) {
            full = true;
            break;
          }
          const description = typeof tool.description === "string" ? tool.description.trim().slice(0, MAX_TOOL_DESCRIPTION) : "";
          tools.push({ name: tool.name, ...(description && { description }) });
        }
        if (full) {
          toolsTruncated = true;
          break;
        }
        const next = listResult.nextCursor;
        if (next === undefined || next === null) break;
        if (typeof next !== "string" || !next) throw told(Error, INVALID_TOOLS);
        if (page === MAX_TOOL_PAGES - 1) {
          // The server says another page exists, but this check reads no further.
          toolsTruncated = true;
          break;
        }
        cursor = next;
      }
    }

    return {
      ok: true,
      endpoint: endpoint.href,
      latencyMs: Math.round(performance.now() - started),
      protocolVersion,
      server,
      capabilities,
      tools,
      toolsTruncated,
    };
  } catch (error) {
    const failure = timeout.aborted
      ? told(Error, "The server did not answer within {seconds}s.", { seconds: Math.max(1, Math.round(timeoutMs / 1000)) })
      : error instanceof TypeError
        ? told(Error, "Could not reach the server.")
        : error instanceof Error
          ? error
          : new Error(String(error));
    const errorText = textOf(failure);
    return { ok: false, endpoint: endpoint.href, latencyMs: Math.round(performance.now() - started), error: failure.message, ...(errorText && { errorText }) };
  }
}
