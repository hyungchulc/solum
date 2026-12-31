import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { applyRestore, createBackup, prepareRestore, TAILSCALE_APP } from "@solum/core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { ending, runnable } from "../../../scripts/testing/stand-in.mjs";

// Each look starts a program, and a busy computer needs its time for that.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });

let dir: string, bin: string, ctx: SolumContext, server: http.Server, port: number;
const HOST = "my-mac.tail1234.ts.net", FIRST = `https://${HOST}`;
const freePort = () => new Promise<number>((resolve) => { const probe = net.createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as net.AddressInfo; probe.close(() => resolve(port)); }); });

/**
 * A made-up `tailscale`. What `funnel` serves is there for as long as that program runs, as with the real one. `mode` is how it goes, and
 * "stuck" keeps it although the program is gone.
 */
const PROGRAM = `
const fs = require("node:fs"), file = __dirname + "/state.json", args = process.argv.slice(2);
fs.appendFileSync(__dirname + "/calls", args.join(" ") + "\\n");
const read = () => JSON.parse(fs.readFileSync(file, "utf8")), state = read(), mode = state.mode ?? "ok", sessions = __dirname + "/sessions";
const hang = () => setInterval(() => {}, 1000), lives = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } },
  // Windows gives the number of a program that has ended to the next one at once. But it removes no folder that a program works in.
  works = (pid) => { try { fs.rmdirSync(sessions + "/" + pid + ".folder"); return false; } catch (error) { return error.code !== "ENOENT"; } };
const served = () => { const found = Object.fromEntries((fs.existsSync(sessions) ? fs.readdirSync(sessions) : []).filter((pid) => Number(pid) && (mode === "stuck" || (process.platform === "win32" ? works(pid) : lives(Number(pid))))).map((pid) => [pid, JSON.parse(fs.readFileSync(sessions + "/" + pid, "utf8"))])); return Object.keys(found).length ? found : undefined; };
if (args[0] === "status") { console.log(JSON.stringify({ BackendState: state.backend ?? "Running", Self: { DNSName: state.name ?? "${HOST}." } })); if (state.backend === "Stopped") process.exit(1); }
else if (args[1] === "status") { if (mode === "mute") { console.error("no"); process.exit(1); } const Foreground = { ...state.config?.Foreground, ...served() }; console.log(JSON.stringify(state.config || Object.keys(Foreground).length ? { ...state.config, ...(Object.keys(Foreground).length && { Foreground }) } : null)); }
else {
  const port = /--https=(\\d+)/.exec(args.join(" "))[1], key = "${HOST}:" + port;
  if (mode === "approve") { console.log("\\nFunnel is not enabled on your tailnet.\\nTo enable, visit:\\n\\n         " + (state.link ?? "https://login.tailscale.com/f/funnel?node=abc123") + "\\n"); hang(); }
  else if (mode === "hang") hang();
  else if (mode === "deny") { console.error("Access denied: run it as root, or see https://evil.example/fix"); process.exit(1); }
  else if (mode === "lie") { console.log("Available on the internet:\\n\\nhttps://evil.example/\\n"); process.exit(0); }
  else setTimeout(() => {
    fs.mkdirSync(sessions, { recursive: true });
    if (process.platform === "win32") { fs.mkdirSync(sessions + "/" + process.pid + ".folder"); process.chdir(sessions + "/" + process.pid + ".folder"); }
    fs.writeFileSync(sessions + "/" + process.pid, JSON.stringify({ TCP: { [port]: { HTTPS: true } }, Web: { [key]: { Handlers: { "/": { Proxy: "http://127.0.0.1:" + args.at(-1) } } } }, AllowFunnel: { [key]: true } }));
    console.log("Available on the internet:\\n\\nhttps://" + key + "/\\n\\nPress Ctrl+C to exit."); hang();
  }, state.slow ?? 0);
}`;
type Config = { TCP?: object; Web?: Record<string, unknown>; AllowFunnel?: Record<string, boolean>; Foreground?: Record<string, Config> };
const set = (state: { backend?: string; name?: string; mode?: string; link?: string; slow?: number; config?: Config | null }) => writeFileSync(path.join(bin, "state.json"), JSON.stringify({ ...existsSync(path.join(bin, "state.json")) && JSON.parse(readFileSync(path.join(bin, "state.json"), "utf8")), ...state }));
/** As Tailscale says it. */
const config = (): Config => JSON.parse(execFileSync(path.join(bin, "tailscale" + ending), ["funnel", "status", "--json"], { encoding: "utf8" })) ?? {};
/** What programs that still run have opened. */
const opened = () => Object.values(config().Foreground ?? {});
/** The local port that Solum's guard listens on for the public address, or undefined when nothing leads there. */
const target = (): number | undefined => {
  for (const one of opened()) {
    const web = one.Web as Record<string, { Handlers?: Record<string, { Proxy?: string }> }> | undefined;
    for (const key of Object.keys(web ?? {})) {
      const match = /^http:\/\/127\.0\.0\.1:(\d+)$/.exec(web![key]?.Handlers?.["/"]?.Proxy ?? "");
      if (match) return Number(match[1]);
    }
  }
  return undefined;
};
const live = (https: number): Config => entry(https, `http://127.0.0.1:${target()}`);
const calls = () => existsSync(path.join(bin, "calls")) ? readFileSync(path.join(bin, "calls"), "utf8").trim().split("\n") : [];
const acts = () => calls().filter((call) => !call.includes("status"));
const entry = (https: number, proxy: string, { funnel = true, more = {} } = {}): Config => ({ TCP: { [https]: { HTTPS: true } }, Web: { [`${HOST}:${https}`]: { Handlers: { "/": { Proxy: proxy }, ...more } } }, ...(funnel && { AllowFunnel: { [`${HOST}:${https}`]: true } }) });
const both = (...all: Config[]): Config => ({ TCP: Object.assign({}, ...all.map((one) => one.TCP)), Web: Object.assign({}, ...all.map((one) => one.Web)), AllowFunnel: Object.assign({}, ...all.map((one) => one.AllowFunnel)) });

/** These look with `ps` for the small program that keeps a port, and Windows has none. What it does there was not tried yet. */
const withPs = it.skipIf(process.platform === "win32");
/** The small programs of this test that still hold a port. */
const holders = () => process.platform === "win32" ? [] : execFileSync("/bin/ps", ["-A", "-o", "pid=,args="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\n").filter((line) => line.includes(" -e ") && (line.includes(dir) || line.endsWith(` ${port}`))).map((line) => line.trim().split(" ")[0]);

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "solum-public-")); bin = path.join(dir, "bin");
  await mkdir(bin);
  writeFileSync(path.join(bin, "tailscale"), `#!${process.execPath}\n${PROGRAM}`); runnable(path.join(bin, "tailscale"));
  set({});
  vi.stubEnv("PATH", bin); TAILSCALE_APP.path = path.join(dir, "Tailscale.app");
  ctx = await createSolumContext({ workspaceDir: path.join(dir, "workspace"), port: 0 });
  // A test that forgets to say what the network is asks nobody.
  ctx.inboxServer.network = { resolve: async () => { throw new Error("offline"); } };
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = await freePort();
});
afterEach(async () => {
  vi.restoreAllMocks(); vi.stubEnv("PATH", bin);
  ctx.inbox.setDoor({ url: "", funnel: undefined }); set({ mode: "ok", config: null }); await Promise.all([ctx.inboxServer.close(), ctx.funnel.stop()]);
  server.closeAllConnections(); await new Promise((resolve) => server.close(resolve));
  // What holds a port asks the made-up program until the address is gone, so that has to stay until then.
  await vi.waitFor(() => expect(holders()).toEqual([]), { timeout: 20_000, interval: 200 });
  vi.unstubAllEnvs();
  ctx.db.close(); await rm(dir, { recursive: true, force: true, maxRetries: 10 });
});

