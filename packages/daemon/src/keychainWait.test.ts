import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Calendars, ConnectorStore, OneDb, PickedDriveFiles } from "@solum/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { KeychainVault } from "../../core/dist/security/keychain.js";

/**
 * The real solumd with a stand-in for `/usr/bin/security` (#749): it answers, says no, or never says anything, and writes down each time
 * that it was started. solumd is told that it runs on a Mac, and nothing else about it is changed.
 */
vi.setConfig({ hookTimeout: 30_000, testTimeout: 60_000 });

const GMAIL = "https://www.googleapis.com/auth/gmail.readonly", CHAT = "iMessage;-;owner@example.com";
let dir: string, workspace: string, port: number, daemon: ChildProcess, log: string, mac: http.Server, asked: string[];

const file = (name: string) => join(dir, name);
/** `answers`, `refuses` as when nobody may be asked, or `silent` like a question that nobody has seen. */
const keychain = (does: "answers" | "refuses" | "silent") => writeFileSync(file("does"), does);
const starts = () => (existsSync(file("starts")) ? readFileSync(file("starts"), "utf8").trim().split("\n") : []);
const items = () => JSON.parse(readFileSync(file("items.json"), "utf8")) as Record<string, string>;

const SECURITY = `
const fs = require("node:fs"), dir = __dirname, args = process.argv.slice(2), at = args.indexOf("-a");
fs.appendFileSync(dir + "/starts", args.slice(0, 4).join(" ") + "\\n");
const does = fs.readFileSync(dir + "/does", "utf8"), items = () => JSON.parse(fs.readFileSync(dir + "/items.json", "utf8")), write = (all) => fs.writeFileSync(dir + "/items.json", JSON.stringify(all));
if (does === "silent") { process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); }
else if (does === "refuses") { console.error("security: SecKeychainItemCopyContent: User interaction is not allowed."); process.exit(36); }
else if (args[0] === "default-keychain") console.log('    "' + dir + '/login.keychain-db"');
else if (args[0] === "find-generic-password") { const found = items()[args[at + 1]]; if (found === undefined) process.exit(44); console.log(found); }
else if (args[0] === "delete-generic-password") { const all = items(); if (!(args[at + 1] in all)) process.exit(44); delete all[args[at + 1]]; write(all); }
else if (args[0] === "-i") { const [, name, hex] = /-a "([^"]+)" -X ([0-9a-f]+) /.exec(fs.readFileSync(0, "utf8")); write({ ...items(), [name]: Buffer.from(hex, "hex").toString() }); }
`;
const AS_ON_A_MAC = `
import child from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const { execFile } = child;
child.execFile = (program, args, ...rest) => program === "/usr/bin/security" ? execFile(process.execPath, [process.env.STAND_IN, ...args], ...rest) : execFile(program, args, ...rest);
syncBuiltinESMExports();
Object.defineProperty(process, "platform", { value: "darwin" });
`;

