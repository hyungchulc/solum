import { spawn, type ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";
import { textOf, told, type SolumText } from "../texts.js";
import type { AgentInbox, InboxDoor } from "./agentInbox.js";
import { findTailscale, readTailscale, TAILSCALE_APP } from "./tunnels.js";

/** The only ones that Funnel has. The first one needs no number in the address. */
export const FUNNEL_PORTS = [443, 8443, 10000] as const;
const MARGIN = 64 * 1024, CONFIG = 8 * 1024 * 1024;

export interface FunnelLook {
  /**
   * What was seen at `at`. "ready" is nothing open yet, and `address` is the one that it would get. "by_hand" leads to the inbox too, but
   * Solum did not open it and does not close it.
   */
  state: "missing" | "signed_out" | "stopped" | "ready" | "needs_approval" | "open" | "by_hand" | "failed";
  at: string;
  address?: string;
  /** The page of Tailscale where the user allows Funnel. */
  link?: string;
  /** Switches it off in a terminal. */
  command?: string;
  problem?: { error: string; text?: SolumText };
}
type Seen = Omit<FunnelLook, "at">;

interface ServeConfig { TCP?: Record<string, unknown>; Web?: Record<string, { Handlers?: Record<string, Record<string, unknown>> }>; AllowFunnel?: Record<string, boolean>; Foreground?: Record<string, ServeConfig> }
interface Ran { failed: boolean; late: boolean; stdout: string; stderr: string }

/**
 * Tailscale Funnel to the inbox, after a yes of the user. The user can serve other things with the same program, so Solum looks right
 * before each step, takes only a port where nothing is, and takes down only what it opened and what still leads to the inbox.
 */
export class InboxFunnel {
  private seen?: FunnelLook;
  private last: Promise<unknown> = Promise.resolve();
  private child?: ChildProcess;
  private stopped = false;

  constructor(
    private readonly inbox: AgentInbox,
    /** The port where the inbox takes requests now. Another program could have the one in the settings. */ private readonly listening: () => number | undefined,
    readonly limits = { lookMs: 10_000, openMs: 25_000 },
  ) {}

  /** What was seen last, since solumd started. */
  status(): FunnelLook | undefined { return this.seen; }

  /** Changes nothing. */
  look(): Promise<void> {
    return this.oneByOne(async () => { this.show((await this.inspect(this.listening() ?? this.inbox.door().port)).seen); });
  }

  /** `address` is the one that the user has said yes to. */
  open(address: string): Promise<void> {
    return this.oneByOne(() => this.raise(address));
  }

  /** Only what Solum opened. */
  close(): Promise<void> {
    return this.oneByOne(async () => { const { funnel } = this.inbox.door(); if (funnel) await this.takeDown(funnel); });
  }

  /** After every change of the inbox: a closed one has no public address, and one with another port takes the address along. */
  follow(): Promise<void> {
    return this.oneByOne(async () => {
      const { funnel, enabled, port } = this.inbox.door();
      if (!funnel || enabled && funnel.port === port) return;
      if (await this.takeDown(funnel) && this.inbox.door().enabled && this.listening()) await this.raise(funnel.address);
    });
  }

  /** When solumd stops. What is open stays open. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.child?.kill("SIGKILL");
    await this.last;
  }

  private oneByOne(work: () => Promise<void>): Promise<void> {
    const next = this.last.then(work);
    this.last = next.catch(() => {});
    return next;
  }

  private show(seen: Seen) { this.seen = { ...seen, at: new Date().toISOString() }; }

  private async inspect(port: number): Promise<{ seen: Seen; path?: string; https?: number }> {
    const path = await findTailscale();
    if (!path) return { seen: { state: "missing" } };
    const { state, address: base } = readTailscale((await this.run(path, ["status", "--json"])).stdout);
    if (state === "signed_out" || state === "stopped") return { seen: { state } };
    if (state !== "ready") return { seen: failed(told(Error, "Tailscale gave no clear answer. It may not be running, or there is no network.")) };
    if (!base?.endsWith(".ts.net")) return { seen: failed(told(Error, "Tailscale gives this computer no public name.")) };
    const config = await this.config(path);
    if (!config) return { seen: failed(told(Error, "Tailscale did not say what it already serves, so Solum changes nothing.")) };
    const address = (https: number) => https === 443 ? base : `${base}:${https}`;
    const { funnel } = this.inbox.door(), host = base.slice("https://".length);
    const isOurs = (https: number) => funnel?.https === https && funnel.port === port;
    const mine = FUNNEL_PORTS.filter((https) => leadsTo(config, https, port, host)).sort((a, b) => Number(isOurs(b)) - Number(isOurs(a)))[0];
    if (mine) return { seen: { state: isOurs(mine) ? "open" : "by_hand", address: address(mine), command: offCommand(path, mine) } };
    const https = FUNNEL_PORTS.find((one) => isFree(config, one));
    if (!https) return { seen: failed(told(Error, "Tailscale already serves something else on all three ports that Funnel has (443, 8443 and 10000). Solum leaves that as it is.")) };
    return { seen: { state: "ready", address: address(https) }, path, https };
  }

  private async raise(wanted: string): Promise<void> {
    const port = this.listening();
    if (!port) throw told(Error, "The inbox is not open, so it gets no public address.");
    // From a move that did not work. Nothing may be forgotten that is still open.
    const left = this.inbox.door().funnel;
    if (left && left.port !== port && !await this.takeDown(left)) return;
    const { seen, path, https } = await this.inspect(port), { address } = seen;
    if (seen.state === "open" || seen.state === "by_hand") { this.inbox.setDoor({ url: address! }); return this.show(seen); }
    if (!path || !https || !address) return this.show(seen);
    // The user has said yes to one address, and something else can have taken its port since.
    if (address !== wanted) return this.show({ ...seen, problem: problem(told(Error, "The address would be another one now. Look at it and say yes again.")) });
    if (this.stopped || this.listening() !== port) throw told(Error, "The inbox was changed meanwhile, so nothing was opened. Try it again.");
    // First, so that Solum still knows of it when it is stopped in the middle.
    this.inbox.setDoor({ funnel: { https, port, address } });
    const ran = await this.run(path, ["funnel", "--bg", `--https=${https}`, String(port)], { ms: this.limits.openMs, enough: (ran) => !!linkIn(ran) });
    const config = await this.config(path), link = linkIn(ran);
    // Only what is there now counts, and not what the program says.
    if (config && leadsTo(config, https, port, address.slice("https://".length).replace(/:\d+$/, ""))) {
      this.inbox.setDoor({ url: address });
      return this.show({ state: "open", address, command: offCommand(path, https) });
    }
    if (config) this.inbox.setDoor({ funnel: undefined });
    if (link) return this.show({ state: "needs_approval", address, link });
    this.show({
      ...failed(!config ? told(Error, "Tailscale did not say whether the address is open now. Look again.") : ran.late ? told(Error, "Tailscale did not finish within {seconds} seconds, so Solum stopped it.", { seconds: Math.ceil(this.limits.openMs / 1000) })
        : ran.failed ? told(Error, "Tailscale did not open the address: {reason}", { reason: reasonIn(ran) }) : told(Error, "Tailscale says that it is done, but the address does not lead to the inbox.")),
      ...(!config && { address, command: offCommand(path, https) }),
    });
  }

  /** True when nothing of Solum is there any more. */
  private async takeDown(funnel: NonNullable<InboxDoor["funnel"]>): Promise<boolean> {
    const { https, port, address } = funnel, path = await findTailscale(), command = offCommand(path ?? "tailscale", https);
    const stays = (reason: Error) => { this.show({ ...failed(reason), address, command }); return false; };
    if (!path) return stays(told(Error, "The public address could not be switched off, because Tailscale was not found."));
    const before = await this.config(path);
    if (!before) return stays(told(Error, "The public address could not be switched off, because Tailscale did not answer."));
    // What leads somewhere else by now is the user's own.
    if (leadsTo(before, https, port)) {
      const ran = await this.run(path, ["funnel", `--https=${https}`, "off"]), after = await this.config(path);
      if (!after || leadsTo(after, https, port)) return stays(ran.failed ? told(Error, "The public address could not be switched off: {reason}", { reason: reasonIn(ran) }) : told(Error, "The public address could not be switched off, because Tailscale did not answer."));
    }
    this.inbox.setDoor({ funnel: undefined, ...(this.inbox.door().url === address && { url: "" }) });
    this.seen = undefined;
    return true;
  }

  private async config(path: string): Promise<ServeConfig | undefined> {
    const { failed, stdout } = await this.run(path, ["funnel", "status", "--json"]);
    if (failed) return undefined;
    try { const config = JSON.parse(stdout) as unknown; return config === null ? {} : typeof config === "object" && !Array.isArray(config) ? config : undefined; } catch { return undefined; }
  }

  /** `enough` ends it early, because the program goes on waiting for what the user does in a browser. */
  private run(path: string, args: string[], { ms = this.limits.lookMs, enough }: { ms?: number; enough?: (ran: Pick<Ran, "stdout" | "stderr">) => boolean } = {}): Promise<Ran> {
    if (this.stopped) return Promise.resolve({ failed: true, late: false, stdout: "", stderr: "" });
    return new Promise((resolve) => {
      let stdout = "", stderr = "", over = false;
      // The one inside the Mac app can take itself for the app when it is not started from a terminal.
      const child = spawn(path, args, { cwd: tmpdir(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: { ...process.env, TAILSCALE_BE_CLI: "1" } });
      this.child = child;
      const end = (failed: boolean, late = false) => {
        if (over) return;
        over = true; clearTimeout(timer); this.child = undefined;
        child.kill("SIGKILL");
        // Something that it started could hold them open for good.
        child.stdout.destroy(); child.stderr.destroy();
        resolve({ failed, late, stdout, stderr });
      };
      const timer = setTimeout(() => end(true, true), ms), most = enough ? MARGIN : CONFIG;
      const heard = () => { if (stdout.length + stderr.length > most || enough?.({ stdout, stderr })) end(true); };
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; heard(); });
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; heard(); });
      child.on("error", (error) => { stderr += error.message; end(true); }).on("close", (code) => end(code !== 0)).on("exit", () => { if (!over) setTimeout(() => end(child.exitCode !== 0), 500); });
    });
  }
}

