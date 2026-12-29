import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { access, chmod, copyFile, link, lstat, mkdir, mkdtemp, open, realpath, rm } from "node:fs/promises";
import { homedir, release, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { createGunzip } from "node:zlib";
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
  /** How the maker lays its releases out. */
  layout: "anthropic" | "openai";
  /** Who has to have signed the program, and under which name where the maker says so. macOS checks it, so it does not depend on the site that the file came from. */
  team: string;
  identifier?: string;
  /** The first version of Darwin that it runs on. 22 is macOS 13. */
  darwin: number;
}

export const INSTALLERS = {
  // https://code.claude.com/docs/en/setup#binary-integrity-and-code-signing
  claude: {
    product: "Claude Code", maker: "Anthropic", page: "https://code.claude.com/docs/en/setup", signIn: ["auth", "login"],
    release: { url: "https://downloads.claude.ai/claude-code-releases", layout: "anthropic", team: "Q6L2SF6YDW", identifier: "com.anthropic.claude-code", darwin: 22 },
  },
  // The site and the archive: https://github.com/openai/codex. The team:
  // https://help.openai.com/en/articles/20001159-how-to-add-openai-apps-to-your-macos-application-allowlist
  codex: {
    product: "Codex", maker: "OpenAI", page: "https://github.com/openai/codex", signIn: ["login"],
    release: { url: "https://releases.openai.com/codex", layout: "openai", team: "2DC432GLL2", darwin: 22 },
  },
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

const LIST_BYTES = 4 * 1024 * 1024, PROGRAM_BYTES = 600 * 1024 * 1024, DOWNLOAD_MS = 15 * 60_000, INSTALL_MS = 15 * 60_000, SIGN_IN_MS = 10 * 60_000, CHECK_MS = 60_000;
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

/** The last thing that was said, without colours, and without addresses, accounts and what the proxy settings hold. */
export function lastLine(output: string, env: NodeJS.ProcessEnv = {}): string | undefined {
  let line = output.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "").split(/[\r\n]+/).map((part) => part.trim()).filter(Boolean).at(-1);
  for (const [name, value] of Object.entries(env)) if (line && value && /proxy$/i.test(name) && !/^no_/i.test(name)) {
    for (const part of [value, ...value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").split(/[@/]/).flatMap((piece) => [piece, ...piece.split(":")])]) if (part.length > 3) line = line.replaceAll(part, "…");
  }
  return line?.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "…").replace(/\S*@\S+/g, "…").slice(0, 200);
}

/** A program and what the file was when it was looked at. It is started only as long as it is the same file. */
interface Program { path: string; key: string }
const keyOf = async (path: string) => {
  const { dev, ino, size, mtimeNs, ctimeNs, mode } = await lstat(path, { bigint: true });
  return [dev, ino, size, mtimeNs, ctimeNs, mode].join();
};

/** The one program in an archive that has nothing else in it. Whatever is not that is refused, before a byte of it is written. */
async function unpack(archive: string, name: string, to: string, most: number): Promise<void> {
  const no = () => new Error("archive");
  let head = Buffer.alloc(0), left = -1, done = false;
  const file = await open(to, "wx", 0o600);
  try {
    for await (let part of createReadStream(archive).pipe(createGunzip()) as AsyncIterable<Buffer>) {
      if (left < 0) {
        head = Buffer.concat([head, part]);
        if (head.length < 512) continue;
        const text = (from: number, length: number) => head.subarray(from, from + length).toString("latin1").replace(/\0.*$/s, "");
        const size = /^[0-7]+$/.test(text(124, 12).trim()) ? Number.parseInt(text(124, 12), 8) : -1, sum = Number.parseInt(text(148, 8), 8);
        const real = head.subarray(0, 512).reduce((total, byte, at) => total + (at >= 148 && at < 156 ? 32 : byte), 0);
        if (text(0, 100).replace(/^\.\//, "") !== name || text(345, 155) && text(257, 5) === "ustar" && text(345, 155).trim() || !["0", ""].includes(text(156, 1)) || size <= 0 || size > most || sum !== real) throw no();
        left = size; part = head.subarray(512);
      }
      if (left > 0) { const own = part.subarray(0, left); await file.writeFile(own); left -= own.length; part = part.subarray(own.length); }
      // After it only the zeros that fill an archive up.
      if (left === 0) { done = true; if (part.some((byte) => byte !== 0)) throw no(); }
    }
    if (!done) throw no();
  } finally { await file.close(); }
}

/** Whether a program is there that can be started. */
const runs = async (path: string) => {
  try { await access(path, constants.X_OK); return (await lstat(await realpath(path))).isFile(); } catch { return false; }
};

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
    const own = join(programFolder(this.tools.home), now.id), cwd = await mkdtemp(join(tmpdir(), "solum-install-"));
    try {
      if (!(await runs(own))) {
        // One from elsewhere is there to be signed in to. It is not what this would have installed, so it is not called that.
        if (await findExecutable(now.id)) throw told(Error, "{product} is on this computer already. Sign in to it.", { product });
        now.step = "download";
        const file = join(cwd, now.id);
        await this.download(installer, installer.release!, file, within(DOWNLOAD_MS)).catch(late);
        now.step = "check";
        await chmod(file, 0o700);
        const program = await this.verified(installer, file, env, cwd, within(CHECK_MS)).catch(late);
        now.step = "install";
        if (installer.release!.layout === "anthropic") {
          // Its own way to put itself into the user's folder, where it also keeps itself up to date.
          const { code, output } = await this.launch(installer, program, ["install"], { env, cwd, signal: within(INSTALL_MS) }).catch(late);
          if (code !== 0) throw /no space left|ENOSPC|disk full/i.test(output) ? told(Error, "There is not enough space on the disk for {product}.", { product })
            : told(Error, "The installer of {product} stopped: {reason}", { product, reason: lastLine(output, env) ?? String(code) });
        } else await this.place(program.path, own, product);
        now.step = "check";
        // Exactly there, and not another one that happens to be on the PATH now.
        if (!(await runs(own))) throw told(Error, "The installer of {product} ended, but the program is not there. Try again.", { product });
      }
      const program = await this.verified(installer, await realpath(own), env, cwd, within(CHECK_MS)).catch(late);
      const { code, output } = await this.launch(installer, program, ["--version"], { env, cwd, signal: within(CHECK_MS) }).catch(late);
      if (code !== 0) throw told(Error, "{product} is installed, but does not start: {reason}", { product, reason: lastLine(output, env) ?? String(code) });
      now.installed = true;
      this.reach();
      return "installed";
    } finally {
      await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async login(now: NonNullable<AiInstaller["now"]>): Promise<AiInstallStep> {
    const installer: Installer = INSTALLERS[now.id], { product } = installer, env = environment(this.tools.home), { within, late } = this.limits(now, product);
    const own = join(programFolder(this.tools.home), now.id), cwd = await mkdtemp(join(tmpdir(), "solum-install-"));
    try {
      let program: Program;
      if (await runs(own)) program = await this.verified(installer, await realpath(own), env, cwd, within(CHECK_MS)).catch(late);
      else {
        // One that the user has from elsewhere, such as from Homebrew or npm. Not every one of those is signed, and it is what Solum asks in the chat as well.
        const found = await findExecutable(now.id);
        if (!found) throw told(Error, "{product} is not on this computer any more.", { product });
        const path = await realpath(found);
        program = { path, key: await keyOf(path) };
      }
      now.installed = true;
      const signedIn = async () => {
        await this.same(installer, program);
        return (await checkSignIn(now.id, { signal: now.stop.signal, exactly: { program: program.path, env } }))?.signedIn === true;
      };
      const before = await signedIn();
      now.stop.signal.throwIfAborted();
      if (before) return "done";
      now.step = "sign_in";
      // What it says is not kept, because it can hold the address of the sign-in.
      await this.launch(installer, program, installer.signIn, { env, cwd, signal: within(SIGN_IN_MS), keep: false, holdInput: true }).catch(late);
      const done = await signedIn();
      now.stop.signal.throwIfAborted();
      // Only its own yes counts, not that it ended without an error.
      if (!done) throw told(Error, "{product} is installed, but nobody is signed in yet. Try again, and finish it in the browser.", { product });
      return "done";
    } finally {
      await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** Into the user's folder, and never over something that is there. */
  private async place(from: string, to: string, product: string): Promise<void> {
    const folder = dirname(to), beside = join(folder, `.solum-${randomUUID()}`);
    await mkdir(folder, { recursive: true });
    try {
      await copyFile(from, beside, constants.COPYFILE_EXCL);
      await chmod(beside, 0o755);
      await link(beside, to);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === "ENOSPC" || code === "EDQUOT") throw told(Error, "There is not enough space on the disk for {product}.", { product });
      throw told(Error, "The installer of {product} stopped: {reason}", { product, reason: code ?? "?" });
    } finally { await rm(beside, { force: true }).catch(() => undefined); }
  }

  /** Right before every start. Between this and the start is still a moment, but whoever can use it can write to the user's programs anyway. */
  private async same({ product, maker }: Pick<Installer, "product" | "maker">, { path, key }: Program): Promise<void> {
    if (await keyOf(path).catch(() => "") !== key) throw told(Error, "{product} does not have the signature of {maker}, so Solum does not start it.", { product, maker });
  }
  private async launch(installer: Installer, program: Program, args: readonly string[], how: Parameters<typeof run>[2]): Promise<Ended> {
    await this.same(installer, program);
    return run(program.path, args, how);
  }

  /** solumd looks for programs on its PATH, and this folder may be new. */
  private reach() {
    const folder = programFolder(this.tools.home), path = (process.env.PATH ?? "").split(delimiter);
    if (!path.includes(folder)) process.env.PATH = [...path.filter(Boolean), folder].join(delimiter);
  }

  private async download({ maker }: Installer, { url, layout }: Release, to: string, signal: AbortSignal): Promise<void> {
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
    const list = async (address: string) => { try { return JSON.parse(await text(address, LIST_BYTES)) as Record<string, any> | null; } catch (error) { if (error instanceof SyntaxError) throw no("list"); throw error; } };
    /** The file for this Mac, compared with the sum that the maker's list has for it. */
    const fetched = async (address: string, sum: unknown, into: string) => {
      if (typeof sum !== "string" || !/^[0-9a-f]{64}$/.test(sum)) throw no("list");
      const hash = createHash("sha256"), file = await open(into, "wx", 0o600);
      try { await get(address, PROGRAM_BYTES, async (part) => { hash.update(part); await file.writeFile(part); }); } finally { await file.close(); }
      if (hash.digest("hex") !== sum) throw no("checksum");
    };
    // Where a service is not offered, or behind a sign-in of a network, a page comes back instead.
    const named = (version: unknown) => { if (typeof version !== "string" || !/^\d{1,5}\.\d{1,5}\.\d{1,6}$/.test(version)) throw no("version"); return version; };
    if (layout === "anthropic") {
      const version = named((await text("latest", 64)).trim()), platform = `darwin-${this.tools.arch}`;
      await fetched(`${version}/${platform}/claude`, (await list(`${version}/manifest.json`))?.platforms?.[platform]?.checksum, to);
      return;
    }
    const newest = await list("channels/latest"), version = named(String(newest?.tag_name ?? "").replace(/^rust-v/, ""));
    const program = `codex-${this.tools.arch === "arm64" ? "aarch64" : "x86_64"}-apple-darwin`, name = `${program}.tar.gz`, archive = `${to}.tar.gz`;
    const asset = Array.isArray(newest?.assets) ? newest.assets.find((item: { name?: unknown } | null) => item?.name === name) : undefined;
    // The address is put together here. The one in the list is not used.
    await fetched(`releases/${version}/${name}`, String(asset?.digest ?? "").replace(/^sha256:/, ""), archive);
    try { await unpack(archive, program, to, PROGRAM_BYTES); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOSPC") throw error; throw no("archive"); }
  }

  /** Asked of macOS and not of the site: after the download, of what was installed, and before every sign-in. */
  private async verified({ product, maker, release: from }: Installer, path: string, env: NodeJS.ProcessEnv, cwd: string, signal: AbortSignal): Promise<Program> {
    const program = { path, key: await keyOf(path) };
    if (this.tools.platform !== "darwin" || !from) return program;
    const { code } = await run(this.tools.codesign, ["--verify", "--strict", `-R=anchor apple generic${from.identifier ? ` and identifier "${from.identifier}"` : ""} and certificate leaf[subject.OU] = "${from.team}"`, path], { env, cwd, signal });
    if (code !== 0) throw told(Error, "{product} does not have the signature of {maker}, so Solum does not start it.", { product, maker });
    await this.same({ product, maker }, program);
    return program;
  }
}
