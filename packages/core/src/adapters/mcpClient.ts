/**
 * A small, read-only MCP client used to check an external agent service before the user relies on it.
 *
 * It performs the MCP handshake (`initialize`, `notifications/initialized`, `tools/list`) over HTTP,
 * measures how long the server takes and reports its name, capabilities and tools. It never calls a
 * tool, sends no workspace data and stores nothing.
 */

export const MCP_CLIENT_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const MCP_CLIENT_VERSION = "0.1.0";

const MAX_RESPONSE_BYTES = 1_000_000;
const MAX_TOOLS = 200;
const MAX_TOOL_PAGES = 5;
const MAX_TOOL_DESCRIPTION = 500;
const DEFAULT_TIMEOUT_MS = 5_000;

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
  server?: { name?: string; version?: string };
  capabilities?: Record<string, unknown>;
  tools?: McpToolSummary[];
  /** A message for the user when `ok` is false. */
  error?: string;
}

export interface CheckMcpServerOptions {
  /** Whole handshake limit. Defaults to 5 seconds. */
  timeoutMs?: number;
  /** For tests. */
  fetch?: typeof fetch;
  signal?: AbortSignal;
}

type JsonRpcResponse = { id?: unknown; result?: unknown; error?: { code?: unknown; message?: unknown } };

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** Accepts only http(s) endpoints without embedded credentials. Throws a TypeError for anything else. */
export function parseMcpEndpoint(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new TypeError("MCP endpoint must be an http or https URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new TypeError("MCP endpoint must be an http or https URL.");
  }
  if (url.username || url.password) {
    throw new TypeError("MCP endpoint must not contain a user name or password.");
  }
  url.hash = "";
  return url;
}

function messagesFromSse(text: string): unknown[] {
  const messages: unknown[] = [];
  for (const event of text.split(/\r?\n\r?\n/)) {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n")
      .trim();
    if (!data) continue;
    try {
      messages.push(JSON.parse(data));
    } catch {
      // Keep-alive comments and non-JSON events are ignored.
    }
  }
  return messages;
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
      if (size > limit) throw new Error("The server's answer is too large.");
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

/**
 * Connects to an MCP endpoint over HTTP (plain JSON or Streamable HTTP SSE answers), reads its
 * protocol version, server info, capabilities and tools. Invalid endpoints throw; every network or
 * protocol failure is returned as `{ ok: false, error }` with the time spent.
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

  async function send(message: Record<string, unknown>): Promise<{ response?: JsonRpcResponse; session?: string }> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
    };
    const res = await fetchImpl(endpoint.href, {
      method: "POST",
      headers,
      body: JSON.stringify(message),
      signal,
      redirect: "follow",
    });
    const session = res.headers.get("mcp-session-id") ?? undefined;
    const text = await readLimited(res, MAX_RESPONSE_BYTES);
    if (!res.ok) throw new Error(`The server answered with HTTP ${res.status}.`);
    // A notification or any response without an id needs no answer.
    if (message.id === undefined) return { session };
    const type = res.headers.get("content-type") ?? "";
    let parsed: unknown[];
    if (type.includes("text/event-stream")) {
      parsed = messagesFromSse(text);
    } else {
      try {
        parsed = [text.trim() ? JSON.parse(text) : null];
      } catch {
        throw new Error("The server did not answer with JSON-RPC.");
      }
    }
    const wantId = message.id;
    const response = parsed
      .flatMap((item) => (Array.isArray(item) ? item : [item]))
      .find((item): item is JsonRpcResponse => typeof item === "object" && item !== null && (item as JsonRpcResponse).id === wantId);
    if (!response) throw new Error("The server sent no answer to the MCP request.");
    if (response.error) {
      const detail = asRecord(response.error);
      throw new Error(typeof detail.message === "string" && detail.message ? detail.message : "The server refused the MCP request.");
    }
    return { response, session };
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
    const result = asRecord(init.response?.result);
    const info = asRecord(result.serverInfo);
    const capabilities = asRecord(result.capabilities);
    const server: { name?: string; version?: string } = {};
    if (typeof info.name === "string") server.name = info.name;
    if (typeof info.version === "string") server.version = info.version;

    try {
      await send({ jsonrpc: "2.0", method: "notifications/initialized" });
    } catch (error) {
      // A server that already answered initialize is usable even if it does not accept the notification.
      if (timeout.aborted) throw error;
    }

    const tools: McpToolSummary[] = [];
    if (capabilities.tools) {
      let cursor: string | undefined;
      for (let page = 0; page < MAX_TOOL_PAGES; page++) {
        const list = await send({
          jsonrpc: "2.0",
          id: 2 + page,
          method: "tools/list",
          params: cursor ? { cursor } : {},
        });
        const listResult = asRecord(list.response?.result);
        const items = Array.isArray(listResult.tools) ? listResult.tools : [];
        for (const item of items) {
          if (tools.length >= MAX_TOOLS) break;
          const tool = asRecord(item);
          if (typeof tool.name !== "string" || !tool.name) continue;
          const description = typeof tool.description === "string" ? tool.description.trim().slice(0, MAX_TOOL_DESCRIPTION) : "";
          tools.push({ name: tool.name, ...(description && { description }) });
        }
        cursor = typeof listResult.nextCursor === "string" && listResult.nextCursor ? listResult.nextCursor : undefined;
        if (!cursor || tools.length >= MAX_TOOLS) break;
      }
    }

    return {
      ok: true,
      endpoint: endpoint.href,
      latencyMs: Math.round(performance.now() - started),
      ...(typeof result.protocolVersion === "string" && { protocolVersion: result.protocolVersion }),
      ...(Object.keys(server).length && { server }),
      capabilities,
      tools,
    };
  } catch (error) {
    const message = timeout.aborted
      ? `The server did not answer within ${Math.max(1, Math.round(timeoutMs / 1000))}s.`
      : error instanceof TypeError
        ? "Could not reach the server."
        : error instanceof Error
          ? error.message
          : String(error);
    return { ok: false, endpoint: endpoint.href, latencyMs: Math.round(performance.now() - started), error: message };
  }
}
