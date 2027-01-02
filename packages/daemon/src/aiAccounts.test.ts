import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accountHome, getSettings, SentLog, updateSettings, UsageLog, type Destination } from "@solum/core";
import { installPrograms } from "../../core/dist/models/aiAccounts.testPrograms.js";
import { homeTaskOffer } from "./homeTaskPlanner.js";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { MANAGED_HTTP_HEADER, MANAGED_NONCE_HEADER, managedHttpVerifier } from "./managedLaunch.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

let base: string, bin: string, home: string, ctx: SolumContext, server: http.Server, port: number, token: string;
const starts = () => (existsSync(join(bin, "starts.jsonl")) ? readFileSync(join(bin, "starts.jsonl"), "utf8").trim().split("\n") : []).map((line) => JSON.parse(line) as { program: string; args: string[]; home: string });
const signedIn = (folder: string, who: object) => { mkdirSync(folder, { recursive: true }); writeFileSync(join(folder, "who.json"), JSON.stringify(who)); };

type Answer = { status: number; data: any };
/** As the window of the app asks, with one proof for each connection. */
async function call(method: string, path: string, body?: unknown, { managed = true }: { managed?: boolean } = {}): Promise<Answer> {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const send = (method: string, path: string, headers: Record<string, string>, text?: string) => new Promise<{ status: number; text: string }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method, agent, headers: { ...headers, ...(text !== undefined && { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(text)) }) } }, (res) => {
      let text = ""; res.on("data", (chunk) => text += chunk); res.on("end", () => resolve({ status: res.statusCode!, text }));
    });
    req.on("error", reject); req.end(text);
  });
  try {
    if (managed) await send("GET", "/api/managed-proof", { [MANAGED_NONCE_HEADER]: randomBytes(32).toString("hex") });
    const answer = await send(method, path, { "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey, ...(managed && { [MANAGED_HTTP_HEADER]: token }) }, body === undefined ? undefined : JSON.stringify(body));
    return { status: answer.status, data: answer.text ? JSON.parse(answer.text) : undefined };
  } finally { agent.destroy(); }
}
const of = (answer: Answer, program = "claude") => answer.data.programs.find((one: { program: string }) => one.program === program);
const at = (id: string) => `/api/ai-accounts/${encodeURIComponent(id)}`;
async function add(name: string, who?: object, program = "claude"): Promise<string> {
  const { data } = await call("POST", "/api/ai-accounts", { program, name });
  if (who) signedIn(accountHome(data.added)!, who);
  return data.added;
}
/** One message in the one conversation of Home. */
async function say(message: string, modelId = "claude", onDevice = false): Promise<Answer> {
  const now = await call("GET", "/api/home/conversation");
  const saved = await call("PATCH", "/api/home/draft", { value: message, onDevice, modelId, attachmentIds: [], expectedRevision: now.data.draft.revision });
  return call("POST", "/api/home/ask", { message, modelId, onDevice, attachmentIds: [], expectedRevision: saved.data.draft.revision });
}

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), "solum-ai-accounts-")); bin = join(base, "bin"); home = join(base, "home");
  installPrograms(bin);
  vi.stubEnv("PATH", bin); vi.stubEnv("HOME", home); vi.stubEnv("USERPROFILE", home); vi.stubEnv("SOLUM_AI_ACCOUNTS_DIR", join(base, "accounts"));
  vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1"); vi.stubEnv("SOLUM_CREDENTIALS", "file"); vi.stubEnv("CLAUDE_CONFIG_DIR", undefined); vi.stubEnv("CODEX_HOME", undefined);
  signedIn(join(home, ".claude"), { email: "me@example.com" });
  ctx = await createSolumContext({ workspaceDir: join(base, "workspace"), port: 0, installTools: { home, platform: "linux" } });
  const challenge = randomBytes(32);
  token = createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex");
  server = createSolumServer(ctx, http.createServer(), managedHttpVerifier(challenge));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});
