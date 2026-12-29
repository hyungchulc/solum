import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { homedir, release, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { checkSignIn, findExecutable } from "../models/providers.js";
import { textOf, told, type SolumText } from "../texts.js";

/** An AI program that Solum can fetch, with nothing but the installer of its maker. */
export interface Installer {
  /** The name of the program, as the button shows it. */
  product: string;
  maker: string;
  /** The address that the maker's own documentation gives. */
  url: string;
  /** Where that address may lead. The script is not run when it came from anywhere else. */
  hosts: readonly string[];
  shell: string;
  env: Readonly<Record<string, string>>;
  /** The program's own sign-in. It opens the maker's page in the browser, and keeps the result itself. */
  signIn: readonly string[];
  /** Who has to have signed the program on a Mac, where the maker says so. */
  team?: string;
  /** The first version of Darwin that it runs on. 22 is macOS 13. */
  darwin?: number;
}

export const INSTALLERS = {
  // https://code.claude.com/docs/en/setup
  claude: {
    product: "Claude Code", maker: "Anthropic", url: "https://claude.ai/install.sh", hosts: ["claude.ai", "anthropic.com"],
    shell: "/bin/bash", env: {}, signIn: ["auth", "login"], team: "Q6L2SF6YDW", darwin: 22,
  },
  // https://github.com/openai/codex
  codex: {
    product: "Codex", maker: "OpenAI", url: "https://chatgpt.com/codex/install.sh", hosts: ["chatgpt.com", "openai.com", "github.com", "githubusercontent.com"],
    shell: "/bin/sh", env: { CODEX_NON_INTERACTIVE: "1" }, signIn: ["login"],
  },
} as const satisfies Record<string, Installer>;
export type InstallableId = keyof typeof INSTALLERS;
export const isInstallable = (id: string): id is InstallableId => Object.hasOwn(INSTALLERS, id);

/** Both installers put a program there, which needs no password of an administrator. */
export const programFolder = (home = homedir()) => join(home, ".local", "bin");

export type AiInstallStep = "download" | "install" | "check" | "sign_in" | "done" | "failed" | "stopped";
export interface AiInstallState {
  id: InstallableId;
  step: AiInstallStep;
  /** Why it failed. */
  problem?: SolumText;
  /** The program is there, so only the sign-in is left to try again. */
  installed?: boolean;
}

const SCRIPT_BYTES = 1024 * 1024, DOWNLOAD_MS = 60_000, INSTALL_MS = 15 * 60_000, SIGN_IN_MS = 10 * 60_000, CHECK_MS = 60_000;
/** What an installer needs to know of this computer. No key, no token and nothing of Solum goes along. */
const PASSED = ["HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "all_proxy", "no_proxy", "SSL_CERT_FILE", "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "CLAUDE_CONFIG_DIR", "CODEX_HOME"];

function environment(installer: Installer, home: string): NodeJS.ProcessEnv {
  const folder = programFolder(home), path = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  return {
    ...Object.fromEntries(PASSED.flatMap((name) => process.env[name] === undefined ? [] : [[name, process.env[name]]])),
    HOME: home,
    // With its folder there already, an installer has no reason to change the settings of the user's terminal.
    PATH: [...new Set([...path, folder, "/usr/bin", "/bin", "/usr/sbin", "/sbin"])].join(delimiter), ...installer.env,
  };
}

interface Ended { code: number | null; output: string }
/** Ends with everything that it has started. What it says is kept only for the reason of a failure. */
function run(command: string, args: readonly string[], { env, cwd, signal, keep = true, holdInput = false }: { env: NodeJS.ProcessEnv; cwd: string; signal: AbortSignal; keep?: boolean; holdInput?: boolean }): Promise<Ended> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    // Some sign-ins end when nobody can type any more, so theirs stays open, although nothing is ever written there.
    const child = spawn(command, args, { cwd, env, detached: true, stdio: [holdInput ? "pipe" : "ignore", keep ? "pipe" : "ignore", keep ? "pipe" : "ignore"] });
    let output = "";
    const end = () => { if (child.pid) try { process.kill(-child.pid, "SIGKILL"); } catch { /* It has ended by itself. */ } };
    signal.addEventListener("abort", end, { once: true });
    process.once("exit", end);
    const done = () => { signal.removeEventListener("abort", end); process.removeListener("exit", end); };
    for (const stream of [child.stdout, child.stderr]) stream?.setEncoding("utf8").on("data", (chunk: string) => { output = (output + chunk).slice(-4000); });
    child.stdin?.on("error", () => undefined);
    child.on("error", (error) => { done(); reject(error); });
    child.on("close", (code) => { done(); if (signal.aborted) reject(signal.reason); else resolve({ code, output }); });
  });
}

