import { textOf, told, type SolumText } from "../texts.js";
import { openMcp, type McpOffers } from "./mcpSession.js";

/**
 * A small, read-only MCP client used to check an external agent service before the user relies on it.
 *
 * It probes with `server/discover` (2026-07-28) and falls back to the `initialize` handshake on legacy servers, then
 * lists the tools, and counts the resources and prompts. It validates the lifecycle messages and reports the server's name, protocol version,
 * capabilities, latency and tools. It never calls a tool, sends no workspace data, stores nothing,
 * refuses redirects (so the chosen endpoint and session header never move elsewhere) and stops
 * reading a server-sent-events answer as soon as the correlated response arrives.
 */

const DEFAULT_TIMEOUT_MS = 5_000;
/** For what is only counted. */
export const COUNT_MS = 2_000;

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
  /** Tools that are left out, because what they want in a header breaks the rules of 2026-07-28. */
  toolsUnusable?: number;
  /** What else it has. Nothing in Solum uses these yet. */
  offers?: McpOffers;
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

/**
 * Connects to an MCP endpoint over Streamable HTTP (plain JSON or SSE answers), validates the
 * lifecycle handshake and reads its protocol version, server info, capabilities and tools.
 * Invalid endpoints throw; every network or protocol failure is returned as `{ ok: false, error }`.
 */
export async function checkMcpServer(rawEndpoint: string, options: CheckMcpServerOptions = {}): Promise<McpServerCheck> {
  const endpoint = parseMcpEndpoint(rawEndpoint);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new RangeError("timeoutMs must be more than zero.");
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const started = performance.now();
  try {
    const session = await openMcp({ url: endpoint }, signal, options.fetch);
    const latencyMs = Math.round(performance.now() - started), offers = await session.count(AbortSignal.any([signal, AbortSignal.timeout(COUNT_MS)]));
    session.close();
    const { protocolVersion, server, capabilities, tools, toolsTruncated, toolsUnusable } = session;
    return {
      ok: true, endpoint: endpoint.href, latencyMs, protocolVersion, server, capabilities, toolsTruncated, ...(toolsUnusable && { toolsUnusable }), offers,
      tools: tools.map(({ name, description }) => ({ name, ...(description && { description }) })),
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
