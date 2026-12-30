import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { setTimeout as pause } from "node:timers/promises";
import { endTree, inGroup } from "../processTree.js";
import { startProgram } from "../startProgram.js";
import { textOf, told, withText, type SolumText } from "../texts.js";
import { bearerChallenge, type McpChallenge } from "./mcpOauth.js";
import { McpError } from "./mcpReach.js";

export const MCP_CLIENT_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
/** The modern revision Solum speaks: per-request `_meta` and `server/discover`, with no handshake and no session. */
export const MCP_CLIENT_MODERN_VERSION = "2026-07-28";
export const MCP_CLIENT_VERSION = "0.1.0";

const MAX_RESPONSE_BYTES = 1_000_000;
const MAX_TOOLS = 200;
const MAX_TOOL_PAGES = 5;
const MAX_TOOL_DESCRIPTION = 500;
const MAX_RESULT = 20_000;
const MAX_LIST = 200;
const MAX_LIST_PAGES = 5;
/** All text of one `resources/read` or `prompts/get` answer together. */
const MAX_RESOURCE_TEXT = 100_000;
const MAX_LABEL = 200;
const MAX_URI = 4096;
const MAX_PROMPT_ARGUMENTS = 50;
const MAX_ERROR_BYTES = 64_000;
/**
 * How long a stdio program has to answer `server/discover` before it gets an `initialize` too, because a legacy one may say nothing to
 * a method that it does not know. A modern one that starts slowly, like with npx, still counts when its answer comes later.
 */
const PROBE_MS = 3_000;
const VERSION_KEY = "io.modelcontextprotocol/protocolVersion";
const CAPABILITIES_KEY = "io.modelcontextprotocol/clientCapabilities";
const CLIENT_INFO_KEY = "io.modelcontextprotocol/clientInfo";
const SERVER_INFO_KEY = "io.modelcontextprotocol/serverInfo";
/** The JSON-RPC errors that the 2026-07-28 protocol defines: one of them tells a modern server from a legacy one. */
const MODERN_ERRORS = new Set([-32020, -32021, -32022]);
const INVALID_MESSAGE = "The server sent an invalid JSON-RPC message.";
const INVALID_INITIALIZE = "The server sent an invalid initialize result.";
const INVALID_TOOLS = "The server sent an invalid tools/list result.";
const IN_HEADER = "The server wants a part of this input in a header too, and that part has a saved secret in it. So Solum did not send it.";
const NO_ANSWER = "The server sent no answer to the MCP request.";
const CANNOT_GIVE = "The server needs something that Solum cannot give.";
const INVALID_DISCOVER = "The server sent an invalid server/discover result.";
const INVALID_RESOURCES = "The server sent an invalid resources/list result.";
const INVALID_RESOURCE_READ = "The server sent an invalid resources/read result.";
const INVALID_PROMPTS = "The server sent an invalid prompts/list result.";
const INVALID_PROMPT_GET = "The server sent an invalid prompts/get result.";
/** Carried in `_meta` of every 2026-07-28 request. */
const MODERN_META = {
  [VERSION_KEY]: MCP_CLIENT_MODERN_VERSION, [CAPABILITIES_KEY]: {},
  [CLIENT_INFO_KEY]: { name: "solum", version: MCP_CLIENT_VERSION },
};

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
  /** The server says itself that it deals with the world outside, or can destroy something. Also a tool that reads can. */
  outside?: true;
  /** Changes with everything that the server says about the tool. */
  digest: string;
}

export interface McpResult {
  /** What the tool answered, as text. Data by somebody else. */
  text: string;
  /** The tool says that it failed. */
  failed: boolean;
}

/** A resource that a server offers. Data by somebody else. */
export interface McpResource {
  uri: string;
  name?: string;
  description?: string;
  mimeType?: string;
}

export interface McpResourceTemplate {
  uriTemplate: string;
  name?: string;
  description?: string;
  mimeType?: string;
}

/** One contents entry of a resource. Binary content is a short placeholder with its size, never the bytes. */
export interface McpResourceContent {
  uri: string;
  mimeType?: string;
  /** Bounded to at most 100,000 characters in all; a cut text ends with `[…]`. */
  text: string;
}

export interface McpPromptArgument {
  name: string;
  description?: string;
  required?: boolean;
}

export interface McpPrompt {
  name: string;
  description?: string;
  arguments: McpPromptArgument[];
}

export interface McpPromptMessage {
  role: "user" | "assistant";
  text: string;
}

export interface McpPromptResult {
  description?: string;
  /** Bounded to at most 100,000 characters in all; a cut message ends with `[…]`. */
  messages: McpPromptMessage[];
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
  /** Tools that are left out, because what they want in a header breaks the rules of 2026-07-28, so no call could be right. */
  toolsUnusable: number;
  /**
   * Whether the server did what the tool does is not known when this fails, except with an McpError: then it did not. `check` is called
   * right before every try, because a new token can be needed first. What it throws ends the call.
   */
  call(name: string, input: JsonObject, signal?: AbortSignal, check?: () => void): Promise<McpResult>;
  /** Resources the server offers, at most 200. Empty when it does not declare the resources capability. A resource whose uri would change when a secret is hidden is left out. */
  listResources(signal?: AbortSignal): Promise<McpResource[]>;
  /** Parameterized resource templates the server offers, at most 200. */
  listResourceTemplates(signal?: AbortSignal): Promise<McpResourceTemplate[]>;
  /** Reads one resource, bounded. Throws when the server does not offer resources. */
  readResource(uri: string, signal?: AbortSignal): Promise<McpResourceContent[]>;
  /** Prompt templates the server offers, at most 200. Empty when it does not declare the prompts capability. A prompt whose name would change when a secret is hidden is left out. */
  listPrompts(signal?: AbortSignal): Promise<McpPrompt[]>;
  /** Gets one prompt with its arguments, bounded. Throws when the server does not offer prompts. */
  getPrompt(name: string, args?: Record<string, string>, signal?: AbortSignal): Promise<McpPromptResult>;
  /** How many resources and prompts it has, for the check of a server. Nothing for what it does not offer or does not list. */
  count(signal?: AbortSignal): Promise<McpOffers>;
  close(): void;
}

