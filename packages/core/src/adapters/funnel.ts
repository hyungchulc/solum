import { spawn, type ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { startProgram } from "../startProgram.js";
import { textOf, told, type SolumText } from "../texts.js";
import type { AgentInbox } from "./agentInbox.js";
import { DENY, ROUTES } from "./portKeeper.js";
import { findTailscale, readTailscale, TAILSCALE_APP } from "./tunnels.js";

/** The only ones that Funnel has. The first one needs no number in the address. */
export const FUNNEL_PORTS = [443, 8443, 10000] as const;
const MARGIN = 64 * 1024, CONFIG = 8 * 1024 * 1024;

export interface FunnelLook {
  /**
   * What was seen at `at`. "ready" is nothing open yet, and `address` is the one that it would get. "by_hand" leads to the inbox too, but
   * Solum did not open it and does not close it or take it over.
   */
  state: "missing" | "signed_out" | "stopped" | "ready" | "needs_approval" | "open" | "by_hand" | "failed";
  at: string;
  address?: string;
  /** The page of Tailscale where the user allows Funnel. */
  link?: string;
  /** Switches one that Solum did not open off in a terminal. */
  command?: string;
  problem?: { error: string; text?: SolumText };
}
type Seen = Omit<FunnelLook, "at">;

interface ServeConfig { TCP?: Record<string, { TCPForward?: string }>; Web?: Record<string, { Handlers?: Record<string, Record<string, unknown>> }>; AllowFunnel?: Record<string, boolean>; Foreground?: Record<string, ServeConfig> }
interface Ran { failed: boolean; stdout: string; stderr: string }
/** The address while it is open. It is there for as long as `child` runs. */
interface Live { child: ChildProcess; https: number; port: number; guardPort: number; address: string; host: string; before: string[]; said: string; ended: boolean; end: Promise<void> }

/**
 * The small program that owns the port Tailscale leads to. While solumd runs it passes requests on to the inbox. When solumd is told to stop,
 * or is gone (the pipe closes, also after a crash), or `tailscale` ends by itself, it lets nobody in and answers 401 itself. It ends `tailscale`,
 * waits until that has really ended, so that it cannot open anything any more, and keeps the port until Tailscale no longer says that anything
 * public leads there. So the address never points to a free port that another program could take.
 */
const GUARD = `
const { spawn } = require("node:child_process"), http = require("node:http");
const [program, httpsArg, inboxPort] = process.argv.slice(1);
${DENY}${ROUTES}
process.stdout.on("error", () => {}); process.stderr.on("error", () => {});
let child, ending = false;
const sockets = new Set();
const server = http.createServer((req, res) => {
  if (ending) return deny(req, res);
  const up = http.request({ host: "127.0.0.1", port: Number(inboxPort), method: req.method, path: req.url, headers: req.headers, agent: false }, (from) => {
    res.writeHead(from.statusCode || 502, from.headers); from.pipe(res);
  });
  up.on("error", () => { try { if (!res.headersSent) { res.writeHead(502, { "Content-Type": "application/json; charset=utf-8", Connection: "close" }); res.end('{"error":"Bad gateway."}'); } else res.destroy(); } catch {} });
  req.on("error", () => up.destroy()); req.pipe(up);
});
server.on("connection", (socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
const end = (why) => {
  if (ending) return;
  ending = true; for (const one of sockets) one.destroy();
  process.stdout.write("SOLUM_GUARD_" + why + "\\n");
  if (child.exitCode === null && child.signalCode === null) { child.kill("SIGINT"); setTimeout(() => child.kill("SIGKILL"), 700); }
};
const asked = () => { if (child) end("DENYING"); else process.exit(0); };
server.on("error", () => process.exit(1));
server.listen(0, "127.0.0.1", () => {
  const { port } = server.address();
  process.stdout.write("SOLUM_GUARD_PORT=" + port + "\\n");
  child = spawn(program, ["funnel", httpsArg, String(port)], { stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, TAILSCALE_BE_CLI: "1" }, windowsHide: true });
  // Without a pid it never ran, and has opened nothing.
  child.on("error", (error) => { console.error(error.message); if (child.pid === undefined) process.exit(127); });
  child.on("exit", () => { end("LEFT"); void routeGone(() => program, port).then(() => process.exit(0)); });
});
process.stdin.on("end", asked).on("close", asked).on("error", asked).resume();
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, asked);
`;

/**
 * Tailscale Funnel to the inbox, after a yes of the user to the exact address. It runs in the foreground as a child of the guard, never with
 * `--bg`: Tailscale drops the address when the program ends, and keeps nothing in its settings. So Solum never has to switch anything off
 * there, and touches nothing else that the user serves. A start of solumd opens again only the address of the last yes, when the inbox
 * itself opens again (`resume`), and no other one.
 */
export class InboxFunnel {
  private seen?: FunnelLook;
  private last: Promise<unknown> = Promise.resolve();
  private asking?: ChildProcess;
  private live?: Live;
  private stopped = false;
  private again?: NodeJS.Timeout;
  private tries = 0;
  /** Guard ports of addresses that were ended while Tailscale still (or possibly) led to them. */
  private retired: { port: number; guardPort: number }[] = [];

  constructor(
    private readonly inbox: AgentInbox,
    /** The port where the inbox takes requests now. Another program could have the one in the settings. */ private readonly listening: () => number | undefined,
    readonly limits = { lookMs: 10_000, openMs: 25_000, eachMs: 400, againMs: 15_000 },
  ) {}

  /** What was seen last, since solumd started. */
  status(): FunnelLook | undefined { return this.seen; }

  /** Changes nothing. */
  look(): Promise<void> {
    return this.oneByOne(async () => { this.show((await this.inspect(this.listening() ?? this.inbox.door().port)).seen); });
  }

  /** `address` is the one that the user has said yes to. */
  open(address: string): Promise<void> {
    this.tries = 0;
    return this.oneByOne(() => this.raise(address));
  }

  /** After solumd has started and the inbox is open again: the address of the last yes, and no other one. */
  resume(): Promise<void> {
    return this.oneByOne(async () => {
      const { funnel } = this.inbox.door();
      if (funnel && this.listening() && !this.isLive()) await this.raise(funnel.address, true);
    });
  }

  /** Takes the yes back. The inbox stays open. True when nothing public leads to it any more. */
  close(): Promise<boolean> {
    return this.oneByOne(async () => {
      const { funnel, url, port } = this.inbox.door();
      if (!funnel) return true;
      this.inbox.setDoor({ funnel: undefined, ...(url === funnel.address && { url: "" }) });
      return this.takeDown(this.live?.port ?? port);
    });
  }

  /**
   * Before the inbox lets go of a port. True when nothing public leads there any more, as far as Tailscale says. Until then the inbox has
   * to keep the port and refuse everybody, because any program could take it.
   */
  leave(port: number, _isPublic: boolean): Promise<boolean> {
    // One that is just being opened sees by itself that the inbox does not listen there any more.
    return this.oneByOne(() => this.takeDown(port));
  }

  /** When solumd stops. The yes stays, the address goes. The guard keeps the public target until the route is gone. */
  async stop(): Promise<void> {
    clearTimeout(this.again);
    this.stopped = true;
    this.asking?.kill("SIGKILL");
    const live = this.live;
    live?.child.stdin?.end();
    await this.last;
    await live?.end;
  }

  private isLive(): boolean { return !!this.live && !this.live.ended && this.live.port === this.listening(); }

  private oneByOne<T>(work: () => Promise<T>): Promise<T> {
    const next = this.last.then(work);
    this.last = next.catch(() => {});
    return next;
  }

  private show(seen: Seen) { this.seen = { ...seen, at: new Date().toISOString() }; }

  /** With `wanted`, that one when it is still free, so that the user gets what they have said yes to. */
  private async inspect(port: number, wanted?: string): Promise<{ seen: Seen; path?: string; https?: number; host?: string; before?: string[] }> {
    const path = await findTailscale();
    if (!path) return { seen: { state: "missing" } };
    const { state, address: base } = readTailscale((await this.run(path, ["status", "--json"])).stdout);
    if (state === "signed_out" || state === "stopped") return { seen: { state } };
    if (state !== "ready") return { seen: failed(told(Error, "Tailscale gave no clear answer. It may not be running, or there is no network.")) };
    if (!base?.endsWith(".ts.net")) return { seen: failed(told(Error, "Tailscale gives this computer no public name.")) };
    const config = await this.config(path);
    if (!config) return { seen: failed(told(Error, "Tailscale did not say what it already serves, so Solum changes nothing.")) };
    const host = base.slice("https://".length), address = (https: number) => https === 443 ? base : `${base}:${https}`;
    const before = Object.keys(config.Foreground ?? {});
    const { live } = this;
    if (live && this.isLive() && live.host === host && live.guardPort && leadsTo(config, live.https, live.guardPort, host, { foreground: true, except: live.before })) return { seen: { state: "open", address: live.address } };
    // A foreground session that Solum did not start does not count as Solum's, and neither does a persistent one.
    const mine = FUNNEL_PORTS.filter((https) => leadsTo(config, https, port, host)).sort((a, b) => Number(address(b) === wanted) - Number(address(a) === wanted))[0];
    if (mine) return { seen: { state: "by_hand", address: address(mine), command: offCommand(path, mine) } };
    const free = FUNNEL_PORTS.filter((one) => isFree(config, one)), https = free.find((one) => address(one) === wanted) ?? free[0];
    if (!https) return { seen: failed(told(Error, "Tailscale already serves something else on all three ports that Funnel has (443, 8443 and 10000). Solum leaves that as it is.")) };
    return { seen: { state: "ready", address: address(https) }, path, https, host, before };
  }

  /** `again` is for an address with a yes from before. It ends as soon as that is not the address of the inbox any more. */
  private async raise(wanted: string, again = false): Promise<void> {
    clearTimeout(this.again);
    const isOver = () => { const { url, funnel } = this.inbox.door(); return again && (url !== wanted || funnel?.address !== wanted); };
    if (isOver()) return;
    const port = this.listening();
    if (!port) throw told(Error, "The inbox is not open, so it gets no public address.");
    if (this.live && (!this.isLive() || this.live.address !== wanted)) await this.end();
    let found = await this.inspect(port, wanted);
    // It does not lead here any more, such as when this computer has got another name.
    if (this.live && found.seen.state !== "open") { await this.end(); found = await this.inspect(port, wanted); }
    const { seen, path, https, host, before = [] } = found, { address } = seen;
    // Only what Solum itself opened is used. One that another program opened is shown, and never taken over or switched off.
    if (seen.state === "open") {
      if (address === wanted && !isOver()) this.inbox.setDoor({ url: address });
      return this.show(seen);
    }
    if (seen.state === "by_hand") return this.show(seen);
    if (!path || !https || !host || !address) { this.show(seen); return this.later(wanted, seen.state !== "missing"); }
    // The user has said yes to one address. Something else can have taken its port since, or this computer has another name now.
    if (address !== wanted) return this.show({ ...seen, problem: problem(told(Error, "The address would be another one now. Look at it and say yes again.")) });
    const meanwhile = () => told(Error, "The inbox was changed meanwhile, so nothing was opened. Try it again.");
    if (isOver()) return;
    if (this.stopped || this.listening() !== port) throw meanwhile();
    const live = this.start(path, { https, port, address, host, before }), until = Date.now() + this.limits.openMs;
    let config: ServeConfig | undefined, link: string | undefined, late = false;
    for (;;) {
      // Only what is there now counts, and not what the program says.
      config = await this.config(path);
      if (this.stopped || isOver() || this.listening() !== port) { await this.end(); if (this.stopped || isOver()) return; throw meanwhile(); }
      if (!live.ended && live.guardPort && config && leadsTo(config, https, live.guardPort, host, { foreground: true, except: live.before })) {
        this.tries = 0;
        this.inbox.setDoor({ url: address, funnel: { address } });
        return this.show({ state: "open", address });
      }
      link = linkIn(live.said);
      if (live.ended || link || (late = Date.now() > until)) break;
      await Promise.race([live.end, sleep(this.limits.eachMs)]);
    }
    await this.end();
    if (link) return this.show({ state: "needs_approval", address, link });
    this.show(failed(!config ? told(Error, "Tailscale did not say whether the address is open now. Look again.") : late ? told(Error, "Tailscale did not finish within {seconds} seconds, so Solum stopped it.", { seconds: Math.ceil(this.limits.openMs / 1000) })
      : told(Error, "Tailscale did not open the address: {reason}", { reason: reasonIn(live.said) })));
    this.later(wanted, true);
  }

  /** Tailscale may still be on its way, such as after a start of the computer. Only for an address with a yes from before. */
  private later(wanted: string, worthIt: boolean) {
    if (!worthIt || this.stopped || this.inbox.door().funnel?.address !== wanted) return;
    clearTimeout(this.again);
    this.again = setTimeout(() => void this.oneByOne(() => this.raise(wanted, true)).catch(() => {}), Math.min(this.limits.againMs * 2 ** this.tries++, 5 * 60_000));
    this.again.unref();
  }

  private start(path: string, where: Pick<Live, "https" | "port" | "address" | "host" | "before">): Live {
    // The one inside the Mac app can take itself for the app when it is not started from a terminal.
    const child = spawn(process.execPath, ["-e", GUARD, path, `--https=${where.https}`, String(where.port)], { cwd: tmpdir(), stdio: ["pipe", "pipe", "pipe"], detached: true, windowsHide: true });
    const live: Live = { ...where, guardPort: 0, child, said: "", ended: false, end: Promise.resolve() };
    let over = () => {};
    live.end = new Promise((resolve) => { over = () => { if (live.ended) return; live.ended = true; resolve(); }; });
    const heard = (chunk: string) => { if (live.said.length < MARGIN) live.said += chunk; };
    let buffer = "";
    child.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
      buffer += chunk;
      for (;;) {
        const at = buffer.indexOf("\n");
        if (at < 0) break;
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        if (line.startsWith("SOLUM_GUARD_PORT=")) live.guardPort = Number(line.slice("SOLUM_GUARD_PORT=".length)) || 0;
        else if (line === "SOLUM_GUARD_DENYING") over();
        // It ended by itself. What it said about that can still be on its way.
        else if (line === "SOLUM_GUARD_LEFT") setTimeout(over, 200);
        else heard(line + "\n");
      }
    });
    child.stderr!.setEncoding("utf8").on("data", heard);
    child.stdin!.on("error", () => {});
    child.on("error", (error) => { heard(error.message); over(); }).on("close", over).on("exit", () => setTimeout(over, 300));
    void live.end.then(() => this.gone(live));
    return this.live = live;
  }

  /** It ended without being told to, such as when Tailscale was started anew. The yes is still good. */
  private gone(live: Live) {
    if (this.live !== live) return;
    this.live = undefined;
    if (this.stopped || this.seen?.state !== "open") return;
    this.show(failed(told(Error, "Tailscale has closed the public address. Solum tries to open it again.")));
    this.later(live.address, true);
  }

  /** Tells the guard to let nobody in and end `tailscale`. The guard keeps the public target until the route is gone. */
  private async end(): Promise<void> {
    const { live } = this;
    this.live = undefined;
    live?.child.stdin?.end();
    await live?.end;
  }

  private async takeDown(port: number): Promise<boolean> {
    clearTimeout(this.again);
    const had = this.live?.port === port ? this.live : undefined;
    if (had) {
      this.retired.push({ port, guardPort: had.guardPort });
      await this.end();
    }
    const guards = this.retired.filter((one) => one.port === port).map((one) => one.guardPort);
    const { url } = this.inbox.door();
    const manual = !!url && !isTailscaleHost(url);
    const stays = (reason: Error, more?: Partial<Seen>) => { this.show({ ...failed(reason), ...more }); return false; };
    const forget = () => { this.retired = this.retired.filter((one) => one.port !== port); this.seen = undefined; return true; };
    const publicUrl = isTailscaleHost(url);
    // An address Solum cannot ask Tailscale about is never given back while it is set.
    if (manual) return stays(told(Error, "Solum cannot see whether this address still leads to port {port}, so it keeps the port and refuses everybody there until you remove the address.", { port }));
    const path = await findTailscale();
    if (!path) {
      // No program to ask is no proof that nothing public leads there.
      if (!had && !guards.length && !publicUrl && !this.inbox.door().funnel) return forget();
      return stays(told(Error, "Tailscale is not on this computer, so Solum cannot tell whether a public address still leads to port {port}. It keeps the port and refuses everybody there.", { port }));
    }
    const targets = [port, ...guards];
    for (let i = 0; i < 4; i++) {
      const config = await this.config(path), https = config && FUNNEL_PORTS.find((one) => reaches(config, one, targets));
      if (config && !https) return forget();
      // Tailscale needs a moment to see that the program is gone.
      if (i < 3) await sleep(this.limits.eachMs);
      else if (https) return stays(told(Error, "A public address still leads to port {port}, so the inbox keeps this port and refuses everybody there.", { port }), { command: offCommand(path, https) });
    }
    return stays(told(Error, "Tailscale does not say whether the public address is gone, so the inbox keeps port {port} and refuses everybody there.", { port }));
  }

  private async config(path: string): Promise<ServeConfig | undefined> {
    const { failed, stdout } = await this.run(path, ["funnel", "status", "--json"]);
    if (failed) return undefined;
    try { const config = JSON.parse(stdout) as unknown; return config === null ? {} : typeof config === "object" && !Array.isArray(config) ? config : undefined; } catch { return undefined; }
  }

  /** Only for what answers and ends by itself. */
  private run(path: string, args: string[]): Promise<Ran> {
    return new Promise<Ran>((resolve) => {
      let stdout = "", stderr = "", over = false;
      const child = startProgram(path, args, { cwd: tmpdir(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: { ...process.env, TAILSCALE_BE_CLI: "1" } });
      this.asking = child;
      const end = (failed: boolean) => {
        if (over) return;
        over = true; clearTimeout(timer); this.asking = undefined;
        child.kill("SIGKILL");
        // Something that it started could hold them open for good.
        child.stdout.destroy(); child.stderr.destroy();
        resolve({ failed, stdout, stderr });
      };
      const timer = setTimeout(() => end(true), this.stopped ? 1_000 : this.limits.lookMs);
      const heard = () => { if (stdout.length + stderr.length > CONFIG) end(true); };
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; heard(); });
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; heard(); });
      child.on("error", (error) => { stderr += error.message; end(true); }).on("close", (code) => end(code !== 0)).on("exit", () => { if (!over) setTimeout(() => end(child.exitCode !== 0), 500); });
      // Windows throws at once when the file is no program.
    }).catch((error: Error) => ({ failed: true, stdout: "", stderr: error.message }));
  }
}

