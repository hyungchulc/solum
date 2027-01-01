import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { access, chmod, copyFile, link, lstat, mkdir, mkdtemp, open, realpath, rm } from "node:fs/promises";
import { homedir, release, tmpdir } from "node:os";
import { basename, delimiter, dirname, join, posix, win32 } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { checkSignIn, findExecutable } from "../models/providers.js";
import { cachedGrok, grokEnvironment, grokIdentity, grokLoginPath } from "../models/grokCompatibility.js";
import { programName } from "../models/programNames.js";
import { chosenProgram } from "../models/programChoice.js";
import { programProblem } from "../models/programs.js";
import { accountIn } from "../models/accountIds.js";
import { ACCOUNT_KINDS } from "../models/accountPrograms.js";
import { accountIsThere, accountRun, useAccount } from "../models/aiAccounts.js";
import { accountStatus, forgetAccountCheck } from "../models/accountStatus.js";
import { endTree, inGroup } from "../processTree.js";
import { windowsSignature } from "../security/windowsSignature.js";
import { startProgram } from "../startProgram.js";
import { inEnglish, textOf, told, withText, type SolumText } from "../texts.js";
import { savedWindowsPath, takeNewFolders } from "./windowsPath.js";

/** An AI program that Solum can sign in to, and fetch where its maker lets anybody check what was fetched. */
export interface Installer {
  /** The name of the program, as the button shows it. */
  product: string;
  maker: string;
  /** Where the maker says how to get it. */
  page: string;
  /** The program's own sign-in. It opens the maker's page in the browser, and keeps the result itself. Without one, Solum starts none. */
  signIn?: readonly string[];
  /** Solum asks this one nothing yet. It can be fetched all the same, and the window says so. */
  unasked?: boolean;
  release?: Release;
}
/** The releases of a maker: the name of the newest one, a list with the checksum of each program, and the programs. */
export interface Release {
  url: string;
  /** Where the programs are, when that is another site than the one with the list. */
  files?: string;
  /** How the maker lays its releases out. xAI has no list with checksums, so only the signature says whether its program is whole. */
  layout: "anthropic" | "openai" | "google" | "xai" | "npm";
  /** Who has to have signed the program, and under which name where the maker says so. macOS checks it, so it does not depend on the site that the file came from. */
  team: string;
  identifier?: string;
  /** The first version of Darwin that it runs on. 22 is macOS 13. */
  darwin: number;
  /** The same for Windows. Without it Solum shows only the page there, because only the maker's own installer can set the program up. */
  windows?: {
    /** The organisation in the certificate, exactly as it is written there. */
    organisation: string;
    /** The first build of Windows that it runs on. 17763 is version 1809 of Windows 10. */
    build: number;
  };
}

export const INSTALLERS = {
  // https://code.claude.com/docs/en/setup#binary-integrity-and-code-signing
  claude: {
    product: "Claude Code", maker: "Anthropic", page: "https://code.claude.com/docs/en/setup", signIn: ["auth", "login"],
    release: { url: "https://downloads.claude.ai/claude-code-releases", layout: "anthropic", team: "Q6L2SF6YDW", identifier: "com.anthropic.claude-code", darwin: 22, windows: { organisation: "Anthropic, PBC", build: 17763 } },
  },
  // The site and the archive: https://github.com/openai/codex. The team:
  // https://help.openai.com/en/articles/20001159-how-to-add-openai-apps-to-your-macos-application-allowlist
  // The same company has signed it for Windows: https://github.com/openai/codex/issues/66175
  codex: {
    product: "Codex", maker: "OpenAI", page: "https://github.com/openai/codex", signIn: ["login"],
    release: { url: "https://releases.openai.com/codex", layout: "openai", team: "2DC432GLL2", darwin: 22, windows: { organisation: "OpenAI OpCo, LLC", build: 17763 } },
  },
  // Both addresses: https://antigravity.google/cli/install.sh. The next three makers name their team nowhere. It is the one that has
  // signed the program on the maker's own site, which Apple gives only to that company. Who signs these two for Windows is what Windows itself said of
  // the files with the makers' checksums (31 December 2026), and neither maker says from which build on they run. So it is that of the others.
  agy: {
    product: "Antigravity CLI", maker: "Google", page: "https://antigravity.google/docs/cli/install", signIn: ["login"],
    release: {
      url: "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests", files: "https://storage.googleapis.com/antigravity-public/antigravity-cli",
      layout: "google", team: "EQHXZ8M8AV", darwin: 21, windows: { organisation: "Google LLC", build: 17763 },
    },
  },
  // OpenCode's own installer takes it from npm too: https://opencode.ai/v2/install. Its free models need no account.
  opencode: {
    product: "OpenCode", maker: "Anomaly", page: "https://opencode.ai/docs",
    release: { url: "https://registry.npmjs.org/@opencode", layout: "npm", team: "5NZ4Q7NXJ4", identifier: "opencode", darwin: 22, windows: { organisation: "Anomaly Innovations, Inc https://anoma.ly/", build: 17763 } },
  },
  // https://x.ai/cli/install.sh
  grok: {
    product: "Grok CLI", maker: "xAI", page: "https://docs.x.ai/build/overview",
    release: { url: "https://x.ai/cli", layout: "xai", team: "5Y6N3AJ54S", identifier: "xai-grok-pager", darwin: 20 },
  },
  // A folder of scripts and programs, of which only some are signed, and no address that names the newest one. So its maker's page has to do.
  "cursor-agent": { product: "Cursor CLI", maker: "Cursor", page: "https://cursor.com/docs/cli/installation", unasked: true },
} as const satisfies Record<string, Installer>;
export type InstallableId = keyof typeof INSTALLERS;
export const isInstallable = (id: string): id is InstallableId => Object.hasOwn(INSTALLERS, id);

