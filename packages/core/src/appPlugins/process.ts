import { execFile, spawn, type ChildProcess } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { reasonOf, told } from "../texts.js";
import type { PluginCopy } from "./folder.js";
import { RUNNER } from "./runner.js";
import { PLUGIN_LIMITS, type PluginRefusal } from "./sdk.js";

/** A plugin that did not do its part, or that was stopped. The message is for the user. */
export class AppPluginError extends Error {}

/** Solum does not do what a plugin has asked for. For the plugin, in English. */
export class PluginRefused extends Error {
  constructor(readonly reason: PluginRefusal, message: string) { super(message); }
}

/** What is shown of the errors that a plugin has printed. */
const COMPLAINT = 500;
/** Longer, because Node prints a long trace after it has said that the memory was not enough. */
const KEPT = 20_000;
const RATE_MS = 10_000;
/** Beside the folders of the plugin, so that it can neither read nor change it: which solumd has started which process. */
export const OWNER_FILE = "owner.json";
/** What runs now. A process of its own could outlive Solum. */
const running = new Set<() => void>();
process.on("exit", () => { for (const kill of running) kill(); });

const supported = (flag: string) => (process.allowedNodeEnvironmentFlags.has(flag) ? [flag] : []);

/**
 * The permission model of Node lets the process read its own copy and write its temporary folder, and start no programs, workers or
 * native add-ons. SQLite is left out, because it opens files without asking that model. Nothing here allows the network either, for a Node
 * that has a rule for it. `enforcement.ts` finds out what the Node that is here really holds back.
 */
export const pluginArguments = (code: string, data: string, entry: string, apiVersion: number) => [
  "--permission", `--allow-fs-read=${code}`, `--allow-fs-read=${data}`, `--allow-fs-write=${data}`,
  "--no-experimental-sqlite", ...supported("--disable-sigusr1"), "--no-addons", `--max-old-space-size=${PLUGIN_LIMITS.heapMb}`,
  "--input-type=module", "--eval", RUNNER, "--", pathToFileURL(join(code, entry)).href, data, String(apiVersion),
];

interface Waiting { resolve(value: unknown): void; reject(error: Error): void; /** Of its answer, in bytes. */ most: number }

/**
 * One run of a plugin. It ends when nobody has used it for a while, when it breaks a rule, or when `stop` is called, and then for
 * good. `answer` does what the plugin asks for, and checks what it may do.
 */
export class PluginProcess {
  /** Why it has ended. */
  ended?: Error;
  private left = () => {};
  /** Its process is gone, and its folder too. */
  readonly gone = new Promise<void>((resolve) => { this.left = resolve; });
  private child?: ChildProcess;
  private home?: string;
  private next = 1;
  private readonly waiting = new Map<number, Waiting>();
  private readonly heard: number[] = [];
  private buffer: Buffer[] = [];
  private buffered = 0;
  private complaint = "";
  private idle?: NodeJS.Timeout;
  /** Records made for what it is at work on now. */
  created = 0;
  /** What it had fetched for that. */
  fetched = 0;
  private readonly killNow = () => { this.child?.kill("SIGKILL"); this.tidy(); };

  constructor(private readonly plugin: PluginCopy, private readonly answer: (method: string, params: unknown) => Promise<unknown>, private readonly onEnd: (fault?: AppPluginError) => void) {
    try {
      this.start();
    } catch (error) {
      this.end(told(AppPluginError, "{name} could not start: {reason}", { name: this.name, reason: reasonOf(error as Error) }), true);
    }
  }

  private get name() { return this.plugin.manifest.name; }