async function app(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/inbox${route}`, { method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: response.status, data: await response.json() as any };
}
const ok = async (...args: Parameters<typeof app>) => { const { status, data } = await app(...args); expect(status, JSON.stringify(data)).toBe(200); return data; };
const open = () => ok("PATCH", "", { enabled: true, port, url: ctx.inbox.door().url });
const publish = (address = FIRST) => ok("POST", "/funnel", { address });

/** What a stranger gets on a port of this computer. Undefined when nobody listens there. */
const knock = (at: number, token = "x".repeat(43)) => new Promise<number | undefined>((resolve) => http.get({ host: "127.0.0.1", port: at, path: "/v1/inbox/count", agent: false, headers: { Authorization: `Bearer ${token}` } }, (reply) => { reply.resume(); resolve(reply.statusCode); }).on("error", () => resolve(undefined)));

describe("a public address with Tailscale Funnel", () => {
  it("opens it to the inbox after a yes, says so in the log, and closes it with the inbox", async () => {
    await open();
    expect((await ok("GET", "/funnel")).tailscale).toMatchObject({ state: "ready", address: FIRST });
    expect(acts()).toEqual([]);
    const { door, tailscale } = await publish();
    expect(tailscale).toMatchObject({ state: "open", address: FIRST }); expect(tailscale.command).toBeUndefined();
    expect(door).toMatchObject({ url: FIRST, funnel: { address: FIRST } });
    expect(opened()).toEqual([live(443)]);
    // Again changes nothing. It is never asked to go on without Solum.
    await publish(); expect(acts()).toEqual([`funnel --https=443 ${target()}`]);
    const { audit } = await (await fetch(`http://127.0.0.1:${ctx.port}/api/security`)).json() as any;
    expect(audit.map(({ target }: { target: string }) => target)).toContain(`open the public address ${FIRST} to the inbox for agents with Tailscale Funnel`);
    const closed = await ok("PATCH", "", { enabled: false });
    expect(closed.door).toMatchObject({ enabled: false, open: false, url: "" }); expect(closed.door.funnel).toBeUndefined(); expect(closed.door.held).toBeUndefined(); expect(closed.tailscale).toBeUndefined();
    expect(opened()).toEqual([]); expect(await knock(port)).toBeUndefined();
    // Opening the inbox again makes nothing public.
    await open(); expect(acts()).toHaveLength(1);
  });

  it("takes the address down too when the inbox is taken back in the list of all permissions", async () => {
    await open(); await publish();
    const at = `http://127.0.0.1:${ctx.port}/api/permissions`, { permissions } = await (await fetch(at)).json() as { permissions: { id: string; revision: string }[] };
    const { id, revision } = permissions.find(({ id }) => id === "inbox")!;
    const answer = await fetch(`${at}/revoke`, { method: "POST", headers: { "Content-Type": "application/json", "X-Solum-Request": "1" }, body: JSON.stringify({ items: [{ id, revision }] }) });
    expect(answer.status).toBe(200);
    expect(ctx.inbox.door()).toMatchObject({ enabled: false, url: "" }); expect(ctx.inbox.door().funnel).toBeUndefined(); expect(opened()).toEqual([]);
  });

  it("opens nothing while the inbox does not listen, also when another program has its port", async () => {
    expect((await app("POST", "/funnel", { address: FIRST })).data.text.key).toBe("The inbox is not open, so it gets no public address.");
    const taken = net.createServer().listen(port, "127.0.0.1"); await new Promise((resolve) => taken.on("listening", resolve));
    ctx.inbox.setDoor({ enabled: true, port, url: FIRST, funnel: { address: FIRST } }); await ctx.inboxServer.start();
    expect((await app("POST", "/funnel", { address: FIRST })).status).toBeGreaterThanOrEqual(400);
    expect(calls()).toEqual([]);
    await new Promise((resolve) => taken.close(resolve));
  });

  it("says truly why it cannot", async () => {
    await open(); ctx.funnel.limits.openMs = 3_000;
    for (const [backend, state] of [["NeedsLogin", "signed_out"], ["Stopped", "stopped"], ["Starting", "failed"]] as const) { set({ backend }); expect((await publish()).tailscale.state, backend).toBe(state); }
    for (const name of ["", "evil.example.", "x$(id).ts.net."]) { set({ backend: "Running", name }); expect((await publish()).tailscale, name).toMatchObject({ state: "failed", problem: { text: { key: "Tailscale gives this computer no public name." } } }); }
    set({ name: `${HOST}.`, mode: "mute" }); expect((await publish()).tailscale.state).toBe("failed");
    expect(acts()).toEqual([]);
    set({ mode: "deny" });
    const denied = await publish();
    expect(denied.tailscale).toMatchObject({ state: "failed", problem: { text: { params: { reason: "Access denied: run it as root, or see …" } } } });
    expect(denied.door).toMatchObject({ url: "" }); expect(denied.door.funnel).toBeUndefined();
    // What the program says does not count.
    set({ mode: "lie" }); const lied = await publish();
    expect(lied.tailscale.state).toBe("failed");
    expect(JSON.stringify([denied, lied])).not.toContain("evil.example"); expect(lied.door.url).toBe("");
    vi.stubEnv("PATH", dir); expect((await publish()).tailscale).toMatchObject({ state: "missing" });
    // The one in the Mac app is on no PATH.
    TAILSCALE_APP.path = path.join(bin, "tailscale" + ending); set({ mode: "ok" });
    expect((await publish()).tailscale).toMatchObject({ state: "open" });
  });

  it("shows the page of Tailscale for the approval, waits for nobody, and shows no other page", async () => {
    await open(); set({ mode: "approve" });
    const began = Date.now(), { tailscale, door } = await publish();
    expect(tailscale).toMatchObject({ state: "needs_approval", link: "https://login.tailscale.com/f/funnel?node=abc123" });
    expect(Date.now() - began).toBeLessThan(20_000); expect(door.funnel).toBeUndefined();
    set({ mode: "ok" }); expect((await publish()).tailscale.state).toBe("open");
    expect(opened()).toHaveLength(1);
    await ok("DELETE", "/funnel"); expect(opened()).toEqual([]);
    ctx.funnel.limits.openMs = 600;
    for (const link of ["https://login.tailscale.com.evil.example/f", "https://login.tailscale.com@evil.example/", "http://login.tailscale.com/f", "https://login.tailscale.com:444/f", "https://login.tailscale.com/<b>"]) {
      set({ mode: "approve", link }); const { tailscale } = await publish();
      expect(tailscale.state, link).toBe("failed"); expect(JSON.stringify(tailscale)).not.toContain("evil");
    }
    set({ mode: "hang" }); const late = await publish();
    expect(late.tailscale.problem.text.key).toBe("Tailscale did not finish within {seconds} seconds, so Solum stopped it."); expect(late.door.funnel).toBeUndefined();
  });

  it("touches nothing else that the user serves", async () => {
    await open();
    const inbox = `http://127.0.0.1:${port}`;
    // Another program, one that only the tailnet sees, one with another path beside the inbox, and one that leads almost there.
    for (const other of [entry(443, "http://127.0.0.1:3000"), entry(443, inbox, { funnel: false }), entry(443, inbox, { more: { "/files": { Path: "/tmp" } } }), entry(443, `${inbox}/x`), entry(443, `http://192.168.0.2:${port}`), { TCP: { 443: { TCPForward: "127.0.0.1:22" } } }, { Foreground: { a: entry(443, "http://127.0.0.1:3000") } }]) {
      set({ config: other });
      expect((await ok("GET", "/funnel")).tailscale, JSON.stringify(other)).toMatchObject({ state: "ready", address: `${FIRST}:8443` });
      const made = await publish(`${FIRST}:8443`); expect(made.door, JSON.stringify(made)).toMatchObject({ url: `${FIRST}:8443`, funnel: { address: `${FIRST}:8443` } });
      expect(config()).toMatchObject(other);
      await ok("DELETE", "/funnel");
      expect(config()).toEqual(other);
    }
    // Taken between the look and the yes.
    set({ config: null }); await ok("GET", "/funnel"); set({ config: entry(443, "http://127.0.0.1:3000") });
    const before = acts().length, { tailscale } = await publish();
    expect(tailscale).toMatchObject({ state: "ready", address: `${FIRST}:8443`, problem: { text: { key: "The address would be another one now. Look at it and say yes again." } } });
    set({ config: both(entry(443, "http://127.0.0.1:1"), entry(8443, "http://127.0.0.1:2"), entry(10000, "http://127.0.0.1:3")) });
    expect((await publish()).tailscale.problem.text.key).toMatch(/all three ports/);
    expect(acts()).toHaveLength(before);
  });

  it("never takes over one that the user has opened outside Solum, in a foreground or a persistent session, and never switches it off", async () => {
    await open(); set({ config: entry(8443, `http://127.0.0.1:${port}`) });
    const other = await publish();
    expect(other.tailscale).toMatchObject({ state: "by_hand", address: `${FIRST}:8443`, command: "tailscale funnel --https=8443 off" });
    expect(other.door.url).toBe("");
    const again = await publish(`${FIRST}:8443`);
    expect(again.tailscale).toMatchObject({ state: "by_hand", address: `${FIRST}:8443` });
    expect(again.door).toMatchObject({ url: "" }); expect(again.door.funnel).toBeUndefined();
    expect(acts()).toEqual([]);
    // The inbox closes for everybody at once, and keeps its port for as long as that address leads there.
    const token = (await ok("POST", "/agents", { kind: "other", name: "Mine" })).token as string; expect(await knock(port, token)).toBe(200);
    const closed = await ok("PATCH", "", { enabled: false });
    expect(closed.door).toMatchObject({ enabled: false, open: false, held: port }); expect(closed.tailscale).toMatchObject({ state: "failed", command: "tailscale funnel --https=8443 off" });
    expect([await knock(port), await knock(port, token)]).toEqual([401, 401]);
    expect((await ok("GET", "/funnel")).door.held).toBe(port); expect(closed.door.held).toBe(port);
    expect(acts()).toEqual([]); expect(config()).toEqual(entry(8443, `http://127.0.0.1:${port}`));
    set({ config: null }); expect((await ok("GET", "/funnel")).door.held).toBeUndefined(); expect(await knock(port)).toBeUndefined();
  });

  it("treats a persistent route to the inbox as opened outside Solum, never as its own", async () => {
    await open(); set({ config: entry(443, `http://127.0.0.1:${port}`) });
    const { tailscale, door } = await publish();
    expect(tailscale).toMatchObject({ state: "by_hand", address: FIRST, command: "tailscale funnel --https=443 off" });
    expect(door.url).toBe(""); expect(acts()).toEqual([]);
  });

  it("does not follow this computer to another name without a new yes", async () => {
    await open(); await publish(); set({ name: "other.tail9999.ts.net." });
    const { tailscale, door } = await publish();
    expect(tailscale).toMatchObject({ state: "ready", address: "https://other.tail9999.ts.net", problem: { text: { key: "The address would be another one now. Look at it and say yes again." } } });
    expect(door.url).toBe(FIRST); expect(acts()).toHaveLength(1); expect(opened()).toEqual([]);
  });

  it("keeps a port that refuses everybody while the address may still lead there", async () => {
    await open(); const token = (await ok("POST", "/agents", { kind: "other", name: "Mine" })).token as string;
    await publish(); set({ mode: "stuck" });
    const stays = await ok("PATCH", "", { enabled: false });
    expect(stays.door).toMatchObject({ enabled: false, open: false, url: "", held: port }); expect(stays.door.funnel).toBeUndefined();
    expect(stays.tailscale).toMatchObject({ state: "failed", problem: { text: { key: expect.stringContaining("still leads to port") } } });
    expect([await knock(port), await knock(port, token)]).toEqual([401, 401]);
    // Not when nobody can say how it is, either.
    set({ mode: "mute" }); expect((await ok("GET", "/funnel")).tailscale.problem.text.key).toMatch(/does not say whether/); expect(await knock(port, token)).toBe(401);
    // Opened again on the same port, it lets agents in again.
    await open(); expect((await ok("GET", "")).door.held).toBeUndefined(); expect(await knock(port, token)).toBe(200);
    set({ mode: "ok" }); await ok("PATCH", "", { enabled: false }); expect(await knock(port)).toBeUndefined();
  });

  it("takes two presses at once, and lets nobody in from the moment when it is closed in the middle", async () => {
    await open(); set({ slow: 200 });
    const [one, two] = await Promise.all([publish(), publish()]);
    expect([one.tailscale.state, two.tailscale.state]).toEqual(["open", "open"]); expect(acts()).toHaveLength(1);
    await ok("DELETE", "/funnel"); set({ slow: 1_500 });
    const opening = app("POST", "/funnel", { address: FIRST }); await vi.waitFor(() => expect(acts()).toHaveLength(2), 30_000);
    const closing = ok("PATCH", "", { enabled: false });
    await vi.waitFor(() => expect(ctx.inbox.door().enabled).toBe(false)); expect(await knock(port) ?? 401).toBe(401);
    const closed = await closing; expect((await opening).status).toBeGreaterThanOrEqual(400);
    expect(closed.door).toMatchObject({ enabled: false, url: "" }); expect((await ok("GET", "")).door.funnel).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 1_600)); expect(opened()).toEqual([]); expect(await knock(port)).toBeUndefined();
  });

  it("goes along with the inbox to another port, and gives the old one back only then", async () => {
    await open(); await publish(); const old = port; port = await freePort();
    // Moving the inbox takes the public address down with the old port. The same address opens again only when the user presses it.
    expect((await ok("PATCH", "", { port, url: FIRST })).door).toMatchObject({ url: FIRST, funnel: { address: FIRST } });
    expect(opened()).toEqual([]); expect(await knock(old)).toBeUndefined();
    expect((await publish()).door).toMatchObject({ url: FIRST }); expect(opened()).toEqual([live(443)]);
    set({ mode: "stuck" }); const before = port; port = await freePort();
    expect((await ok("PATCH", "", { port, url: FIRST })).door).toMatchObject({ open: true, held: before }); expect(await knock(before)).toBe(401);
    set({ mode: "ok" }); await ok("GET", "/funnel"); expect(await knock(before)).toBeUndefined();
    expect((await publish()).door).toMatchObject({ url: FIRST }); expect(opened()).toEqual([live(443)]);
  });

  it("opens the same address again after Tailscale has closed it, or was not ready yet", async () => {
    ctx.funnel.limits.againMs = 200;
    await open(); await publish(); set({ backend: "Stopped" });
    for (const pid of Object.keys(config().Foreground!)) process.kill(Number(pid), "SIGKILL");
    await vi.waitFor(async () => expect((await ok("GET", "")).tailscale.state).toBe("stopped"), 20_000);
    set({ backend: "Running" });
    await vi.waitFor(async () => expect((await ok("GET", "")).tailscale.state).toBe("open"), 20_000);
    expect(opened()).toEqual([live(443)]); expect(new Set(acts()).size).toBe(2);
    for (const call of acts()) expect(call).toMatch(/^funnel --https=443 \d+$/);
  });

  withPs("opens again at an address of the user's own after a restart, and refuses everybody there when it was not opened by a press", async () => {
    await open(); await ok("PATCH", "", { url: OWN }); const { token } = await ok("POST", "/agents", { kind: "other", name: "Mine" });
    expect(await knock(port, token)).toBe(200);
    await ctx.inboxServer.close();
    // Something public may still lead to this port, so the next solumd keeps it, refusing everybody, also this agent's token.
    const next = await createSolumContext({ workspaceDir: path.join(dir, "workspace"), port: 0 });
    next.inbox.setDoor(ctx.inbox.door()); next.inbox.setKeptPorts(ctx.inbox.keptPorts());
    const again = await createSolumContext({ workspaceDir: path.join(dir, "workspace"), port: 0 });
    try { await again.inboxServer.start(); expect(again.inboxServer.status()).toMatchObject({ enabled: true, open: true, url: OWN }); expect(await knock(port, token)).toBe(200); }
    finally { await again.inboxServer.close(); again.db.close(); }
    next.inbox.setDoor({ approved: undefined });
    try {
      await next.inboxServer.start();
      expect(next.inbox.door().enabled).toBe(false); expect(next.inboxServer.status()).toMatchObject({ enabled: false, open: false, url: OWN, held: port });
      expect([await knock(port, token), await knock(port)]).toEqual([401, 401]);
      // Without the address, nothing opens. The exact press opens it again.
      expect(() => next.inboxServer.change({ enabled: true, port })).toThrow(/only with the exact port and address/);
      expect(await knock(port, token)).toBe(401);
      await next.inboxServer.change({ enabled: true, port, url: OWN });
      expect(next.inboxServer.status()).toMatchObject({ open: true, url: OWN }); expect(await knock(port, token)).toBe(200);
    } finally { next.inbox.setDoor({ url: "", funnel: undefined }); await next.inboxServer.free(); await next.inboxServer.close(); next.db.close(); for (const pid of holders()) process.kill(Number(pid), "SIGKILL"); }
  });

  withPs("opens nothing after a restore, and no token of the backup is good", async () => {
    await open(); await ok("PATCH", "", { url: OWN }); const { token } = await ok("POST", "/agents", { kind: "other", name: "Mine" });
    expect(await knock(port, token)).toBe(200);
    const backups = path.join(dir, "backups"), { name } = await createBackup(ctx.db, backups);
    await prepareRestore(ctx.db, backups, name);
    await ctx.inboxServer.close(); ctx.db.close();
    for (const pid of holders()) process.kill(Number(pid), "SIGKILL");
    expect((await applyRestore(path.join(dir, "workspace")))?.problem).toBeUndefined();
    ctx = await createSolumContext({ workspaceDir: path.join(dir, "workspace"), port: 0 });
    await ctx.inboxServer.start();
    // A restore opens nothing: no door, no address, no listener, and the token of the backup is no good.
    expect(ctx.inboxServer.status()).toMatchObject({ enabled: false, open: false, url: "" }); expect(ctx.inbox.door().funnel).toBeUndefined();
    expect(await knock(port, token)).toBeUndefined();
    // The first press of the restored workspace opens it, and the old token still gets nowhere.
    await ctx.inboxServer.change({ enabled: true, port, url: "" });
    expect(ctx.inboxServer.status()).toMatchObject({ open: true, url: "" }); expect(await knock(port, token)).toBe(401);
  });

  it("is gone when solumd stops, and comes back with the inbox when it starts, at the same address and no other", async () => {
    await open(); await publish();
    const { token } = ctx.inbox.add("other", "Mine");
    await Promise.all([ctx.inboxServer.close(), ctx.funnel.stop()]);
    expect(opened()).toEqual([]); expect(await knock(port)).toBeUndefined();
    const next = await createSolumContext({ workspaceDir: path.join(dir, "workspace"), port: 0 });
    try {
      expect(next.inbox.door()).toMatchObject({ enabled: true, url: FIRST, funnel: { address: FIRST } });
      await next.inboxServer.start();
      expect(next.inboxServer.status()).toMatchObject({ enabled: true, open: true, url: FIRST }); expect(await knock(port, token)).toBe(200);
      // 443 is what the user said yes to, so another free one would not do.
      expect(opened()).toEqual([]); await next.funnel.resume(); expect(next.funnel.status()).toMatchObject({ state: "open", address: FIRST }); expect(opened()).toHaveLength(1);
      expect(next.inboxServer.status()).toMatchObject({ open: true, url: FIRST }); await next.funnel.resume(); expect(acts()).toHaveLength(2);
      await next.funnel.close(); set({ mode: "hang" });
      const opening = next.funnel.open(FIRST); await vi.waitFor(() => expect(acts()).toHaveLength(3), 30_000);
      await Promise.all([next.inboxServer.close(), next.funnel.stop(), opening.catch(() => {})]); expect(next.inbox.door().funnel).toBeUndefined();
    } finally { await next.inboxServer.close(); await next.funnel.stop(); next.db.close(); }
  });

  it("opens no address again that is not the one of the inbox any more", async () => {
    await open(); await publish(); await Promise.all([ctx.inboxServer.close(), ctx.funnel.stop()]); const before = acts().length;
    const next = await createSolumContext({ workspaceDir: path.join(dir, "workspace"), port: 0 });
    try {
      await next.inboxServer.start(); set({ mode: "hang" });
      const again = next.funnel.resume(); await vi.waitFor(() => expect(acts()).toHaveLength(before + 1), 30_000);
      // The user takes another one while Tailscale is still at it.
      await next.inboxServer.change({ enabled: true, port, url: OWN }); await again;
      expect(next.inbox.door().url).toBe(OWN); expect(opened()).toEqual([]); expect(next.inboxServer.status()).toMatchObject({ open: true, url: OWN });
      await next.funnel.close(); await next.funnel.resume(); expect(acts()).toHaveLength(before + 1); expect(next.inbox.door()).toMatchObject({ url: OWN });
    } finally { next.inbox.setDoor({ url: "", funnel: undefined }); set({ mode: "ok", config: null }); await Promise.all([next.inboxServer.close(), next.funnel.stop()]); next.db.close(); for (const pid of holders()) process.kill(Number(pid), "SIGKILL"); }
  });

  withPs("keeps the public target refusing everybody after solumd is killed, until the route is gone", async () => {
    const script = path.join(dir, "daemon.mjs");
    writeFileSync(script, `import { createSolumContext } from ${JSON.stringify(path.join(import.meta.dirname, "../dist/app.js"))};
      const ctx = await createSolumContext({ workspaceDir: ${JSON.stringify(path.join(dir, "other"))}, port: 0 });
      await ctx.inboxServer.change({ enabled: true, port: ${port}, url: "" }); await ctx.funnel.open(${JSON.stringify(FIRST)}); console.log(ctx.funnel.status().state);`);
    const daemon = spawn(process.execPath, [script], { env: { ...process.env, PATH: bin }, stdio: ["ignore", "pipe", "inherit"] });
    const said = await new Promise<string>((resolve) => daemon.stdout.setEncoding("utf8").once("data", resolve)); expect(said.trim()).toBe("open"); expect(opened()).toHaveLength(1);
    const guarded = target()!; expect(guarded).not.toBe(port);
    // Tailscale keeps serving the address although its program is gone. The guard keeps the target and refuses everybody there.
    set({ mode: "stuck" });
    daemon.kill("SIGKILL");
    await vi.waitFor(async () => expect(await knock(guarded)).toBe(401), 10_000);
    expect(opened()).toHaveLength(1);
    set({ mode: "ok" });
    await vi.waitFor(async () => expect(await knock(guarded)).toBeUndefined(), 15_000);
    await vi.waitFor(() => expect(opened()).toEqual([]), 10_000);
  });

  it("keeps the public target refusing everybody when solumd stops while Tailscale still leads there", async () => {
    await open(); await publish(); const guarded = target()!; set({ mode: "stuck" });
    await Promise.all([ctx.inboxServer.close(), ctx.funnel.stop()]);
    expect(opened()).toHaveLength(1);
    expect(await knock(guarded)).toBe(401);
    set({ mode: "ok" });
    await vi.waitFor(async () => expect(await knock(guarded)).toBeUndefined(), 15_000);
  });

  it("keeps a port refusing everybody after solumd stops while a route opened outside Solum still leads there", async () => {
    await open(); const token = (await ok("POST", "/agents", { kind: "other", name: "Mine" })).token as string;
    set({ config: entry(443, `http://127.0.0.1:${port}`) }); await ok("PATCH", "", { enabled: false });
    expect(await knock(port)).toBe(401);
    await ctx.inboxServer.close();
    await vi.waitFor(async () => expect(await knock(port)).toBe(401), 10_000);
    expect(await knock(port, token)).toBe(401);
    set({ config: null });
    await vi.waitFor(async () => expect(await knock(port)).toBeUndefined(), 15_000);
  });

  it("does not give the port back just because Tailscale is not found while an address is set", async () => {
    await open(); await ok("PATCH", "", { url: `${FIRST}:8443` });
    vi.stubEnv("PATH", path.join(dir, "empty")); TAILSCALE_APP.path = path.join(dir, "none");
    const closed = await ok("PATCH", "", { enabled: false });
    expect(closed.door).toMatchObject({ enabled: false, open: false, held: port });
    expect(closed.tailscale.problem.text.key).toBe("Tailscale is not on this computer, so Solum cannot tell whether a public address still leads to port {port}. It keeps the port and refuses everybody there.");
    expect(await knock(port)).toBe(401);
    // Removing the address lets the port go.
    await ok("PATCH", "", { url: "" });
    expect((await ok("GET", "/funnel")).door.held).toBeUndefined(); expect(await knock(port)).toBeUndefined();
  });

  /** Tries without a pause to take a port, as another program could, until `done`. Says what came of it. */
  async function grab(done: () => boolean, at = port) {
    const seen = new Set<string>();
    // Everything else gets its turn in between.
    for (; !done(); await new Promise((resolve) => setImmediate(resolve))) seen.add(await new Promise<string>((resolve) => { const other = net.createServer().on("error", (error: NodeJS.ErrnoException) => resolve(error.code!)).listen(at, "127.0.0.1", () => other.close(() => resolve("taken"))); }));
    return [...seen];
  }
  const soon = (ms = 1_500) => { const end = Date.now() + ms; return () => Date.now() > end; };

  withPs("refuses everybody at the public target when only `tailscale` ends and the route stays", async () => {
    ctx.funnel.limits.againMs = 60_000;
    await open(); await publish(); const guarded = target()!, [program] = Object.keys(config().Foreground!); set({ mode: "stuck" });
    process.kill(Number(program), "SIGKILL");
    expect(await grab(soon(3_000), guarded)).toEqual(["EADDRINUSE"]); expect(await knock(guarded)).toBe(401); expect(ctx.funnel.status()!.state).toBe("failed");
    // No clear answer is none.
    set({ mode: "mute" }); await new Promise((resolve) => setTimeout(resolve, 1_500)); expect(await knock(guarded)).toBe(401);
    set({ mode: "ok" }); await vi.waitFor(async () => expect(await knock(guarded)).toBeUndefined(), 20_000);
  });

  it("leaves the port to nobody when solumd stops, `tailscale` is not found and an address of the user's own is set", async () => {
    await open(); const token = (await ok("POST", "/agents", { kind: "other", name: "Mine" })).token as string;
    set({ config: entry(443, `http://127.0.0.1:${port}`) }); await ok("PATCH", "", { url: FIRST });
    vi.stubEnv("PATH", path.join(dir, "empty")); await ok("PATCH", "", { enabled: false });
    expect(await knock(port, token)).toBe(401);
    const watched = grab(soon()); await ctx.inboxServer.close(); expect(await watched).toEqual(["EADDRINUSE"]);
    expect([await knock(port), await knock(port, token)]).toEqual([401, 401]);
    expect(config()).toEqual(entry(443, `http://127.0.0.1:${port}`));
    // The next solumd has it back at once, and still keeps it.
    const next = await createSolumContext({ workspaceDir: path.join(dir, "next"), port: 0 });
    try {
      next.inbox.setDoor(ctx.inbox.door()); next.inbox.setKeptPorts(ctx.inbox.keptPorts()); await next.inboxServer.start();
      expect(next.inboxServer.status()).toMatchObject({ open: false, held: port }); expect(await knock(port, token)).toBe(401);
      vi.stubEnv("PATH", bin); set({ config: null }); next.inbox.setDoor({ url: "" });
      expect(await next.inboxServer.free()).toBe(true); expect(await knock(port)).toBeUndefined(); expect(next.inbox.keptPorts()).toEqual([]);
    } finally { next.inbox.setDoor({ url: "" }); await next.inboxServer.close(); await next.funnel.stop(); next.db.close(); }
  });

  withPs.each(["https://inbox.example.com", FIRST])("leaves the port behind %s to nobody when solumd is killed, and the next solumd opens the inbox there again", async (url) => {
    const script = path.join(dir, "daemon.mjs");
    writeFileSync(script, `import { createSolumContext } from ${JSON.stringify(path.join(import.meta.dirname, "../dist/app.js"))};
      const ctx = await createSolumContext({ workspaceDir: ${JSON.stringify(path.join(dir, "other"))}, port: 0 });
      await ctx.inboxServer.change({ enabled: true, port: ${port}, url: ${JSON.stringify(url)} }); console.log("open"); setInterval(() => {}, 1000);`);
    set({ config: entry(443, `http://127.0.0.1:${port}`) });
    const daemon = spawn(process.execPath, [script], { env: { ...process.env, PATH: bin }, stdio: ["ignore", "pipe", "inherit"] });
    await new Promise((resolve) => daemon.stdout.once("data", resolve)); expect(await knock(port)).toBe(401);
    const watched = grab(soon(2_500)); daemon.kill("SIGKILL"); expect(await watched).toEqual(["EADDRINUSE"]); expect(await knock(port)).toBe(401);
    const next = await createSolumContext({ workspaceDir: path.join(dir, "other"), port: 0 });
    try {
      const { token } = next.inbox.add("other", "Mine"); expect(await knock(port, token)).toBe(401);
      // The user has approved exactly this port and address, and nothing has changed since. So it opens again by itself.
      await next.inboxServer.start(); expect(next.inboxServer.status()).toMatchObject({ open: true, url }); expect(await knock(port, token)).toBe(200); expect(await knock(port)).toBe(401);
      // Without an address there is nothing to keep it for.
      set({ config: null }); await next.inboxServer.change({ url: "" }); await next.inboxServer.close(); await vi.waitFor(async () => expect(await knock(port)).toBeUndefined(), 5_000);
    } finally { next.inbox.setDoor({ url: "" }); await next.inboxServer.close(); await next.funnel.stop(); next.db.close(); }
  });

  /** A solumd that has ended while the address of the user's own still leads to its port, and one that starts after it. */
  async function after(use: (next: SolumContext) => Promise<void>, before = async () => {}) {
    await open(); await ok("PATCH", "", { url: "https://inbox.example.com" }); await ctx.inboxServer.close();
    const next = await createSolumContext({ workspaceDir: path.join(dir, "next"), port: 0 });
    next.inbox.setDoor(ctx.inbox.door()); next.inbox.setKeptPorts(ctx.inbox.keptPorts()); expect(next.inbox.keptPorts()).toHaveLength(1);
    try { await before(); await use(next); } finally { next.inbox.setDoor({ url: "", funnel: undefined }); await next.inboxServer.free(); await next.inboxServer.close(); await next.funnel.stop(); next.db.close(); }
  }

  withPs("never lets go of the port when the next solumd takes over, and answers through the one that has it", async () => {
    await after(async (next) => {
      const { token } = next.inbox.add("other", "Mine"), taken = grab(soon(2_500)), statuses: unknown[] = [], over = soon(2_500), [holder] = holders();
      const asked = (async () => { while (!over()) { statuses.push(await knock(port, token)); await new Promise((resolve) => setTimeout(resolve, 40)); } })();
      await next.inboxServer.start(); expect(next.inboxServer.status()).toMatchObject({ open: false, port });
      await next.inboxServer.change({ enabled: true, port, url: next.inbox.door().url }); expect(next.inboxServer.status()).toMatchObject({ open: true, port }); expect(next.inboxServer.status().problem).toBeUndefined();
      await asked; expect(await taken).toEqual(["EADDRINUSE"]); expect(holders()).toEqual([holder]);
      // Refused before, answered after. Nothing in between, and never by somebody else.
      expect(statuses.lastIndexOf(401)).toBeLessThan(statuses.indexOf(200)); expect([...new Set(statuses)].sort()).toEqual([200, 401].filter((one) => statuses.includes(one))); expect(statuses.at(-1)).toBe(200);
      expect(await Promise.all(Array.from({ length: 40 }, () => knock(port, token)))).toEqual(Array(40).fill(200)); expect(await knock(port)).toBe(401);
      // And once more, through the same one.
      await next.inboxServer.close(); expect(await knock(port, token)).toBe(401); expect(holders()).toEqual([holder]);
      // Only the user knows when that address is closed, and here nobody comes back to say so.
      process.kill(Number(holder), "SIGKILL");
    });
  });

  withPs("tells nobody else at the port anything, and forgets nothing about it", async () => {
    const heard: string[] = []; let other!: net.Server;
    await after(async (next) => {
      const { secret } = next.inbox.keptPorts()[0]!;
      await next.inboxServer.start(); await new Promise((resolve) => setTimeout(resolve, 300));
      expect(heard.length).toBeGreaterThan(0); expect(heard.join("")).toMatch(/^(SOLUM-KEEPER [0-9a-f]{48}\n)+$/); expect(heard.join("")).not.toContain(secret);
      // It has the port. So the inbox is closed, says why, and what is known about the address stays.
      expect(next.inboxServer.status()).toMatchObject({ open: false, enabled: false, problem: { text: { key: "Another program has port {port} now, and a public address may still lead there. Switch that address off at once where you opened it, because Solum cannot do that. Then give your agents new tokens." } } }); expect(next.inbox.keptPorts()).toEqual([{ port, secret }]);
      await next.inboxServer.change({ enabled: false }); expect(next.inboxServer.status()).toMatchObject({ problem: { text: { key: "Another program has port {port} now, and a public address may still lead there. Switch that address off at once where you opened it, because Solum cannot do that. Then give your agents new tokens." } } }); expect(next.inbox.keptPorts()).toEqual([{ port, secret }]);
      await next.inboxServer.close(); expect(next.inbox.keptPorts()).toEqual([{ port, secret }]);
      await new Promise((resolve) => other.close(resolve));
    }, async () => {
      for (const pid of holders()) process.kill(Number(pid), "SIGKILL");
      other = net.createServer((socket) => socket.on("error", () => {}).on("data", (data) => { heard.push(data.toString("latin1")); socket.end("0123456789abcdef0123456789abcdef0123456789abcdef " + "0".repeat(64) + "\nok\n"); }));
      await vi.waitFor(() => new Promise<void>((resolve, reject) => other.once("error", reject).listen(port, "127.0.0.1", resolve)));
    });
  });

  withPs("has the port again when somebody ends what holds it, and closes the inbox when that cannot be started", async () => {
    await after(async (next) => {
      const { token } = next.inbox.add("other", "Mine"); await next.inboxServer.start(); expect(next.inboxServer.status()).toMatchObject({ open: false });
      await next.inboxServer.change({ enabled: true, port, url: next.inbox.door().url }); const [first] = holders();
      process.kill(Number(first), "SIGKILL"); await vi.waitFor(async () => { expect(await knock(port, token)).toBe(200); expect(holders()).toHaveLength(1); expect(holders()).not.toEqual([first]); }, 10_000);
      const { execPath } = process, [second] = holders();
      try {
        process.execPath = path.join(dir, "nothing"); process.kill(Number(second), "SIGKILL");
        await vi.waitFor(() => expect(next.inboxServer.status()).toMatchObject({ open: false, held: port, problem: { text: { key: expect.stringContaining("could not start the small program") } } }), 10_000); expect(await knock(port, token)).toBe(401);
      } finally { process.execPath = execPath; }
      await next.inboxServer.change({ enabled: true, port, url: next.inbox.door().url }); expect(next.inboxServer.status()).toMatchObject({ open: true }); expect(await knock(port, token)).toBe(200);
    });
  });

  /** Without the program that keeps a port, as when Node.js was moved or the computer starts nothing more. */
  async function withoutKeepers(work: () => Promise<void>) {
    const { execPath } = process;
    try { process.execPath = path.join(dir, "nothing"); await work(); } finally { process.execPath = execPath; }
  }
  const OWN = "https://inbox.example.com";

  withPs("has the port kept as soon as an address of the user's own is saved, also when only the address changes", async () => {
    await open(); expect(holders()).toEqual([]);
    await ok("PATCH", "", { url: OWN }); expect(ctx.inbox.keptPorts()).toEqual([{ port, secret: expect.any(String) }]); const kept = holders(); expect(kept).toHaveLength(1);
    await ok("PATCH", "", { url: "https://other.example.com" }); expect(holders()).toEqual(kept);
    const watched = grab(soon()); await ctx.inboxServer.close(); expect(await watched).toEqual(["EADDRINUSE"]); expect(await knock(port)).toBe(401);
    for (const pid of holders()) process.kill(Number(pid), "SIGKILL");
  });

  withPs("takes no address while the port cannot be kept, and leaves everything as it was", async () => {
    const token = (await ok("POST", "/agents", { kind: "other", name: "Mine" })).token as string, another = await freePort();
    await withoutKeepers(async () => {
      expect(await app("PATCH", "", { enabled: true, port, url: OWN })).toMatchObject({ status: 400, data: { text: { key: expect.stringContaining("so nothing was changed") } } });
      expect(ctx.inboxServer.status()).toMatchObject({ enabled: false, open: false, url: "" }); expect(await knock(port, token)).toBeUndefined(); expect(ctx.inbox.keptPorts()).toEqual([]);
      await open();
      expect((await app("PATCH", "", { url: OWN })).status).toBe(400);
      expect(ctx.inboxServer.status()).toMatchObject({ enabled: true, open: true, url: "" }); expect(ctx.inboxServer.status().problem).toBeUndefined(); expect(await knock(port, token)).toBe(200);
    });
    // And one that has a keeper goes on there when the other port gets none.
    await ok("PATCH", "", { url: OWN });
    await withoutKeepers(async () => { expect((await app("PATCH", "", { port: another })).status).toBe(400); });
    expect(ctx.inboxServer.status()).toMatchObject({ open: true, port, url: OWN }); expect([await knock(port, token), await knock(another, token)]).toEqual([200, undefined]); expect(holders()).toHaveLength(1);
  });

  withPs("does not end before somebody else keeps the port of an address", async () => {
    await open(); await ok("PATCH", "", { url: OWN }); let ended = false, closing!: Promise<void>;
    await withoutKeepers(async () => {
      process.kill(Number(holders()[0]), "SIGKILL"); await vi.waitFor(() => expect(ctx.inboxServer.status().open).toBe(false), 10_000);
      const watched = grab(soon(2_000)); closing = ctx.inboxServer.close().then(() => { ended = true; }); expect(await watched).toEqual(["EADDRINUSE"]);
      expect([ended, ctx.inboxServer.mustStay, await knock(port)]).toEqual([false, true, 401]);
    });
    const watched = grab(soon(6_000)); await closing; expect(ctx.inboxServer.mustStay).toBe(false); expect(await knock(port)).toBe(401); expect(await watched).toEqual(["EADDRINUSE"]);
    for (const pid of holders()) process.kill(Number(pid), "SIGKILL");
  }, 30_000);

  withPs("does not end while the program that keeps the port has not said yet that it has it", async () => {
    await open(); await ok("PATCH", "", { url: OWN }); expect(ctx.inboxServer.mustStay).toBe(false);
    // One that starts and never answers. It is given up after five seconds, and solumd would be gone after three.
    const mute = path.join(dir, "mute"), { execPath } = process; writeFileSync(mute, "#!/bin/sh\nexec /bin/sleep 60\n"); runnable(mute);
    let closing!: Promise<void>; const seen: boolean[] = [];
    try {
      process.execPath = mute; process.kill(Number(holders()[0]), "SIGKILL"); await vi.waitFor(() => expect(holders()).toEqual([]));
      closing = ctx.inboxServer.close(); const over = soon(4_000);
      while (!over()) { seen.push(ctx.inboxServer.mustStay); await new Promise((resolve) => setTimeout(resolve, 50)); }
      expect([...new Set(seen)]).toEqual([true]); expect(await knock(port)).toBe(401);
    } finally { process.execPath = execPath; }
    const watched = grab(soon(7_000)); await closing; expect(ctx.inboxServer.mustStay).toBe(false); expect(await watched).toEqual(["EADDRINUSE"]); expect(await knock(port)).toBe(401);
    for (const pid of holders()) process.kill(Number(pid), "SIGKILL");
  }, 40_000);

  withPs("asks the program that keeps the port whether it is there before solumd ends", async () => {
    await open(); await ok("PATCH", "", { url: OWN }); const [first] = holders();
    // solumd has not heard of that yet when it closes.
    process.kill(Number(first), "SIGKILL"); const watched = grab(soon(3_000)); await ctx.inboxServer.close();
    expect(await watched).toEqual(["EADDRINUSE"]); expect(await knock(port)).toBe(401); expect(holders()).toHaveLength(1); expect(holders()).not.toEqual([first]);
    for (const pid of holders()) process.kill(Number(pid), "SIGKILL");
  });

  withPs.each(["right before", "while"])("takes the port again itself when the only program that has it ends %s solumd closes", async (when) => {
    await after(async (next) => {
      await next.inboxServer.start(); const [first] = holders(); let closing!: Promise<void>;
      if (when === "right before") { process.kill(Number(first), "SIGKILL"); closing = next.inboxServer.close(); }
      // The one that comes after it gets no answer either, so that there is time in between.
      else { process.kill(Number(first), "SIGSTOP"); closing = next.inboxServer.close(); await new Promise((resolve) => setTimeout(resolve, 100)); process.kill(Number(first), "SIGKILL"); }
      // Nobody can have it in the moment of that end. From then on it is solumd, and then the next keeper.
      await vi.waitFor(async () => expect(await knock(port)).toBe(401), 700);
      const watched = grab(soon(3_000)); await closing; expect(await watched).toEqual(["EADDRINUSE"]); expect(next.inboxServer.mustStay).toBe(false);
      expect(await knock(port)).toBe(401); expect(holders()).toHaveLength(1); expect(holders()).not.toEqual([first]); expect(next.inbox.keptPorts()).toHaveLength(1);
      for (const pid of holders()) process.kill(Number(pid), "SIGKILL");
    });
  });

  withPs("does not say that a port is kept which another program has taken in that moment", async () => {
    await after(async (next) => {
      await next.inboxServer.start(); const [first] = holders(), { secret } = next.inbox.keptPorts()[0]!; const other = net.createServer((socket) => socket.destroy());
      const listen = vi.spyOn(next.inboxServer as unknown as { bind(server: unknown, port: number): Promise<void> }, "bind").mockImplementation(async () => { await vi.waitFor(() => new Promise<void>((resolve, reject) => other.once("error", reject).listen(port, "127.0.0.1", resolve))); throw new Error("EADDRINUSE"); });
      process.kill(Number(first), "SIGKILL"); await next.inboxServer.close(); listen.mockRestore();
      // solumd cannot keep what somebody else has. What it knows about it stays, and the next one says so.
      expect(next.inbox.keptPorts()).toEqual([{ port, secret }]); expect(next.inboxServer.status()).toMatchObject({ open: false, problem: { text: { key: "Another program has port {port} now, and a public address may still lead there. Switch that address off at once where you opened it, because Solum cannot do that. Then give your agents new tokens." } } }); expect(holders()).toEqual([]);
      await new Promise((resolve) => other.close(resolve));
    });
  });

  withPs("has the port kept for an address that is saved while the inbox is closed", async () => {
    await ok("PATCH", "", { port }); const { token } = ctx.inbox.add("other", "Mine");
    await withoutKeepers(async () => {
      expect((await app("PATCH", "", { url: OWN })).status).toBe(400);
      expect(ctx.inboxServer.status()).toMatchObject({ enabled: false, open: false, url: "" }); expect(await knock(port)).toBeUndefined();
    });
    await ok("PATCH", "", { url: OWN }); expect(ctx.inboxServer.status()).toMatchObject({ enabled: false, open: false, url: OWN, held: port });
    expect(ctx.inbox.keptPorts()).toHaveLength(1); expect(holders()).toHaveLength(1); expect(await knock(port, token)).toBe(401);
    // The same one goes on when the inbox is opened and closed.
    const kept = holders(); await open(); expect(await knock(port, token)).toBe(200); await ok("PATCH", "", { enabled: false }); expect(await knock(port, token)).toBe(401); expect(holders()).toEqual(kept);
    const watched = grab(soon()); await ctx.inboxServer.close(); expect(await watched).toEqual(["EADDRINUSE"]); expect(await knock(port, token)).toBe(401);
    for (const pid of holders()) process.kill(Number(pid), "SIGKILL");
  });

  withPs("has it kept from the start when such an address was saved before, and gives it back with the address", async () => {
    ctx.inbox.setDoor({ enabled: false, port, url: OWN }); await ctx.inboxServer.start();
    expect(ctx.inboxServer.status()).toMatchObject({ open: false, held: port }); expect(ctx.inbox.keptPorts()).toHaveLength(1); expect(await knock(port)).toBe(401);
    await ok("PATCH", "", { url: "" }); expect(await knock(port)).toBeUndefined(); expect(ctx.inbox.keptPorts()).toEqual([]);
    const other = net.createServer(); await vi.waitFor(() => new Promise<void>((resolve, reject) => other.once("error", reject).listen(port, "127.0.0.1", resolve)));
    try { const refused = await app("PATCH", "", { url: OWN }); expect(refused).toMatchObject({ status: 400, data: { text: { key: "Another program uses port {port}. Choose another one." } } }); expect(ctx.inboxServer.status().url).toBe(""); }
    finally { await new Promise((resolve) => other.close(resolve)); }
  });

  withPs("takes an address away also when another program has the port", async () => {
    const other = net.createServer((socket) => socket.destroy()); await new Promise<void>((resolve) => other.listen(port, "127.0.0.1", resolve));
    try {
      ctx.inbox.setDoor({ enabled: true, port, url: OWN }); await ctx.inboxServer.start();
      // Nothing opens by itself after a start: the port is somebody else's, and the open inbox of before stays closed.
      expect(ctx.inboxServer.status()).toMatchObject({ enabled: false, open: false, url: OWN, problem: { text: { key: "Another program uses port {port}. Choose another one." } } });
      await ok("PATCH", "", { url: "" }); expect(ctx.inboxServer.status()).toMatchObject({ enabled: false, open: false, url: "" }); expect(ctx.inboxServer.status().problem).toBeUndefined();
    } finally { await new Promise((resolve) => other.close(resolve)); }
  });

  withPs("takes only 64 small hex digits for a proof, and goes on after anything else", async () => {
    await open(); await ok("PATCH", "", { url: OWN }); await ctx.inboxServer.close(); const [holder] = holders();
    for (const given of ["é".repeat(64), "\u0100".repeat(64), "A".repeat(64), "0".repeat(63), "0".repeat(65), "0".repeat(64), "", " "]) {
      const socket = net.connect(port, "127.0.0.1").on("error", () => {}), ended = new Promise((resolve) => socket.on("close", resolve));
      socket.write(`SOLUM-KEEPER ${"0".repeat(48)}\n`); await new Promise((resolve) => socket.once("data", resolve)); socket.resume();
      socket.write(`owner ${given}\n`, "latin1"); await ended;
    }
    expect(holders()).toEqual([holder]); expect(await knock(port)).toBe(401);
    process.kill(Number(holder), "SIGKILL");
  });

  withPs("lets go of a port by itself when Tailscale says that the address of the user's own is gone", async () => {
    await open(); set({ config: entry(443, `http://127.0.0.1:${port}`) }); await ok("PATCH", "", { url: FIRST });
    await ctx.inboxServer.close(); expect(await knock(port)).toBe(401);
    set({ config: null }); await vi.waitFor(async () => expect(await knock(port)).toBeUndefined(), 20_000);
  });
});