const problem = (error: Error) => { const text = textOf(error); return { error: error.message, ...(text && { text }) }; };
const failed = (error: Error): Seen => ({ state: "failed", problem: problem(error) });

/** With the whole path where a terminal does not find the program by its name. */
const offCommand = (path: string, https: number) => `${path === TAILSCALE_APP.path ? path : "tailscale"} funnel --https=${https} off`;

/** One of Tailscale, whoever has opened it. Only about these can Tailscale say something. */
export const isTailscaleHost = (url: string): boolean => URL.canParse(url) && new URL(url).hostname.endsWith(".ts.net");
const onPort = (record: object | undefined, https: number) => Object.keys(record ?? {}).filter((key) => key === String(https) || key.endsWith(`:${https}`));
/** Also what a terminal serves only for as long as it is open. */
const isFree = (config: ServeConfig, https: number): boolean => ![config.TCP, config.Web, config.AllowFunnel].some((record) => onPort(record, https).length) && Object.values(config.Foreground ?? {}).every((one) => isFree(one ?? {}, https));

/**
 * Public, on this port, and all of it goes to the target port. `foreground` looks only at sessions that are open right now, and leaves out
 * the ones that were there before this program started (`except`), so a persistent route or another session is never taken for Solum's own.
 */
function leadsTo(config: ServeConfig, https: number, port: number, host: string, options: { foreground?: boolean; except?: string[] } = {}): boolean {
  const key = `${host}:${https}`, entries: ServeConfig[] = [];
  for (const [id, one] of Object.entries(config.Foreground ?? {})) if (one && !(options.except ?? []).includes(id)) entries.push(one);
  if (!options.foreground) entries.push(config);
  const found = entries.filter((one) => onPort(one.Web, https).length || onPort(one.TCP, https).length), [one] = found;
  if (found.length !== 1 || onPort(one!.Web, https).join() !== key || one!.AllowFunnel?.[key] !== true) return false;
  const handlers = Object.entries(one!.Web![key]?.Handlers ?? {});
  return handlers.length === 1 && handlers[0]![0] === "/" && JSON.stringify(handlers[0]![1]) === JSON.stringify({ Proxy: `http://127.0.0.1:${port}` });
}

