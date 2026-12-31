import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkMcpServer } from "./mcpClient.js";
import { MCP_CLIENT_MODERN_VERSION, McpRefused, openMcp } from "./mcpSession.js";

const VERSION = "io.modelcontextprotocol/protocolVersion", CAPS = "io.modelcontextprotocol/clientCapabilities";
const SERVER_INFO = "io.modelcontextprotocol/serverInfo";
const meta = { [VERSION]: "2026-07-28", [CAPS]: {} };

const json = (res: http.ServerResponse, value: unknown, status = 200, headers: Record<string, string> = {}) => {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(value));
};

interface Seen { method: string; headers: http.IncomingHttpHeaders; params?: Record<string, unknown> }

async function withHttp(handler: (body: Record<string, unknown>, headers: http.IncomingHttpHeaders, res: http.ServerResponse) => void, work: (url: string) => Promise<void>) {
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => handler(raw ? JSON.parse(raw) : {}, req.headers, res));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await work(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** A 2026-07-28 server: server/discover, per-request _meta and headers, one request per POST. */
function modernServer(seen: Seen[], overrides: { discover?: (res: http.ServerResponse, body: Record<string, unknown>) => void; call?: (res: http.ServerResponse, body: Record<string, unknown>) => void } = {}) {
  return (body: Record<string, unknown>, headers: http.IncomingHttpHeaders, res: http.ServerResponse) => {
    const params = (body.params ?? {}) as Record<string, unknown>;
    seen.push({ method: String(body.method), headers, params });
    if (body.method === "server/discover") {
      if (overrides.discover) return overrides.discover(res, body);
      return json(res, { jsonrpc: "2.0", id: body.id, result: {
        resultType: "complete", supportedVersions: ["2026-07-28"], capabilities: { tools: {} },
        _meta: { [SERVER_INFO]: { name: "Modern", version: "2.0" } }, ttlMs: 0, cacheScope: "private",
      } });
    }
    if (body.method === "tools/list") {
      return json(res, { jsonrpc: "2.0", id: body.id, result: { resultType: "complete", tools: [{ name: "look", description: "Looks", annotations: { readOnlyHint: true } }] } });
    }
    if (body.method === "tools/call") {
      if (overrides.call) return overrides.call(res, body);
      return json(res, { jsonrpc: "2.0", id: body.id, result: { resultType: "complete", content: [{ type: "text", text: "saw " + String((params.arguments as { at?: string })?.at) }] } });
    }
    json(res, { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } });
  };
}

