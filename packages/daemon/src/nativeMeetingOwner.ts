import { spawn } from "node:child_process";
import type { CaptureChild } from "./nativeCaptureOwner.js";
import type { TrustedHelper } from "./nativeSpeechOwner.js";

type Packet = Record<string, unknown>;
/** A tenth of a second of sound in Base64 is 4 KB. */
const REPLY_BYTES = 256 * 1024;
const ANSWER_MS = 10_000;
const ANSWERS = { status: "status", ask: "asked", look: "signs", listen: "listening" } as const;

/** Which of the asked programs use the microphone, and whether somebody can be at this computer: no locked and no dark screen. */
export interface MeetingLook { awake: boolean; /** False when this macOS cannot tell. */ known: boolean; using: string[]; /** What macOS shows as the name of each asked program. One that it does not know is not in it. */ names: Record<string, string> }
export interface NativeMeetingPort {
  readonly alive: boolean;
  /** Whether macOS lets Solum hear other programs. Undefined when the helper does not answer. */
  open(): Promise<boolean | undefined>;
  /** Lets macOS ask the user. */
  ask(): Promise<boolean | undefined>;
  look(programs: readonly string[]): Promise<MeetingLook | undefined>;
  /** The sound of these programs and of nothing else, until this helper ends. `ended` when it ended by itself. */
  listen(programs: readonly string[], sound: (at: number, pcm: Buffer) => void, ended: () => void): Promise<boolean>;
  close(): void;
}

/** The part of the Mac app that sees who uses the microphone and can hear one program, over the pipes that solumd made for it. */
export class NativeMeetingOwner implements NativeMeetingPort {
  private child?: CaptureChild;
  private serial = 0;
  private pending?: { id: number; type: keyof typeof ANSWERS; resolve: (answer: Packet | undefined) => void; timer: ReturnType<typeof setTimeout> };
  private hearing?: { sound: (at: number, pcm: Buffer) => void; ended: () => void };
  private input = "";

  constructor(private readonly launch: () => CaptureChild) {}
  get alive(): boolean { return !!this.child && this.child.exitCode === null && this.child.signalCode === null; }

  async open(): Promise<boolean | undefined> {
    this.close();
    let child: CaptureChild;
    try { child = this.launch(); } catch { return undefined; }
    this.child = child;
    const over = () => { if (this.child === child) this.close(); };
    child.stdout.setEncoding("latin1");
    child.stdout.on("data", (text: string) => { if (this.child === child) this.consume(text); });
    child.on("error", over); child.on("close", over); child.stdin.on("error", over);
    return this.permission("status");
  }
  ask(): Promise<boolean | undefined> { return this.permission("ask"); }
  private async permission(type: "status" | "ask") { return (await this.exchange(type))?.permitted as boolean | undefined; }

  async look(programs: readonly string[]): Promise<MeetingLook | undefined> {
    const answer = await this.exchange("look", { programs });
    if (!answer) return undefined;
    const { awake, known, using, names } = answer;
    if (typeof awake !== "boolean" || typeof known !== "boolean" || !Array.isArray(using) || ![using, Object.values(names ?? [0])].flat().every((name) => typeof name === "string")) { this.close(); return undefined; }
    return { awake, known, using, names: names as Record<string, string> };
  }
  async listen(programs: readonly string[], sound: (at: number, pcm: Buffer) => void, ended: () => void): Promise<boolean> {
    // Before the answer, because the first sound can come together with it.
    this.hearing = { sound, ended };
    const answer = await this.exchange("listen", { programs });
    if (answer?.permitted === true && answer.on === true && this.alive) return true;
    this.hearing = undefined;
    return false;
  }

  /** Nothing of it is heard after this call. Ends only the helper that was started here. */
  close(): void {
    const { pending, child, hearing } = this;
    this.pending = this.child = this.hearing = undefined; this.input = "";
    if (pending) { clearTimeout(pending.timer); pending.resolve(undefined); }
    if (!child) return;
    child.stdin.destroy(); child.stdout.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    hearing?.ended();
  }

  private exchange(type: keyof typeof ANSWERS, fields: Packet = {}): Promise<Packet | undefined> {
    if (!this.child || this.pending) return Promise.resolve(undefined);
    const id = ++this.serial;
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.close(), ANSWER_MS);
      timer.unref();
      this.pending = { id, type, resolve, timer };
      this.child!.stdin.write(JSON.stringify({ type, id, ...fields }) + "\n");
    });
  }
  private consume(text: string) {
    const lines = (this.input + text).split("\n");
    this.input = lines.pop()!;
    for (const line of lines) {
      let value: Packet | undefined;
      try { const found: unknown = JSON.parse(line); if (found && typeof found === "object") value = found as Packet; } catch { /* Not one of ours. */ }
      if (!value || !this.handle(value)) { this.close(); return; }
      if (!this.child) return;
    }
    if (this.input.length > REPLY_BYTES) this.close();
  }
  private handle(value: Packet): boolean {
    const { pending, hearing } = this;
    if (value.type === "sound") {
      if (!hearing || typeof value.at !== "number" || typeof value.pcm !== "string") return false;
      hearing.sound(value.at, Buffer.from(value.pcm, "base64"));
      return true;
    }
    // Such as when the screen was locked, or the program is gone.
    if (value.type === "ended") return false;
    if (!pending || value.id !== pending.id || value.type !== ANSWERS[pending.type] || typeof value.permitted !== "boolean") return false;
    clearTimeout(pending.timer); this.pending = undefined; pending.resolve(value);
    return true;
  }
}

/** The same file of the app as for the screen, looked at again before each start, in its other role. */
export const startMeetingHelper = (helper: TrustedHelper) => (): CaptureChild => {
  if (!helper.current()) throw new Error("Native helper unavailable");
  return spawn(helper.path, ["--meeting-v1"], { stdio: ["pipe", "pipe", "ignore"], shell: false, env: { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" } });
};
