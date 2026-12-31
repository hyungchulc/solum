import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it as each, vi } from "vitest";
import { INSTALLERS, workspaceKey, type InstallTools } from "@solum/core";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { bindAiInstallerShutdown } from "./aiInstallerShutdown.js";
import { MANAGED_HTTP_HEADER, MANAGED_NONCE_HEADER, managedHttpVerifier } from "./managedLaunch.js";

/** Solum fetches these programs only on a Mac, and the stand-ins here are scripts for `sh`. */
const it = each.skipIf(process.platform === "win32");
let base: string, home: string, workspaceA: string, workspaceB: string;
let opened: SolumContext[] = [];
let servers: http.Server[] = [];

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "solum-install-handoff-"));
  home = join(base, "home");
  await mkdir(home, { recursive: true });
  vi.stubEnv("HOME", home); vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("PATH", "/usr/bin:/bin");
  vi.stubEnv("XDG_CONFIG_HOME", home); vi.stubEnv("XDG_DATA_HOME", home);
  vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1"); vi.stubEnv("SOLUM_CREDENTIALS", "file");
  const actualFetch = globalThis.fetch.bind(globalThis);
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) throw Error("Server test attempted a non-loopback request.");
    return actualFetch(input, { ...init, redirect: "error" });
  });
  workspaceA = join(base, "workspace-a"); workspaceB = join(base, "workspace-b");
});

afterEach(async () => {
  for (const server of servers) { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
  for (const ctx of opened) { ctx.aiInstaller.discard(); await ctx.aiInstaller.settled(); ctx.db.close(); }
  servers = []; opened = [];
  vi.unstubAllEnvs(); vi.unstubAllGlobals();
  await rm(base, { recursive: true, force: true, maxRetries: 10 });
});

/** A program that puts itself into the user's folder, and is signed in once `auth login` has run. It writes down how it was started. */
const program = `#!/bin/sh
echo "$@" >> "$HOME/calls"
case "$*" in
  install) mkdir -p "$HOME/.local/bin" "$HOME/.local/share/claude/versions"; cp "$0" "$HOME/.local/share/claude/versions/2.1.400"; ln -sf "$HOME/.local/share/claude/versions/2.1.400" "$HOME/.local/bin/claude" ;;
  --version) echo 2.1.400 ;;
  "auth status") [ -f "$HOME/signed-in" ] && echo '{"loggedIn": true}' || { echo '{"loggedIn": false}'; exit 1; } ;;
  "auth login") echo "https://claude.ai/oauth?code=secret"; touch "$HOME/signed-in" ;;
esac
exit 0`;
const REPO = INSTALLERS.claude.release.url;
const sum = createHash("sha256").update(program).digest("hex");
/** The maker's releases for Claude Code, without a network. */
const makerSite = () => vi.fn(async (address: string | URL | Request) => {
  const pages: Record<string, string> = {
    latest: "2.1.400\n",
    "2.1.400/manifest.json": JSON.stringify({ platforms: { "darwin-arm64": { checksum: sum } } }),
    "2.1.400/darwin-arm64/claude": program,
  };
  const page = pages[String(address).slice(REPO.length + 1)];
  return page === undefined ? new Response("", { status: 404 }) : new Response(page);
}) as unknown as typeof fetch;
const lines = async (name: string) => (await readFile(join(home, name), "utf8").catch(() => "")).trim().split("\n").filter(Boolean);

async function tools(): Promise<Partial<InstallTools>> {
  const codesign = join(home, "codesign");
  await writeFile(codesign, "#!/bin/sh\nexit 0\n"); await chmod(codesign, 0o755);
  return { home, platform: "darwin", release: "24.1.0", arch: "arm64", codesign, fetch: makerSite() };
}

/** A managed loopback server for one workspace, with one-shot proof on each socket as in the packaged app. */
async function serve(ctx: SolumContext) {
  const challenge = randomBytes(32), token = createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex");
  const server = createSolumServer(ctx, http.createServer(), managedHttpVerifier(challenge));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as import("node:net").AddressInfo).port;
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => new Promise<{ status: number; data: any }>((resolve, reject) => {
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    const send = (method: string, path: string, headers: Record<string, string>, text?: string) => new Promise<{ status: number; text: string }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path, method, agent, headers: { ...(text !== undefined && { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(text)) }), ...headers } }, (res) => {
        let text = ""; res.on("data", (chunk) => text += chunk); res.on("end", () => resolve({ status: res.statusCode!, text }));
      });
      req.on("error", reject); req.end(text);
    });
    void (async () => {
      try {
        expect((await send("GET", "/api/managed-proof", { [MANAGED_NONCE_HEADER]: randomBytes(32).toString("hex") })).status).toBe(204);
        const text = body === undefined ? undefined : JSON.stringify(body);
        const answer = await send(method, path, { [MANAGED_HTTP_HEADER]: token, "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey, ...headers }, text);
        resolve({ status: answer.status, data: answer.text ? JSON.parse(answer.text) : undefined });
      } catch (error) { reject(error); } finally { agent.destroy(); }
    })();
  });
  return { call };
}

const open = async (workspaceDir: string) => {
  const ctx = await createSolumContext({ workspaceDir, port: 0, installTools: await tools() });
  bindAiInstallerShutdown(ctx);
  opened.push(ctx);
  return ctx;
};