/** The last thing that was said, without colours and without what comes after a sign for a secret. */
const lastLine = (output: string) => output.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "").split(/[\r\n]+/).map((line) => line.trim()).filter(Boolean).at(-1)?.replace(/https?:\/\/\S+/g, "…").slice(0, 200);

const allowedHost = (address: string, hosts: readonly string[]) => {
  const { protocol, hostname } = new URL(address);
  return protocol === "https:" && hosts.some((host) => hostname === host || hostname.endsWith("." + host));
};

export interface InstallTools {
  fetch: typeof fetch;
  home: string;
  platform: NodeJS.Platform;
  /** The version of the system's core, such as "24.1.0". */
  release: string;
  /** For tests, that cannot run a Mac's own tool. */
  codesign: string;
}

/** Whether this computer can have it. Windows has other installers, which nobody has tried with Solum. */
export function canInstall(id: string, { platform = process.platform, release: version = release() }: Partial<Pick<InstallTools, "platform" | "release">> = {}): id is InstallableId {
  if (!isInstallable(id)) return false;
  const { darwin = 0 }: Installer = INSTALLERS[id];
  return platform === "linux" || platform === "darwin" && Number.parseInt(version, 10) >= darwin;
}

/**
 * Fetches one AI program at a time and goes on to its sign-in. It starts only because the user pressed a button that names the program.
 * Solum never sees a password, a code or a token: the program opens its maker's page, and Solum asks it afterwards whether somebody is signed in.
 */
export class AiInstaller {
  private now?: AiInstallState & { stop: AbortController };
  private readonly tools: InstallTools;
  private running?: Promise<void>;

  constructor(tools: Partial<InstallTools> = {}) {
    this.tools = { fetch, home: homedir(), platform: process.platform, release: release(), codesign: "/usr/bin/codesign", ...tools };
  }

  state(): AiInstallState | null {
    if (!this.now) return null;
    const { id, step, problem, installed } = this.now;
    return { id, step, ...(problem && { problem }), ...(installed && { installed }) };
  }

  /** With the program there already, only its sign-in is started. */
  start(id: InstallableId): AiInstallState {
    if (this.busy) throw told(Error, "Another AI is being installed. Wait until that is done, or stop it.");
    if (!canInstall(id, this.tools)) throw told(Error, "Solum cannot install this here. Use the page of its maker.");
    const now = this.now = { id, step: "check" as AiInstallStep, stop: new AbortController() };
    this.running = this.go(now).then(() => this.end(now, "done"), (error: unknown) => {
      if (now.stop.signal.aborted) this.end(now, "stopped");
      else this.end(now, "failed", textOf(error) ?? { key: "The installation stopped: {reason}", params: { reason: error instanceof Error ? error.message.slice(0, 200) : "?" } });
    });
    return this.state()!;
  }

  get busy(): boolean { return !!this.now && !["done", "failed", "stopped"].includes(this.now.step); }

  /** What is there by then stays. */
  stop(): AiInstallState | null {
    if (this.busy) this.now!.stop.abort();
    return this.state();
  }
  /** For the end of solumd, and for tests. */
  async settled(): Promise<void> { await this.running; }

  private end(now: NonNullable<AiInstaller["now"]>, step: AiInstallStep, problem?: SolumText) {
    now.step = step;
    if (problem) now.problem = problem;
  }

