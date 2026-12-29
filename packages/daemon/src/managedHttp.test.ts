import http from "node:http";
import { randomBytes } from "node:crypto";
import { expect, it, vi } from "vitest";
import { allowManagedHttp, MANAGED_HTTP_HEADER } from "./managedLaunch.js";
import { createSolumServer, type SolumContext } from "./app.js";

it("refuses a managed server without its verifier before installing any handler", () => {
  vi.stubEnv("SOLUM_MANAGED_LAUNCH", "1");
  const server = http.createServer();
  try {
    expect(() => createSolumServer({} as SolumContext, server)).toThrow("Managed daemon HTTP authentication is not initialized.");
    expect(server.listenerCount("request")).toBe(0);
  } finally { vi.unstubAllEnvs(); }
});

it("gates the not-ready listener and redacts the capability from every parsed request view", async () => {
  const token = randomBytes(32).toString("hex");
  let dispatched = 0, tokenVisible = false;
  const server = http.createServer((req, res) => {
    // Same gate the daemon uses while startup is incomplete, before a workspace context exists.
    if (!allowManagedHttp(req, res, (value) => value === token)) return;
    dispatched++;
    tokenVisible = JSON.stringify([req.headers, req.headersDistinct, req.rawHeaders]).includes(token);
    res.writeHead(503, { "Content-Type": "application/json" }).end('{"error":"Solum is starting."}');
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as import("node:net").AddressInfo).port;
  try {
    const plain = await fetch(`http://127.0.0.1:${port}/health`, { headers: { Connection: "close" } });
    expect(plain.status).toBe(401); expect(dispatched).toBe(0);
    const allowed = await fetch(`http://127.0.0.1:${port}/health`, { headers: { [MANAGED_HTTP_HEADER]: token, Connection: "close" } });
    expect(allowed.status).toBe(503); expect(dispatched).toBe(1); expect(tokenVisible).toBe(false);
    expect(await allowed.json()).toEqual({ error: "Solum is starting." });
  } finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
});