const problem = (error: Error) => { const text = textOf(error); return { error: error.message, ...(text && { text }) }; };
const failed = (error: Error): Seen => ({ state: "failed", problem: problem(error) });

/** With the whole path where a terminal does not find the program by its name. */
const offCommand = (path: string, https: number) => `${path === TAILSCALE_APP.path ? path : "tailscale"} funnel --https=${https} off`;

const onPort = (record: object | undefined, https: number) => Object.keys(record ?? {}).filter((key) => key === String(https) || key.endsWith(`:${https}`));
/** Also what a terminal serves only for as long as it is open. */
const isFree = (config: ServeConfig, https: number): boolean => ![config.TCP, config.Web, config.AllowFunnel].some((record) => onPort(record, https).length) && Object.values(config.Foreground ?? {}).every((one) => isFree(one ?? {}, https));

/** Public, on this port, and all of it goes to the inbox. */
function leadsTo(config: ServeConfig, https: number, port: number, host?: string): boolean {
  const keys = onPort(config.Web, https), key = keys[0]!;
  if (keys.length !== 1 || host && key !== `${host}:${https}` || config.AllowFunnel?.[key] !== true) return false;
  const handlers = Object.entries(config.Web![key]?.Handlers ?? {});
  return handlers.length === 1 && handlers[0]![0] === "/" && JSON.stringify(handlers[0]![1]) === JSON.stringify({ Proxy: `http://127.0.0.1:${port}` });
}

/** Only a page of Tailscale itself, and only when all of the link has arrived. */
function linkIn({ stdout, stderr }: Pick<Ran, "stdout" | "stderr">): string | undefined {
  return [stdout, stderr].flatMap((text) => text.match(/https:\/\/\S+(?=\s)/g) ?? []).find((link) => /^https:\/\/login\.tailscale\.com\/[\w\-./?=&%~+]{1,500}$/.test(link));
}

/** For the user to read. An address in it could be anybody's, so it is left out. */
function reasonIn({ stdout, stderr }: Ran): string {
  const said = (stderr.trim() || stdout.trim()).replace(/\w+:\/\/\S+/g, "…").replace(/[\p{Cc}\s]+/gu, " ").trim();
  return said.length > 300 ? `${said.slice(0, 300)}…` : said || "?";
}