/** What the person has connected before: with `google` a Google account, and with `others` a messenger and a calendar, which are read again and again. */
async function connected({ google = false, others = false }) {
  const db = new OneDb({ workspaceDir: workspace }), run = (args: string[], input?: string) => {
    if (args[0] === "default-keychain") return { status: 0, stdout: `"${file("login.keychain-db")}"`, stderr: "" };
    const all = items(), name = args[args.indexOf("-a") + 1]!, saved = args[0] === "-i" && /-a "([^"]+)" -X ([0-9a-f]+) /.exec(input!);
    if (saved) writeFileSync(file("items.json"), JSON.stringify({ ...all, [saved[1]!]: Buffer.from(saved[2]!, "hex").toString() }));
    return saved || all[name] !== undefined ? { status: 0, stdout: all[name] ?? "", stderr: "" } : { status: 44, stdout: "", stderr: "" };
  };
  const save = (folder: string, name: string, value: string) => new KeychainVault(workspace, folder, run).set(name, value), now = new Date().toISOString();
  if (google) {
    const store = new ConnectorStore(db);
    new PickedDriveFiles(db);
    store.markConfigured("google"); store.markServiceRequested("google", "gmail");
    store.markAuthenticated("google", { serviceId: "gmail", scopes: [GMAIL], capabilities: ["read"], account: "owner@example.com" });
    await save("credentials-connectors", "google-client", JSON.stringify({ clientId: "made-up.apps.example" }));
    await save("credentials-connectors", "google-account-subject", "1000");
    await save("credentials-connectors", "google-tokens", JSON.stringify({ subject: "1000", access: "made-up-access", refresh: "made-up-refresh", scopes: [GMAIL], expiresAt: Date.now() + 3_600_000 }));
  }
  if (others) {
    const { port: at } = mac.address() as AddressInfo;
    db.sqlite.prepare("INSERT INTO channel_connections (channel, id, consent, enabled, since, cursor, url, chat, names) VALUES ('imessage', 'messenger-password', 'yes', 1, ?, '0', ?, ?, '[]')")
      .run(Date.now(), `http://127.0.0.1:${at}`, JSON.stringify({ id: CHAT, name: "", people: ["owner@example.com"] }));
    await save("credentials", "messenger-password", "made-up password");
    new Calendars(db, () => ({ excludeApps: [], excludeNotifications: { apps: [], keywords: [] } }));
    db.sqlite.prepare("INSERT INTO calendar_accounts (id, kind, name, host, secret_file, enabled, created_at, next_at) VALUES ('mine', 'ics', 'Work', '127.0.0.1', 'calendar-1', 1, ?, ?)").run(now, now);
    db.sqlite.prepare("INSERT INTO calendars (id, account_id, href, name, chosen) VALUES ('c', 'mine', '', 'Work', 1)").run();
    await save("credentials-calendar", "calendar-1", JSON.stringify({ url: `http://127.0.0.1:${at}/work.ics` }));
  }
  db.close();
}