  private start(): void {
    running.add(this.killNow);
    this.home = mkdtempSync(join(realpathSync(tmpdir()), "solum-plugin-"));
    const code = join(this.home, "code"), data = join(this.home, "data");
    mkdirSync(data, { mode: 0o700 });
    for (const [path, content] of this.plugin.files) {
      mkdirSync(dirname(join(code, path)), { recursive: true, mode: 0o700 });
      writeFileSync(join(code, path), content, { mode: 0o400, flag: "wx" });
    }
    // Node adds those of the user when they are not given here, with their name and the folders of their programs.
    const windows = process.platform === "win32" && { SYSTEMROOT: process.env.SYSTEMROOT, HOMEDRIVE: data.slice(0, 2), HOMEPATH: data.slice(2), LOGONSERVER: "", PATH: "", USERDOMAIN: "", USERNAME: "" };
    // Nothing of what solumd was started with, such as keys of other services or NODE_OPTIONS.
    this.child = spawn(process.execPath, pluginArguments(code, data, this.plugin.manifest.entry, this.plugin.manifest.apiVersion), {
      cwd: data, env: { ...windows, HOME: data, USERPROFILE: data, TMPDIR: data, TEMP: data, TMP: data }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
    });
    if (this.child.pid) writeFileSync(join(this.home, OWNER_FILE), JSON.stringify({ solumd: process.pid, plugin: this.child.pid }), { mode: 0o600, flag: "wx" });
    const { stdin, stdout, stderr } = this.child;
    stdin!.on("error", () => {});
    stderr!.on("data", (chunk: Buffer) => { this.complaint = (this.complaint + chunk.toString("utf8")).slice(-KEPT); });
    stdout!.on("data", (chunk: Buffer) => this.read(chunk));
    this.child.on("error", (error) => this.end(told(AppPluginError, "{name} could not start: {reason}", { name: this.name, reason: error.message }), true));
    this.child.on("close", (code, signal) => {
      const said = this.complaint.trim().slice(-COMPLAINT);
      if (this.complaint.includes("heap out of memory")) this.end(told(AppPluginError, "{name} used more than {size} MB of memory, so it was stopped.", { name: this.name, size: PLUGIN_LIMITS.heapMb }), true);
      this.end(told(AppPluginError, "{name} ended by itself ({code}). {reason}", { name: this.name, code: String(code ?? signal), reason: said }), true);
      this.tidy();
    });
    this.rest();
  }

  /** Asks the plugin for something that the user wants from it, or has allowed it to do by itself. */
  async call(method: string, params: unknown, most: number = PLUGIN_LIMITS.messageBytes): Promise<unknown> {
    if (this.ended) throw this.ended;
    if (this.waiting.size >= PLUGIN_LIMITS.calls) throw told(AppPluginError, "{name} is still busy. Try again when it has answered.", { name: this.name });
    if (!this.waiting.size) this.created = this.fetched = 0;
    clearTimeout(this.idle);
    const id = this.next++;
    let timer: NodeJS.Timeout | undefined;
    try {
      return await new Promise((resolve, reject) => {
        this.waiting.set(id, { resolve, reject, most });
        timer = setTimeout(() => this.end(told(AppPluginError, "{name} did not answer within {seconds} seconds, so it was stopped.", { name: this.name, seconds: PLUGIN_LIMITS.answerMs / 1000 }), true), PLUGIN_LIMITS.answerMs);
        this.say({ id, method, params });
      });
    } finally {
      clearTimeout(timer);
      this.waiting.delete(id);
      this.rest();
    }
  }

  /** At once. What it was asked for fails with this. */
  stop(why: AppPluginError = told(AppPluginError, "{name} was stopped.", { name: this.name })): void {
    this.end(why, false);
  }