/** There is no installer for Build. An existing login can be opened only
 * where the signing identity of the actual program can be checked. */
export async function grokLoginOffer(id: string, platform = process.platform) {
  if (platform !== "darwin" || id !== "grok" && id !== "cursor-agent") return;
  const path = await findExecutable(id);
  if (!path) return;
  const evidence = await cachedGrok(path);
  if (evidence?.status !== "compatible" || evidence.family !== "grok" || !evidence.commands.includes("login")
    || id === "cursor-agent" && evidence.flavor !== "build") return;
  const { identity, version, flavor } = evidence;
  const target = await realpath(identity.executable).catch(() => undefined);
  if (!target) return;
  const identifier = flavor === "build" ? basename(target) : INSTALLERS.grok.release.identifier;
  // The unified binary's identifier includes its build number and architecture.
  if (flavor === "build" && (!version || !/^\d+\.\d+\.\d+$/.test(version)
    || !["aarch64", "x86_64"].some(arch => identifier === `agent-host-${version}-macos-${arch}`))) return;
  const installer: Installer = { ...INSTALLERS.grok, product: programName("grok", version), release: { ...INSTALLERS.grok.release, identifier } };
  return { installer, identity, path, target };
}

/** Such a program goes there, which needs no password of an administrator. */
export const programFolder = (home = homedir()) => join(home, ".local", "bin");
const programFile = (home: string, id: string, platform: NodeJS.Platform) => join(programFolder(home), platform === "win32" ? `${id}.exe` : id);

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
  /** Of this one installation. Only with it can a window go on to the sign-in by itself. */
  run: string;
  /** The program came from elsewhere, so nobody has checked who signed it. */
  unchecked?: boolean;
  /** The sign-in is for this account, which was added beside the login of this computer. */
  account?: string;
}