describe("AI installer workspace handoff", () => {
  it("hands an installation and its automatic sign-in only to the workspace generation that began it", async () => {
    const a = await open(workspaceA), b = await open(workspaceB);
    const serverA = await serve(a), serverB = await serve(b);
    // A starts the only installation from its own authenticated request for its own workspace.
    const started = await serverA.call("POST", "/api/onboarding/install", { id: "claude" });
    expect(started.status).toBe(200);
    expect(started.data.install).toMatchObject({ id: "claude", step: "check" });
    await a.aiInstaller.settled();
    const installed = await serverA.call("GET", "/api/onboarding/install");
    expect(installed.status).toBe(200);
    expect(installed.data.install).toMatchObject({ id: "claude", step: "installed", installed: true });
    const run = installed.data.install.run;
    expect(await lines("calls")).toEqual(["install", "--version"]);

    // B is another workspace: it does not see A's state, cannot stop it, and cannot use its sign-in receipt.
    expect((await serverB.call("GET", "/api/onboarding/install")).data).toEqual({ install: null });
    expect((await serverB.call("POST", "/api/onboarding/install/stop")).data).toEqual({ install: null });
    expect((await serverB.call("POST", "/api/onboarding/install/sign-in", { id: "claude", after: run })).status).toBe(409);
    expect((await serverA.call("GET", "/api/onboarding/install")).data.install).toMatchObject({ step: "installed", run });
    expect(await lines("calls")).toEqual(["install", "--version"]);
    // The receipt names one program and one workspace generation: another program cannot use it.
    expect((await serverA.call("POST", "/api/onboarding/install/sign-in", { id: "codex", after: run })).status).toBe(409);
    expect(await lines("calls")).toEqual(["install", "--version"]);

    // A backup restored in A changes its workspace generation. Reading, Stop and automatic sign-in all fail closed,
    // and what the old generation had begun is dropped.
    a.db.setSetting("workspace.generation", "another-generation");
    expect(workspaceKey(a.db)).not.toBe(a.workspaceKey);
    for (const [method, path, body] of [
      ["GET", "/api/onboarding/install", undefined],
      ["POST", "/api/onboarding/install/stop", {}],
      ["POST", "/api/onboarding/install/sign-in", { id: "claude", after: run }],
    ] as const) {
      expect((await serverA.call(method, path, body)).status, `${method} ${path}`).toBe(409);
    }
    expect(a.aiInstaller.state(workspaceKey(a.db))).toBeNull();
    expect(a.aiInstaller.state(a.workspaceKey)).toBeNull();
    expect(await lines("calls")).toEqual(["install", "--version"]);
  });

  it("signs in once from the same workspace and exact installation run, and only with the app's proof", async () => {
    const a = await open(workspaceA);
    const serverA = await serve(a);
    expect((await serverA.call("POST", "/api/onboarding/install", { id: "claude" })).status).toBe(200);
    await a.aiInstaller.settled();
    const run = (await serverA.call("GET", "/api/onboarding/install")).data.install.run;
    // A read without the app's request header or for another workspace is refused.
    expect((await serverA.call("GET", "/api/onboarding/install", undefined, { "X-Solum-Request": "" })).status).toBe(403);
    expect((await serverA.call("GET", "/api/onboarding/install", undefined, { "X-Solum-Workspace": "another-workspace" })).status).toBe(409);
    expect((await serverA.call("POST", "/api/onboarding/install/stop", {}, { "X-Solum-Request": "" })).status).toBe(403);

    const signed = await serverA.call("POST", "/api/onboarding/install/sign-in", { id: "claude", after: run });
    expect(signed.status).toBe(200);
    expect(signed.data.install).toMatchObject({ id: "claude", step: "check" });
    await a.aiInstaller.settled();
    expect((await serverA.call("GET", "/api/onboarding/install")).data.install).toMatchObject({ id: "claude", step: "done", installed: true });
    expect(await lines("calls")).toEqual(["install", "--version", "auth status", "auth login", "auth status"]);
    // The same receipt does not sign in a second time.
    expect((await serverA.call("POST", "/api/onboarding/install/sign-in", { id: "claude", after: run })).status).toBe(409);
  });
});

// Independent synthetic review only: no real maker fetch, process or account.
it("stops an in-flight installer on the managed daemon closing signal", async () => {
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const waiting = new Promise<void>(resolve => { release = resolve; });
  let observed: AbortSignal | null | undefined;
  const fake = await tools();
  const source = fake.fetch!;
  const delayed = (async (input: RequestInfo | URL, init?: RequestInit) => {
    observed = init?.signal; entered(); await waiting;
    observed?.throwIfAborted(); return source(input, init);
  }) as typeof fetch;
  const ctx = await createSolumContext({workspaceDir:workspaceA,port:0,installTools:{...fake,fetch:delayed}}); opened.push(ctx); const stopped=bindAiInstallerShutdown(ctx);
  const {call}=await serve(ctx);
  try {
    expect((await call("POST","/api/onboarding/install",{id:"claude"})).status).toBe(200);
    await ready;
    expect(ctx.aiInstaller.busy).toBe(true);
    ctx.closing!.abort(); // the production shutdown signal in server.ts
    expect(observed?.aborted).toBe(true);
  } finally { release(); await stopped(); }
  expect(await lines("calls")).toEqual([]);
});


it("refuses a new installer after the owned daemon has begun closing",async()=>{
  const a=await open(workspaceA),{call}=await serve(a);
  a.closing!.abort();
  const auditCount=()=>a.db.sqlite.prepare("SELECT COUNT(*) AS n FROM security_audit").get()?.n;
  const before=auditCount();
  const response=await call("POST","/api/onboarding/install",{id:"claude"});
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(auditCount()).toBe(before);
  expect(a.aiInstaller.state(a.workspaceKey)).toBeNull();
  expect(await lines("calls")).toEqual([]);
});


it("leaves a recovery-only context's unavailable installer untouched",async()=>{
  const closing=new AbortController();
  const stop=bindAiInstallerShutdown({recoveryOnly:true,closing,get aiInstaller(): never {throw new Error("Unavailable installer was accessed");}});
  closing.abort();await expect(stop()).resolves.toBeUndefined();
});