afterEach(async () => {
  server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve()));
  await ctx.aiInstaller.close(); await ctx.taskLifecycle?.close(); await ctx.mcpServers.close(); ctx.db.close();
  vi.unstubAllEnvs(); rmSync(base, { recursive: true, force: true, maxRetries: 10 });
});

describe("the accounts of AI programs", () => {
  it("name each program that is here: those with accounts, and those with one login and why", async () => {
    installPrograms(bin, { grok: true });
    for (const name of ["agy", "opencode"]) runnable(join(bin, name), `#!${process.execPath}\nprocess.exit(9)\n`);
    const { data } = await call("GET", "/api/ai-accounts");
    expect(data.programs.map(({ program, asked, installed }: Record<string, unknown>) => [program, asked, installed])).toEqual([["claude", true, true], ["codex", true, true], ["grok", true, true]]);
    expect(data.oneLogin.map(({ program, why }: { program: string; why: { key: string } }) => [program, why.key.slice(0, 27)])).toEqual([["agy", "{product} keeps one login f"], ["opencode", "Solum asks {product} only f"]]);
    const work = await add("Work", undefined, "grok");
    expect((await call("POST", "/api/ai-accounts/choice", { account: work })).status).toBe(200);
    expect((await call("POST", "/api/ai-accounts", { program: "agy", name: "Work" })).status).toBe(400);
    expect((await call("DELETE", at(work))).data).toMatchObject({ signedOut: true });
    expect(starts().map(({ program, args }) => [program, ...args])).toEqual([["grok", "--help"], ["grok", "logout"]]);
  });
  it("are changed only by the app itself, and nobody else learns their names or who they are", async () => {
    const work = await add("Work", { email: "work@example.com" }), before = readdirSync(join(base, "accounts"));
    for (const [method, path, body] of [["GET", "/api/ai-accounts"], ["POST", "/api/ai-accounts", { program: "claude", name: "Mine" }], ["POST", "/api/ai-accounts/choice", { account: work }],
      ["PATCH", at(work), { name: "x" }], ["DELETE", at(work)], ["POST", `${at(work)}/status`, {}], ["POST", `${at(work)}/sign-in`, {}]] as const) {
      expect(await call(method, path, body, { managed: false }), `${method} ${path}`).toMatchObject({ status: 401 });
      // A solumd that somebody has started without the app has no window that could be asked.
      const open = createSolumServer(ctx, http.createServer());
      await new Promise<void>((resolve) => open.listen(0, "127.0.0.1", resolve));
      const { status } = await fetch(`http://127.0.0.1:${(open.address() as AddressInfo).port}${path}`, { method, headers: { "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey, ...(body && { "Content-Type": "application/json" }) }, ...(body && { body: JSON.stringify(body) }) });
      expect(status, `${method} ${path}`).toBe(403);
      open.closeAllConnections(); await new Promise<void>((resolve) => open.close(() => resolve()));
    }
    expect(readdirSync(join(base, "accounts"))).toEqual(before);
    expect(starts()).toEqual([]);
  });

  it("are added, signed in to, chosen, renamed and removed, each with its line in the audit log", async () => {
    expect(of(await call("GET", "/api/ai-accounts"))).toEqual({ program: "claude", product: "Claude Code", asked: true, installed: true, answers: "claude@login", accounts: [] });
    const work = await add("Work");
    expect((await call("POST", "/api/ai-accounts", { program: "claude", name: "work" })).status).toBe(400);
    expect((await call("POST", "/api/ai-accounts", { program: "cursor-agent", name: "Work" })).status).toBe(400);
    expect((await call("POST", `${at(work)}/status`, {})).data).toEqual({ status: { signedIn: false } });
    writeFileSync(join(bin, "next.json"), JSON.stringify({ email: "work@example.com" }));
    expect((await call("POST", `${at(work)}/sign-in`, {})).data.install).toMatchObject({ id: "claude", account: work });
    await ctx.aiInstaller.settled();
    expect((await call("GET", "/api/onboarding/install")).data.install).toMatchObject({ step: "done", account: work });
    expect((await call("POST", `${at(work)}/status`, {})).data).toEqual({ status: { signedIn: true, who: { email: "work@example.com", plan: "max" } } });
    expect((await call("POST", `${at("claude@login")}/status`, {})).data.status).toMatchObject({ who: { email: "me@example.com" } });
    expect(of(await call("PATCH", at(work), { name: "Job" })).accounts).toMatchObject([{ id: work, name: "Job" }]);
    expect(of(await call("POST", "/api/ai-accounts/choice", { account: work })).answers).toBe(work);
    expect((await call("POST", "/api/ai-accounts/choice", { account: "claude@00000001" })).status).toBe(404);
    updateSettings(ctx.db, { models: { providerPriority: [work, "codex"], roles: { coding: { order: ["codex", work] } }, taskOverrides: { analysis: work } } });
    const removed = await call("DELETE", at(work));
    expect(removed.data.signedOut).toBe(true);
    expect(of(removed)).toMatchObject({ answers: "claude@login", accounts: [] });
    const { providerPriority, roles, taskOverrides } = getSettings(ctx.db).models;
    expect([providerPriority, roles.coding.order, taskOverrides.analysis]).toEqual([["codex"], ["codex"], ""]);
    expect((await call("DELETE", at(work))).status).toBe(404);
    const audit = ctx.db.listAudit({ limit: 50 }).map(({ target }) => target).join("\n");
    for (const line of ["add the account Work", "Sign in to Claude Code with the account Work", "let the account Job", "remove the account Job"]) expect(audit).toContain(line);
    // Who it is stays with the program and on the screen.
    ctx.db.sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    expect(readFileSync(join(base, "workspace", "solum.db")).includes("work@example.com")).toBe(false);
  });

  it("go on with the one conversation of Home, and what was private stays out for every account", async () => {
    writeFileSync(join(bin, "echo"), "");
    const work = await add("Work", { email: "work@example.com" });
    const first = await say("My cat is called Miso.");
    expect(first.data).toMatchObject({ modelUsed: "claude" });
    await call("POST", "/api/ai-accounts/choice", { account: work });
    const second = await say("What is she called?");
    expect(second.data).toMatchObject({ modelUsed: work, routing: { reason: expect.stringContaining("Account: claude (Work).") } });
    expect(second.data.reply).toContain("From work@example.com");
    expect(second.data.reply).toContain("Miso");
    expect((await call("GET", "/api/home/conversation")).data.turns.map((turn: { modelUsed: string }) => turn.modelUsed)).toEqual(["claude", work]);
    expect([...new Set(starts().filter(({ args }) => args.includes("-p")).map((start) => start.home))]).toEqual([join(home, ".claude"), accountHome(work)]);
    // The menu of Home has the names, and no more about them.
    const models = (await call("GET", "/api/home/models")).data.models as { id: string; name: string; account?: object }[];
    expect(models.filter(({ account }) => account)).toEqual([expect.objectContaining({ id: "claude@login", account: { program: "claude", account: "login" } }), expect.objectContaining({ id: work, name: "Claude (Work)" })]);
    ctx.db.sqlite.exec("UPDATE conversation_turns SET on_device = 1");
    await call("POST", "/api/ai-accounts/choice", { account: "claude@login" });
    expect((await say("And now?")).data.reply).not.toContain("Miso");
  });

  it("are what usage, limits and the log of what was sent go by", async () => {
    const work = await add("Work", { email: "work@example.com" });
    await call("POST", "/api/ai-accounts/choice", { account: work });
    const answer = await call("POST", "/api/chat", { message: "Hi", modelId: "claude" });
    expect(answer.data).toMatchObject({ modelUsed: work });
    expect(new UsageLog(ctx.db).list()[0]).toMatchObject({ model: work });
    expect(new SentLog(ctx.db).list().entries[0]).toMatchObject({ name: work, place: { name: "Claude (Work)" } });
    const { data } = await call("GET", "/api/usage");
    expect(data.limits).toMatchObject([{ model: work, usedPct: 10 }]);
  });

  it("do a Task with exactly the account that the user agreed to, and with no other one that is chosen meanwhile", async () => {
    const work = await add("Work", { email: "work@example.com" }), tasks = ctx.taskLifecycle!, signal = () => new AbortController().signal;
    updateSettings(ctx.db, { models: { providerPriority: ["claude"], tokenLimits: { claude: 1 } } });
    new UsageLog(ctx.db).record({ at: new Date().toISOString(), model: "claude", task: "chat", reason: "", status: "ok", inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, usageSource: "measured", durationMs: 1 });
    const recipients = async () => {
      const offer = await homeTaskOffer(ctx.db, { workspace: ctx.workspaceKey, conversationId: "c", turnId: "t", message: "Do it", localOnly: false }, { at: new Date(), zone: "UTC" }, () => true, signal());
      return (offer!.offer as unknown as { recipients: { id: string; destination: Destination }[] }).recipients.map(({ destination }) => destination);
    };
    expect((await recipients())[0]).toEqual({ model: "claude", place: { at: "provider", name: "Claude" } });
    await call("POST", "/api/ai-accounts/choice", { account: work });
    const all = await recipients(), [to] = all;
    expect(to).toEqual({ model: work, place: { at: "provider", name: "Claude (Work)" } });
    expect(all.map(({ model }) => model)).toContain(`${work}/opus`);
    const admit = (submissionId: string, destination: Destination) => {
      const request = "Synthetic direct task", ref = { kind: "direct_request" as const, id: submissionId, digest: createHash("sha256").update(request).digest("hex") };
      const route = { destination, fallback: [], inputs: [ref] };
      return tasks.admit({ submissionId, title: "Task", request, plan: { main: route, workers: [{ id: "0", role: "fixture", instruction: "Synthetic", dependsOn: [], deadlineMs: 15_000, ...route }], maxConcurrent: 1, localOnly: false } });
    };
    const start = (id: string) => tasks.start(id, { payloadDigests: tasks.inspect(id).payloads.map(({ digest }) => digest) }, signal());
    const run = admit("one", to!), other = admit("two", { model: "claude", place: { at: "provider", name: "Claude" } });
    // The limit of the user for the login of this computer is not one for this account, and the other way round.
    expect((await start(run.id)).dispatch.workers).toMatchObject([{ state: "succeeded", result: "From work@example.com" }]);
    await expect(start(other.id)).rejects.toThrow("Claude: Your limit for Auto of 1 tokens a month for it is reached.");
    updateSettings(ctx.db, { models: { tokenLimits: { claude: 0 } } });
    const late = admit("three", { model: "claude", place: { at: "provider", name: "Claude" } }), before = starts().length;
    expect((await start(late.id)).dispatch.workers[0]!.state).not.toBe("succeeded");
    expect(starts().slice(before).filter(({ args }) => args.includes("-p"))).toEqual([]);
  });

  it("have a quota of their own, and none of it says who they are", async () => {
    signedIn(join(home, ".codex"), { email: "me@example.com", used: 30 });
    const team = await add("Team", { email: "team@example.com", used: 80 }, "codex");
    const { data } = await call("POST", "/api/usage/subscription-quotas", {});
    expect(data.filter(({ model }: { model: string }) => model.startsWith("codex")).map(({ model, readings }: { model: string; readings: { usedPct: number }[] }) => [model, readings[0]!.usedPct])).toEqual([["codex", 30], [team, 80]]);
    expect(JSON.stringify(data)).not.toContain("example.com");
  });
});

it("waits for a confirmed Cursor CLI before showing Cursor account advice", async () => {
  const file = join(bin, "cursor-agent");
  runnable(file, `#!${process.execPath}\nconsole.log("grok 2.0.31 (abc) [unified]");`);
  const oneLogin = async () => (await call("GET", "/api/ai-accounts")).data.oneLogin.map(({ program }: { program: string }) => program);
  expect(await oneLogin()).not.toContain("cursor-agent");
});