describe("whether the address reaches this computer", () => {
  let keys: string, ca: string, web: https.Server, answer: http.RequestListener, asked: { host?: string; url?: string; name?: string | false | null }[];
  beforeAll(async () => {
    keys = await mkdtemp(path.join(os.tmpdir(), "solum-keys-"));
    writeFileSync(path.join(keys, "c"), `[req]\ndistinguished_name=d\nx509_extensions=e\nprompt=no\n[d]\nCN=${HOST}\n[e]\nsubjectAltName=DNS:${HOST}\nbasicConstraints=critical,CA:true\n`);
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-config", "c", "-keyout", "key", "-out", "cert"], { cwd: keys, stdio: "ignore", timeout: 100_000 });
    ca = readFileSync(path.join(keys, "cert"), "utf8");
    // Windows looks through a program before it first runs, and that has taken more than half a minute.
  }, 120_000);
  afterAll(() => rm(keys, { recursive: true, force: true, maxRetries: 10 }));
  beforeEach(async () => {
    asked = [];
    // Passes everything on to the inbox, as a tunnel does.
    answer = (req, res) => { req.pipe(http.request({ host: "127.0.0.1", port, method: req.method, path: req.url, headers: req.headers, agent: false }, (from) => { res.writeHead(from.statusCode!, from.headers); from.pipe(res); }).on("error", () => { res.writeHead(502); res.end(); })); };
    web = https.createServer({ key: readFileSync(path.join(keys, "key")), cert: ca }, (req, res) => { asked.push({ host: req.headers.host, url: req.url, name: (req.socket as import("node:tls").TLSSocket).servername }); answer(req, res); });
    await new Promise<void>((resolve) => web.listen(0, "127.0.0.1", resolve));
    await open(); await ok("PATCH", "", { url: `${FIRST}:8443` });
    use(["8.8.4.4"]);
  });
  afterEach(async () => { web.closeAllConnections(); await new Promise((resolve) => web.close(resolve)); });
  const dialed: [string, number][] = [];
  const use = (addresses: string[] | Error, more: object = {}) => {
    dialed.length = 0;
    ctx.inboxServer.network = { ca, eachMs: 2_500, allMs: 4_000, resolve: async (name) => { expect(name).toBe(HOST); if (addresses instanceof Error) throw addresses; return addresses; }, dial: (address, wanted) => { dialed.push([address, wanted]); return { host: "127.0.0.1", port: (web.address() as net.AddressInfo).port }; }, ...more };
  };
  const check = async () => (await ok("POST", "/check")).door.check?.result;

  it("knows its own request when it comes in, and shows a stranger nothing", async () => {
    const heard: string[] = [], seen: unknown[] = [];
    const pass = answer;
    answer = (req, res) => { heard.push(req.headers.authorization!); const end = res.writeHead.bind(res); res.writeHead = ((status: number, headers: object) => { seen.push([status, { ...headers, date: "" }]); return end(status, headers as http.OutgoingHttpHeaders); }) as typeof res.writeHead; pass(req, res); };
    expect(await check()).toBe("reaches");
    expect(asked).toEqual([{ host: `${HOST}:8443`, url: "/v1/inbox/count", name: HOST }]); expect(dialed).toEqual([["8.8.4.4", 8443]]);
    expect((await ok("GET", "")).door).toMatchObject({ refused: 0, check: { result: "reaches" } });
    // A stranger, and the value from before, get the very same answer, and those count.
    for (const Authorization of ["Bearer " + "wrong".repeat(8), heard[0]!]) {
      const reply = await new Promise<http.IncomingMessage>((resolve) => http.get({ host: "127.0.0.1", port, path: "/v1/inbox/count", headers: { Authorization } }, resolve)); reply.resume();
      expect([reply.statusCode, { ...reply.headers, date: "" }]).toEqual(seen[0]);
    }
    expect((await ok("GET", "")).door.refused).toBe(2);
    expect(JSON.stringify([await ok("GET", ""), await (await fetch(`http://127.0.0.1:${ctx.port}/api/security`)).json()])).not.toContain(heard[0]!.slice(7));
    // It says nothing about another address or a closed inbox.
    expect((await ok("PATCH", "", { url: `${FIRST}` })).door.check).toBeUndefined();
    await ok("PATCH", "", { enabled: false }); expect((await app("POST", "/check")).data.text.key).toBe("The inbox is not open, so nothing can reach it.");
  });

  it("does not take something else for the inbox", async () => {
    answer = (_, res) => { res.writeHead(200); res.end("hello"); }; expect(await check()).toBe("other");
    answer = (_, res) => { res.writeHead(401, { "WWW-Authenticate": "Bearer" }); res.end(); }; expect(await check()).toBe("other");
    answer = (_, res) => { res.writeHead(302, { Location: `https://${HOST}:8443/again` }); res.end(); }; asked.length = 0; expect(await check()).toBe("other"); expect(asked).toHaveLength(1);
    answer = (_, res) => { res.writeHead(401); const more = setInterval(() => res.write("x".repeat(65_536)), 1); res.on("close", () => clearInterval(more)); }; expect(await check()).toBe("other");
  });

  it("connects to no address that is only good at home or in the tailnet", async () => {
    for (const address of ["100.101.102.103", "127.0.0.1", "192.168.1.5", "10.1.2.3", "172.20.0.1", "169.254.1.1", "0.0.0.0", "::1", "::ffff:127.0.0.1", "fd7a:115c:a1e0::1", "fe80::1"]) { use([address]); expect(await check(), address).toBe("not_public"); expect(dialed).toEqual([]); }
    use([]); expect(await check()).toBe("not_public");
    use(["100.101.102.103", "2607:f8b0::1"]); expect(await check()).toBe("reaches"); expect(dialed).toEqual([["2607:f8b0::1", 8443]]);
  });

  it("tells no answer, a bad certificate and no name server apart, and always ends", async () => {
    use(["8.8.4.4"], { ca: undefined }); expect(await check()).toBe("certificate"); expect(asked).toEqual([]);
    await ok("PATCH", "", { url: "https://other.tail1234.ts.net" }); use(["8.8.4.4"], { resolve: async () => ["8.8.4.4"] }); expect(await check()).toBe("certificate");
    await ok("PATCH", "", { url: FIRST });
    use(new Error("offline")); expect(await check()).toBe("no_dns");
    use([], { resolve: () => new Promise(() => {}) }); expect(await check()).toBe("no_dns");
    use(["8.8.4.4"]); answer = () => {}; expect(await check()).toBe("no_answer");
    const gone = await freePort(); use(["8.8.4.4", "8.8.8.8"], { dial: () => ({ host: "127.0.0.1", port: gone }) }); expect(await check()).toBe("no_answer");
  });
});
