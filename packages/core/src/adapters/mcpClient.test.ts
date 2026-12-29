import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { checkMcpServer, parseMcpEndpoint } from "./mcpClient.js";

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, body: Record<string, unknown>, headers: http.IncomingHttpHeaders) => void;

async function withServer(handler: Handler, work: (url: string) => Promise<void>, listen = true) {
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => handler(req, res, raw ? JSON.parse(raw) : {}, req.headers));
  });
  if (listen) await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = listen ? `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp` : "";
    await work(url);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (!listen) server.close();
  }
}

const json = (res: http.ServerResponse, value: unknown, status = 200, headers: Record<string, string> = {}) => {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(value));
};

const initialization = (id: unknown, overrides: Record<string, unknown> = {}) => ({
  jsonrpc: "2.0", id, result: {
    protocolVersion: "2025-06-18", capabilities: { tools: { listChanged: false } },
    serverInfo: { name: "Grok Bot VM", version: "1.2.0" }, ...overrides,
  },
});

/** A server that answers initialize and notifications/initialized; `onList`/`onOther` handle the rest. */
function standard(seen: { method: string; headers: http.IncomingHttpHeaders; params?: unknown }[], onList: (body: Record<string, unknown>, res: http.ServerResponse) => void = (_b, res) => json(res, { jsonrpc: "2.0", id: _b.id, result: { tools: [] } })): Handler {
  return (_req, res, body, headers) => {
    seen.push({ method: String(body.method), headers, params: body.params });
    if (body.method === "initialize") json(res, initialization(body.id), 200, { "Mcp-Session-Id": "session-42" });
    else if (body.method === "notifications/initialized") res.writeHead(202).end();
    else if (body.method === "tools/list") onList(body, res);
    else if (body.method === "server/discover") json(res, { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } });
    else json(res, { jsonrpc: "2.0", id: body.id, error: { code: -32000, message: "Tools must not be called." } });
  };
}

describe("parseMcpEndpoint", () => {
  it("accepts http and https endpoints and strips the hash", () => {
    expect(parseMcpEndpoint(" https://example.test/mcp#frag ").href).toBe("https://example.test/mcp");
    expect(parseMcpEndpoint("http://127.0.0.1:47821/mcp").href).toBe("http://127.0.0.1:47821/mcp");
  });
  it.each(["ftp://example.test/mcp", "file:///tmp/x", "not a url", "http://user:pass@example.test/mcp", "http://user@example.test/mcp"])(
    "refuses %s",
    (endpoint) => {
      expect(() => parseMcpEndpoint(endpoint)).toThrow(TypeError);
    },
  );
});