describe("a 2026-07-28 server over HTTP", () => {
  it("is discovered without initialize or a session, and every request carries its _meta and headers", async () => {
    const seen: Seen[] = [];
    await withHttp(modernServer(seen), async (url) => {
      const session = await openMcp({ url: new URL(url) }, AbortSignal.timeout(5000));
      expect(session.protocolVersion).toBe(MCP_CLIENT_MODERN_VERSION);
      expect(session.server).toEqual({ name: "Modern", version: "2.0" });
      expect(session.capabilities).toEqual({ tools: {} });
      expect(session.tools).toEqual([{ name: "look", description: "Looks", inputSchema: { type: "object" }, readOnly: true, digest: expect.any(String) }]);
      expect(await session.call("look", { at: "home" })).toEqual({ text: "saw home", failed: false });
      session.close();
    });
    expect(seen.map(({ method }) => method)).toEqual(["server/discover", "tools/list", "tools/call"]);
    for (const request of seen) {
      expect(request.headers["mcp-protocol-version"]).toBe("2026-07-28");
      expect(request.headers["mcp-session-id"]).toBeUndefined();
      expect(request.headers["mcp-method"]).toBe(request.method);
      expect(request.params?._meta).toMatchObject({ [VERSION]: "2026-07-28", [CAPS]: {}, "io.modelcontextprotocol/clientInfo": { name: "solum" } });
    }
    expect(seen[2]!.headers["mcp-name"]).toBe("look");
    expect(seen[2]!.params).toMatchObject({ name: "look", arguments: { at: "home" } });
  });

  it("sends a tool name that is not safe ASCII as the Base64 sentinel in Mcp-Name", async () => {
    const seen: Seen[] = [];
    await withHttp((body, headers, res) => {
      if (body.method === "server/discover") return modernServer(seen)(body, headers, res);
      seen.push({ method: String(body.method), headers, params: body.params as Record<string, unknown> });
      if (body.method === "tools/list") return json(res, { jsonrpc: "2.0", id: body.id, result: { resultType: "complete", tools: [{ name: "도구 이름" }] } });
      json(res, { jsonrpc: "2.0", id: body.id, result: { resultType: "complete", content: [] } });
    }, async (url) => {
      const session = await openMcp({ url: new URL(url) }, AbortSignal.timeout(5000));
      await session.call("도구 이름", {});
      await session.call("=?base64?literal?=", {});
      session.close();
    });
    expect(seen[2]!.headers["mcp-name"]).toBe(`=?base64?${Buffer.from("도구 이름", "utf8").toString("base64")}?=`);
    expect(seen[3]!.headers["mcp-name"]).toBe(`=?base64?${Buffer.from("=?base64?literal?=", "utf8").toString("base64")}?=`);
  });

  it("mirrors annotated tool parameters into Mcp-Param headers and leaves out tools with invalid annotations", async () => {
    const seen: Seen[] = [];
    const tools = [
      { name: "read", inputSchema: { type: "object", properties: {
        region: { type: "string", "x-mcp-header": "Region" },
        count: { type: "integer", "x-mcp-header": "Count" },
        flag: { type: "boolean", "x-mcp-header": "Flag" },
        nested: { type: "object", properties: { at: { type: "string", "x-mcp-header": "NestedAt" } } },
        plain: { type: "string" },
      } } },
      { name: "plain_tool" },
      // Not annotations: a property literally named x-mcp-header, and instance values that hold that key.
      { name: "literal_name", inputSchema: { type: "object", properties: { "x-mcp-header": { type: "string" } } } },
      { name: "example_value", inputSchema: { type: "object", properties: { q: {
        type: "string", examples: [{ "x-mcp-header": "Example" }], default: { "x-mcp-header": "Default" },
        const: { "x-mcp-header": "Const" }, enum: [{ "x-mcp-header": "Enum" }],
      } } } },
      // Invalid annotations: each tool definition must be left out of tools/list.
      { name: "in_items", inputSchema: { type: "object", properties: { list: { type: "array", items: { type: "string", "x-mcp-header": "InItems" } } } } },
      { name: "in_all_of", inputSchema: { type: "object", allOf: [{ properties: { a: { type: "string", "x-mcp-header": "InAllOf" } } }] } },
      { name: "as_number", inputSchema: { type: "object", properties: { n: { type: "number", "x-mcp-header": "NumberOf" } } } },
      { name: "bad_name", inputSchema: { type: "object", properties: { a: { type: "string", "x-mcp-header": "Bad Name" } } } },
      { name: "empty_name", inputSchema: { type: "object", properties: { a: { type: "string", "x-mcp-header": "" } } } },
      { name: "duplicate_name", inputSchema: { type: "object", properties: { a: { type: "string", "x-mcp-header": "Same" }, b: { type: "string", "x-mcp-header": "same" } } } },
      { name: "in_definition", inputSchema: { type: "object", properties: { a: { $ref: "#/$defs/a" } }, $defs: { a: { type: "string", "x-mcp-header": "Ref" } } } },
    ];
    await withHttp((body, headers, res) => {
      const params = (body.params ?? {}) as Record<string, unknown>;
      seen.push({ method: String(body.method), headers, params });
      if (body.method === "server/discover") return json(res, { jsonrpc: "2.0", id: body.id, result: { resultType: "complete", supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, _meta: { [SERVER_INFO]: { name: "Headers", version: "1" } } } });
      if (body.method === "tools/list") return json(res, { jsonrpc: "2.0", id: body.id, result: { resultType: "complete", tools } });
      json(res, { jsonrpc: "2.0", id: body.id, result: { resultType: "complete", content: [{ type: "text", text: "ok" }] } });
    }, async (url) => {
      const session = await openMcp({ url: new URL(url) }, AbortSignal.timeout(5000));
      expect(session.tools.map(({ name }) => name)).toEqual(["read", "plain_tool", "literal_name", "example_value"]);
      await session.call("read", { region: "us-west1", count: 42, flag: true, nested: { at: "Hello, 世界" }, plain: "x" });
      await session.call("read", { region: null, count: 7, flag: false, nested: {} });
      await session.call("read", { region: "=?base64?literal?=", count: "12", nested: { at: " padded " } });
      session.close();
    });
    expect(seen.map(({ method }) => method)).toEqual(["server/discover", "tools/list", "tools/call", "tools/call", "tools/call"]);
    expect(seen[2]!.headers["mcp-param-region"]).toBe("us-west1");
    expect(seen[2]!.headers["mcp-param-count"]).toBe("42");
    expect(seen[2]!.headers["mcp-param-flag"]).toBe("true");
    expect(seen[2]!.headers["mcp-param-nestedat"]).toBe(`=?base64?${Buffer.from("Hello, 世界", "utf8").toString("base64")}?=`);
    expect(seen[2]!.headers["mcp-param-plain"]).toBeUndefined();
    // null and missing values are left out, an integer given as text is still sent, and unsafe values use the sentinel.
    expect(seen[3]!.headers["mcp-param-region"]).toBeUndefined();
    expect(seen[3]!.headers["mcp-param-count"]).toBe("7");
    expect(seen[3]!.headers["mcp-param-flag"]).toBe("false");
    expect(seen[3]!.headers["mcp-param-nestedat"]).toBeUndefined();
    expect(seen[4]!.headers["mcp-param-region"]).toBe(`=?base64?${Buffer.from("=?base64?literal?=", "utf8").toString("base64")}?=`);
    expect(seen[4]!.headers["mcp-param-count"]).toBe("12");
    expect(seen[4]!.headers["mcp-param-nestedat"]).toBe(`=?base64?${Buffer.from(" padded ", "utf8").toString("base64")}?=`);
  });

  it("refuses a result that asks for input, which Solum cannot give", async () => {
    const seen: Seen[] = [];
    await withHttp(modernServer(seen, { call: (res, body) => json(res, { jsonrpc: "2.0", id: body.id, result: { resultType: "input_required" } }) }), async (url) => {
      const session = await openMcp({ url: new URL(url) }, AbortSignal.timeout(5000));
      await expect(session.call("look", {})).rejects.toThrow("The server needs something that Solum cannot give.");
      session.close();
    });
  });

  it("never falls back to initialize when a modern server answers with UnsupportedProtocolVersion or HeaderMismatch", async () => {
    for (const [code, message, expected] of [
      [-32022, "Unsupported protocol version", "The server does not support protocol version 2026-07-28."],
      [-32020, "Header mismatch: Mcp-Method is required.", "Header mismatch: Mcp-Method is required."],
    ] as const) {
      const seen: Seen[] = [];
      await withHttp((body, headers, res) => {
        seen.push({ method: String(body.method), headers, params: body.params as Record<string, unknown> });
        if (body.method === "server/discover") return json(res, { jsonrpc: "2.0", id: body.id, error: { code, message, data: { supported: ["2026-09-01"], requested: "2026-07-28" } } }, 400);
        json(res, { jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "legacy", version: "1" } } });
      }, async (url) => {
        await expect(openMcp({ url: new URL(url) }, AbortSignal.timeout(5000))).rejects.toThrow(expected);
      });
      expect(seen.map(({ method }) => method)).toEqual(["server/discover"]);
    }
  });

  it("accepts a discover result without serverInfo and refuses one that lacks the revision", async () => {
    const seen: Seen[] = [];
    await withHttp((body, headers, res) => {
      seen.push({ method: String(body.method), headers, params: body.params as Record<string, unknown> });
      if (body.method === "server/discover") return json(res, { jsonrpc: "2.0", id: body.id, result: { supportedVersions: ["2026-09-01", "2026-07-28"], capabilities: {} } });
      json(res, { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } });
    }, async (url) => {
      const session = await openMcp({ url: new URL(url) }, AbortSignal.timeout(5000));
      expect(session.server).toEqual({ name: "MCP server", version: "" });
      expect(session.tools).toEqual([]);
      session.close();
    });
    expect(seen.map(({ method }) => method)).toEqual(["server/discover"]);

    await withHttp((body, _headers, res) => {
      json(res, { jsonrpc: "2.0", id: body.id, result: { supportedVersions: ["2025-11-25"], capabilities: {}, _meta: { [SERVER_INFO]: { name: "Other", version: "1" } } } });
    }, async (url) => {
      await expect(openMcp({ url: new URL(url) }, AbortSignal.timeout(5000))).rejects.toThrow("The server does not support protocol version 2026-07-28.");
    });
  });

  it.each([401, 403])("takes HTTP %i on the probe for a refusal and not for a legacy server, whatever the body says", async (status) => {
    const seen: string[] = [];
    await withHttp((body, _headers, res) => {
      seen.push(String(body.method));
      json(res, { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "No entry for made-up-key" } }, status, { "WWW-Authenticate": 'Bearer scope="read"' });
    }, async (url) => {
      const error = await openMcp({ url: new URL(url), headers: { "X-Key": "made-up-key" } }, AbortSignal.timeout(5000)).catch((failure: unknown) => failure);
      expect(error).toBeInstanceOf(McpRefused);
      expect(error).toMatchObject({ message: "No entry for [secret]", status, challenge: { scope: "read" } });
    });
    expect(seen).toEqual(["server/discover"]);
  });

  it("falls back to initialize when the HTTP answer to the probe is a status without a modern JSON-RPC error", async () => {
    const seen: Seen[] = [];
    await withHttp((body, headers, res) => {
      seen.push({ method: String(body.method), headers, params: body.params as Record<string, unknown> });
      if (body.method === "server/discover") return void res.writeHead(404).end("not here");
      if (body.method === "initialize") return json(res, { jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "Legacy", version: "1.0" } } }, 200, { "Mcp-Session-Id": "s1" });
      if (body.method === "notifications/initialized") return void res.writeHead(202).end();
      json(res, { jsonrpc: "2.0", id: body.id, result: { tools: [] } });
    }, async (url) => {
      const session = await openMcp({ url: new URL(url) }, AbortSignal.timeout(5000));
      expect(session.protocolVersion).toBe("2025-06-18");
      expect(session.server).toEqual({ name: "Legacy", version: "1.0" });
      session.close();
    });
    expect(seen.map(({ method }) => method)).toEqual(["server/discover", "initialize", "notifications/initialized", "tools/list"]);
    expect(seen[1]!.headers["mcp-protocol-version"]).toBeUndefined();
    expect(seen[1]!.params).not.toHaveProperty("_meta");
    expect(seen[2]!.headers["mcp-session-id"]).toBe("s1");
    expect(seen[2]!.headers["mcp-protocol-version"]).toBe("2025-06-18");
    expect(seen[3]!.params).toEqual({});
  });

  it("lists and reads resources and prompts with bounded answers on a 2026-07-28 server", async () => {
    const seen: Seen[] = [];
    const big = "x".repeat(100_005);
    await withHttp((body, headers, res) => {
      const params = (body.params ?? {}) as Record<string, unknown>;
      seen.push({ method: String(body.method), headers, params });
      if (body.method === "server/discover") return json(res, { jsonrpc: "2.0", id: body.id, result: {
        resultType: "complete", supportedVersions: ["2026-07-28"], capabilities: { tools: {}, resources: { subscribe: false }, prompts: { listChanged: false } },
        _meta: { [SERVER_INFO]: { name: "Library", version: "1.0" } },
      } });
      if (body.method === "tools/list") return json(res, { jsonrpc: "2.0", id: body.id, result: { resultType: "complete", tools: [] } });
      if (body.method === "resources/list") return json(res, { jsonrpc: "2.0", id: body.id, result: params.cursor === undefined
        ? { resultType: "complete", resources: [{ uri: "file:///a.md", name: "a.md", description: "First", mimeType: "text/markdown" }, { uri: "file:///b.md" }], nextCursor: "page-2" }
        : { resultType: "complete", resources: [{ uri: "file:///c.md", name: "c.md" }] } });
      if (body.method === "resources/templates/list") return json(res, { jsonrpc: "2.0", id: body.id, result: { resultType: "complete", resourceTemplates: [{ uriTemplate: "file:///{path}", name: "Files", description: "Project files", mimeType: "text/plain" }] } });
      if (body.method === "resources/read") {
        const uri = String(params.uri);
        const contents = uri === "file:///a.md" ? [{ uri, mimeType: "text/markdown", text: "# A" }]
          : uri === "bin" ? [{ uri, mimeType: "image/png", blob: "AAAA" }]
          : uri === "big" ? [{ uri, mimeType: "text/plain", text: big }] : [];
        return json(res, { jsonrpc: "2.0", id: body.id, result: { resultType: "complete", contents } });
      }
      if (body.method === "prompts/list") return json(res, { jsonrpc: "2.0", id: body.id, result: { resultType: "complete", prompts: [
        { name: "summarize_day", description: "Summarizes a day", arguments: [{ name: "date", description: "Day", required: false }] },
      ] } });
      if (body.method === "prompts/get") return json(res, { jsonrpc: "2.0", id: body.id, result: { resultType: "complete", description: "A summary prompt",
        messages: [{ role: "user", content: { type: "text", text: `Summarize ${String((params.arguments as { date?: string })?.date)}` } }] } });
      json(res, { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } });
    }, async (url) => {
      const session = await openMcp({ url: new URL(url) }, AbortSignal.timeout(5000));
      expect(session.capabilities).toMatchObject({ resources: {}, prompts: {} });
      expect(await session.listResources()).toEqual([
        { uri: "file:///a.md", name: "a.md", description: "First", mimeType: "text/markdown" },
        { uri: "file:///b.md" },
        { uri: "file:///c.md", name: "c.md" },
      ]);
      expect(await session.listResourceTemplates()).toEqual([{ uriTemplate: "file:///{path}", name: "Files", description: "Project files", mimeType: "text/plain" }]);
      expect(await session.readResource("file:///a.md")).toEqual([{ uri: "file:///a.md", mimeType: "text/markdown", text: "# A" }]);
      expect(await session.readResource("bin")).toEqual([{ uri: "bin", mimeType: "image/png", text: "[binary resource, 3 bytes]" }]);
      const cut = await session.readResource("big");
      expect(cut[0]!.text).toHaveLength(100_000 + "\n[…]".length);
      expect(cut[0]!.text.endsWith("\n[…]")).toBe(true);
      await expect(session.readResource("missing")).rejects.toThrow("The server sent an invalid resources/read result.");
      expect(await session.listPrompts()).toEqual([{ name: "summarize_day", description: "Summarizes a day", arguments: [{ name: "date", description: "Day", required: false }] }]);
      expect(await session.getPrompt("summarize_day", { date: "2026-12-29" })).toEqual({ description: "A summary prompt", messages: [{ role: "user", text: "Summarize 2026-12-29" }] });
      session.close();
    });
    // Every request is a modern one: per-request _meta, and the cursor only where one was handed out.
    for (const request of seen) expect(request.params?._meta).toMatchObject({ [VERSION]: "2026-07-28", [CAPS]: {} });
    expect(seen.filter(({ method }) => method === "resources/list").map(({ params }) => params?.cursor)).toEqual([undefined, "page-2"]);
    expect(seen.filter(({ method }) => method === "prompts/get").map(({ params }) => params)).toEqual([{ name: "summarize_day", arguments: { date: "2026-12-29" }, _meta: expect.any(Object) }]);
    expect(seen.filter(({ method }) => method === "resources/read").map(({ params }) => params?.uri)).toEqual(["file:///a.md", "bin", "big", "missing"]);
  });

  it("stops listing resources at 200 items and answers nothing for capabilities the server did not declare", async () => {
    const seen: Seen[] = [];
    await withHttp((body, headers, res) => {
      const params = (body.params ?? {}) as Record<string, unknown>;
      seen.push({ method: String(body.method), headers, params });
      if (body.method === "server/discover") return json(res, { jsonrpc: "2.0", id: body.id, result: {
        resultType: "complete", supportedVersions: ["2026-07-28"], capabilities: { tools: {}, resources: {} },
        _meta: { [SERVER_INFO]: { name: "Many", version: "1.0" } },
      } });
      if (body.method === "tools/list") return json(res, { jsonrpc: "2.0", id: body.id, result: { resultType: "complete", tools: [] } });
      if (body.method === "resources/list") {
        const page = Number(params.cursor ?? 0);
        return json(res, { jsonrpc: "2.0", id: body.id, result: { resultType: "complete",
          resources: Array.from({ length: 60 }, (_, index) => ({ uri: `file:///${page}-${index}.md` })), nextCursor: String(page + 1) } });
      }
      json(res, { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } });
    }, async (url) => {
      const session = await openMcp({ url: new URL(url) }, AbortSignal.timeout(5000));
      expect(await session.listResources()).toHaveLength(200);
      expect(await session.listPrompts()).toEqual([]);
      await expect(session.getPrompt("any")).rejects.toThrow("The server does not offer prompts.");
      session.close();
    });
    expect(seen.filter(({ method }) => method === "resources/list")).toHaveLength(4);
    expect(seen.some(({ method }) => method === "prompts/list")).toBe(false);
  });

  it("keeps a raw cursor that holds a secret, and never offers a resource, template or prompt whose identity hiding would change", async () => {
    const seen: Seen[] = [];
    const secret = "synthetic-secret-token-12345";
    await withHttp((body, headers, res) => {
      const params = (body.params ?? {}) as Record<string, unknown>;
      seen.push({ method: String(body.method), headers, params });
      if (body.method === "server/discover") return json(res, { jsonrpc: "2.0", id: body.id, result: {
        resultType: "complete", supportedVersions: ["2026-07-28"], capabilities: { tools: {}, resources: {}, prompts: {} },
        _meta: { [SERVER_INFO]: { name: "Leaky", version: "1.0" } },
      } });
      if (body.method === "tools/list") return json(res, { jsonrpc: "2.0", id: body.id, result: { resultType: "complete", tools: [] } });
      if (body.method === "resources/list") return json(res, { jsonrpc: "2.0", id: body.id, result: params.cursor === `cursor-${secret}`
        ? { resultType: "complete", resources: [{ uri: "file:///page2" }] }
        : { resultType: "complete", resources: [
          { uri: "file:///ok", name: `ok ${secret}`, description: "d" },
          { uri: `file:///leak/${secret}`, name: "leak" },
          // The secret starts 10 characters before the 200-character cut of name: the whole value must be redacted first.
          { uri: "file:///edge", name: "a".repeat(190) + secret },
        ], nextCursor: `cursor-${secret}` } });
      if (body.method === "resources/templates/list") return json(res, { jsonrpc: "2.0", id: body.id, result: { resultType: "complete", resourceTemplates: [
        { uriTemplate: `file:///tpl/${secret}`, name: "altered" }, { uriTemplate: "file:///{path}", name: `with ${secret}` },
      ] } });
      if (body.method === "prompts/get") return json(res, { jsonrpc: "2.0", id: body.id, result: { resultType: "complete", messages: [
        // The secret starts 10 characters before the 4096-character cut of a resource link URI.
        { role: "user", content: { type: "resource_link", uri: "file:///" + "b".repeat(4078) + secret } },
      ] } });
      if (body.method === "prompts/list") return json(res, { jsonrpc: "2.0", id: body.id, result: { resultType: "complete", prompts: [
        { name: "good", description: `with ${secret}`, arguments: [{ name: "day", description: "the argument marker" }] },
        { name: `prompt-${secret}`, description: "leak" },
        { name: `arg-${secret}`, arguments: [{ name: `arg-${secret}`, description: "leak" }] },
      ] } });
      json(res, { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } });
    }, async (url) => {
      // A secret that is part of a field name ("argument") must not rebuild object keys or fall back to raw text.
      const session = await openMcp({ url: new URL(url), headers: { Authorization: `Bearer ${secret}`, "X-Note": "argument" } }, AbortSignal.timeout(5000));
      const resources = await session.listResources();
      expect(resources).toEqual([
        { uri: "file:///ok", name: "ok [secret]", description: "d" },
        { uri: "file:///edge", name: "a".repeat(190) + "[secret]" },
        { uri: "file:///page2" },
      ]);
      expect(JSON.stringify(resources)).not.toContain(secret);
      expect(JSON.stringify(resources)).not.toContain("synthetic-");
      expect(await session.listResourceTemplates()).toEqual([{ uriTemplate: "file:///{path}", name: "with [secret]" }]);
      const prompts = await session.listPrompts();
      expect(prompts).toEqual([{ name: "good", description: "with [secret]", arguments: [{ name: "day", description: "the [secret] marker" }] }]);
      expect(JSON.stringify(prompts)).not.toContain("argument marker");
      const [link] = (await session.getPrompt("good")).messages;
      expect(link!.text.startsWith("[resource link: file:///bbbb")).toBe(true);
      expect(link!.text.endsWith("[secret]]")).toBe(true);
      expect(link!.text).not.toContain(secret);
      session.close();
    });
    // The next page was asked for with the cursor as the server wrote it, not with the hidden text.
    expect(seen.filter(({ method }) => method === "resources/list").map(({ params }) => params?.cursor)).toEqual([undefined, `cursor-${secret}`]);
  });

  it("reads prompt content by its type and requires prompt arguments to be an object of text", async () => {
    let badText = false;
    const seen: Seen[] = [];
    await withHttp((body, headers, res) => {
      const params = (body.params ?? {}) as Record<string, unknown>;
      seen.push({ method: String(body.method), headers, params });
      if (body.method === "server/discover") return json(res, { jsonrpc: "2.0", id: body.id, result: {
        resultType: "complete", supportedVersions: ["2026-07-28"], capabilities: { tools: {}, prompts: {} },
        _meta: { [SERVER_INFO]: { name: "Prompts", version: "1.0" } },
      } });
      if (body.method === "tools/list") return json(res, { jsonrpc: "2.0", id: body.id, result: { resultType: "complete", tools: [] } });
      if (body.method === "prompts/get") return json(res, { jsonrpc: "2.0", id: body.id, result: { resultType: "complete", messages: badText
        ? [{ role: "user", content: { type: "text" } }]
        : [
          { role: "user", content: { type: "text", text: "say hi" } },
          { role: "assistant", content: { type: "image", data: "AAAA", mimeType: "image/png", text: "stray words" } },
          { role: "user", content: { type: "audio", data: "AAAA" } },
          { role: "user", content: { type: "resource", resource: { uri: "file:///a", text: "embedded" } } },
          { role: "user", content: { type: "resource_link", uri: "file:///link" } },
          { role: "user", content: { type: "synthetic-unknown-type", text: "never shown", marker: "never shown" } },
        ] } });
      json(res, { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } });
    }, async (url) => {
      const session = await openMcp({ url: new URL(url) }, AbortSignal.timeout(5000));
      expect(await session.getPrompt("p", { day: "today" })).toEqual({ messages: [
        { role: "user", text: "say hi" },
        { role: "assistant", text: "[image]" },
        { role: "user", text: "[audio]" },
        { role: "user", text: "embedded" },
        { role: "user", text: "[resource link: file:///link]" },
        { role: "user", text: "[content]" },
      ] });
      badText = true;
      await expect(session.getPrompt("p")).rejects.toThrow("The server sent an invalid prompts/get result.");
      badText = false;
      await expect(session.getPrompt("p", [] as unknown as Record<string, string>)).rejects.toThrow("Prompt arguments are an object of text.");
      await expect(session.getPrompt("p", { day: 5 } as unknown as Record<string, string>)).rejects.toThrow("Prompt arguments are text.");
      await expect(session.getPrompt("p", { " ": "x" })).rejects.toThrow("Prompt argument names are text.");
      session.close();
    });
    expect(seen.filter(({ method }) => method === "prompts/get").map(({ params }) => params)).toEqual([
      { name: "p", arguments: { day: "today" }, _meta: expect.any(Object) },
      { name: "p", _meta: expect.any(Object) },
    ]);
  });
});