const LIST_BYTES = 4 * 1024 * 1024, PROGRAM_BYTES = 600 * 1024 * 1024, DOWNLOAD_MS = 15 * 60_000, INSTALL_MS = 15 * 60_000, SIGN_IN_MS = 10 * 60_000, CHECK_MS = 60_000;
/** What these programs need to know of this computer. No key, no token and nothing of Solum goes along. */
const PASSED = ["HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "all_proxy", "no_proxy", "SSL_CERT_FILE", "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "CLAUDE_CONFIG_DIR", "CODEX_HOME"];
/** Without these a program on Windows finds neither the system nor the folder where it keeps its sign-in. */
const PASSED_WINDOWS = ["SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "TEMP", "TMP", "USERNAME", "USERDOMAIN", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "PROCESSOR_ARCHITECTURE"];

export function programEnvironment(home: string, platform: NodeJS.Platform = process.platform, from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const windows = platform === "win32", { delimiter, join } = windows ? win32 : posix, path = (from.PATH ?? "").split(delimiter).filter(Boolean);
  const system = windows ? from.SystemRoot ? [join(from.SystemRoot, "System32"), from.SystemRoot] : [] : ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  return {
    ...Object.fromEntries([...PASSED, ...(windows ? PASSED_WINDOWS : [])].flatMap((name) => from[name] === undefined ? [] : [[name, from[name]]])),
    // On Windows the user's folder has another name. A HOME that is not there in the chat could lead a program to another folder for the sign-in.
    ...(windows ? { USERPROFILE: home } : { HOME: home }),
    // With its folder there already, an installer has no reason to change the settings of the user's terminal.
    PATH: [...new Set([...path, join(home, ".local", "bin"), ...system])].join(delimiter),
  };
}

interface Ended { code: number | null; output: string }
/** Ends with everything that it has started. What it says is kept only for the reason of a failure. */
function run(command: string, args: readonly string[], { env, cwd, signal, keep = true, holdInput = false, on = {} }: { env: NodeJS.ProcessEnv; cwd: string; signal: AbortSignal; keep?: boolean; holdInput?: boolean; on?: Partial<Pick<InstallTools, "platform" | "taskkill">> }): Promise<Ended> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    // Some sign-ins end when nobody can type any more, so theirs stays open, although nothing is ever written there.
    const child = startProgram(command, args, { cwd, env, detached: inGroup(on.platform), windowsHide: true, stdio: [holdInput ? "pipe" : "ignore", keep ? "pipe" : "ignore", keep ? "pipe" : "ignore"] });
    let output = "";
    const end = () => endTree(child, on), last = () => endTree(child, { ...on, atExit: true });
    signal.addEventListener("abort", end, { once: true });
    process.once("exit", last);
    const done = () => { signal.removeEventListener("abort", end); process.removeListener("exit", last); };
    for (const stream of [child.stdout, child.stderr]) stream?.setEncoding("utf8").on("data", (chunk: string) => { output = (output + chunk).slice(-4000); });
    child.stdin?.on("error", () => undefined);
    child.on("error", (error) => { done(); reject(error); });
    child.on("close", (code) => { done(); if (signal.aborted) reject(signal.reason); else resolve({ code, output }); });
  });
}

/** Why something failed: a number or a name such as EACCES. What a program or the system says is not passed on, because it can hold an address, an account or a path. */
export const failureCode = (from: unknown): string => {
  const { code } = (from ?? {}) as { code?: unknown };
  return typeof code === "number" || typeof code === "string" && /^E[A-Z0-9_]{1,30}$/.test(code) ? String(code) : "?";
};

/** A program and what the file was when it was looked at. It is started only as long as it is the same file. */
interface Program { path: string; key: string }
const keyOf = async (path: string) => {
  const { dev, ino, size, mtimeNs, ctimeNs, mode } = await lstat(path, { bigint: true });
  return [dev, ino, size, mtimeNs, ctimeNs, mode].join();
};

/** What an archive may have besides its program: the head, and zeros up to the end of a block of tar. */
const PADDING_BYTES = 64 * 1024;
const BLOCK = 512;
/**
 * One program out of an archive. Whatever is not as expected is refused, and it is read no further than that needs. Nothing but the
 * program is written. With `alone`, nothing else may be in it. Otherwise it may have other files and folders beside it, but it only once.
 */