  private async go(now: NonNullable<AiInstaller["now"]>): Promise<void> {
    const installer: Installer = INSTALLERS[now.id], { home } = this.tools, env = environment(installer, home), { product } = installer;
    const within = (ms: number) => AbortSignal.any([now.stop.signal, AbortSignal.timeout(ms)]);
    const late = (error: unknown): never => {
      if (!now.stop.signal.aborted && (error as Error)?.name === "TimeoutError") throw told(Error, "{product} took too long, so Solum stopped it. Try again.", { product });
      throw error;
    };
    const cwd = await mkdtemp(join(tmpdir(), "solum-install-"));
    try {
      let program = await this.find(now.id);
      if (!program) {
        now.step = "download";
        const script = join(cwd, "install.sh");
        await writeFile(script, await this.script(installer, within(DOWNLOAD_MS)).catch(late), { mode: 0o600 });
        now.step = "install";
        const { code, output } = await run(installer.shell, [script], { env, cwd, signal: within(INSTALL_MS) }).catch(late);
        if (code !== 0) throw /no space left|ENOSPC|disk full/i.test(output) ? told(Error, "There is not enough space on the disk for {product}.", { product })
          : told(Error, "The installer of {product} stopped: {reason}", { product, reason: lastLine(output) ?? String(code) });
        now.step = "check";
        program = await this.find(now.id);
        if (!program) throw told(Error, "The installer of {product} ended, but the program is not there. Try again.", { product });
        await this.verify(installer, program, env, cwd, within(CHECK_MS)).catch(late);
      }
      now.installed = true;
      this.reach();
      now.stop.signal.throwIfAborted();
      if ((await checkSignIn(now.id, { signal: now.stop.signal }))?.signedIn === true) return;
      now.stop.signal.throwIfAborted();
      now.step = "sign_in";
      // What it says is not kept, because it can hold the address of the sign-in.
      const { code } = await run(program, installer.signIn, { env, cwd, signal: within(SIGN_IN_MS), keep: false, holdInput: true }).catch(late);
      const after = await checkSignIn(now.id, { signal: now.stop.signal });
      now.stop.signal.throwIfAborted();
      if (after?.signedIn !== true && (code !== 0 || after?.signedIn === false)) throw told(Error, "{product} is installed, but nobody is signed in yet. Try again, and finish it in the browser.", { product });
    } finally {
      await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async find(id: InstallableId): Promise<string | undefined> {
    const own = join(programFolder(this.tools.home), id);
    try {
      await access(own, constants.X_OK);
      if ((await stat(own)).isFile()) return own;
    } catch { /* Perhaps it is somewhere else. */ }
    return findExecutable(id);
  }

  /** solumd looks for programs on its PATH, and this folder may be new. */
  private reach() {
    const folder = programFolder(this.tools.home), path = (process.env.PATH ?? "").split(delimiter);
    if (!path.includes(folder)) process.env.PATH = [...path.filter(Boolean), folder].join(delimiter);
  }

  private async script({ url, hosts, maker }: Installer, signal: AbortSignal): Promise<string> {
    let response: Response;
    try {
      response = await this.tools.fetch(url, { signal, redirect: "follow" });
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      throw told(Error, "{maker} could not be reached. Check the connection and try again.", { maker });
    }
    const no = (reason: string) => told(Error, "{maker} did not send its installer ({reason}). Try again later, or use its page.", { maker, reason });
    if (!response.ok) throw no(String(response.status));
    if (!allowedHost(response.url || url, hosts)) throw no(new URL(response.url).hostname);
    const text = await response.text();
    // Where a service is not offered, or behind a sign-in of a network, a page comes back instead.
    if (!text.startsWith("#!") || text.length > SCRIPT_BYTES) throw no("HTML");
    return text;
  }

  /** The installers check the sums of their downloads. On a Mac, the signature is looked at too, where its maker says whose it has to be, before the program is started. */
  private async verify({ product, maker, team }: Installer, program: string, env: NodeJS.ProcessEnv, cwd: string, signal: AbortSignal): Promise<void> {
    if (this.tools.platform === "darwin" && team) {
      const { code } = await run(this.tools.codesign, ["--verify", "--strict", `-R=anchor apple generic and certificate leaf[subject.OU] = "${team}"`, program], { env, cwd, signal });
      if (code !== 0) throw told(Error, "{product} does not have the signature of {maker}, so Solum does not start it.", { product, maker });
    }
    const { code, output } = await run(program, ["--version"], { env, cwd, signal });
    if (code !== 0) throw told(Error, "{product} is installed, but does not start: {reason}", { product, reason: lastLine(output) ?? String(code) });
  }
}