/** Whether anything public could come to one of these ports of this computer. In doubt it does. */
function reaches(config: ServeConfig, https: number, ports: number[]): boolean {
  const here = (target: unknown) => typeof target === "string" && ports.some((port) => new RegExp(`(?:^|:)${port}(?:$|/)`).test(target));
  return parts(config).some((one) => onPort(one.AllowFunnel, https).some((key) => one.AllowFunnel![key] === true)
    && (onPort(one.Web, https).some((key) => Object.values(one.Web![key]?.Handlers ?? {}).some((handler) => here(handler?.Proxy))) || onPort(one.TCP, https).some((key) => here(one.TCP![key]?.TCPForward))));
}
const parts = (config: ServeConfig): ServeConfig[] => [config, ...Object.values(config.Foreground ?? {}).map((one) => one ?? {})];

/** Only a page of Tailscale itself, and only when all of the link has arrived. */
const linkIn = (said: string): string | undefined => (said.match(/https:\/\/\S+(?=\s)/g) ?? []).find((link) => /^https:\/\/login\.tailscale\.com\/[\w\-./?=&%~+]{1,500}$/.test(link));

/** For the user to read. An address in it could be anybody's, so it is left out. */
function reasonIn(said: string): string {
  const text = said.replace(/\w+:\/\/\S+/g, "…").replace(/[\p{Cc}\s]+/gu, " ").trim();
  return text.length > 300 ? `${text.slice(0, 300)}…` : text || "?";
}