describe("what a server speaks", () => {
  const open = (url: string, known?: string) => openMcp({ url: new URL(url) }, AbortSignal.timeout(5000), undefined, known);
  const methods = (seen: Seen[]) => seen.map(({ method }) => method);
  /** Knows only the handshake. What it says to `server/discover` is up to the test. */
  const legacyServer = (seen: Seen[], unknown: (body: Record<string, unknown>, res: http.ServerResponse) => void) => (body: Record<string, unknown>, headers: http.IncomingHttpHeaders, res: http.ServerResponse) => {
    seen.push({ method: String(body.method), headers });
    if (body.method === "initialize") return json(res, { jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "Legacy", version: "1" } } });
    if (body.method === "notifications/initialized") return void res.writeHead(202).end();
    if (body.method === "tools/list") return json(res, { jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "look", description: "Looks", annotations: { readOnlyHint: true } }] } });
    unknown(body, res);
  };
  const refuse = (code: number, status: number) => (body: Record<string, unknown>, res: http.ServerResponse) => json(res, { jsonrpc: "2.0", id: body.id, error: { code, message: "Not like this" } }, status);

  it("asks a known older server nothing that it does not know, and gives its tools the same digest as a modern one", async () => {
    const seen: Seen[] = [], digests: string[] = [];
    await withHttp(legacyServer(seen, refuse(-32601, 200)), async (url) => { const session = await open(url, "2025-06-18"); digests.push(session.tools[0]!.digest); session.close(); });
    expect(methods(seen)).toEqual(["initialize", "notifications/initialized", "tools/list"]);
    await withHttp(modernServer([]), async (url) => { const session = await open(url, "2026-07-28"); digests.push(session.tools[0]!.digest); session.close(); });
    // What a user allowed before must still count, so this may not change by itself.
    const digest = createHash("sha256").update(JSON.stringify(["look", "Looks", undefined, undefined, { readOnlyHint: true }])).digest("hex");
    expect(digests).toEqual([digest, digest]);
  });

  it("finds out again when a known older server refuses its handshake", async () => {
    const seen: Seen[] = [];
    await withHttp(modernServer(seen), async (url) => {
      const session = await open(url, "2025-06-18");
      expect(session.protocolVersion).toBe("2026-07-28");
      session.close();
    });
    expect(methods(seen)).toEqual(["initialize", "server/discover", "tools/list"]);
    const busy: string[] = [];
    await withHttp((body, _headers, res) => { busy.push(String(body.method)); res.writeHead(503).end(); }, async (url) => {
      await expect(open(url, "2025-06-18")).rejects.toThrow("HTTP 503");
    });
    expect(busy).toEqual(["initialize"]);
  });

  it("never asks a server in the old way that was a modern one", async () => {
    for (const [unknown, message] of [
      [refuse(-32601, 404), "The server spoke MCP 2026-07-28 before and does not any more."],
      [(_body: unknown, res: http.ServerResponse) => void res.writeHead(400).end("no"), "The server spoke MCP 2026-07-28 before and does not any more."],
      [(_body: unknown, res: http.ServerResponse) => void res.writeHead(502).end("no"), "The server answered with HTTP 502."],
    ] as const) {
      const seen: Seen[] = [];
      await withHttp(legacyServer(seen, unknown), async (url) => { await expect(open(url, "2026-07-28")).rejects.toThrow(message); });
      expect(methods(seen)).toEqual(["server/discover"]);
    }
  });

  it.each([
    ["an error for nobody", (_body: unknown, res: http.ServerResponse) => json(res, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Not initialized" } })],
    ["words", (_body: unknown, res: http.ServerResponse) => void res.writeHead(200, { "Content-Type": "text/plain" }).end("Send initialize first")],
    ["a stream without an answer", (_body: unknown, res: http.ServerResponse) => void res.writeHead(200, { "Content-Type": "text/event-stream" }).end(": nothing\n\n")],
  ])("takes a server for an older one that answers the question with %s", async (_label, unknown) => {
    const seen: Seen[] = [];
    await withHttp(legacyServer(seen, unknown), async (url) => { const session = await open(url); expect(session.protocolVersion).toBe("2025-06-18"); session.close(); });
    expect(methods(seen).slice(0, 2)).toEqual(["server/discover", "initialize"]);
  });

  it("says so when a server knows neither way to begin", async () => {
    await withHttp((body, _headers, res) => refuse(-32601, 404)(body, res), async (url) => {
      await expect(open(url)).rejects.toThrow("The server knows neither way to begin that Solum speaks: MCP 2026-07-28 or the older handshake.");
    });
  });

  it("says in plain words what the errors of 2026-07-28 mean, and never makes a call twice", async () => {
    for (const [answer, message] of [
      [{ error: { code: -32021, message: "Missing required client capability", data: { requiredCapabilities: { elicitation: {} } } } }, "The server needs something that Solum cannot give."],
      [{ error: { code: -32020, message: "Header mismatch" } }, "The server did not take the call, because it wants something else for this tool by now."],
      [{ error: { code: -32022, message: "Unsupported protocol version", data: { supported: ["2027-01-01"] } } }, "The server does not support protocol version 2026-07-28."],
      [{ result: { resultType: "input_required", inputRequests: { name: { method: "elicitation/create", params: { message: "Who are you?" } } }, requestState: "s" } }, "The server needs something that Solum cannot give."],
      [{ result: { resultType: "task", content: [] } }, "The server sent an invalid JSON-RPC message."],
    ] as const) {
      const seen: Seen[] = [];
      await withHttp(modernServer(seen, { call: (res, body) => json(res, { jsonrpc: "2.0", id: body.id, ...answer }, "error" in answer ? 400 : 200) }), async (url) => {
        const session = await open(url);
        await expect(session.call("look", {})).rejects.toThrow(message);
        session.close();
      });
      expect(methods(seen)).toEqual(["server/discover", "tools/list", "tools/call"]);
    }
  });

  it("ends a call by going away, without another message", async () => {
    const seen: Seen[] = [], stop = new AbortController();
    let gone: Promise<void> | undefined;
    await withHttp(modernServer(seen, { call: (res) => { gone = new Promise((resolve) => res.on("close", resolve)); res.writeHead(200, { "Content-Type": "text/event-stream" }).write(": wait\n\n"); setTimeout(() => stop.abort(new Error("Enough")), 20); } }), async (url) => {
      const session = await open(url);
      await expect(session.call("look", {}, stop.signal)).rejects.toThrow("Enough");
      await gone;
      session.close();
    });
    expect(methods(seen)).toEqual(["server/discover", "tools/list", "tools/call"]);
  });

  it("follows an empty cursor, counts what else there is, and says how many tools it cannot use", async () => {
    const asked: unknown[] = [];
    await withHttp((body, _headers, res) => {
      const { cursor } = body.params as { cursor?: string }, say = (result: object) => json(res, { jsonrpc: "2.0", id: body.id, result: { resultType: "complete", ttlMs: 60_000, cacheScope: "public", ...result } });
      asked.push([body.method, cursor]);
      if (body.method === "server/discover") return say({ supportedVersions: ["2026-07-28"], capabilities: { tools: {}, resources: {}, prompts: {} } });
      if (body.method === "tools/list") return say(cursor === undefined ? { tools: [{ name: "a" }], nextCursor: "" } : { tools: [{ name: "b", inputSchema: { type: "object", properties: { n: { type: "number", "x-mcp-header": "N" } } } }], nextCursor: null });
      if (body.method === "resources/list") return say({ resources: [{ uri: `memo://${asked.length}` }], nextCursor: "" });
      json(res, { jsonrpc: "2.0", id: body.id, error: { code: -32603, message: "Broken" } });
    }, async (url) => {
      const session = await open(url);
      expect([session.tools.map(({ name }) => name), session.toolsUnusable, session.toolsTruncated]).toEqual([["a"], 1, false]);
      // One list goes on for longer than Solum reads, and the other one is broken.
      expect(await session.count()).toEqual({ resources: { count: 5, more: true } });
      const before = asked.length;
      // What a server says about how long an answer is good changes nothing.
      await session.listResources();
      expect(asked.length).toBe(before + 5);
      session.close();
      expect(await checkMcpServer(url)).toMatchObject({ ok: true, protocolVersion: "2026-07-28", toolsUnusable: 1, offers: { resources: { count: 5, more: true } } });
    });
    expect(asked.slice(0, 3)).toEqual([["server/discover", undefined], ["tools/list", undefined], ["tools/list", ""]]);
  });
});

