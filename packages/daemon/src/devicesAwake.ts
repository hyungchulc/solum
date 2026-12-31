import { spawn, type ChildProcess } from "node:child_process";

/**
 * Keeps this computer from falling asleep by itself while a phone can reach it (#769). A Task that runs has a reason of its own, and
 * the program for that is `KeepAwake` in core (#748); this is a door of its own. Only on a Mac, with the program that macOS has for it. `-s` holds only while the Mac is on power, so on battery
 * it falls asleep as always. A closed lid and Sleep in the menu win over it, the screen goes off as set, and `-w` ends it with solumd.
 */
export class DevicesAwake {
  private readonly why = new Set<string>();
  private child?: ChildProcess;

  constructor(private readonly platform: NodeJS.Platform = process.env.VITEST ? "linux" : process.platform, private readonly start: () => ChildProcess = caffeinate) {}

  /** Whether this computer can be kept awake like this at all. */
  get possible(): boolean { return this.platform === "darwin"; }
  get on(): boolean { return !!this.child; }

  /** One reason, by its name, begins or ends. */
  for(reason: string, on: boolean): void {
    if (on) this.why.add(reason); else this.why.delete(reason);
    if (!this.why.size) { this.child?.kill(); this.child = undefined; return; }
    if (!this.possible || this.child) return;
    const child = this.child = this.start();
    // Without it the computer sleeps as always, and the app does not say that it is kept awake. The next change tries again.
    const over = () => { if (this.child === child) this.child = undefined; };
    child.on("error", over).on("exit", over);
  }
}

function caffeinate(): ChildProcess {
  const child = spawn("/usr/bin/caffeinate", ["-s", "-w", String(process.pid)], { stdio: "ignore" });
  // It must not hold up the end of solumd.
  child.unref();
  return child;
}