/** `more` when it has more than Solum reads. */
export interface McpCount { count: number; more?: true }
export interface McpOffers { resources?: McpCount; prompts?: McpCount }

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
  /**
   * Without an id, nothing comes back. `check` runs right before every try. `extra` holds the per-call `Mcp-Param-*` headers of a
   * modern HTTP request.
   */
  send(message: JsonObject, signal: AbortSignal, check?: () => void, extra?: Record<string, string>): Promise<unknown>;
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

export async function readLimited(response: Response, limit: number): Promise<string> {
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

/** A JSON-RPC error answer of the server. 2026-07-28 defines -32020 to -32022, which tell a modern server from a legacy one. */
export class McpRpcError extends Error {
  constructor(message: string, readonly code: number, readonly data?: unknown) { super(message); }
}

/** A refusal by HTTP status alone: no JSON-RPC error that this client can read. */
class HttpStatusError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
/** It answered, but with nothing that is an answer. */
class NoAnswer extends Error {}
/** The program is not there any more, and Solum did not stop it. */
class ProgramEnded extends Error {}

function rpcFailure(message: JsonObject): McpRpcError {
  const detail = asObject(message.error)!;
  const code = typeof detail.code === "number" ? detail.code : Number.NaN;
  return typeof detail.message === "string" && detail.message
    ? new McpRpcError(detail.message, code, detail.data)
    : withText(new McpRpcError("The server refused the MCP request.", code, detail.data), { key: "The server refused the MCP request." });
}

/** Validates the JSON-RPC envelope and returns `result`, or throws the server's error message. */
function resultOf(message: JsonObject): unknown {
  if (message.jsonrpc !== "2.0" || (typeof message.id !== "string" && typeof message.id !== "number")) throw told(NoAnswer, INVALID_MESSAGE);
  const hasResult = Object.hasOwn(message, "result");
  const hasError = Object.hasOwn(message, "error");
  if (hasResult === hasError) throw told(NoAnswer, INVALID_MESSAGE);
  if (hasError) {
    if (!asObject(message.error)) throw told(NoAnswer, INVALID_MESSAGE);
    throw rpcFailure(message);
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

/** A result of a modern request. Solum asks nothing back, so only a `complete` result can be used (a missing `resultType` is complete). */
function completeResult(value: unknown, invalid: SolumText["key"]): JsonObject {
  const result = asObject(value);
  if (!result) throw told(Error, invalid);
  const type = result.resultType === undefined ? "complete" : typeof result.resultType === "string" ? result.resultType : "";
  if (type !== "complete") throw type === "input_required"
    ? told(Error, CANNOT_GIVE)
    : told(Error, invalid);
  return result;
}

/** What `server/discover` says about a modern server: its capabilities, name and the revision that both sides speak. */
function validDiscover(result: unknown): { protocolVersion: string; server: { name: string; version: string }; capabilities: JsonObject } {
  const object = completeResult(result, INVALID_DISCOVER);
  const { supportedVersions, capabilities } = object;
  if (!Array.isArray(supportedVersions) || !supportedVersions.every((version) => typeof version === "string")) throw told(Error, INVALID_DISCOVER);
  if (!supportedVersions.includes(MCP_CLIENT_MODERN_VERSION)) throw told(Error, "The server does not support protocol version {version}.", { version: MCP_CLIENT_MODERN_VERSION });
  const caps = asObject(capabilities);
  if (!caps) throw told(Error, INVALID_DISCOVER);
  // `serverInfo` is a SHOULD in 2026-07-28: shown when the server gives it, and never a reason to refuse the server.
  const info = asObject(asObject(object._meta)?.[SERVER_INFO_KEY]);
  const server = info && typeof info.name === "string" && info.name.trim() && typeof info.version === "string"
    ? { name: info.name, version: info.version } : { name: "MCP server", version: "" };
  return { protocolVersion: MCP_CLIENT_MODERN_VERSION, server, capabilities: caps };
}

/** A header value as 2026-07-28 wants it: plain when it is safe ASCII, otherwise the Base64 sentinel. */
function encodeHeaderValue(value: string): string {
  const safe = /^[\x21-\x7e](?:[\x20-\x7e\t]*[\x21-\x7e])?$/.test(value) && !/^=\?base64\?.*\?=$/s.test(value);
  return safe ? value : `=?base64?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

/** The Mcp-Name header of a modern request, Base64 encoded when the value cannot safely be sent as plain ASCII. */
function nameHeaderOf(message: JsonObject): Record<string, string> {
  const params = asObject(message.params);
  const value = message.method === "tools/call" || message.method === "prompts/get" ? params?.name : message.method === "resources/read" ? params?.uri : undefined;
  return typeof value === "string" ? { "Mcp-Name": encodeHeaderValue(value) } : {};
}

/** One parameter of a tool that a 2026-07-28 server mirrors into an `Mcp-Param-{Name}` header. */
interface ParamHeader { name: string; path: string[]; type: "string" | "integer" | "boolean" }
/** An HTTP field name (RFC 9110 tchar, 1*tchar). */
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const PRIMITIVE_TYPES = new Set(["string", "integer", "boolean"]);

/** The schema objects directly below one schema node: only the JSON Schema keywords whose values are schemas or maps of schemas. Instance values (examples, default, const, enum), property names and other keywords are not walked. */
const SCHEMA_MAPS = ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas", "dependencies"];
const SCHEMA_ONE = ["items", "prefixItems", "additionalProperties", "unevaluatedProperties", "unevaluatedItems", "propertyNames", "contains", "allOf", "anyOf", "oneOf", "not", "if", "then", "else", "contentSchema"];
function schemaChildrenOf(node: JsonObject): JsonObject[] {
  const children: JsonObject[] = [];
  const add = (value: unknown) => {
    if (Array.isArray(value)) return void value.forEach(add);
    const object = asObject(value);
    if (object) children.push(object);
  };
  for (const key of SCHEMA_MAPS) for (const value of Object.values(asObject(node[key]) ?? {})) add(value);
  for (const key of SCHEMA_ONE) add(node[key]);
  return children;
}

/**
 * The `x-mcp-header` annotations of a tool schema, when the definition follows the 2026-07-28 rules: non-empty token
 * header names, unique without regard to case, on primitive-typed parameters (not number) reachable through a chain of
 * `properties` keys only — never through items, composition, conditionals or a reference. `undefined` when the tool
 * definition is invalid and must be left out of tools/list.
 */
function paramHeadersOf(schema: unknown): ParamHeader[] | undefined {
  const root = asObject(schema);
  if (!root) return [];
  const headers: ParamHeader[] = [], accepted = new Set<object>(), names = new Set<string>();
  const collect = (node: JsonObject, path: string[]): boolean => {
    if ("x-mcp-header" in node) {
      const name = node["x-mcp-header"], type = node.type;
      if (typeof name !== "string" || !HEADER_NAME.test(name) || typeof type !== "string" || !PRIMITIVE_TYPES.has(type)) return false;
      if (!path.length || names.has(name.toLowerCase())) return false;
      names.add(name.toLowerCase());
      accepted.add(node);
      headers.push({ name, path: [...path], type: type as ParamHeader["type"] });
    }
    for (const [key, child] of Object.entries(asObject(node.properties) ?? {})) {
      const object = asObject(child);
      if (object && !collect(object, [...path, key])) return false;
    }
    return true;
  };
  if (!collect(root, [])) return undefined;
  // An annotation on a schema node outside a chain of `properties` keys (items, oneOf/anyOf/allOf/not, if/then/else,
  // $defs, a $ref target...) makes the tool definition invalid. Only schema positions are looked at: a property named
  // `x-mcp-header`, or an `examples`/`default`/`const`/`enum` value that happens to hold that key, is not an annotation.
  const stack: JsonObject[] = [root];
  for (let node = stack.pop(); node; node = stack.pop()) {
    if ("x-mcp-header" in node && !accepted.has(node)) return undefined;
    stack.push(...schemaChildrenOf(node));
  }
  return headers;
}

/** The `Mcp-Param-{Name}` headers of one call: the value at each annotated path, omitted when missing or null. */
function paramHeaderValues(headers: readonly ParamHeader[] | undefined, input: JsonObject): Record<string, string> {
  const out: Record<string, string> = {};
  for (const header of headers ?? []) {
    let value: unknown = input;
    for (const key of header.path) value = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonObject)[key] : undefined;
    if (value === undefined || value === null) continue;
    const text = header.type === "string" ? (typeof value === "string" ? value : undefined)
      : header.type === "integer" ? (typeof value === "number" && Number.isSafeInteger(value) ? String(value) : typeof value === "string" && /^-?\d+$/.test(value) ? value : undefined)
      : typeof value === "boolean" ? String(value) : typeof value === "string" && /^(true|false)$/i.test(value) ? value.toLowerCase() : undefined;
    if (text !== undefined) out[`Mcp-Param-${header.name}`] = encodeHeaderValue(text);
  }
  return out;
}

/** The JSON-RPC error in the body of a refused request, if there is one. */
function errorObject(text: string, wantId: unknown): JsonObject | undefined {
  let parsed: unknown;
  try { parsed = text.trim() ? JSON.parse(text) : undefined; } catch { return undefined; }
  let fallback: JsonObject | undefined;
  for (const item of Array.isArray(parsed) ? parsed : [parsed]) {
    for (const message of Array.isArray(item) ? item : [item]) {
      const object = asObject(message), detail = asObject(object?.error);
      if (!object || object.jsonrpc !== "2.0" || !detail || typeof detail.code !== "number") continue;
      if (object.id === wantId) return object;
      fallback ??= object;
    }
  }
  return fallback;
}

/** Streamable HTTP, with plain JSON or server-sent events as answers. */
function overHttp({ url, headers = {}, auth }: Extract<McpPlace, { url: URL }>, fetchImpl: typeof fetch = fetch): Transport {
  let sessionId: string | undefined, negotiated: string | undefined;
  const signed = (token: string | undefined): Record<string, string> => (token === undefined ? headers : { ...headers, Authorization: `Bearer ${token}` });

  async function send(message: JsonObject, signal: AbortSignal, check?: () => void, extra: Record<string, string> = {}, again = false): Promise<unknown> {
    if (!again) await auth?.ready(signal);
    check?.();
    const token = auth?.token(), modern = negotiated === MCP_CLIENT_MODERN_VERSION;
    // Nothing from here to the request may wait.
    const all: Record<string, string> = {
      ...signed(token),
      ...(modern ? extra : {}),
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      // A modern server has no sessions; a legacy one gets the session and its negotiated revision on every request.
      ...(!modern && sessionId ? { "Mcp-Session-Id": sessionId } : {}),
      // Required on every request after initialize (MCP 2025-06-18 lifecycle), and on every modern request alike.
      ...(negotiated ? { "MCP-Protocol-Version": negotiated } : {}),
      ...(modern && typeof message.method === "string" ? { "Mcp-Method": message.method } : {}),
      ...(modern ? nameHeaderOf(message) : {}),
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
      const { status } = res, drop = () => res.body?.cancel().catch(() => undefined);
      const failed = async () => errorObject(await readLimited(res, MAX_ERROR_BYTES).catch(() => ""), message.id);
      if (status === 401 || status === 403) {
        // About who asks, whatever the body says. So it says nothing about which revision the server speaks.
        const challenge = bearerChallenge(res.headers.get("www-authenticate"));
        let more: boolean | undefined;
        try { more = await auth?.refused(status, challenge, token, again, signal); } catch (error) { await drop(); throw error; }
        // Refused before it did anything, so the same request can go once more.
        if (more) { await drop(); return send(message, signal, check, extra, true); }
        const failure = await failed(), said = failure && rpcFailure(failure);
        throw said && !textOf(said) ? new McpRefused(said.message, status, challenge) : told(McpRefused, "The server answered with HTTP {status}.", { status }, status, challenge);
      }
      // A modern 4xx carries a JSON-RPC error (for example -32022 Unsupported protocol version); a legacy refusal has none.
      const failure = await failed();
      if (failure) throw rpcFailure(failure);
      throw told(HttpStatusError, "The server answered with HTTP {status}.", { status }, status);
    }
    if (!modern) sessionId ??= res.headers.get("mcp-session-id") ?? undefined;
    // A notification or any response without an id needs no answer.
    if (message.id === undefined) {
      await res.body?.cancel().catch(() => undefined);
      return undefined;
    }
    const wantId = message.id;
    const type = res.headers.get("content-type") ?? "";
    if (type.includes("text/event-stream")) {
      const reader = res.body?.getReader();
      if (!reader) throw told(NoAnswer, "The server sent an empty answer.");
      const decoder = new TextDecoder();
      let buffer = "";
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) throw told(NoAnswer, NO_ANSWER);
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
      throw told(NoAnswer, "The server did not answer with JSON-RPC.");
    }
    const answer = findAnswer(Array.isArray(parsed) ? parsed : [parsed], wantId);
    if (!answer) throw told(NoAnswer, NO_ANSWER);
    return resultOf(answer);
  }

  return {
    send,
    // An empty revision means none (before the handshake, or after a legacy server refused the modern probe).
    agreed: (version) => { negotiated = version || undefined; },
    close: () => {
      if (!sessionId || negotiated === MCP_CLIENT_MODERN_VERSION) return;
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
  const group = inGroup();
  // A group of its own, because programs like npx start the server as another one.
  const child = startProgram(command, args, { cwd: homedir(), env: { ...passed, ...env }, stdio: "pipe", windowsHide: true, detached: group });
  const waiting = new Map<unknown, { resolve(value: JsonObject): void; reject(error: Error): void }>();
  let ended: Error | undefined, gone = false, modern = false, buffer = "", complaint = "";
  const kill = (signal: NodeJS.Signals, atExit = false) => {
    // Its number may belong to another program by then.
    if (gone) return;
    // Windows cannot ask a program to end, so what has started more ends with it at once.
    if (!group || signal === "SIGKILL") return endTree(child, { atExit });
    try { if (child.pid) process.kill(-child.pid, signal); } catch { /* It has ended. */ }
  };
  const killNow = () => kill("SIGKILL", true);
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
      // Solum offers nothing to a server but to say that it is there. A modern one may not ask, and gets no answer.
      if (message.id !== undefined && !modern) write({ jsonrpc: "2.0", id: message.id, ...(message.method === "ping" ? { result: {} } : { error: { code: -32601, message: "Method not found" } }) });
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
    end(said ? new ProgramEnded(said) : told(ProgramEnded, "The program has ended with exit code {code}.", { code: String(code) }));
    kill("SIGKILL");
    gone = true;
    running.delete(killNow);
  });
  return {
    agreed: (version) => { modern = version === MCP_CLIENT_MODERN_VERSION; }, close,
    send: async (message, signal, check) => {
      if (ended) throw ended;
      signal.throwIfAborted();
      check?.();
      if (message.id === undefined) return void write(message);
      const answer = await new Promise<JsonObject>((resolve, reject) => {
        const stop = () => {
          waiting.delete(message.id);
          // The older protocol forbids it for this one.
          if (message.method !== "initialize") write({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: message.id } });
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
  const hints = asObject(tool.annotations);
  return {
    name: tool.name, ...(description && { description }), inputSchema: asObject(tool.inputSchema) ?? { type: "object" },
    readOnly: hints?.readOnlyHint === true, ...((hints?.openWorldHint === true || hints?.destructiveHint === true) && { outside: true as const }), digest,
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

type Hello = { protocolVersion: string; server: { name: string; version: string }; capabilities: JsonObject };

/** The errors that only 2026-07-28 has, in words that say what to do. */
function plainly(error: unknown): unknown {
  if (!(error instanceof McpRpcError)) return error;
  if (error.code === -32022) return told(Error, "The server does not support protocol version {version}.", { version: MCP_CLIENT_MODERN_VERSION });
  // Solum offers no server that it asks a model or the user something.
  return error.code === -32021 ? told(Error, CANNOT_GIVE) : error;
}

/** Whether a server that got a request which it does not know could have ended like this. Not when it is busy or cannot be reached. */
const saysNo = (error: unknown) => error instanceof McpRpcError || error instanceof NoAnswer || error instanceof ProgramEnded
  || (error instanceof HttpStatusError && error.status < 500 && error.status !== 408 && error.status !== 429);

/**
 * The modern or legacy handshake, and the list of tools. Calls no tool and sends nothing about the workspace. Close it in the end.
 *
 * Which of the two a server speaks belongs to the server. `known` is the version that it spoke the last time: a legacy server then gets
 * no question that it does not know, and a modern one is never asked in the old way. Without `known`, and when a legacy server
 * refuses its handshake, `server/discover` finds out.
 */
export async function openMcp(place: McpPlace, signal: AbortSignal, fetchImpl?: typeof fetch, known?: string): Promise<McpSession> {
  const hide = hiding(place), kind = "url" in place ? "http" : "stdio";
  const connect = () => ("url" in place ? overHttp(place, fetchImpl) : overStdio(place.command, place.env, hide));
  let transport = connect();
  let lastId = 0;
  const send = async (message: JsonObject, during: AbortSignal, check?: () => void, extra?: Record<string, string>) => {
    try {
      return await transport.send(message, during, check, extra);
    } catch (error) {
      const text = textOf(error);
      if (error instanceof McpRpcError) {
        const hidden = new McpRpcError(hide(error.message), error.code, hide(error.data));
        throw text ? withText(hidden, text) : hidden;
      }
      if (!(error instanceof Error) || text || hide(error.message) === error.message) throw error;
      const said = hide(error.message);
      throw error instanceof McpRefused ? new McpRefused(said, error.status, error.challenge) : new Error(said);
    }
  };
  /** As the server wrote it. */
  const raw = (method: string, params: JsonObject, during: AbortSignal, check?: () => void, extra?: Record<string, string>) => send({ jsonrpc: "2.0", id: ++lastId, method, params }, during, check, extra);
  const request = async (method: string, params: JsonObject, during: AbortSignal, check?: () => void, extra?: Record<string, string>) => hide(await raw(method, params, during, check, extra));
  const initialize = async (during: AbortSignal): Promise<Hello> => {
    // No headers of the modern revision from here on.
    transport.agreed("");
    const hello = validInitialize(await request("initialize", {
      protocolVersion: MCP_CLIENT_PROTOCOL_VERSIONS[0], capabilities: {}, clientInfo: { name: "solum", version: MCP_CLIENT_VERSION },
    }, during));
    transport.agreed(hello.protocolVersion);
    // The lifecycle requires this notification. A refusal (HTTP error) ends it here.
    await send({ jsonrpc: "2.0", method: "notifications/initialized" }, during);
    return hello;
  };
  /**
   * Nothing for a legacy server: it answers with something that is no modern answer. An error that only 2026-07-28 has is one of a modern
   * server, so no `initialize` follows it. A 401 or 403 is about who asks and says nothing about the revision, so it is thrown as it is.
   */
  const discover = async (during: AbortSignal): Promise<Hello | undefined> => {
    // For the headers. A program has none, and a legacy one may still ask whether Solum is there.
    if (kind === "http") transport.agreed(MCP_CLIENT_MODERN_VERSION);
    try {
      return validDiscover(await request("server/discover", { _meta: MODERN_META }, during));
    } catch (error) {
      if (during.aborted || error instanceof ProgramEnded) throw error;
      if (error instanceof McpRpcError && MODERN_ERRORS.has(error.code)) throw plainly(error);
      if (known === MCP_CLIENT_MODERN_VERSION) throw saysNo(error) ? told(Error, "The server spoke MCP {version} before and does not any more. Look at it again under Connections.", { version: known }) : error;
      if (error instanceof McpRpcError || error instanceof HttpStatusError || error instanceof NoAnswer) return undefined;
      throw error;
    }
  };
  /** Finds out what a program speaks that may also say nothing at all to a question that it does not know. */
  const greet = async (): Promise<Hello> => {
    const over = new AbortController(), during = AbortSignal.any([signal, over.signal]), asked = discover(during);
    try {
      const soon = await Promise.race([asked.then((found) => ({ found })), pause(PROBE_MS, undefined, { ref: false })]);
      if (soon) return soon.found ?? await initialize(during);
      // It reads one after the other, so a modern one answers the first question first, and then refuses the second.
      const handshake = initialize(during);
      return await Promise.race([
        asked.then((found) => found ?? handshake),
        handshake.catch(async (error: unknown) => {
          const found = await Promise.race([asked, pause(PROBE_MS, undefined, { ref: false })]);
          if (found) return found;
          throw error;
        }),
      ]);
    } finally {
      over.abort();
    }
  };
  const hello = async (): Promise<Hello> => {
    const modern = known === MCP_CLIENT_MODERN_VERSION;
    let refused: unknown;
    if (known !== undefined && !modern) {
      try { return await initialize(signal); } catch (error) {
        if (signal.aborted || !saysNo(error)) throw error;
        refused = error;
        if (error instanceof ProgramEnded) transport = connect();
      }
      const found = await discover(kind === "stdio" ? AbortSignal.any([signal, AbortSignal.timeout(PROBE_MS)]) : signal).catch(() => undefined);
      signal.throwIfAborted();
      if (found) return found;
      throw refused;
    }
    if (modern || kind === "http") {
      const found = await discover(signal);
      return found ?? await initialize(signal);
    }
    try { return await greet(); } catch (error) {
      // Some legacy programs stop at a first message that is not `initialize`. So it gets that one alone, once.
      if (signal.aborted || !(error instanceof ProgramEnded)) throw error;
      transport = connect();
      return await initialize(signal);
    }
  };
  try {
    const { protocolVersion, server, capabilities } = await hello().catch((error: unknown) => {
      throw error instanceof McpRpcError && error.code === -32601 ? told(Error, "The server knows neither way to begin that Solum speaks: MCP {version} or the older handshake.", { version: MCP_CLIENT_MODERN_VERSION }) : error;
    }), modern = protocolVersion === MCP_CLIENT_MODERN_VERSION;
    transport.agreed(protocolVersion);

    const tools: McpTool[] = [];
    const paramHeaders = new Map<string, ParamHeader[]>();
    let toolsTruncated = false, toolsWithheld = 0, toolsUnusable = 0, cursor: string | undefined;
    for (let page = 1; capabilities.tools; page++) {
      const answer = await raw("tools/list", { ...(cursor !== undefined && { cursor }), ...(modern && { _meta: MODERN_META }) }, signal);
      const list = modern ? completeResult(answer, INVALID_TOOLS) : asObject(answer);
      if (!list || !Array.isArray(list.tools)) throw told(Error, INVALID_TOOLS);
      const more = (list.tools as unknown[]).slice(0, MAX_TOOLS - tools.length);
      for (const item of more) {
        // The digest is of what is shown, so it says nothing about the secret either.
        const shown = toTool(hide(item)), own = toTool(item);
        if (!(shown.name === own.name && JSON.stringify(shown.inputSchema) === JSON.stringify(own.inputSchema))) { toolsWithheld++; continue; }
        // 2026-07-28 over Streamable HTTP: a tool whose x-mcp-header annotations break the rules is left out of tools/list
        // (stdio may ignore the annotations, as it has no headers).
        const headers = modern && kind === "http" ? paramHeadersOf(own.inputSchema) : [];
        if (headers === undefined) { toolsUnusable++; continue; }
        tools.push(shown);
        if (headers.length) paramHeaders.set(shown.name, headers);
      }
      const next = list.nextCursor ?? undefined;
      // Opaque: also an empty one leads to another page.
      if (next !== undefined && typeof next !== "string") throw told(Error, INVALID_TOOLS);
      toolsTruncated = more.length < list.tools.length || (next !== undefined && page === MAX_TOOL_PAGES);
      if (toolsTruncated || next === undefined) break;
      cursor = next;
    }
    /** Headers are written into more logs than a body is, so no secret of the user goes into one. Without it, the server would refuse the call. */
    const mirrored = (name: string, input: JsonObject) => {
      const headers = paramHeaders.get(name), values = paramHeaderValues(headers, input);
      if (JSON.stringify(paramHeaderValues(headers, hide(input))) !== JSON.stringify(values)) throw told(McpError, IN_HEADER);
      return values;
    };
    /** One result of a resources or prompts method: a complete modern result, or a legacy object. Raw: secrets are hidden field by field below. */
    const rawResult = async (method: string, params: JsonObject, during: AbortSignal, invalid: SolumText["key"]): Promise<JsonObject> => {
      const answer = await raw(method, modern ? { ...params, _meta: MODERN_META } : params, during).catch((error: unknown) => { throw plainly(error); });
      const result = modern ? completeResult(answer, invalid) : asObject(answer);
      if (!result) throw told(Error, invalid);
      return result;
    };
    /** A display text field with the user's secrets hidden. The whole value is redacted before it is trimmed or cut, so a cut never leaves part of a secret. */
    const displayField = (object: JsonObject, key: string, max: number, invalid: SolumText["key"]): string | undefined => {
      const value = object[key];
      if (value === undefined) return undefined;
      if (typeof value !== "string") throw told(Error, invalid);
      return hide(value).trim().slice(0, max) || undefined;
    };
    /** Whether a string is the same with secrets hidden; an identity that hiding would change is never offered. */
    const unchanged = (value: string) => hide(value) === value;
    const blobBytes = (blob: string) => Math.max(0, Math.floor(blob.length * 3 / 4) - (blob.endsWith("==") ? 2 : blob.endsWith("=") ? 1 : 0));
    /**
     * Up to MAX_LIST items over at most MAX_LIST_PAGES pages of one list method. The next cursor comes from the raw answer, so a
     * secret inside it never breaks the next request. Display text is hidden field by field — object keys are never rebuilt or
     * renamed, so there is never a fallback to raw text — and an item whose identity hiding would change (a resource uri, a
     * template or prompt name, a prompt argument name) is left out instead of being offered altered or unredacted.
     */
    const listOf = async <T,>(method: string, field: string, read: (item: JsonObject, invalid: SolumText["key"]) => T | undefined, invalid: SolumText["key"], during: AbortSignal): Promise<{ items: T[]; more: boolean }> => {
      const items: T[] = [];
      let cursor: string | undefined, more = false;
      for (let page = 1; page <= MAX_LIST_PAGES && items.length < MAX_LIST; page++) {
        const result = await rawResult(method, cursor === undefined ? {} : { cursor }, during, invalid);
        const list = result[field];
        if (!Array.isArray(list)) throw told(Error, invalid);
        for (const entry of list) {
          if (items.length >= MAX_LIST) return { items, more: true };
          const item = asObject(entry);
          if (!item) throw told(Error, invalid);
          const value = read(item, invalid);
          if (value !== undefined) items.push(value);
        }
        const next = result.nextCursor ?? undefined;
        if (next !== undefined && typeof next !== "string") throw told(Error, invalid);
        more = next !== undefined;
        if (next === undefined) break;
        cursor = next;
      }
      return { items, more };
    };
    const resourceOf = (item: JsonObject, invalid: SolumText["key"]): McpResource | undefined => {
      if (typeof item.uri !== "string" || !item.uri.trim() || item.uri.length > MAX_URI) throw told(Error, invalid);
      if (!unchanged(item.uri)) return undefined;
      const name = displayField(item, "name", MAX_LABEL, invalid), description = displayField(item, "description", MAX_TOOL_DESCRIPTION, invalid), mimeType = displayField(item, "mimeType", MAX_LABEL, invalid);
      return { uri: item.uri, ...(name && { name }), ...(description && { description }), ...(mimeType && { mimeType }) };
    };
    const templateOf = (item: JsonObject, invalid: SolumText["key"]): McpResourceTemplate | undefined => {
      if (typeof item.uriTemplate !== "string" || !item.uriTemplate.trim() || item.uriTemplate.length > MAX_URI) throw told(Error, invalid);
      if (!unchanged(item.uriTemplate)) return undefined;
      const name = displayField(item, "name", MAX_LABEL, invalid), description = displayField(item, "description", MAX_TOOL_DESCRIPTION, invalid), mimeType = displayField(item, "mimeType", MAX_LABEL, invalid);
      return { uriTemplate: item.uriTemplate, ...(name && { name }), ...(description && { description }), ...(mimeType && { mimeType }) };
    };
    const promptOf = (item: JsonObject, invalid: SolumText["key"]): McpPrompt | undefined => {
      if (typeof item.name !== "string" || !item.name.trim() || item.name.length > MAX_LABEL) throw told(Error, invalid);
      if (!unchanged(item.name)) return undefined;
      const description = displayField(item, "description", MAX_TOOL_DESCRIPTION, invalid);
      const args: McpPromptArgument[] = [];
      if (item.arguments !== undefined) {
        if (!Array.isArray(item.arguments) || item.arguments.length > MAX_PROMPT_ARGUMENTS) throw told(Error, invalid);
        for (const rawArg of item.arguments) {
          const arg = asObject(rawArg);
          if (!arg || typeof arg.name !== "string" || !arg.name.trim() || arg.name.length > MAX_LABEL) throw told(Error, invalid);
          if (arg.required !== undefined && typeof arg.required !== "boolean") throw told(Error, invalid);
          // An argument name is sent back as given; one that hiding would change withholds the whole prompt.
          if (!unchanged(arg.name)) return undefined;
          const argDescription = displayField(arg, "description", MAX_TOOL_DESCRIPTION, invalid);
          args.push({ name: arg.name, ...(argDescription && { description: argDescription }), ...(arg.required !== undefined && { required: arg.required }) });
        }
      }
      return { name: item.name, ...(description && { description }), arguments: args };
    };
    /** The text of one prompt message content, by its type, with secrets hidden before any cut. Only `text` content is text; an image is never read as text. */
    const contentText = (content: JsonObject, invalid: SolumText["key"]): string => {
      const type = content.type;
      if (type === "text") {
        if (typeof content.text !== "string") throw told(Error, invalid);
        return hide(content.text);
      }
      if (type === "resource") {
        const inner = asObject(content.resource);
        if (!inner || typeof inner.uri !== "string") throw told(Error, invalid);
        if (typeof inner.text === "string") return hide(inner.text);
        if (typeof inner.blob === "string") return `[binary resource, ${blobBytes(inner.blob)} bytes]`;
        throw told(Error, invalid);
      }
      if (type === "resource_link") return `[resource link: ${(typeof content.uri === "string" ? hide(content.uri) : "?").slice(0, MAX_URI)}]`;
      if (typeof type !== "string" || !type.trim()) throw told(Error, invalid);
      // Only fixed placeholders: the server's own type name is never written into text.
      if (type === "image") return "[image]";
      if (type === "audio") return "[audio]";
      return "[content]";
    };
    const readResource = async (uri: string, during = signal): Promise<McpResourceContent[]> => {
      if (!capabilities.resources) throw told(Error, "The server does not offer resources.");
      if (typeof uri !== "string" || !uri.trim() || uri.length > MAX_URI) throw new TypeError("Give the URI of a resource.");
      if (modern && kind === "http" && !unchanged(uri)) throw told(McpError, IN_HEADER);
      const result = await rawResult("resources/read", { uri }, during, INVALID_RESOURCE_READ);
      const contents = result.contents;
      if (!Array.isArray(contents) || !contents.length || contents.length > MAX_LIST) throw told(Error, INVALID_RESOURCE_READ);
      const out: McpResourceContent[] = [];
      let left = MAX_RESOURCE_TEXT;
      for (const rawPart of contents) {
        const part = asObject(rawPart);
        if (!part || typeof part.uri !== "string" || !part.uri.trim() || part.uri.length > MAX_URI) throw told(Error, INVALID_RESOURCE_READ);
        const mimeType = displayField(part, "mimeType", MAX_LABEL, INVALID_RESOURCE_READ);
        let text: string;
        if (part.type !== undefined && part.type !== "text" && part.type !== "blob") throw told(Error, INVALID_RESOURCE_READ);
        if (typeof part.text === "string") text = hide(part.text);
        else if (typeof part.blob === "string") text = `[binary resource, ${blobBytes(part.blob)} bytes]`;
        else throw told(Error, INVALID_RESOURCE_READ);
        if (left <= 0) break;
        let cut = false;
        if (text.length > left) { text = text.slice(0, left) + "\n[…]"; cut = true; }
        left = cut ? 0 : left - text.length;
        out.push({ uri: hide(part.uri), ...(mimeType && { mimeType }), text });
        if (cut) break;
      }
      if (!out.length) throw told(Error, INVALID_RESOURCE_READ);
      return out;
    };
    const getPrompt = async (name: string, args: Record<string, string> = {}, during = signal): Promise<McpPromptResult> => {
      if (!capabilities.prompts) throw told(Error, "The server does not offer prompts.");
      if (typeof name !== "string" || !name.trim() || name.length > MAX_LABEL) throw new TypeError("Give the name of a prompt.");
      if (typeof args !== "object" || args === null || Array.isArray(args)) throw new TypeError("Prompt arguments are an object of text.");
      const entries = Object.entries(args);
      if (entries.length > MAX_PROMPT_ARGUMENTS) throw new TypeError(`A prompt takes at most ${MAX_PROMPT_ARGUMENTS} arguments.`);
      const given: Record<string, string> = {};
      for (const [key, value] of entries) {
        if (!key.trim() || key.length > MAX_LABEL) throw new TypeError("Prompt argument names are text.");
        if (typeof value !== "string" || value.length > MAX_RESOURCE_TEXT) throw new TypeError("Prompt arguments are text.");
        given[key] = value;
      }
      const result = await rawResult("prompts/get", { name, ...(Object.keys(given).length ? { arguments: given } : {}) }, during, INVALID_PROMPT_GET);
      const description = displayField(result, "description", MAX_TOOL_DESCRIPTION, INVALID_PROMPT_GET);
      const messages = result.messages;
      if (!Array.isArray(messages) || messages.length > MAX_LIST) throw told(Error, INVALID_PROMPT_GET);
      const out: McpPromptMessage[] = [];
      let left = MAX_RESOURCE_TEXT;
      for (const rawMessage of messages) {
        const message = asObject(rawMessage), content = asObject(message?.content);
        if (!message || (message.role !== "user" && message.role !== "assistant") || !content) throw told(Error, INVALID_PROMPT_GET);
        let text = contentText(content, INVALID_PROMPT_GET);
        if (left <= 0) break;
        let cut = false;
        if (text.length > left) { text = text.slice(0, left) + "\n[…]"; cut = true; }
        left = cut ? 0 : left - text.length;
        out.push({ role: message.role, text });
        if (cut) break;
      }
      return { ...(description && { description }), messages: out };
    };
    const call: McpSession["call"] = async (name, input, during = signal, check) => {
      if (!modern) return toResult(await request("tools/call", { name, arguments: input }, during, check));
      const headers = kind === "http" ? mirrored(name, input) : undefined;
      try {
        return toResult(completeResult(await request("tools/call", { name, arguments: input, _meta: MODERN_META }, during, check, headers), INVALID_MESSAGE));
      } catch (error) {
        // It wants other headers than its own list says. Another list is another tool, which the user has not allowed, so there is no second try.
        throw error instanceof McpRpcError && error.code === -32020 ? told(Error, "The server did not take the call, because it wants something else for this tool by now. Look at it again under Connections.") : plainly(error);
      }
    };
    const resources = (during: AbortSignal) => listOf("resources/list", "resources", resourceOf, INVALID_RESOURCES, during);
    const prompts = (during: AbortSignal) => listOf("prompts/list", "prompts", promptOf, INVALID_PROMPTS, during);
    return {
      protocolVersion, server, capabilities, tools, toolsTruncated, toolsWithheld, toolsUnusable, call,
      listResources: async (during = signal) => (capabilities.resources ? (await resources(during)).items : []),
      listResourceTemplates: async (during = signal) => (capabilities.resources ? (await listOf("resources/templates/list", "resourceTemplates", templateOf, INVALID_RESOURCES, during)).items : []),
      readResource,
      listPrompts: async (during = signal) => (capabilities.prompts ? (await prompts(during)).items : []),
      getPrompt,
      count: async (during = signal) => {
        // The check of a server is about its tools, so what goes wrong here says nothing against it.
        const count = async (list: Promise<{ items: unknown[]; more: boolean }>): Promise<McpCount | undefined> => list.then(({ items, more }) => ({ count: items.length, ...(more && { more }) }), () => undefined);
        const [some, others] = await Promise.all([capabilities.resources ? count(resources(during)) : undefined, capabilities.prompts ? count(prompts(during)) : undefined]);
        return { ...(some && { resources: some }), ...(others && { prompts: others }) };
      },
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
