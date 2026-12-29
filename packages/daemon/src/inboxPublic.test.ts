import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { TAILSCALE_APP } from "@solum/core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

// Each look starts a program, and a busy computer needs its time for that.
vi.setConfig({ testTimeout: 60_000 });

let dir: string, bin: string, ctx: SolumContext, server: http.Server, port: number;
const HOST = "my-mac.tail1234.ts.net", FIRST = `https://${HOST}`;
const freePort = () => new Promise<number>((resolve) => { const probe = net.createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as net.AddressInfo; probe.close(() => resolve(port)); }); });

/** A made-up `tailscale` that keeps what it serves in a file. `mode` is how `funnel --bg` goes. */
const PROGRAM = `
const fs = require("node:fs"), file = __dirname + "/state.json", args = process.argv.slice(2);
fs.appendFileSync(__dirname + "/calls", args.join(" ") + "\\n");
const state = JSON.parse(fs.readFileSync(file, "utf8")), config = state.config ?? {}, mode = state.mode ?? "ok";
const save = () => fs.writeFileSync(file, JSON.stringify(state));
const hang = () => setInterval(() => {}, 1000);
if (args[0] === "status") { console.log(JSON.stringify({ BackendState: state.backend ?? "Running", Self: { DNSName: state.name ?? "${HOST}." } })); if (state.backend === "Stopped") process.exit(1); }
else if (args[1] === "status") { if (mode === "mute") { console.error("no"); process.exit(1); } console.log(JSON.stringify(state.config ?? null)); }
else {
  const port = /--https=(\\d+)/.exec(args.join(" "))[1], key = "${HOST}:" + port;
  if (args.at(-1) === "off") {
    if (mode === "stuck") { console.error("Access denied: serve config denied"); process.exit(1); }
    for (const part of ["TCP", "Web", "AllowFunnel"]) delete config[part]?.[part === "TCP" ? port : key];
    save();
  } else if (mode === "approve") { console.log("\\nFunnel is not enabled on your tailnet.\\nTo enable, visit:\\n\\n         " + (state.link ?? "https://login.tailscale.com/f/funnel?node=abc123") + "\\n"); hang(); }
  else if (mode === "hang") hang();
  else if (mode === "deny") { console.error("Access denied: run it as root, or see https://evil.example/fix"); process.exit(1); }
  else if (mode === "lie") console.log("Available on the internet:\\n\\nhttps://evil.example/\\n");
  else setTimeout(() => {
    state.config = { ...config, TCP: { ...config.TCP, [port]: { HTTPS: true } }, Web: { ...config.Web, [key]: { Handlers: { "/": { Proxy: "http://127.0.0.1:" + args.at(-1) } } } }, AllowFunnel: { ...config.AllowFunnel, [key]: true } };
    save(); console.log("Available on the internet:\\n\\nhttps://" + key + "/");
  }, state.slow ?? 0);
}`;
type Config = { TCP?: object; Web?: Record<string, unknown>; AllowFunnel?: Record<string, boolean>; Foreground?: object };
const set = (state: { backend?: string; name?: string; mode?: string; link?: string; slow?: number; config?: Config | null }) => writeFileSync(path.join(bin, "state.json"), JSON.stringify({ ...existsSync(path.join(bin, "state.json")) && JSON.parse(readFileSync(path.join(bin, "state.json"), "utf8")), ...state }));
const config = (): Config => JSON.parse(readFileSync(path.join(bin, "state.json"), "utf8")).config ?? {};
const calls = () => existsSync(path.join(bin, "calls")) ? readFileSync(path.join(bin, "calls"), "utf8").trim().split("\n") : [];
const acts = () => calls().filter((call) => !call.includes("status"));
const entry = (https: number, proxy: string, { funnel = true, more = {} } = {}): Config => ({ TCP: { [https]: { HTTPS: true } }, Web: { [`${HOST}:${https}`]: { Handlers: { "/": { Proxy: proxy }, ...more } } }, ...(funnel && { AllowFunnel: { [`${HOST}:${https}`]: true } }) });
const both = (...all: Config[]): Config => ({ TCP: Object.assign({}, ...all.map((one) => one.TCP)), Web: Object.assign({}, ...all.map((one) => one.Web)), AllowFunnel: Object.assign({}, ...all.map((one) => one.AllowFunnel)) });

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "solum-public-")); bin = path.join(dir, "bin");
  await mkdir(bin);
  writeFileSync(path.join(bin, "tailscale"), `#!${process.execPath}\n${PROGRAM}`); await chmod(path.join(bin, "tailscale"), 0o755);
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
  vi.unstubAllEnvs(); vi.restoreAllMocks();
  await ctx.inboxServer.close(); await ctx.funnel.stop();
  server.closeAllConnections(); await new Promise((resolve) => server.close(resolve));
  ctx.db.close(); await rm(dir, { recursive: true, force: true });
});