  private rest() {
    if (this.waiting.size || this.ended) return;
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.stop(), PLUGIN_LIMITS.idleMs);
    this.idle.unref();
  }

  private say(message: object) {
    if (!this.ended) this.child!.stdin!.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }

  private read(chunk: Buffer) {
    for (let from = 0; from < chunk.length && !this.ended;) {
      const at = chunk.indexOf(10, from), part = chunk.subarray(from, at < 0 ? chunk.length : at);
      this.buffered += part.length;
      // Only an answer with a file or its records can be larger, and only while it is waited for.
      if (this.buffered > PLUGIN_LIMITS.messageBytes && this.buffered > Math.max(...[...this.waiting.values()].map(({ most }) => most))) return this.tooMuch();
      this.buffer.push(part);
      if (at < 0) return;
      const line = Buffer.concat(this.buffer).toString("utf8");
      this.buffer = [];
      this.buffered = 0;
      from = at + 1;
      const now = performance.now();
      while (this.heard.length && this.heard[0]! < now - RATE_MS) this.heard.shift();
      if (this.heard.push(now) > PLUGIN_LIMITS.messages) return this.tooMuch();
      this.hear(line);
    }
  }

  private hear(line: string) {
    let message: Record<string, unknown> | undefined;
    try {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) message = parsed as Record<string, unknown>;
    } catch { /* It is no message. */ }
    const { id, method, params, error } = message ?? {};
    if (typeof method === "string" && typeof id === "string" && id.length <= 40) return void this.serve(id, method, params);
    const asked = typeof id === "number" && method === undefined ? this.waiting.get(id) : undefined;
    // An answer to nothing, or no message at all.
    if (!asked || ("result" in message!) === ("error" in message!)) return this.end(told(AppPluginError, "{name} said something that the rules for plugins do not have, so it was stopped.", { name: this.name }), true);
    this.waiting.delete(id as number);
    if (error === undefined) asked.resolve(message!.result);
    else {
      const said = (error as { message?: unknown } | null)?.message;
      asked.reject(told(AppPluginError, "{name}: {reason}", { name: this.name, reason: String(typeof said === "string" ? said : "?").slice(0, COMPLAINT) }));
    }
  }

  private async serve(id: string, method: string, params: unknown) {
    if (this.ended) return;
    try {
      // Nothing goes on behind the user's back.
      if (!this.waiting.size) throw new PluginRefused("not_allowed", "Solum answers a plugin only while it works on something that the user has asked it for.");
      const result = await this.answer(method, params);
      this.say({ id, result: result ?? null });
    } catch (error) {
      const refused = error instanceof PluginRefused ? error : new PluginRefused("invalid", "Solum could not do this.");
      if (refused !== error && !this.ended) console.error(error);
      this.say({ id, error: { code: -32000, message: refused.message, data: refused.reason } });
    }
  }

  private tooMuch() {
    this.end(told(AppPluginError, "{name} sent too much at once, so it was stopped.", { name: this.name }), true);
  }

  private end(why: AppPluginError, fault: boolean) {
    if (this.ended) return;
    this.ended = why;
    clearTimeout(this.idle);
    this.buffer = [];
    this.child?.kill("SIGKILL");
    if (!this.child?.pid) this.tidy();
    for (const { reject } of this.waiting.values()) reject(why);
    this.onEnd(fault ? why : undefined);
  }

  private tidy() {
    running.delete(this.killNow);
    const { home } = this;
    this.home = undefined;
    try {
      if (home) rmSync(home, { recursive: true, force: true, maxRetries: 2 });
    } catch (error) {
      // The plugin can have changed the modes in there. That must not stop solumd.
      console.error(`The temporary folder of the plugin ${this.plugin.manifest.id} is still there: ${(error as Error).message}`);
    }
    this.left();
  }
}

const run = promisify(execFile);
/** Between the note about a process and the start that the system gives for it, which is in whole seconds. */
const START_MS = 5000;
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; } };

/**
 * Ends what a solumd has left that was killed: a plugin that keeps the processor busy does not see that nobody is there any more. Only
 * a process that was started just when its note was written, and whose parent is not the solumd of the note, is one of these: a number
 * is given out again. What a solumd that runs has started stays. On Windows nothing says when a process has begun, so none is ended there.
 * Node ends them there together with solumd, and only the folder is left.
 */
export async function endLeftPlugins(): Promise<void> {
  const uid = process.getuid?.(), place = realpathSync(tmpdir());
  for (const name of readdirSync(place)) {
    const home = join(place, name);
    try {
      // Another user can put something with this name into a folder that all share.
      if (!name.startsWith("solum-plugin-") || (uid !== undefined && lstatSync(home).uid !== uid) || !lstatSync(home).isDirectory()) continue;
      const owner = join(home, OWNER_FILE), { solumd, plugin } = JSON.parse(readFileSync(owner, "utf8")) as { solumd: number; plugin: number };
      if (!Number.isSafeInteger(solumd) || !Number.isSafeInteger(plugin) || plugin <= 1) continue;
      // Windows can take a moment to end it and to let go of its folder.
      for (let looks = 0; uid === undefined && looks < 20 && alive(plugin); looks++) await sleep(100);
      if (alive(plugin)) {
        if (uid === undefined) continue;
        const { stdout } = await run("ps", ["-o", "ppid=,lstart=", "-p", String(plugin)], { env: { PATH: "/bin:/usr/bin", LC_ALL: "C", ...(process.env.TZ && { TZ: process.env.TZ }) } });
        const [, parent, began] = /^\s*(\d+)\s+(.+?)\s*$/.exec(stdout) ?? [];
        if (Number(parent) === solumd || !began) continue;
        if (Math.abs(Date.parse(began) - lstatSync(owner).mtimeMs) <= START_MS) process.kill(plugin, "SIGKILL");
      }
      if (!alive(solumd)) await rm(home, { recursive: true, force: true, maxRetries: 8 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error(`What a plugin has left at ${home} could not be cleared: ${(error as Error).message}`);
    }
  }
}