describe("checkMcpServer over plain JSON-RPC", () => {
  it("performs a validated lifecycle with paginated tools/list, negotiated header and no tool call", async () => {
    const seen: { method: string; headers: http.IncomingHttpHeaders; params?: unknown }[] = [];
    await withServer(standard(seen, (body, res) => {
      const cursor = (body.params as { cursor?: string }).cursor;
      json(res, { jsonrpc: "2.0", id: body.id, result: cursor ? {
        tools: [{ name: "vm_run", description: "Run a command on the VM." }],
      } : {
        tools: [{ name: "vm_health", description: "  " }, { name: "vm_sync", description: "Sync artifacts." }],
        nextCursor: "page-2",
      } });
    }), async (endpoint) => {
      const check = await checkMcpServer(endpoint);
      expect(check).toMatchObject({
        ok: true, endpoint, protocolVersion: "2025-06-18", server: { name: "Grok Bot VM", version: "1.2.0" },
        capabilities: { tools: { listChanged: false } }, toolsTruncated: false,
        tools: [
          { name: "vm_health" },
          { name: "vm_sync", description: "Sync artifacts." },
          { name: "vm_run", description: "Run a command on the VM." },
        ],
      });
      expect(check.tools?.find((tool) => tool.name === "vm_health")?.description).toBeUndefined();
      expect(check.latencyMs).toBeGreaterThanOrEqual(0);
      expect(check.error).toBeUndefined();
    });
    expect(seen.map((entry) => entry.method)).toEqual(["server/discover", "initialize", "notifications/initialized", "tools/list", "tools/list"]);
    // The 2026-07-28 probe carries its revision and method as headers and uses no session.
    expect(seen[0]!.headers["mcp-protocol-version"]).toBe("2026-07-28");
    expect(seen[0]!.headers["mcp-method"]).toBe("server/discover");
    expect(seen[0]!.headers["mcp-session-id"]).toBeUndefined();
    expect(seen[1]!.params).toMatchObject({ clientInfo: { name: "solum" }, capabilities: {} });
    expect(seen[1]!.headers["mcp-session-id"]).toBeUndefined();
    expect(seen[1]!.headers["mcp-protocol-version"]).toBeUndefined();
    // Every request after initialize carries the session and the negotiated protocol version.
    expect(seen.slice(2).every((entry) => entry.headers["mcp-session-id"] === "session-42")).toBe(true);
    expect(seen.slice(2).every((entry) => entry.headers["mcp-protocol-version"] === "2025-06-18")).toBe(true);
    expect(seen[4]!.params).toEqual({ cursor: "page-2" });
  });

  it("sends the version the server negotiated, not the one Solum asked for", async () => {
    const seen: { method: string; headers: http.IncomingHttpHeaders }[] = [];
    await withServer((_req, res, body, headers) => {
      seen.push({ method: String(body.method), headers });
      if (body.method === "initialize") json(res, initialization(body.id, { protocolVersion: "2024-11-05", capabilities: {} }));
      else if (body.method === "notifications/initialized") res.writeHead(202).end();
      else if (body.method === "server/discover") json(res, { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } });
    }, async (endpoint) => {
      const check = await checkMcpServer(endpoint);
      expect(check).toMatchObject({ ok: true, protocolVersion: "2024-11-05", tools: [], toolsTruncated: false });
    });
    expect(seen[2]!.headers["mcp-protocol-version"]).toBe("2024-11-05");
    expect(seen.map((entry) => entry.method)).toEqual(["server/discover", "initialize", "notifications/initialized"]);
  });

  it("reads a Streamable HTTP server-sent-events answer", async () => {
    await withServer((_req, res, body) => {
      if (body.method === "server/discover") json(res, { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } });
      else if (body.method === "initialize") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Mcp-Session-Id": "sse-7" });
        res.write(": keep-alive\n\n");
        res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {
          protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "Muse bridge", version: "0.1" },
        } })}\n\n`);
        res.end();
      } else if (body.method === "notifications/initialized") {
        res.writeHead(202).end();
      } else {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "muse_send" }] } })}\n\n`);
        res.end();
      }
    }, async (endpoint) => {
      const check = await checkMcpServer(endpoint);
      expect(check).toMatchObject({ ok: true, protocolVersion: "2025-03-26", server: { name: "Muse bridge", version: "0.1" }, tools: [{ name: "muse_send" }] });
    });
  });

  it("stops reading an open event stream once the answer has arrived", async () => {
    await withServer((_req, res, body) => {
      if (body.method === "server/discover") json(res, { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } });
      else if (body.method === "initialize") json(res, initialization(body.id));
      else if (body.method === "notifications/initialized") res.writeHead(202).end();
      else {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "open_stream" }] } })}\n\n`);
        // The server keeps the stream open, as a valid Streamable HTTP server may.
      }
    }, async (endpoint) => {
      const check = await checkMcpServer(endpoint, { timeoutMs: 2_000 });
      expect(check).toMatchObject({ ok: true, tools: [{ name: "open_stream" }] });
    });
  });

  it("asks for no tools when the server does not declare the tools capability", async () => {
    const methods: string[] = [];
    await withServer((_req, res, body) => {
      methods.push(String(body.method));
      if (body.method === "server/discover") json(res, { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } });
      else if (body.method === "initialize") json(res, initialization(body.id, { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "No tools", version: "1.0" } }));
      else res.writeHead(202).end();
    }, async (endpoint) => {
      const check = await checkMcpServer(endpoint);
      expect(check.ok).toBe(true);
      expect(check.tools).toEqual([]);
      expect(check.capabilities).toEqual({});
    });
    expect(methods).toEqual(["server/discover", "initialize", "notifications/initialized"]);
  });

  it("flags a tool list that is longer than the check reads", async () => {
    const pages: number[] = [];
    await withServer(standard([], (body, res) => {
      pages.push(1);
      json(res, { jsonrpc: "2.0", id: body.id, result: { tools: [{ name: `tool_${pages.length}` }], nextCursor: `page-${pages.length + 1}` } });
    }), async (endpoint) => {
      const check = await checkMcpServer(endpoint);
      expect(check.ok).toBe(true);
      expect(check.tools).toHaveLength(5);
      expect(check.toolsTruncated).toBe(true);
    });
  });
});

describe("checkMcpServer handshake validation", () => {
  it("reports a JSON-RPC error from initialize", async () => {
    await withServer((_req, res, body) => {
      json(res, { jsonrpc: "2.0", id: body.id, error: { code: -32600, message: "Unsupported protocol version." } });
    }, async (endpoint) => {
      const check = await checkMcpServer(endpoint);
      expect(check.ok).toBe(false);
      expect(check.error).toBe("Unsupported protocol version.");
      expect(check.latencyMs).toBeGreaterThanOrEqual(0);
    });
  });

  it.each([
    ["a wrong JSON-RPC version", { jsonrpc: "1.0", id: 1, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "x", version: "1" } } }, "The server sent an invalid JSON-RPC message."],
    ["an answer with a different id", { jsonrpc: "2.0", id: 99, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "x", version: "1" } } }, "The server sent no answer to the MCP request."],
    ["an unsupported protocol version", { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2099-01-01", capabilities: {}, serverInfo: { name: "x", version: "1" } } }, "The server chose protocol version 2099-01-01, which Solum does not support."],
    ["a missing protocol version", { jsonrpc: "2.0", id: 1, result: { capabilities: {}, serverInfo: { name: "x", version: "1" } } }, "The server sent an invalid initialize result."],
    ["missing capabilities", { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18", serverInfo: { name: "x", version: "1" } } }, "The server sent an invalid initialize result."],
    ["missing server version", { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "x" } } }, "The server sent an invalid initialize result."],
    ["an empty server name", { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: " ", version: "1" } } }, "The server sent an invalid initialize result."],
    ["a non-object result", { jsonrpc: "2.0", id: 1, result: "ok" }, "The server sent an invalid initialize result."],
    ["both result and error", { jsonrpc: "2.0", id: 1, result: {}, error: { code: 1, message: "no" } }, "The server sent an invalid JSON-RPC message."],
  ])("fails on %s", async (_label, answer, message) => {
    await withServer((_req, res, body) => body.method === "server/discover"
      ? json(res, { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } })
      // The answers name the request that follows the probe; the mismatched-id case keeps its own id.
      : json(res, answer && typeof answer === "object" && (answer as { id?: unknown }).id === 1 ? { ...answer, id: body.id } : answer), async (endpoint) => {
      expect(await checkMcpServer(endpoint)).toMatchObject({ ok: false, error: message });
    });
  });

  it("fails when the server refuses notifications/initialized, and asks for no tools", async () => {
    const methods: string[] = [];
    await withServer((_req, res, body) => {
      methods.push(String(body.method));
      if (body.method === "initialize") json(res, initialization(body.id));
      else res.writeHead(400).end("initialized was refused");
    }, async (endpoint) => {
      expect(await checkMcpServer(endpoint)).toMatchObject({ ok: false, error: "The server answered with HTTP 400." });
    });
    expect(methods).toEqual(["server/discover", "initialize", "notifications/initialized"]);
  });

  it.each([
    ["tools is not an array", { tools: "none" }],
    ["a tool has no name", { tools: [{ description: "nameless" }] }],
    ["a tool name is empty", { tools: [{ name: " " }] }],
    ["a tool description is not text", { tools: [{ name: "a", description: 5 }] }],
    ["nextCursor is not text", { tools: [], nextCursor: 7 }],
    ["the result is not an object", "none"],
  ])("fails on a malformed tools/list result (%s)", async (_label, result) => {
    await withServer(standard([], (body, res) => json(res, { jsonrpc: "2.0", id: body.id, result })), async (endpoint) => {
      expect(await checkMcpServer(endpoint)).toMatchObject({ ok: false, error: "The server sent an invalid tools/list result." });
    });
  });

  it("does not follow a redirect, so the endpoint and session never move", async () => {
    let followed = 0;
    await withServer((_req, res) => {
      followed += 1;
      json(res, { jsonrpc: "2.0", id: 1, result: {} });
    }, async (other) => {
      await withServer((_req, res) => {
        res.writeHead(302, { Location: other }).end();
      }, async (endpoint) => {
        expect(await checkMcpServer(endpoint)).toMatchObject({ ok: false, error: "The server redirected to another address. Use its final address." });
      });
    });
    expect(followed).toBe(0);
  });
});

describe("checkMcpServer network failures", () => {
  it("reports an HTTP failure and a non-JSON answer", async () => {
    await withServer((_req, res) => {
      res.writeHead(503, { "Content-Type": "text/plain" }).end("busy");
    }, async (endpoint) => {
      expect(await checkMcpServer(endpoint)).toMatchObject({ ok: false, error: "The server answered with HTTP 503." });
    });
    await withServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" }).end("<html>hello</html>");
    }, async (endpoint) => {
      expect(await checkMcpServer(endpoint)).toMatchObject({ ok: false, error: "The server did not answer with JSON-RPC." });
    });
  });

  it("stops at the timeout when a server never answers", async () => {
    const pending: http.ServerResponse[] = [];
    await withServer((_req, res) => {
      pending.push(res);
    }, async (endpoint) => {
      const check = await checkMcpServer(endpoint, { timeoutMs: 120 });
      expect(check.ok).toBe(false);
      expect(check.error).toContain("did not answer within");
    });
    for (const res of pending) res.destroy();
  });

  it("refuses too large an answer", async () => {
    await withServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.write("[");
      res.write(" ".repeat(1_100_000));
      res.end("]");
    }, async (endpoint) => {
      expect(await checkMcpServer(endpoint)).toMatchObject({ ok: false, error: "The server's answer is too large." });
    });
  });
});