async function app(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/inbox${route}`, { method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1" }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: response.status, data: await response.json() as any };
}
const ok = async (...args: Parameters<typeof app>) => { const { status, data } = await app(...args); expect(status, JSON.stringify(data)).toBe(200); return data; };
const open = () => ok("PATCH", "", { enabled: true, port });
const publish = (address = FIRST) => ok("POST", "/funnel", { address });

describe("a public address with Tailscale Funnel", () => {
  it("opens it to the inbox after a yes, says so in the log, and closes it with the inbox", async () => {
    await open();
    expect((await ok("GET", "/funnel")).tailscale).toMatchObject({ state: "ready", address: FIRST });
    expect(acts()).toEqual([]);
    const { door, tailscale } = await publish();
    expect(tailscale).toMatchObject({ state: "open", address: FIRST, command: "tailscale funnel --https=443 off" });
    expect(door).toMatchObject({ url: FIRST, funnel: { https: 443, port, address: FIRST } });
    expect(config()).toEqual(entry(443, `http://127.0.0.1:${port}`));
    // Again changes nothing.
    await publish(); expect(acts()).toEqual([`funnel --bg --https=443 ${port}`]);
    const { audit } = await (await fetch(`http://127.0.0.1:${ctx.port}/api/security`)).json() as any;
    expect(audit.map(({ target }: { target: string }) => target)).toContain(`open the public address ${FIRST} to the inbox for agents with Tailscale Funnel`);
    const closed = await ok("PATCH", "", { enabled: false });
    expect(closed.door).toMatchObject({ enabled: false, open: false, url: "" }); expect(closed.door.funnel).toBeUndefined(); expect(closed.tailscale).toBeUndefined();
    expect(config().AllowFunnel).toEqual({});
    // Opening the inbox again makes nothing public.
    await open(); expect(acts()).toHaveLength(2);
  });

  it("takes the address down too when the inbox is taken back in the list of all permissions", async () => {
    await open(); await publish();
    const at = `http://127.0.0.1:${ctx.port}/api/permissions`, { permissions } = await (await fetch(at)).json() as { permissions: { id: string; revision: string }[] };
    const { id, revision } = permissions.find(({ id }) => id === "inbox")!;
    const answer = await fetch(`${at}/revoke`, { method: "POST", headers: { "Content-Type": "application/json", "X-Solum-Request": "1" }, body: JSON.stringify({ items: [{ id, revision }] }) });
    expect(answer.status).toBe(200);
    expect(ctx.inbox.door()).toMatchObject({ enabled: false, url: "" }); expect(ctx.inbox.door().funnel).toBeUndefined(); expect(config().AllowFunnel).toEqual({});
  });

  it("opens nothing while the inbox does not listen, also when another program has its port", async () => {
    expect((await app("POST", "/funnel", { address: FIRST })).data.text.key).toBe("The inbox is not open, so it gets no public address.");
    const taken = net.createServer().listen(port, "127.0.0.1"); await new Promise((resolve) => taken.on("listening", resolve));
    ctx.inbox.setDoor({ enabled: true, port }); await ctx.inboxServer.start();
    expect((await app("POST", "/funnel", { address: FIRST })).status).toBeGreaterThanOrEqual(400);
    expect(calls()).toEqual([]);
    await new Promise((resolve) => taken.close(resolve));
  });

  it("says truly why it cannot", async () => {
    await open();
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
    expect(lied.tailscale.problem.text.key).toBe("Tailscale says that it is done, but the address does not lead to the inbox.");
    expect(JSON.stringify([denied, lied])).not.toContain("evil.example"); expect(lied.door.url).toBe("");
    vi.stubEnv("PATH", dir); expect((await publish()).tailscale).toMatchObject({ state: "missing" });
    // The one in the Mac app is on no PATH, and a terminal needs its whole path.
    TAILSCALE_APP.path = path.join(bin, "tailscale"); set({ mode: "ok" });
    expect((await publish()).tailscale).toMatchObject({ state: "open", command: `${TAILSCALE_APP.path} funnel --https=443 off` });
  });

  it("shows the page of Tailscale for the approval, waits for nobody, and shows no other page", async () => {
    await open(); set({ mode: "approve" });
    const began = Date.now(), { tailscale, door } = await publish();
    expect(tailscale).toMatchObject({ state: "needs_approval", link: "https://login.tailscale.com/f/funnel?node=abc123" });
    expect(Date.now() - began).toBeLessThan(20_000); expect(door.funnel).toBeUndefined();
    set({ mode: "ok" }); expect((await publish()).tailscale.state).toBe("open");
    await ok("DELETE", "/funnel");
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
      expect((await publish(`${FIRST}:8443`)).door).toMatchObject({ url: `${FIRST}:8443`, funnel: { https: 8443 } });
      expect(config()).toMatchObject(other);
      await ok("DELETE", "/funnel");
      expect(Object.keys(config().AllowFunnel ?? {})).toEqual(Object.keys(other.AllowFunnel ?? {})); expect(config()).toMatchObject(other);
    }
    // Taken between the look and the yes.
    set({ config: null }); await ok("GET", "/funnel"); set({ config: entry(443, "http://127.0.0.1:3000") });
    const before = acts().length, { tailscale } = await publish();
    expect(tailscale).toMatchObject({ state: "ready", address: `${FIRST}:8443`, problem: { text: { key: "The address would be another one now. Look at it and say yes again." } } });
    set({ config: both(entry(443, "http://127.0.0.1:1"), entry(8443, "http://127.0.0.1:2"), entry(10000, "http://127.0.0.1:3")) });
    expect((await publish()).tailscale.problem.text.key).toMatch(/all three ports/);
    expect(acts()).toHaveLength(before);
  });

  it("uses one that the user has opened, and leaves it when the inbox closes", async () => {
    await open(); set({ config: entry(8443, `http://127.0.0.1:${port}`) });
    const { tailscale, door } = await publish();
    expect(tailscale).toMatchObject({ state: "by_hand", address: `${FIRST}:8443`, command: "tailscale funnel --https=8443 off" });
    expect(door).toMatchObject({ url: `${FIRST}:8443` }); expect(door.funnel).toBeUndefined();
    await ok("PATCH", "", { enabled: false });
    expect(acts()).toEqual([]); expect(config()).toEqual(entry(8443, `http://127.0.0.1:${port}`));
  });

  it("leaves what leads elsewhere by now, and says when it could not switch it off", async () => {
    await open(); await publish();
    set({ config: entry(443, "http://127.0.0.1:3000") });
    expect((await ok("PATCH", "", { enabled: false })).door.funnel).toBeUndefined();
    expect(config()).toEqual(entry(443, "http://127.0.0.1:3000")); expect(acts()).toHaveLength(1);
    set({ config: null }); await open(); await publish(); set({ mode: "stuck" });
    const stays = await ok("PATCH", "", { enabled: false });
    expect(stays.door).toMatchObject({ enabled: false, open: false, funnel: { https: 443, port } });
    expect(stays.tailscale).toMatchObject({ state: "failed", command: "tailscale funnel --https=443 off", problem: { text: { params: { reason: "Access denied: serve config denied" } } } });
    vi.stubEnv("PATH", dir); expect((await ok("DELETE", "/funnel")).tailscale.problem.text.key).toMatch(/was not found/);
    vi.stubEnv("PATH", bin); set({ mode: "ok" });
    expect((await ok("DELETE", "/funnel")).door.funnel).toBeUndefined(); expect(config().AllowFunnel).toEqual({});
  });

  it("takes two presses at once and a close in the middle", async () => {
    await open(); set({ slow: 200 });
    const [one, two] = await Promise.all([publish(), publish()]);
    expect([one.tailscale.state, two.tailscale.state]).toEqual(["open", "open"]); expect(acts()).toHaveLength(1);
    await ok("DELETE", "/funnel");
    const opening = publish(); await vi.waitFor(() => expect(acts()).toHaveLength(3), 30_000);
    const closed = await ok("PATCH", "", { enabled: false }); await opening;
    expect(closed.door).toMatchObject({ enabled: false, url: "" }); expect((await ok("GET", "")).door.funnel).toBeUndefined(); expect(config().AllowFunnel).toEqual({});
  });

  it("goes along with the inbox to another port", async () => {
    await open(); await publish(); const old = port; port = await freePort();
    expect((await ok("PATCH", "", { port })).door).toMatchObject({ url: FIRST, funnel: { https: 443, port, address: FIRST } });
    expect(config()).toEqual(entry(443, `http://127.0.0.1:${port}`));
    // When the old one stays, Solum still knows of it.
    set({ mode: "stuck" }); const before = port; port = await freePort();
    expect((await ok("PATCH", "", { port })).door.funnel).toMatchObject({ port: before });
    expect((await publish()).door.funnel).toMatchObject({ port: before });
    set({ mode: "ok" }); expect((await publish()).door.funnel).toMatchObject({ port }); expect(old).not.toBe(port);
    expect(config()).toEqual(entry(443, `http://127.0.0.1:${port}`));
  });

  it("changes nothing when solumd stops and starts, also in the middle of opening", async () => {
    await open(); await publish(); const before = calls().length;
    await ctx.inboxServer.close(); await ctx.funnel.stop();
    const next = await createSolumContext({ workspaceDir: path.join(dir, "workspace"), port: 0 });
    try {
      await next.inboxServer.start();
      expect(next.inbox.door()).toMatchObject({ enabled: true, url: FIRST, funnel: { https: 443, port } }); expect(calls()).toHaveLength(before);
      await next.funnel.close(); set({ mode: "hang" });
      const opening = next.funnel.open(FIRST); await vi.waitFor(() => expect(acts()).toHaveLength(3), 30_000);
      await next.funnel.stop(); await opening;
      // Nobody could look any more, so it is remembered as possibly open.
      expect(next.inbox.door().funnel).toMatchObject({ https: 443, port });
    } finally { await next.inboxServer.close(); await next.funnel.stop(); next.db.close(); }
  });
});

describe("whether the address reaches this computer", () => {
  let keys: string, ca: string, web: https.Server, answer: http.RequestListener, asked: { host?: string; url?: string; name?: string | false | null }[];
  beforeAll(async () => {
    keys = await mkdtemp(path.join(os.tmpdir(), "solum-keys-"));
    writeFileSync(path.join(keys, "c"), `[req]\ndistinguished_name=d\nx509_extensions=e\nprompt=no\n[d]\nCN=${HOST}\n[e]\nsubjectAltName=DNS:${HOST}\nbasicConstraints=critical,CA:true\n`);
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-config", "c", "-keyout", "key", "-out", "cert"], { cwd: keys, stdio: "ignore" });
    ca = readFileSync(path.join(keys, "cert"), "utf8");
  });
  afterAll(() => rm(keys, { recursive: true, force: true }));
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
