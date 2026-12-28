import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { checkMcpServer, parseMcpEndpoint } from "./mcpClient.js";

async function withServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, body: Record<string, unknown>, headers: http.IncomingHttpHeaders) => void,
  work: (url: string) => Promise<void>,
) {
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => handler(req, res, raw ? JSON.parse(raw) : {}, req.headers));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await work(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const json = (res: http.ServerResponse, value: unknown, status = 200, headers: Record<string, string> = {}) => {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(value));
};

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
  it("performs initialize, notifications/initialized and paginated tools/list without calling a tool", async () => {
    const seen: { method: string; session?: string; params?: unknown }[] = [];
    await withServer((_req, res, body, headers) => {
      seen.push({ method: String(body.method), session: headers["mcp-session-id"] as string | undefined, params: body.params });
      if (body.method === "initialize") {
        json(res, { jsonrpc: "2.0", id: body.id, result: {
          protocolVersion: "2025-06-18", capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "Grok Bot VM", version: "1.2.0" },
        } }, 200, { "Mcp-Session-Id": "session-42" });
      } else if (body.method === "notifications/initialized") {
        res.writeHead(202).end();
      } else if (body.method === "tools/list") {
        const cursor = (body.params as { cursor?: string }).cursor;
        json(res, { jsonrpc: "2.0", id: body.id, result: cursor ? {
          tools: [{ name: "vm_run", description: "Run a command on the VM." }],
        } : {
          tools: [{ name: "vm_health", description: "  " }, { name: "vm_sync", description: "Sync artifacts." }],
          nextCursor: "page-2",
        } });
      } else if (body.method === "tools/call") {
        json(res, { jsonrpc: "2.0", id: body.id, error: { code: -32000, message: "Tools must not be called." } });
      }
    }, async (endpoint) => {
      const check = await checkMcpServer(endpoint);
      expect(check).toMatchObject({
        ok: true, endpoint, protocolVersion: "2025-06-18", server: { name: "Grok Bot VM", version: "1.2.0" },
        capabilities: { tools: { listChanged: false } },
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
    expect(seen.map((entry) => entry.method)).toEqual(["initialize", "notifications/initialized", "tools/list", "tools/list"]);
    expect(seen[0]!.params).toMatchObject({ clientInfo: { name: "solum" }, capabilities: {} });
    expect(seen[0]!.session).toBeUndefined();
    // Every request after initialize carries the session the server handed out.
    expect(seen.slice(1).every((entry) => entry.session === "session-42")).toBe(true);
    expect(seen[3]!.params).toEqual({ cursor: "page-2" });
  });

  it("reads a Streamable HTTP server-sent-events answer", async () => {
    await withServer((_req, res, body) => {
      if (body.method === "initialize") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Mcp-Session-Id": "sse-7" });
        res.write(": keep-alive\n\n");
        res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {
          protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "Muse bridge" },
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
      expect(check).toMatchObject({ ok: true, protocolVersion: "2025-03-26", server: { name: "Muse bridge" }, tools: [{ name: "muse_send" }] });
    });
  });

  it("asks for no tools when the server does not declare the tools capability", async () => {
    const methods: string[] = [];
    await withServer((_req, res, body) => {
      methods.push(String(body.method));
      if (body.method === "initialize") json(res, { jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "No tools" } } });
      else res.writeHead(202).end();
    }, async (endpoint) => {
      const check = await checkMcpServer(endpoint);
      expect(check.ok).toBe(true);
      expect(check.tools).toEqual([]);
      expect(check.capabilities).toEqual({});
    });
    expect(methods).toEqual(["initialize", "notifications/initialized"]);
  });
});

describe("checkMcpServer failures", () => {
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
