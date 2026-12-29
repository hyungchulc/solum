import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, chmod, mkdtemp, open, realpath, rm, stat } from "node:fs/promises";
import { homedir, release, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { checkSignIn, findExecutable } from "../models/providers.js";
import { textOf, told, type SolumText } from "../texts.js";

/** An AI program that Solum can sign in to, and fetch where its maker lets anybody check what was fetched. */
export interface Installer {
  /** The name of the program, as the button shows it. */
  product: string;
  maker: string;
  /** Where the maker says how to get it. */
  page: string;
  /** The program's own sign-in. It opens the maker's page in the browser, and keeps the result itself. */
  signIn: readonly string[];
  release?: Release;
}
/** The releases of a maker: the name of the newest one, a list with the checksum of each program, and the programs. */
export interface Release {
  url: string;
  /** Who has to have signed the program, and under which name. macOS checks it, so it does not depend on the site that the file came from. */
  team: string;
  identifier: string;
  /** The first version of Darwin that it runs on. 22 is macOS 13. */
  darwin: number;
}

export const INSTALLERS = {
  // https://code.claude.com/docs/en/setup#binary-integrity-and-code-signing
  claude: {
    product: "Claude Code", maker: "Anthropic", page: "https://code.claude.com/docs/en/setup", signIn: ["auth", "login"],
    release: { url: "https://downloads.claude.ai/claude-code-releases", team: "Q6L2SF6YDW", identifier: "com.anthropic.claude-code", darwin: 22 },
  },
  codex: { product: "Codex", maker: "OpenAI", page: "https://github.com/openai/codex", signIn: ["login"] },
} as const satisfies Record<string, Installer>;
export type InstallableId = keyof typeof INSTALLERS;
export const isInstallable = (id: string): id is InstallableId => Object.hasOwn(INSTALLERS, id);

/** Such a program goes there, which needs no password of an administrator. */
export const programFolder = (home = homedir()) => join(home, ".local", "bin");

/** `installed` is the end of an installation. The sign-in opens a browser, so it begins only when the window asks for it. */
export type AiInstallStep = "download" | "check" | "install" | "installed" | "sign_in" | "done" | "failed" | "stopped";
const ENDS: readonly AiInstallStep[] = ["installed", "done", "failed", "stopped"];
export interface AiInstallState {
  id: InstallableId;
  step: AiInstallStep;
  /** Why it failed. */
  problem?: SolumText;
  /** The program is there, so only the sign-in is left to try again. */
  installed?: boolean;
}

const LIST_BYTES = 256 * 1024, PROGRAM_BYTES = 600 * 1024 * 1024, DOWNLOAD_MS = 15 * 60_000, INSTALL_MS = 15 * 60_000, SIGN_IN_MS = 10 * 60_000, CHECK_MS = 60_000;
/** What these programs need to know of this computer. No key, no token and nothing of Solum goes along. */
const PASSED = ["HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "all_proxy", "no_proxy", "SSL_CERT_FILE", "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "CLAUDE_CONFIG_DIR", "CODEX_HOME"];

function environment(home: string): NodeJS.ProcessEnv {
  const folder = programFolder(home), path = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  return {
    ...Object.fromEntries(PASSED.flatMap((name) => process.env[name] === undefined ? [] : [[name, process.env[name]]])),
    HOME: home,
    // With its folder there already, an installer has no reason to change the settings of the user's terminal.
    PATH: [...new Set([...path, folder, "/usr/bin", "/bin", "/usr/sbin", "/sbin"])].join(delimiter),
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

export interface InstallTools {
  fetch: typeof fetch;
  home: string;
  platform: NodeJS.Platform;
  /** The version of the system's core, such as "24.1.0". */
  release: string;
  arch: string;
  /** For tests, that cannot run a Mac's own tool. */
  codesign: string;
}

/** Whether Solum can fetch it here: only on a Mac, because only there the system itself can tell whose program it is. */
export function canInstall(id: string, { platform = process.platform, release: version = release(), arch = process.arch }: Partial<Pick<InstallTools, "platform" | "release" | "arch">> = {}): id is InstallableId {
  const from = isInstallable(id) ? (INSTALLERS[id] as Installer).release : undefined;
  return !!from && platform === "darwin" && (arch === "arm64" || arch === "x64") && Number.parseInt(version, 10) >= from.darwin;
}

/**
 * Fetches one AI program at a time, and signs in to one. Each begins only because the user pressed a button that names the program.
 * No script of a site is ever run. The program itself is fetched, compared with the maker's list, and started only after macOS has said
 * that its maker signed it. Solum never sees a password, a code or a token: the program opens its maker's page, and Solum asks it
 * afterwards whether somebody is signed in.
 */
export class AiInstaller {
  private now?: AiInstallState & { stop: AbortController };
  private readonly tools: InstallTools;
  private running?: Promise<void>;

  constructor(tools: Partial<InstallTools> = {}) {
    this.tools = { fetch, home: homedir(), platform: process.platform, release: release(), arch: process.arch, codesign: "/usr/bin/codesign", ...tools };
  }

  state(): AiInstallState | null {
    if (!this.now) return null;
    const { id, step, problem, installed } = this.now;
    return { id, step, ...(problem && { problem }), ...(installed && { installed }) };
  }

  start(id: InstallableId): AiInstallState {
    if (!canInstall(id, this.tools)) throw told(Error, "Solum cannot install this here. Use the page of its maker.");
    return this.begin(id, "check", (now) => this.install(now));
  }

  signIn(id: InstallableId): AiInstallState {
    return this.begin(id, "check", (now) => this.login(now));
  }

  private begin(id: InstallableId, step: AiInstallStep, work: (now: NonNullable<AiInstaller["now"]>) => Promise<AiInstallStep>): AiInstallState {
    if (this.busy) throw told(Error, "Another AI is being installed. Wait until that is done, or stop it.");
    const now = this.now = { id, step, stop: new AbortController() };
    this.running = work(now).then((end) => this.end(now, end), (error: unknown) => {
      if (now.stop.signal.aborted) this.end(now, "stopped");
      else this.end(now, "failed", textOf(error) ?? { key: "The installation stopped: {reason}", params: { reason: error instanceof Error ? error.message.slice(0, 200) : "?" } });
    });
    return this.state()!;
  }

  get busy(): boolean { return !!this.now && !ENDS.includes(this.now.step); }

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

  /** For one piece of work: how long it may take, and a sentence when it took longer. */
  private limits(now: NonNullable<AiInstaller["now"]>, product: string) {
    return {
      within: (ms: number) => AbortSignal.any([now.stop.signal, AbortSignal.timeout(ms)]),
      late: (error: unknown): never => {
        if (!now.stop.signal.aborted && (error as Error)?.name === "TimeoutError") throw told(Error, "{product} took too long, so Solum stopped it. Try again.", { product });
        throw error;
      },
    };
  }

  private async install(now: NonNullable<AiInstaller["now"]>): Promise<AiInstallStep> {
    const installer: Installer = INSTALLERS[now.id], { product } = installer, env = environment(this.tools.home), { within, late } = this.limits(now, product);
    const cwd = await mkdtemp(join(tmpdir(), "solum-install-"));
    try {
      if (!(await this.find(now.id))) {
        now.step = "download";
        const file = join(cwd, now.id);
        await this.download(installer, installer.release!, file, within(DOWNLOAD_MS)).catch(late);
        now.step = "check";
        await this.verify(installer, file, env, cwd, within(CHECK_MS)).catch(late);
        await chmod(file, 0o700);
        now.step = "install";
        // Its own way to put itself into the user's folder, where it also keeps itself up to date.
        const { code, output } = await run(file, ["install"], { env, cwd, signal: within(INSTALL_MS) }).catch(late);
        if (code !== 0) throw /no space left|ENOSPC|disk full/i.test(output) ? told(Error, "There is not enough space on the disk for {product}.", { product })
          : told(Error, "The installer of {product} stopped: {reason}", { product, reason: lastLine(output) ?? String(code) });
        now.step = "check";
      }
      const program = await this.trusted(now.id, installer, env, cwd, within(CHECK_MS)).catch(late);
      if (!program) throw told(Error, "The installer of {product} ended, but the program is not there. Try again.", { product });
      const { code, output } = await run(program, ["--version"], { env, cwd, signal: within(CHECK_MS) }).catch(late);
      if (code !== 0) throw told(Error, "{product} is installed, but does not start: {reason}", { product, reason: lastLine(output) ?? String(code) });
      now.installed = true;
      this.reach();
      return "installed";
    } finally {
      await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async login(now: NonNullable<AiInstaller["now"]>): Promise<AiInstallStep> {
    const installer: Installer = INSTALLERS[now.id], { product } = installer, env = environment(this.tools.home), { within, late } = this.limits(now, product);
    const cwd = await mkdtemp(join(tmpdir(), "solum-install-"));
    try {
      const program = await this.trusted(now.id, installer, env, cwd, within(CHECK_MS)).catch(late);
      if (!program) throw told(Error, "{product} is not on this computer any more.", { product });
      now.installed = true;
      const signedIn = async () => (await checkSignIn(now.id, { signal: now.stop.signal, exactly: { program, env } }))?.signedIn === true;
      if (await signedIn()) return "done";
      now.stop.signal.throwIfAborted();
      now.step = "sign_in";
      // What it says is not kept, because it can hold the address of the sign-in.
      await run(program, installer.signIn, { env, cwd, signal: within(SIGN_IN_MS), keep: false, holdInput: true }).catch(late);
      const done = await signedIn();
      now.stop.signal.throwIfAborted();
      // Only its own yes counts, not that it ended without an error.
      if (!done) throw told(Error, "{product} is installed, but nobody is signed in yet. Try again, and finish it in the browser.", { product });
      return "done";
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

  /**
   * The file that is started, without the links that lead to it. One in the folder that Solum installs to has to be signed every time, also
   * when an earlier try has left it. One that the user has from elsewhere, such as from Homebrew, is what Solum asks in the chat as well.
   */
  private async trusted(id: InstallableId, installer: Installer, env: NodeJS.ProcessEnv, cwd: string, signal: AbortSignal): Promise<string | undefined> {
    const found = await this.find(id);
    if (!found) return undefined;
    const program = await realpath(found);
    if (installer.release && this.tools.platform === "darwin" && found === join(programFolder(this.tools.home), id)) await this.verify(installer, program, env, cwd, signal);
    return program;
  }

  /** solumd looks for programs on its PATH, and this folder may be new. */
  private reach() {
    const folder = programFolder(this.tools.home), path = (process.env.PATH ?? "").split(delimiter);
    if (!path.includes(folder)) process.env.PATH = [...path.filter(Boolean), folder].join(delimiter);
  }

  private async download({ maker }: Installer, { url }: Release, to: string, signal: AbortSignal): Promise<void> {
    const no = (reason: string) => told(Error, "{maker} did not send its program ({reason}). Try again later, or use its page.", { maker, reason });
    /** Never more than expected, and never from another address. */
    const get = async (address: string, most: number, take: (part: Uint8Array) => Promise<void> | void) => {
      let response: Response;
      try { response = await this.tools.fetch(`${url}/${address}`, { signal, redirect: "error", credentials: "omit" }); } catch {
        if (signal.aborted) throw signal.reason;
        throw told(Error, "{maker} could not be reached. Check the connection and try again.", { maker });
      }
      if (!response.ok || !response.body) { await response.body?.cancel().catch(() => undefined); throw no(String(response.status)); }
      let size = 0;
      try {
        for await (const part of response.body as unknown as AsyncIterable<Uint8Array>) {
          size += part.length;
          if (size > most) throw no("size");
          await take(part);
        }
      } catch (error) { if (signal.aborted) throw signal.reason; throw error instanceof TypeError ? no("connection") : error; }
    };
    const text = async (address: string, most: number) => {
      const parts: Uint8Array[] = [];
      await get(address, most, (part) => { parts.push(part); });
      return Buffer.concat(parts).toString("utf8");
    };
    const version = (await text("latest", 64)).trim();
    // Where a service is not offered, or behind a sign-in of a network, a page comes back instead.
    if (!/^\d{1,5}\.\d{1,5}\.\d{1,6}$/.test(version)) throw no("version");
    const platform = `darwin-${this.tools.arch}`;
    let sum: unknown;
    try { sum = JSON.parse(await text(`${version}/manifest.json`, LIST_BYTES))?.platforms?.[platform]?.checksum; } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
    if (typeof sum !== "string" || !/^[0-9a-f]{64}$/.test(sum)) throw no("manifest");
    const hash = createHash("sha256"), file = await open(to, "wx", 0o600);
    try { await get(`${version}/${platform}/claude`, PROGRAM_BYTES, async (part) => { hash.update(part); await file.writeFile(part); }); } finally { await file.close(); }
    if (hash.digest("hex") !== sum) throw no("checksum");
  }

  /** Asked of macOS and not of the site. Before the program is started for the first time, and before every sign-in. */
  private async verify({ product, maker, release: from }: Installer, program: string, env: NodeJS.ProcessEnv, cwd: string, signal: AbortSignal): Promise<void> {
    const { code } = await run(this.tools.codesign, ["--verify", "--strict", `-R=anchor apple generic and identifier "${from!.identifier}" and certificate leaf[subject.OU] = "${from!.team}"`, program], { env, cwd, signal });
    if (code !== 0) throw told(Error, "{product} does not have the signature of {maker}, so Solum does not start it.", { product, maker });
  }
}