async function start() {
  daemon = spawn(process.execPath, ["--no-warnings", "--import", file("mac.mjs"), "--import", "tsx", "src/server.ts"], {
    cwd: join(import.meta.dirname, ".."), stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: "/nowhere", HOME: dir, TMPDIR: dir, SOLUM_WORKSPACE_DIR: workspace, SOLUM_PORT: String(port), OLLAMA_HOST: "127.0.0.1:1", STAND_IN: file("security.cjs") },
  });
  for (const stream of [daemon.stdout!, daemon.stderr!]) stream.on("data", (part) => { log += part; });
  await vi.waitFor(() => { if (!log.includes("listening on")) throw new Error(`solumd is not ready: ${log}`); }, { timeout: 25_000, interval: 50 });
}
async function call(method: string, route: string, body?: unknown) {
  const answer = await fetch(`http://127.0.0.1:${port}${route}`, { method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1" }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  const data = await answer.json();
  expect(answer.status, `${method} ${route}: ${JSON.stringify(data)}`).toBe(200);
  return data;
}
const bell = async () => ((await call("GET", "/api/notices")).notices as { id: string; kind: string }[]).filter(({ kind }) => kind === "passwords_locked");
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// The keychain is only there on a Mac, and Windows does not start the script that stands for its program.
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-keychain-wait-")); workspace = file("workspace"); log = ""; asked = [];
  writeFileSync(file("security.cjs"), SECURITY); writeFileSync(file("mac.mjs"), AS_ON_A_MAC); writeFileSync(file("items.json"), "{}");
  chmodSync(file("security.cjs"), 0o700); keychain("answers");
  // The messenger and the calendar of the person. Neither has anything new.
  mac = http.createServer((req, res) => { asked.push(req.url!.split("?")[0]!); req.resume(); res.end(req.url!.endsWith(".ics") ? "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n" : JSON.stringify({ status: 200, data: [] })); });
  await new Promise<void>((resolve) => mac.listen(0, "127.0.0.1", resolve));
  const free = createServer().listen(0, "127.0.0.1");
  await once(free, "listening");
  port = (free.address() as AddressInfo).port;
  await new Promise((done) => free.close(done));
});
afterEach(async () => {
  if (daemon.exitCode === null && daemon.signalCode === null) { const gone = once(daemon, "exit"); daemon.kill("SIGKILL"); await gone; }
  mac.closeAllConnections(); mac.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

it.skipIf(process.platform === "win32")("goes on answering while the keychain says nothing, says so once, and stops at once when it is told to", async () => {
  await connected({ google: true, others: true });
  keychain("silent");
  await start();
  await vi.waitFor(() => expect(starts()).toHaveLength(1), { timeout: 10_000 });
  const took: number[] = [];
  let sampling = true;
  const health = (async () => { while (sampling) { const began = performance.now(); await call("GET", "/health"); took.push(performance.now() - began); await wait(25); } })();
  // A model that needs no saved password, and a look at everything that shows the connections.
  expect(JSON.stringify(await call("POST", "/api/chat", { message: "Say hello", modelId: "solum-local" }))).toContain("Say hello");
  for (const look of ["/api/dashboard/summary", "/api/connectors", "/api/connectors/google/status", "/api/mcp/servers", "/api/calendars", "/api/model-keys", "/api/bootstrap"]) await call("GET", look);
  await vi.waitFor(async () => expect(await bell()).toHaveLength(1), { timeout: 10_000, interval: 250 });
  // A second check of the messenger is due in this time.
  await wait(5_500);
  sampling = false;
  await health;
  took.sort((a, b) => a - b);
  console.log(`/health during the question: ${took.length} answers, median ${took[took.length >> 1]!.toFixed(1)} ms, slowest ${took.at(-1)!.toFixed(1)} ms`);
  // Reading the workspace takes solumd a moment too, and a busy computer adds to that. While the keychain was waited for, it was 15 seconds.
  expect(took.length).toBeGreaterThan(50);
  expect(took[Math.floor(took.length * 0.95)]).toBeLessThan(100);
  expect(took.at(-1)).toBeLessThan(1_000);
  // Everybody waits for the one question.
  expect([starts().length, asked]).toEqual([1, []]);
  const gone = once(daemon, "exit"), began = performance.now();
  daemon.kill("SIGTERM");
  expect(await gone).toEqual([0, null]);
  expect(performance.now() - began).toBeLessThan(3_000);
});

it.skipIf(process.platform === "win32")("asks no second time after a refusal, keeps the connections, and goes on by itself after Try again", async () => {
  await connected({ others: true });
  keychain("refuses");
  await start();
  await vi.waitFor(async () => expect(await bell()).toHaveLength(1), { timeout: 10_000, interval: 100 });
  const [notice] = await bell();
  // Two more checks of the messenger.
  await wait(11_000);
  expect([starts().length, (await bell()).map(({ id }) => id), asked]).toEqual([1, [notice!.id], []]);
  const state = async () => {
    const { channels } = await call("GET", "/api/bootstrap"), { accounts: [calendar] } = await call("GET", "/api/calendars");
    return { messenger: channels.find(({ id }: { id: string }) => id === "imessage"), calendar };
  };
  const before = await state();
  expect(before.messenger).toMatchObject({ configured: true, enabled: true, problem: expect.stringContaining("the keychain is locked") });
  // Nobody has to sign in again, and there is a next time.
  expect(before.calendar).toMatchObject({ enabled: true, nextAt: expect.any(String), problem: { locked: true, error: expect.stringContaining("the keychain is locked") } });
  expect(before.calendar.problem.signIn).toBeUndefined();
  expect((await call("GET", "/api/notices")).notices.filter(({ kind }: { kind: string }) => kind === "connection_stopped")).toEqual([]);
  // Still locked. Only the press has asked, once.
  expect(await call("POST", "/api/passwords/try-again", {})).toMatchObject({ answered: false, notices: expect.arrayContaining([expect.objectContaining({ id: notice!.id })]) });
  expect(starts()).toHaveLength(2);
  keychain("answers");
  const { answered, notices } = await call("POST", "/api/passwords/try-again", {});
  expect([answered, notices.filter(({ kind }: { kind: string }) => kind === "passwords_locked")]).toEqual([true, []]);
  await vi.waitFor(() => expect(asked).toEqual(expect.arrayContaining(["/api/v1/message/query", "/work.ics"])), { timeout: 10_000 });
  await vi.waitFor(async () => { const { messenger, calendar } = await state(); expect([messenger.problem, calendar.problem]).toEqual([undefined, undefined]); }, { timeout: 10_000 });
});

it.skipIf(process.platform === "win32")("shows the connections without starting the keychain program at all", async () => {
  await connected({ google: true });
  await start();
  for (let time = 0; time < 2; time++) {
    const { connections } = await call("GET", "/api/dashboard/summary");
    expect(connections).toMatchObject({ connectedServices: 1, google: { connected: true, readGrantedCount: 1, attentionCount: 0 } });
    for (const look of ["/api/connectors", "/api/connectors/google/status", "/api/notices", "/api/mcp/servers", "/api/calendars", "/api/model-keys", "/api/bootstrap"]) await call("GET", look);
  }
  expect(starts()).toEqual([]);
});
