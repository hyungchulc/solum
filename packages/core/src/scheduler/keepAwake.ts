import { execFile, spawn, type ChildProcess } from "node:child_process";
import { powerSource } from "../timeline/pictureStorage.js";

export interface KeepAwakeOptions {
  platform?: NodeJS.Platform;
  /** The two programs of macOS, at their fixed paths: never found through PATH and never run through a shell. */
  caffeinate?: string;
  pmset?: string;
  everyMs?: number;
}

/**
 * Keeps this Mac from falling asleep by itself while `wanted`, and only on power. macOS does it, for as long as its `caffeinate` runs.
 * `-i` holds back only the sleep for want of somebody at the keys, so a closed lid, the Sleep command and a low battery count as ever.
 * `-s` would be for power only, but it also keeps a closed Mac at work. So the power is asked for here, each time. `-w` ends it with
 * solumd, however that ends. Linux and Windows have nothing as sure without a program of their own, so nothing happens there.
 */
export class KeepAwake {
  private child: ChildProcess | undefined;
  private timer: NodeJS.Timeout | undefined;
  private looking = Promise.resolve();
  /** It did not start or did not stay. Another try comes with the next work. */
  private failed = false;
  private closed = false;

  constructor(private readonly wanted: () => boolean, private readonly options: KeepAwakeOptions = {}) {}

  /** Whether this Mac is kept awake now. */
  get on(): boolean { return this.child !== undefined; }

  start(): this {
    if ((this.options.platform ?? process.platform) !== "darwin" || this.timer) return this;
    this.timer = setInterval(() => void this.look(), this.options.everyMs ?? 10_000).unref();
    void this.look();
    return this;
  }

  /** Looks now, such as after a change of the setting. */
  look(): Promise<void> {
    if (!this.timer) return Promise.resolve();
    // After the one that is going on, which may have read what holds no more.
    return this.looking = this.looking.then(() => this.decide());
  }

  stop(): void {
    this.closed = true;
    clearInterval(this.timer);
    this.timer = undefined;
    this.end();
  }

  private needed(): boolean {
    try { return !this.closed && this.wanted(); } catch { return false; }
  }

  private async decide(): Promise<void> {
    if (!this.needed()) { this.failed = false; return this.end(); }
    if (this.failed) return;
    const power = await this.onPower();
    // The work can be over by now, or the setting off, and the program can have ended.
    if (!power || !this.needed()) return this.end();
    if (this.child || this.failed) return;
    const child = spawn(this.options.caffeinate ?? "/usr/bin/caffeinate", ["-i", "-w", String(process.pid)], { cwd: "/", env: {}, stdio: "ignore" });
    const over = () => { if (this.child === child) { this.child = undefined; this.failed = true; } };
    child.once("error", over).once("exit", over);
    if (child.pid !== undefined) { this.child = child; child.unref(); }
  }

  private end(): void {
    const { child } = this;
    this.child = undefined;
    child?.kill("SIGTERM");
  }

  private onPower(): Promise<boolean> {
    return new Promise((resolve) => {
      execFile(this.options.pmset ?? "/usr/bin/pmset", ["-g", "batt"], { cwd: "/", env: {}, timeout: 5_000, maxBuffer: 64 * 1024 }, (error, stdout) =>
        resolve(powerSource({ platform: "darwin", run: () => ({ status: error ? 1 : 0, stdout, stderr: "" }) }) === "ac"));
    });
  }
}
