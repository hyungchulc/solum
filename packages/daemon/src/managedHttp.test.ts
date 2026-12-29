import http from "node:http";
import { randomBytes, createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { allowManagedHttp, MANAGED_HTTP_HEADER, managedHttpVerifier, MANAGED_NONCE_HEADER } from "./managedLaunch.js";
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
  const challenge = randomBytes(32).toString("hex");
  const token = createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex");
  const verify = managedHttpVerifier(Buffer.from(challenge));
  let dispatched = 0, tokenVisible = false;
  const server = http.createServer((req, res) => {
    // Same gate the daemon uses while startup is incomplete, before a workspace context exists.
    if (!allowManagedHttp(req, res, verify)) return;
    dispatched++;
    tokenVisible = JSON.stringify([req.headers, req.headersDistinct, req.rawHeaders]).includes(token);
    res.writeHead(503, { "Content-Type": "application/json" }).end('{"error":"Solum is starting."}');
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as import("node:net").AddressInfo).port;
  try {
    const plain = await fetch(`http://127.0.0.1:${port}/health`, { headers: { Connection: "close" } });
    expect(plain.status).toBe(401); expect(dispatched).toBe(0);
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    const call = (path: string, headers: Record<string, string>) => new Promise<{ status?: number; text: string }>((resolve, reject) => {
      const req = http.get({ host: "127.0.0.1", port, path, headers, agent }, res => {
        let text = ""; res.on("data", chunk => { text += chunk; });
        res.on("end", () => resolve({ status: res.statusCode, text }));
      }); req.on("error", reject);
    });
    try {
      expect((await call("/api/managed-proof", { [MANAGED_NONCE_HEADER]: randomBytes(32).toString("hex") })).status).toBe(204);
      const allowed = await call("/health", { [MANAGED_HTTP_HEADER]: token });
      expect(allowed.status).toBe(503); expect(dispatched).toBe(1); expect(tokenVisible).toBe(false);
      expect(JSON.parse(allowed.text)).toEqual({ error: "Solum is starting." });
    } finally { agent.destroy(); }
  } finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
});