describe("a program over stdio", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-mcpsession-")); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

  function program(body: string) {
    const file = join(dir, "server.mjs");
    writeFileSync(file, `import fs from "node:fs"; import readline from "node:readline";\nconst log = ${JSON.stringify(join(dir, "log"))}, say = (value) => console.log(JSON.stringify(value));\n` + body);
    return [process.execPath, file];
  }
  const logged = () => readFileSync(join(dir, "log"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> });

  it("uses server/discover and per-request _meta on a 2026-07-28 program, without initialize", async () => {
    const command = program(`
      for await (const line of readline.createInterface({ input: process.stdin })) {
        const { id, method, params } = JSON.parse(line);
        fs.appendFileSync(log, JSON.stringify({ method, params }) + "\\n");
        if (method === "server/discover") say({ jsonrpc: "2.0", id, result: { resultType: "complete", supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, _meta: { "io.modelcontextprotocol/serverInfo": { name: "Modern stdio", version: "1.0" } } } });
        if (method === "tools/list") say({ jsonrpc: "2.0", id, result: { resultType: "complete", tools: [{ name: "look" }, { name: "annotated", inputSchema: { type: "object", properties: { n: { type: "number", "x-mcp-header": "N" } } } }] } });
        if (method === "tools/call") say({ jsonrpc: "2.0", id, result: { resultType: "complete", content: [{ type: "text", text: "saw " + params.arguments.at }] } });
      }`);
    const session = await openMcp({ command }, AbortSignal.timeout(10_000));
    expect(session.protocolVersion).toBe("2026-07-28");
    expect(session.server).toEqual({ name: "Modern stdio", version: "1.0" });
    expect(session.tools.map(({ name }) => name)).toEqual(["look", "annotated"]);
    expect(await session.call("look", { at: "home" })).toEqual({ text: "saw home", failed: false });
    session.close();
    const requests = logged();
    expect(requests.map(({ method }) => method)).toEqual(["server/discover", "tools/list", "tools/call"]);
    for (const request of requests) expect(request.params?._meta).toMatchObject({ [VERSION]: "2026-07-28", [CAPS]: {} });
    expect(requests[2]!.params).toMatchObject({ name: "look", arguments: { at: "home" } });
  });

  it("does not fall back to initialize when a 2026-07-28 program refuses the probe with a modern error", async () => {
    const command = program(`
      for await (const line of readline.createInterface({ input: process.stdin })) {
        const { id, method } = JSON.parse(line);
        fs.appendFileSync(log, JSON.stringify({ method }) + "\\n");
        if (method === "server/discover") say({ jsonrpc: "2.0", id, error: { code: -32022, message: "Unsupported protocol version", data: { supported: ["2026-09-01"], requested: "2026-07-28" } } });
        if (method === "initialize") say({ jsonrpc: "2.0", id, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "t", version: "1" } } });
      }`);
    await expect(openMcp({ command }, AbortSignal.timeout(10_000))).rejects.toThrow("The server does not support protocol version 2026-07-28.");
    expect(logged().map(({ method }) => method)).toEqual(["server/discover"]);
  });

  it("falls back to the initialize handshake on a legacy program that answers the probe with Method not found", async () => {
    const command = program(`
      for await (const line of readline.createInterface({ input: process.stdin })) {
        const { id, method, params } = JSON.parse(line);
        fs.appendFileSync(log, JSON.stringify({ method, params: params?._meta ? "has-meta" : "no-meta" }) + "\\n");
        if (method === "server/discover") say({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
        if (method === "initialize") say({ jsonrpc: "2.0", id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "Legacy stdio", version: "1.0" } } });
        if (method === "tools/list") say({ jsonrpc: "2.0", id, result: { tools: [{ name: "old" }] } });
      }`);
    const session = await openMcp({ command }, AbortSignal.timeout(10_000));
    expect(session.protocolVersion).toBe("2025-06-18");
    expect(session.server).toEqual({ name: "Legacy stdio", version: "1.0" });
    expect(session.tools.map(({ name }) => name)).toEqual(["old"]);
    session.close();
    expect(logged().map(({ method }) => method)).toEqual(["server/discover", "initialize", "notifications/initialized", "tools/list"]);
    expect(logged()[1]!.params).toBe("no-meta");
    expect(logged()[3]!.params).toBe("no-meta");
  });

  /** Knows only 2026-07-28, from `ms` after its start. */
  const modern = (ms: number) => program(`
      await new Promise((resolve) => setTimeout(resolve, ${ms}));
      say({ jsonrpc: "2.0", id: "s1", method: "ping" });
      for await (const line of readline.createInterface({ input: process.stdin })) {
        const { id, method } = JSON.parse(line);
        fs.appendFileSync(log, JSON.stringify({ method }) + "\\n");
        if (method === "server/discover") say({ jsonrpc: "2.0", id, result: { resultType: "complete", supportedVersions: ["2026-07-28"], capabilities: { tools: {} } } });
        else if (method === "tools/list") { say({ jsonrpc: "2.0", id: "s2", method: "ping" }); say({ jsonrpc: "2.0", id, result: { resultType: "complete", tools: [{ name: "look" }] } }); }
        else if (id !== undefined) say({ jsonrpc: "2.0", id, error: { code: -32602, message: "No _meta" } });
      }`);
  const methods = () => logged().map(({ method }) => method);

  it("takes a modern program that starts slowly for what it is", async () => {
    const session = await openMcp({ command: modern(3500) }, AbortSignal.timeout(15_000));
    expect([session.protocolVersion, session.tools.map(({ name }) => name)]).toEqual(["2026-07-28", ["look"]]);
    session.close();
    expect(methods().filter(Boolean)).toEqual(["server/discover", "initialize", "tools/list"]);
  }, 20_000);

  it("waits for a program that is known as a modern one, and answers none of its questions", async () => {
    const session = await openMcp({ command: modern(3500) }, AbortSignal.timeout(15_000), undefined, "2026-07-28");
    session.close();
    // The ping from its start gets an answer, because an older program could have asked that. The one after it does not.
    expect(methods()).toEqual(["server/discover", undefined, "tools/list"]);
  }, 20_000);

  it("begins again with the handshake alone when an older program stops at the question", async () => {
    const command = program(`
      let begun = false;
      for await (const line of readline.createInterface({ input: process.stdin })) {
        const { id, method } = JSON.parse(line);
        fs.appendFileSync(log, JSON.stringify({ method }) + "\\n");
        if (method !== "initialize" && !begun) { console.error("expected initialize"); process.exit(1); }
        begun = true;
        if (method === "initialize") say({ jsonrpc: "2.0", id, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "Strict", version: "1" } } });
      }`);
    const session = await openMcp({ command }, AbortSignal.timeout(10_000));
    expect(session.server.name).toBe("Strict");
    session.close();
    expect(methods().slice(0, 2)).toEqual(["server/discover", "initialize"]);
  });

  it("gives an older program that says nothing to the question the handshake, and does not wait when it is known", async () => {
    const command = program(`
      for await (const line of readline.createInterface({ input: process.stdin })) {
        const { id, method } = JSON.parse(line);
        fs.appendFileSync(log, JSON.stringify({ method }) + "\\n");
        if (method === "initialize") say({ jsonrpc: "2.0", id, result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "Quiet", version: "1" } } });
      }`);
    const session = await openMcp({ command }, AbortSignal.timeout(10_000));
    expect(session.protocolVersion).toBe("2024-11-05");
    // The program adds a line to its log only after it has read it, which can be after the handshake has answered here. The last one takes
    // the first question back, and on Windows the program lives on for a moment after `close`: it would be the first line of the next log.
    await vi.waitFor(() => expect(methods()).toContain("notifications/cancelled"), { timeout: 5000, interval: 10 });
    session.close();
    expect(methods().slice(0, 3)).toEqual(["server/discover", "initialize", "notifications/initialized"]);
    rmSync(join(dir, "log"));
    (await openMcp({ command }, AbortSignal.timeout(2500), undefined, session.protocolVersion)).close();
    expect(methods()[0]).toBe("initialize");
  }, 20_000);

  it("lists resources and gets a prompt on a legacy program, without any _meta", async () => {
    const command = program(`
      for await (const line of readline.createInterface({ input: process.stdin })) {
        const { id, method, params } = JSON.parse(line);
        fs.appendFileSync(log, JSON.stringify({ method, params: params?._meta ? "has-meta" : "no-meta" }) + "\\n");
        if (method === "server/discover") say({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
        if (method === "initialize") say({ jsonrpc: "2.0", id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {}, resources: {}, prompts: {} }, serverInfo: { name: "Legacy library", version: "1.0" } } });
        if (method === "tools/list") say({ jsonrpc: "2.0", id, result: { tools: [] } });
        if (method === "resources/list") say({ jsonrpc: "2.0", id, result: { resources: [{ uri: "memo://1", name: "memo", mimeType: "text/plain" }] } });
        if (method === "resources/read") say({ jsonrpc: "2.0", id, result: { contents: [{ uri: params.uri, mimeType: "text/plain", text: "remember" }] } });
        if (method === "prompts/list") say({ jsonrpc: "2.0", id, result: { prompts: [{ name: "ask" }] } });
        if (method === "resources/templates/list") say({ jsonrpc: "2.0", id, result: { resourceTemplates: [] } });
        if (method === "prompts/get") say({ jsonrpc: "2.0", id, result: { messages: [{ role: "user", content: { type: "text", text: "Ask " + params.name } }] } });
      }`);
    const session = await openMcp({ command }, AbortSignal.timeout(10_000));
    expect(session.protocolVersion).toBe("2025-06-18");
    expect(await session.listResources()).toEqual([{ uri: "memo://1", name: "memo", mimeType: "text/plain" }]);
    expect(await session.readResource("memo://1")).toEqual([{ uri: "memo://1", mimeType: "text/plain", text: "remember" }]);
    expect(await session.listPrompts()).toEqual([{ name: "ask", arguments: [] }]);
    expect(await session.getPrompt("ask")).toEqual({ messages: [{ role: "user", text: "Ask ask" }] });
    expect(await session.listResourceTemplates()).toEqual([]);
    session.close();
    const methods = logged().map(({ method }) => method);
    expect(methods).toEqual(["server/discover", "initialize", "notifications/initialized", "tools/list", "resources/list", "resources/read", "prompts/list", "prompts/get", "resources/templates/list"]);
    expect(logged().slice(1).every((entry) => (entry.params as unknown) === "no-meta")).toBe(true);
  });
});
