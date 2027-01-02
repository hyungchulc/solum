import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppleLocation, coarse, positionText, updateSettings } from "@solum/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { TurnLive } from "./homeLive.js";
import { MANAGED_HTTP_HEADER, MANAGED_NONCE_HEADER, managedHttpVerifier } from "./managedLaunch.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

let dir: string, ctx: SolumContext, servers: http.Server[], token: string, managed: number, open: number;

/** A stand-in that says its version and help, and otherwise writes down how it was started. The first request of the shared chat asks for JSON. */
function installClaude() {
  const file = join(dir, "bin", "claude");
  writeFileSync(file, `#!${process.execPath}
const fs = require("node:fs"), args = process.argv.slice(2);
if (args[0] === "--version") { console.log("2.1.200 (Claude Code)"); process.exit(0); }
if (args[0] === "--help") { console.log('Options:\\n  --permission-mode <mode>  Permission mode (choices: "auto", "bypassPermissions", "dontAsk")\\n  --model <model>  Model\\n'); process.exit(0); }
const input = fs.readFileSync(0, "utf8"), system = fs.readFileSync("instructions.txt", "utf8"), plans = input.startsWith("{");
fs.appendFileSync(${JSON.stringify(join(dir, "runs.jsonl"))}, JSON.stringify({ mode: args[args.indexOf("--permission-mode") + 1], locked: args.includes("--tools"), plans, system }) + "\\n");
console.log(JSON.stringify({ type: "result", is_error: false, result: plans ? JSON.parse(input).capabilities.location ? '{"tool":"current_location"}' : '{"answer":"Written by the plan."}' : "Did it." }));`);
  runnable(file);
}
const runs = () => existsSync(join(dir, "runs.jsonl")) ? readFileSync(join(dir, "runs.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { mode: string; locked: boolean; plans: boolean; system: string }) : [];
const modes = () => runs().map(({ mode, locked, plans }) => `${plans ? "plan" : "answer"}: ${mode}${locked ? ", no tools" : ""}`);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-cli-home-"));
  mkdirSync(join(dir, "bin"));
  vi.stubEnv("PATH", join(dir, "bin"));
  vi.stubEnv("OLLAMA_HOST", "127.0.0.1:9");
  installClaude();
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0, seedDemo: false, cliPlace: { home: dir, env: { PATH: join(dir, "bin") } } });
  const challenge = randomBytes(32).toString("hex");
  token = createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex");
  servers = [createSolumServer(ctx, http.createServer(), managedHttpVerifier(Buffer.from(challenge))), createSolumServer(ctx)];
  [managed, open] = await Promise.all(servers.map((server) => new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port))))) as [number, number];
});
afterEach(async () => {
  for (const server of servers) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
  ctx.db.close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

async function call(method: string, path: string, body?: unknown, port = managed) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const send = (method: string, path: string, headers: Record<string, string>, text?: string) => new Promise<{ status?: number; data: any }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method, headers, agent }, (res) => {
      let raw = "";
      res.on("data", (chunk) => { raw += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, data: raw ? JSON.parse(raw) : undefined }));
    });
    req.on("error", reject);
    req.end(text);
  });
  try {
    if (port === managed) expect((await send("GET", "/api/managed-proof", { [MANAGED_NONCE_HEADER]: randomBytes(32).toString("hex") })).status).toBe(204);
    const text = body === undefined ? undefined : JSON.stringify(body);
    const { status, data } = await send(method, path, { ...(port === managed && { [MANAGED_HTTP_HEADER]: token }), "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey, ...(text && { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(text)) }) }, text);
    expect(status, JSON.stringify(data)).toBe(200);
    return data;
  } finally {
    agent.destroy();
  }
}
async function ask(message: string, modelId: string | undefined = "claude", port = managed) {
  const { draft } = await call("GET", "/api/home/conversation", undefined, port);
  const saved = await call("PATCH", "/api/home/draft", { value: message, onDevice: false, modelId: modelId ?? null, attachmentIds: [], expectedRevision: draft.revision }, port);
  return call("POST", "/api/home/ask", { message, ...(modelId && { modelId }), onDevice: false, attachmentIds: [], expectedRevision: saved.draft.revision }, port);
}
const LOCKED = "dontAsk, no tools";
const said = (answer: { routing?: { why?: { key: string }[] } }) => answer.routing?.why?.map(({ key }) => key).join(" ");

it("answers a message in the chat with the choice, once, and plans it in Manual as before", async () => {
  expect((await ask("Tidy my folder")).reply).toBe("Written by the plan.");
  expect(modes()).toEqual([`plan: ${LOCKED}`]);

  // From the start of a program that may do more, the turn is not simply asked again when something is added to it.
  const acts = vi.spyOn(TurnLive.prototype, "acts");
  await call("PUT", "/api/cli-permissions/claude/preset", { preset: "auto" });
  const answer = await ask("Tidy my folder");
  expect(acts).toHaveBeenCalledTimes(1);
  expect(answer.reply).toBe("Did it.");
  expect(said(answer)).toContain("Auto (approve for me)");
  expect(modes().slice(1)).toEqual([`plan: ${LOCKED}`, "answer: auto"]);
  expect(runs()[1]!.system).toContain("another request writes the answer");
  expect(runs()[2]!.system).toContain("The user lets you use your own tools");

  // Taken back, and the next message is as it was at first.
  await call("PUT", "/api/cli-permissions/claude/preset", { preset: "manual" });
  expect((await ask("Tidy my folder")).reply).toBe("Written by the plan.");
  expect(modes().slice(3)).toEqual([`plan: ${LOCKED}`]);
  expect(acts).toHaveBeenCalledTimes(1);
  acts.mockRestore();
});

it("gives nothing of it to an answer that has waited for the yes to where the user is", async () => {
  await call("PUT", "/api/cli-permissions/claude/preset", { preset: "auto" });
  ctx.appleLocation = new AppleLocation(ctx.db, "darwin");
  await call("PUT", "/api/apple-location", { on: true, exact: false });
  const { waiting } = await ask("Is there a bakery near me?"), now = Date.now();
  expect(waiting.tool).toBe("current_location");
  const position = coarse({ latitude: 59.332581, longitude: 18.064903, accuracy: 35, at: now, read: now, exact: true });
  await call("POST", `/api/home/calls/${waiting.id}`, { approved: true, position, text: positionText(position) });
  expect(modes()).toHaveLength(runs().filter(({ mode, locked }) => mode === "dontAsk" && locked).length);
  expect(runs().length).toBeGreaterThan(1);
});

it("gives nothing of it to a message from a paired phone, which is asked in the chat all the same", async () => {
  await call("PUT", "/api/cli-permissions/claude/preset", { preset: "auto" });
  const { devices } = ctx;
  devices.setDoor({ enabled: true, address: "https://my-mac.tail1234.ts.net" });
  const { id } = devices.ask(new URL(devices.newCode().text).searchParams.get("secret")!, { name: "Phone", may: ["chat"] })!, phone = devices.allow(id)!;
  updateSettings(ctx.db, { models: { defaultProvider: "claude" } });
  const send = (method: string, path: string, body = {}) => ctx.deviceServer.chat!.answer({ method, path, query: {}, body, still: () => phone, gone: new AbortController().signal }) as Promise<any>;
  const { who } = await send("GET", "/v1/chat"), asked = await send("POST", "/v1/chat", { text: "Tidy my folder", key: "k", to: who.id });
  await vi.waitFor(async () => expect((await send("GET", `/v1/chat/${asked.id}`)).state).toBe("done"), { timeout: 10_000 });
  expect(modes()).toEqual([`plan: ${LOCKED}`]);
});

it("runs with Bypass only where the user has chosen the program, and writes each run down", async () => {
  const { results: [{ version, offers }] } = await call("POST", "/api/cli-permissions/probe", { agentId: "claude" });
  await call("POST", "/api/cli-permissions/claude/accept-bypass", { cliVersion: version, capabilityFingerprint: offers.bypass.capabilityFingerprint, termsVersion: 1, affirmative: true });
  expect(said(await ask("Tidy my folder"))).toContain("Bypass permissions");
  // The plan before the answer ran without that.
  expect((await call("GET", "/api/sent")).entries.map(({ allowed }: { allowed: object[] }) => allowed)).toEqual([[{ yes: "model" }, { yes: "cli_bypass", version }], [{ yes: "model" }]]);
  updateSettings(ctx.db, { models: { routingMode: "quota", providerPriority: ["claude"] } });
  const routed = await ask("Tidy my folder", "quota");
  expect(routed.modelUsed).toBe("claude");
  expect(said(routed)).toContain("Bypass counts only when you choose the program yourself");
  expect(modes()).toEqual([`plan: ${LOCKED}`, "answer: bypassPermissions", `plan: ${LOCKED}`]);
  expect((await call("GET", "/api/cli-permissions/audit")).entries).toMatchObject([{ cli: "claude", cliVersion: "2.1.200", outcome: "answered" }]);
});

it("gives nothing of it to another program on this computer, or to the older chat route", async () => {
  await call("PUT", "/api/cli-permissions/claude/preset", { preset: "auto" });
  await ask("Tidy my folder", "claude", open);
  await call("POST", "/api/chat", { message: "Tidy my folder", modelId: "claude" });
  expect(modes()).toEqual([`plan: ${LOCKED}`, `answer: ${LOCKED}`]);
});