async function unpack(archive: string, name: string, to: string, most: number, signal: AbortSignal, alone = true): Promise<void> {
  const no = () => new Error("archive");
  let head = Buffer.alloc(0), left = 0, fill = 0, own = false, found = false, over = false, rest = PADDING_BYTES;
  const file = await open(to, "wx", 0o600);
  const begin = () => {
    const text = (from: number, length: number) => head.subarray(from, from + length).toString("latin1").replace(/\0.*$/s, "");
    const size = /^[0-7]+$/.test(text(124, 12).trim()) ? Number.parseInt(text(124, 12), 8) : -1, sum = Number.parseInt(text(148, 8), 8), type = text(156, 1);
    const real = head.reduce((total, byte, at) => total + (at >= 148 && at < 156 ? 32 : byte), 0);
    const path = (text(257, 5) === "ustar" && text(345, 155).trim() ? `${text(345, 155)}/` : "") + text(0, 100).replace(/^\.\//, "");
    own = path === name;
    if (sum !== real || size < 0 || size > most || !["0", "", ...(alone || own ? [] : ["5"])].includes(type) || (own ? found || size === 0 : alone)) throw no();
    found ||= own; left = size; fill = (BLOCK - size % BLOCK) % BLOCK; head = Buffer.alloc(0);
  };
  try {
    await pipeline(createReadStream(archive), createGunzip(), async (parts: AsyncIterable<Buffer>) => { for await (let part of parts) {
      while (part.length) {
        if (left > 0) { const now = part.subarray(0, left); if (own) await file.writeFile(now); left -= now.length; part = part.subarray(now.length); continue; }
        if (over || fill > 0) {
          // After the last one only the zeros that fill an archive up.
          const now = over ? part : part.subarray(0, fill);
          if (over) rest -= now.length; else fill -= now.length;
          if (rest < 0 || now.some((byte) => byte !== 0)) throw no();
          part = part.subarray(now.length); continue;
        }
        const now = part.subarray(0, BLOCK - head.length);
        head = Buffer.concat([head, now]); part = part.subarray(now.length);
        if (head.length < BLOCK) continue;
        if (found && head.every((byte) => byte === 0)) over = true;
        else begin();
      }
    } }, { signal });
    if (!found || left > 0) throw no();
  } finally { await file.close(); }
}
/** A program that is packed alone, without an archive. */
async function gunzip(packed: string, to: string, most: number, signal: AbortSignal): Promise<void> {
  const file = await open(to, "wx", 0o600);
  let left = most;
  try {
    await pipeline(createReadStream(packed), createGunzip(), async (parts: AsyncIterable<Buffer>) => { for await (const part of parts) {
      left -= part.length;
      if (left < 0) throw new Error("archive");
      await file.writeFile(part);
    } }, { signal });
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
  /** For tests, that have no Windows to ask. */
  signature: typeof windowsSignature;
  savedPath: typeof savedWindowsPath;
  /** For tests, that have no Windows. */
  taskkill?: string;
}

/** Whether Solum can fetch it here: only on a Mac and on Windows, because only there the system itself can tell whose program it is. */
export function canInstall(id: string, { platform = process.platform, release: version = release(), arch = process.arch }: Partial<Pick<InstallTools, "platform" | "release" | "arch">> = {}): id is InstallableId {
  const from = isInstallable(id) ? (INSTALLERS[id] as Installer).release : undefined;
  if (!from || arch !== "arm64" && arch !== "x64") return false;
  // Windows says "10.0." and its build, also Windows 11.
  return platform === "darwin" ? Number.parseInt(version, 10) >= from.darwin : platform === "win32" && !!from.windows && Number(version.split(".")[2]) >= from.windows.build;
}

/**
 * Fetches one AI program at a time, and signs in to one. Each begins only because the user pressed a button that names the program.
 * No script of a site is ever run. The program itself is fetched, compared with the maker's list, and started only after macOS or
 * Windows has said that its maker signed it. Solum never sees a password, a code or a token: the program opens its maker's page, and Solum asks it
 * afterwards whether somebody is signed in.
 */
export class AiInstaller {
  private now?: AiInstallState & { stop: AbortController; scope: string };
  private readonly tools: InstallTools;
  private readonly running = new Set<Promise<void>>();
  private closed = false;

  constructor(tools: Partial<InstallTools> = {}) {
    this.tools = { fetch, home: homedir(), platform: process.platform, release: release(), arch: process.arch, codesign: "/usr/bin/codesign", signature: windowsSignature, savedPath: savedWindowsPath, ...tools };
  }

  /**
   * Ends what is here and drops it, stopping it if it is still going. Used when the workspace generation it was begun for is gone.
   * The work that is stopped can never put its state, or a sign-in, into a later one.
   */
  discard(): void {
    const now = this.now;
    this.now = undefined;
    if (now && !ENDS.includes(now.step)) now.stop.abort();
  }
  /** Anything begun for another workspace generation or account belongs there, and is dropped before this one looks at it. */
  private claim(scope?: string): void {
    if (scope !== undefined && this.now && this.now.scope !== scope) this.discard();
  }

  state(scope?: string): AiInstallState | null {
    this.claim(scope);
    if (!this.now) return null;
    const { id, step, problem, installed, run, unchecked, account } = this.now;
    return { id, step, run, ...(account && { account }), ...(unchecked && { unchecked }), ...(problem && { problem }), ...(installed && { installed }) };
  }

  start(id: InstallableId, scope?: string): AiInstallState {
    if (!canInstall(id, this.tools)) throw told(Error, "Solum cannot install this here. Use the page of its maker.");
    return this.begin(id, "check", (now) => this.install(now), scope);
  }

  /**
   * With `after`, it goes on from exactly that installation, and only with the program that this has put there and the system has checked.
   * Without, somebody has pressed the button of a program that is here, which can be one from elsewhere.
   */
  signIn(id: InstallableId, after?: string, scope?: string, account?: string, expectedKey?: string): AiInstallState {
    if (after !== undefined && !this.awaits(id, after, scope)) throw told(Error, "This installation is over. Press the button to sign in.");
    if (!account && (id === "grok" || id === "cursor-agent")) {
      if (after !== undefined || this.tools.platform !== "darwin") throw told(Error, "Solum starts no sign-in for this.");
      return this.begin(id, "check", now => this.loginGrok(now, expectedKey), scope);
    }
    const program = account === undefined ? undefined : accountIn(account)?.program, signIn = program ? ACCOUNT_KINDS[program].signIn : (INSTALLERS[id] as Installer).signIn;
    if (!signIn) throw told(Error, "Solum starts no sign-in for this.");
    return this.begin(id, "check", (now) => this.login(now, signIn, after !== undefined), scope, account);
  }

  private begin(id: InstallableId, step: AiInstallStep, work: (now: NonNullable<AiInstaller["now"]>) => Promise<AiInstallStep>, scope?: string, account?: string): AiInstallState {
    if (this.closed) throw told(Error, "Job is not started any more, because Solum is closing.");
    this.claim(scope);
    if (this.busy) throw told(Error, "Another AI is being installed. Wait until that is done, or stop it.");
    const now = this.now = { id, step, run: randomUUID(), stop: new AbortController(), scope: scope ?? "", ...(account && { account }) };
    const running = work(now).then((end) => this.end(now, end), (error: unknown) => {
      if (now.stop.signal.aborted) this.end(now, "stopped");
      else this.end(now, "failed", textOf(error) ?? { key: "The installation stopped: {reason}", params: { reason: failureCode(error) } });
    }).finally(() => this.running.delete(running));
    this.running.add(running);
    return this.state(scope)!;
  }

  /** Whether this installation has just ended for this same workspace generation, and nothing has happened since. */
  awaits(id: InstallableId, run: string, scope?: string): boolean { this.claim(scope); return this.now?.id === id && this.now.run === run && this.now.step === "installed"; }
  get busy(): boolean { return !!this.now && !ENDS.includes(this.now.step); }
  /** Whether an installation is under way for this workspace generation and account. */
  busyFor(scope?: string): boolean {
    if (this.closed) throw told(Error, "Job is not started any more, because Solum is closing.");
    this.claim(scope); return this.busy;
  }

  /** What is there by then stays. One that has just been installed is not gone on with either. */
  stop(scope?: string): AiInstallState | null {
    this.claim(scope);
    if (this.busy) this.now!.stop.abort();
    else if (this.now?.step === "installed") this.now.step = "stopped";
    return this.state(scope);
  }
  /** Permanently ends this owned installer; a late request cannot start a new detached program. */
  async close(): Promise<void> {
    this.closed = true;
    this.discard();
    await this.settled();
  }
  /** Wait for all runs, including a previous generation that was discarded while its cleanup was in flight. */
  async settled(): Promise<void> { await Promise.all(this.running); }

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

  /** Under this name in a new folder. Windows starts only what is called a program. */
  private downloaded(cwd: string, id: InstallableId): string { return join(cwd, this.tools.platform === "win32" ? `${id}.exe` : id); }

  /** Fetches the newest one for this computer and looks at its signature, for a check of what the maker sends. It is not started, and nothing of it stays. */
  async inspect(id: InstallableId): Promise<void> {
    const installer: Installer = INSTALLERS[id], signal = AbortSignal.timeout(DOWNLOAD_MS);
    const cwd = await mkdtemp(join(tmpdir(), "solum-install-"));
    const file = this.downloaded(cwd, id);
    try {
      await this.download(installer, installer.release!, file, signal);
      await this.verified(installer, file, programEnvironment(this.tools.home, this.tools.platform), cwd, signal);
    } finally { await rm(cwd, { recursive: true, force: true, maxRetries: 10 }); }
  }

  private async install(now: NonNullable<AiInstaller["now"]>): Promise<AiInstallStep> {
    const installer: Installer = INSTALLERS[now.id], { product } = installer, env = programEnvironment(this.tools.home, this.tools.platform), { within, late } = this.limits(now, product);
    const own = programFile(this.tools.home, now.id, this.tools.platform), cwd = await mkdtemp(join(tmpdir(), "solum-install-"));
    try {
      if (!(await runs(own))) {
        // It can have been installed by hand since Setup has looked.
        await takeNewFolders({ platform: this.tools.platform, own: programFolder(this.tools.home), read: (signal) => this.tools.savedPath(signal), signal: now.stop.signal });
        // With a chosen one that is gone, the user decides first which one it is to be. One that is put back where it was needs no choice.
        const problem = chosenProgram(now.id) === own ? undefined : await programProblem(now.id);
        if (problem) throw withText(new Error(inEnglish(problem)), problem);
        // One from elsewhere is there to be signed in to. It is not what this would have installed, so it is not called that.
        const other = await findExecutable(now.id);
        if (other) throw told(Error, "{product} is on this computer already. Sign in to it.", { product });
        now.step = "download";
        const file = this.downloaded(cwd, now.id);
        await this.download(installer, installer.release!, file, within(DOWNLOAD_MS)).catch(late);
        now.step = "check";
        await chmod(file, 0o700);
        const program = await this.verified(installer, file, env, cwd, within(CHECK_MS)).catch(late);
        now.step = "install";
        if (installer.release!.layout === "anthropic") {
          // Its own way to put itself into the user's folder, where it also keeps itself up to date.
          const { code, output } = await this.launch(installer, program, ["install"], { env, cwd, signal: within(INSTALL_MS) }).catch(late);
          if (code !== 0) throw /no space left|ENOSPC|disk full/i.test(output) ? told(Error, "There is not enough space on the disk for {product}.", { product })
            : told(Error, "The installer of {product} stopped: {reason}", { product, reason: failureCode({ code }) });
        } else await this.place(program.path, own, product);
        now.step = "check";
        // Exactly there, and not another one that happens to be on the PATH now.
        if (!(await runs(own))) throw told(Error, "The installer of {product} ended, but the program is not there. Try again.", { product });
      }
      const program = await this.verified(installer, await realpath(own), env, cwd, within(CHECK_MS)).catch(late);
      const { code, output } = await this.launch(installer, program, ["--version"], { env, cwd, signal: within(CHECK_MS) }).catch(late);
      if (code !== 0) throw told(Error, "{product} is installed, but does not start: {reason}", { product, reason: failureCode({ code }) });
      now.installed = true;
      this.reach();
      return installer.signIn ? "installed" : "done";
    } finally {
      // Windows can hold a program for a moment after it has ended.
      await rm(cwd, { recursive: true, force: true, maxRetries: 10 }).catch(() => undefined);
    }
  }

  private async loginGrok(now: NonNullable<AiInstaller["now"]>, expectedKey?: string): Promise<AiInstallStep> {
    const refused = () => told(Error, "Solum starts no sign-in for this.");
    const offer = await grokLoginOffer(now.id, this.tools.platform);
    if (!offer || expectedKey !== undefined && offer.identity.key !== expectedKey) throw refused();
    const { installer, path, target, identity } = offer, { product } = installer;
    const { within, late } = this.limits(now, product);
    const base = programEnvironment(this.tools.home, this.tools.platform);
    const auth = grokLoginPath({ ...process.env, HOME: this.tools.home }, identity.profile);
    const cwd = await mkdtemp(join(tmpdir(), "solum-install-"));
    try {
      const current = async () => {
        if (await findExecutable(now.id) !== path || (await grokIdentity(path, base))?.key !== identity.key) throw refused();
        now.stop.signal.throwIfAborted();
      };
      await current();
      const verified = await this.verified(installer, target, base, cwd, within(CHECK_MS)).catch(late);
      const program = { ...verified, path: identity.executable };
      now.installed = true;
      const env = grokEnvironment(base, dirname(auth), auth);
      const status = async () => {
        await current();
        const check = await checkSignIn(now.id, { signal: now.stop.signal, exactly: { program: path, env } });
        await current();
        return check?.compatibility === "compatible" ? check.signedIn : null;
      };
      const before = await status();
      if (before === true) return "done";
      if (before === null || (await grokLoginOffer(now.id, this.tools.platform))?.identity.key !== identity.key) throw refused();
      // An unknown command can be interpreted as a prompt. Only a declared
      // browser flow works here because no device code is ever read or shown.
      const help = await this.launch(installer, program, ["login", "--help"], {
        env: grokEnvironment(base, cwd), cwd, signal: within(CHECK_MS),
      }).catch(late);
      if (help.code !== 0 || !/^\s*(?:-[A-Za-z],\s*)?--oauth(?:\s|$)/m.test(help.output)) throw refused();
      await current();
      now.step = "sign_in";
      await this.launch(installer, program, ["login", "--oauth"], { env, cwd, signal: within(SIGN_IN_MS), keep: false, holdInput: true, on: this.tools }).catch(late);
      if (!await status()) throw told(Error, "{product} is installed, but nobody is signed in yet. Try again, and finish it in the browser.", { product });
      return "done";
    } finally { await rm(cwd, { recursive: true, force: true, maxRetries: 10 }).catch(() => undefined); }
  }

  private async login(now: NonNullable<AiInstaller["now"]>, signIn: readonly string[], onlyOwn: boolean): Promise<AiInstallStep> {
    const account = now.account ? accountRun(now.account, programEnvironment(this.tools.home, this.tools.platform)) : undefined, over = account && useAccount(account.id);
    const installer: Installer = INSTALLERS[now.id], { product } = installer, env = account?.env ?? programEnvironment(this.tools.home, this.tools.platform), { within, late } = this.limits(now, product);
    const own = programFile(this.tools.home, now.id, this.tools.platform), cwd = await mkdtemp(join(tmpdir(), "solum-install-"));
    try {
      if (now.account && !(account && accountIsThere(account))) throw told(Error, "This account is not here any more.");
      let program: Program;
      // The one that Solum asks in the chat as well.
      const problem = onlyOwn ? undefined : await programProblem(now.id);
      if (problem) throw withText(new Error(inEnglish(problem)), problem);
      const there = await runs(own), found = onlyOwn ? undefined : await findExecutable(now.id);
      if (!there && !found) throw told(Error, "{product} is not on this computer any more.", { product });
      if (!found || there && await realpath(found) === await realpath(own)) program = await this.verified(installer, await realpath(own), env, cwd, within(CHECK_MS)).catch(late);
      else {
        // The user has it from elsewhere, such as from Homebrew or npm, where not every one is signed. The window says so.
        // It is started by its own name: that of Volta and mise is a link to one file for all of their programs, which looks at the name.
        program = { path: found, key: await keyOf(await realpath(found)) }; now.unchecked = true;
      }
      now.installed = true;
      const signedIn = async () => {
        await this.same(installer, program);
        if (account) {
          forgetAccountCheck(account.id);
          const { signedIn, problem } = await accountStatus(account.id, { signal: now.stop.signal, program: program.path, env });
          // Somebody is signed in, and not in a way that is certain to stay apart. Another try would change nothing about that.
          if (problem) throw withText(new Error(inEnglish(problem)), problem);
          return signedIn === true;
        }
        return (await checkSignIn(now.id, { signal: now.stop.signal, exactly: { program: program.path, env } }))?.signedIn === true;
      };
      const before = await signedIn();
      now.stop.signal.throwIfAborted();
      if (before) return "done";
      now.step = "sign_in";
      // What it says is not kept, because it can hold the address of the sign-in.
      await this.launch(installer, program, [...account?.args ?? [], ...signIn], { env, cwd, signal: within(SIGN_IN_MS), keep: false, holdInput: true, on: this.tools }).catch(late);
      const done = await signedIn();
      now.stop.signal.throwIfAborted();
      // Only its own yes counts, not that it ended without an error.
      if (!done) throw told(Error, "{product} is installed, but nobody is signed in yet. Try again, and finish it in the browser.", { product });
      return "done";
    } finally {
      over?.();
      // Windows can hold a program for a moment after it has ended.
      await rm(cwd, { recursive: true, force: true, maxRetries: 10 }).catch(() => undefined);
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
    if (await realpath(path).then(keyOf).catch(() => "") !== key) throw told(Error, "{product} does not have the signature of {maker}, so Solum does not start it.", { product, maker });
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

  private async download({ maker }: Installer, { url, files = url, layout }: Release, to: string, signal: AbortSignal): Promise<void> {
    const windows = this.tools.platform === "win32";
    const no = (reason: string) => told(Error, "{maker} did not send its program ({reason}). Try again later, or use its page.", { maker, reason });
    /** Never more than expected, and never from another address. */
    const get = async (address: string, most: number, take: (part: Uint8Array) => Promise<void> | void, from = url) => {
      let response: Response;
      try { response = await this.tools.fetch(`${from}/${address}`, { signal, redirect: "error", credentials: "omit" }); } catch {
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
    /** The file for this computer, compared with the sum that the maker's list has for it. Null where the maker has no list. */
    const fetched = async (address: string, sum: unknown, into: string, how: "sha256" | "sha512" = "sha256") => {
      if (sum !== null && (typeof sum !== "string" || !(how === "sha256" ? /^[0-9a-f]{64}$/ : /^[0-9a-f]{128}$/).test(sum))) throw no("list");
      const hash = createHash(how), file = await open(into, "wx", 0o600);
      try { await get(address, PROGRAM_BYTES, async (part) => { hash.update(part); await file.writeFile(part); }, files); } finally { await file.close(); }
      if (sum !== null && hash.digest("hex") !== sum) throw no("checksum");
    };
    /** What is wrong with a packed file is not said by its own words. */
    const opened = async (work: Promise<void>) => { try { await work; } catch (error) { if (signal.aborted) throw signal.reason; if ((error as NodeJS.ErrnoException).code === "ENOSPC") throw error; throw no("archive"); } };
    // Where a service is not offered, or behind a sign-in of a network, a page comes back instead.
    const named = (version: unknown) => { if (typeof version !== "string" || !/^\d{1,5}\.\d{1,5}\.\d{1,6}$/.test(version)) throw no("version"); return version; };
    if (layout === "anthropic") {
      const version = named((await text("latest", 64)).trim()), platform = `${windows ? "win32" : "darwin"}-${this.tools.arch}`;
      await fetched(`${version}/${platform}/claude${windows ? ".exe" : ""}`, (await list(`${version}/manifest.json`))?.platforms?.[platform]?.checksum, to);
      return;
    }
    const packed = `${to}.packed`, { arch } = this.tools;
    if (layout === "google") {
      const newest = await list(`${windows ? "windows" : "darwin"}_${arch === "arm64" ? "arm64" : "amd64"}.json`), version = named(newest?.version);
      // The number of the build is only in this address. It has to be one of the same version, for this computer, in the folder that is known here.
      const [, build] = String(newest?.url ?? "").startsWith(`${files}/${version}-`) ? /^(\d{1,20})\/[^/]+\/[^/]+$/.exec(String(newest!.url).slice(files.length + version.length + 2)) ?? [] : [];
      if (!build) throw no("list");
      if (windows) return fetched(`${version}-${build}/windows-${arch === "arm64" ? "arm/cli_windows_arm64" : "x64/cli_windows_x64"}.exe`, newest?.sha512, to, "sha512");
      await fetched(`${version}-${build}/darwin-${arch === "arm64" ? "arm/cli_mac_arm64" : "x64/cli_mac_x64"}.tar.gz`, newest?.sha512, packed, "sha512");
      return opened(unpack(packed, "antigravity", to, PROGRAM_BYTES, signal));
    }
    if (layout === "npm") {
      const name = `cli-${windows ? "windows" : "darwin"}-${arch}`, newest = await list(`${name}/latest`), version = named(newest?.version);
      const sum = /^sha512-([A-Za-z0-9+/]{86}==)$/.exec(String(newest?.dist?.integrity ?? ""))?.[1];
      await fetched(`${name}/-/${name}-${version}.tgz`, sum && Buffer.from(sum, "base64").toString("hex"), packed, "sha512");
      return opened(unpack(packed, `package/bin/opencode${windows ? ".exe" : ""}`, to, PROGRAM_BYTES, signal, false));
    }
    if (layout === "xai") {
      const version = named((await text("stable", 64)).trim());
      await fetched(`grok-${version}-macos-${arch === "arm64" ? "aarch64" : "x86_64"}.gz`, null, packed);
      return opened(gunzip(packed, to, PROGRAM_BYTES, signal));
    }
    const newest = await list("channels/latest"), version = named(String(newest?.tag_name ?? "").replace(/^rust-v/, ""));
    const program = `codex-${arch === "arm64" ? "aarch64" : "x86_64"}-${windows ? "pc-windows-msvc.exe" : "apple-darwin"}`, name = `${program}.tar.gz`;
    const asset = Array.isArray(newest?.assets) ? newest.assets.find((item: { name?: unknown } | null) => item?.name === name) : undefined;
    // The address is put together here. The one in the list is not used.
    await fetched(`releases/${version}/${name}`, String(asset?.digest ?? "").replace(/^sha256:/, ""), packed);
    await opened(unpack(packed, program, to, PROGRAM_BYTES, signal));
  }

  /** Asked of the system and not of the site: after the download, of what was installed, and before every sign-in. */
  private async verified({ product, maker, release: from }: Installer, path: string, env: NodeJS.ProcessEnv, cwd: string, signal: AbortSignal): Promise<Program> {
    const program = { path, key: await keyOf(path) }, { platform } = this.tools;
    const no = () => told(Error, "{product} does not have the signature of {maker}, so Solum does not start it.", { product, maker });
    if (platform === "win32" && from?.windows) {
      const signed = await this.tools.signature(path, { env, signal });
      if (!signed) throw told(Error, "Windows did not say who has signed {product}, so Solum does not start it. Try again, or use the page of {maker}.", { product, maker });
      // Without a signature, with one of a file that was changed since, or with one that Windows does not trust.
      if (signed.status !== "Valid") throw no();
      if (signed.organisation !== from.windows.organisation) throw told(Error, "{product} has the signature of somebody else and not of {maker}, so Solum does not start it.", { product, maker });
    } else if (platform === "darwin" && from) {
      const { code } = await run(this.tools.codesign, ["--verify", "--strict", `-R=anchor apple generic${from.identifier ? ` and identifier "${from.identifier}"` : ""} and certificate leaf[subject.OU] = "${from.team}"`, path], { env, cwd, signal });
      if (code !== 0) throw no();
    } else return program;
    await this.same({ product, maker }, program);
    return program;
  }
}
