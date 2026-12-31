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
      // Between the two solumd can be at one long step, such as a large import. The app waits for it, so the proof has to last as well.
      const proofAt = performance.now(), clock = vi.spyOn(performance, "now");
      for (const [later, status] of [[20_000, 503], [61_000, 401]] as const) {
        clock.mockReturnValue(proofAt);
        expect((await call("/api/managed-proof", { [MANAGED_NONCE_HEADER]: randomBytes(32).toString("hex") })).status).toBe(204);
        clock.mockReturnValue(proofAt + later);
        expect((await call("/health", { [MANAGED_HTTP_HEADER]: token })).status, String(later)).toBe(status);
      }
    } finally { vi.restoreAllMocks(); agent.destroy(); }
  } finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
});

it("desktop context is only an exact managed workspace proof and grants no HTTP OS actions",async()=>{
  const {mkdtemp,rm}=await import("node:fs/promises"), {tmpdir}=await import("node:os"), {join}=await import("node:path");
  const {createSolumContext}=await import("./app.js");
  const dir=await mkdtemp(join(tmpdir(),"solum-desktop-proof-"));
  const ctx=await createSolumContext({workspaceDir:join(dir,"workspace"),port:0});
  const challenge=randomBytes(32).toString("hex");
  const token=createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex");
  const server=createSolumServer(ctx,http.createServer(),managedHttpVerifier(Buffer.from(challenge)));
  const plainServer=createSolumServer(ctx);
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const port=(server.address() as import("node:net").AddressInfo).port;
  await new Promise<void>(resolve=>plainServer.listen(0,"127.0.0.1",resolve));
  const plainPort=(plainServer.address() as import("node:net").AddressInfo).port;
  const agent=new http.Agent({keepAlive:true,maxSockets:1});
  const call=(method:string,path:string,headers:Record<string,string>)=>new Promise<{status?:number;text:string}>((resolve,reject)=>{
    const req=http.request({host:"127.0.0.1",port,method,path,headers,agent},res=>{let text="";res.on("data",chunk=>text+=chunk);res.on("end",()=>resolve({status:res.statusCode,text}));});req.on("error",reject);req.end()
  });
  const proven=async(method:string,path:string,headers:Record<string,string>)=>{
    expect((await call("GET","/api/managed-proof",{[MANAGED_NONCE_HEADER]:randomBytes(32).toString("hex")})).status).toBe(204);
    return call(method,path,{...headers,[MANAGED_HTTP_HEADER]:token});
  };
  try{
    const headers={"X-Solum-Request":"1","X-Solum-Workspace":ctx.workspaceKey};
    expect((await fetch(`http://127.0.0.1:${plainPort}/api/desktop/context`,{headers})).status).toBe(403);
    expect((await fetch(`http://127.0.0.1:${port}/api/desktop/context`,{headers})).status).toBe(401);
    expect((await proven("GET","/api/desktop/context",{})).status).toBe(403);
    expect((await proven("GET","/api/desktop/context",{...headers,"X-Solum-Workspace":"wrong"})).status).toBe(409);
    const accepted=await proven("GET","/api/desktop/context",headers);
    expect(accepted.status).toBe(200);expect(JSON.parse(accepted.text)).toEqual({workspaceKey:ctx.workspaceKey});
    for(const action of ["link","download"])expect((await proven("POST","/api/desktop/"+action,headers)).status).toBe(404);
  }finally{
    agent.destroy();server.closeAllConnections();plainServer.closeAllConnections();
    await Promise.all([new Promise<void>(resolve=>server.close(()=>resolve())),new Promise<void>(resolve=>plainServer.close(()=>resolve()))]);
    await ctx.taskLifecycle?.close();ctx.db.close();await rm(dir,{recursive:true,force:true});
  }
});
