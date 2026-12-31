import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { textOf, told, type SolumText } from "../texts.js";

/** What a program that keeps passwords has answered. */
export interface StoreAnswer { status: number; stdout: string; stderr: string }
/** Asks such a program. Injected in tests, where the answer can also be there at once. */
export type StoreRun = (args: string[], input?: string) => StoreAnswer | Promise<StoreAnswer>;

/**
 * The store of the passwords is there and gave no answer: it is locked, the person said no, or nobody has answered it in time. That
 * says nothing about whether there is a password, and asking again would only bring the same question once more.
 */
export class StoreRefused extends Error {}

/** The same for everybody who needs a password. What needs it waits, and it is no reason to take a connection for signed out. */
export class PasswordsLocked extends Error {}

/** The same words as an error of another part of Solum, which shows only its own. Any other error stays what it is. */
export const lockedAs = (error: unknown, as: (key: SolumText["key"]) => Error): unknown => (error instanceof PasswordsLocked ? as(textOf(error)!.key) : error);

/** As long as a person may need to find the question of the system and to write the password of the keychain. */
export const ANSWER_MS = 60_000;
/** After this long the system is probably asking the person, who may not see the question behind another window. */
const SLOW_MS = 3_000;

/** Ends each question that is under way. */
const asking = new Set<() => void>();
const endQuestions = () => { for (const end of [...asking]) end(); };

/** Runs the program beside everything else. It never goes through a shell. `unreached` is what to say when there is no answer. */
export function askProgram(program: string, args: string[], input: string | undefined, unreached: string, timeoutMs = ANSWER_MS, env?: NodeJS.ProcessEnv): Promise<StoreAnswer> {
  return new Promise((resolve, reject) => {
    const over = () => { clearTimeout(timer); asking.delete(end); }, refuse = () => { over(); reject(new StoreRefused(unreached)); };
    const child = execFile(program, args, { encoding: "utf8", maxBuffer: 1024 * 1024, windowsHide: true, ...(env && { env }) }, (error, stdout, stderr) => {
      if (error && typeof error.code !== "number") return refuse();
      over();
      resolve({ status: error ? error.code as number : 0, stdout, stderr });
    });
    // Nobody waits for the end of a program that does not answer, because what it has started can hold its output open.
    const end = () => { child.kill("SIGKILL"); refuse(); }, timer = setTimeout(end, timeoutMs);
    asking.add(end);
    // One that ends without reading has said so with its exit code.
    child.stdin?.on("error", () => {});
    child.stdin?.end(input ?? "");
  });
}

export interface PasswordTrouble { id: string; at: string; /** The question is still open. Otherwise Solum asks nothing more by itself. */ asking: boolean }

/**
 * The one way to the saved passwords of a workspace, for everybody in this process. One question is asked at a time. After the first
 * one without an answer there is no other, until the person presses "Try again" or Solum starts anew: ten connections would else
 * bring ten windows of the system, again and again.
 */
export class PasswordGate {
  private last: Promise<unknown> = Promise.resolve();
  /** Readers of the same password wait for the same answer. Nothing is kept here once it is there. */
  private readonly reads = new Map<string, Promise<string | undefined>>();
  /** Whether there is a password, as the store has said it last. Never the password. */
  readonly known = new Map<string, boolean>();
  private open: { id: string; since: number } | undefined;
  private refused: { id: string; at: string; again: () => Promise<unknown> } | undefined;
  private trying: Promise<boolean> | undefined;
  /** How long a question can take once Solum stops. */
  private graceMs: number | undefined;
  /** What is made up for as soon as there is an answer again, such as a password that was to be deleted. */
  private readonly later: (() => Promise<unknown>)[] = [];

  /** For the person. Undefined when everything is well, or when the store is only a little slow. */
  trouble(now = Date.now()): PasswordTrouble | undefined {
    if (this.refused) return { id: this.refused.id, at: this.refused.at, asking: !!this.trying };
    return this.open && now - this.open.since >= SLOW_MS ? { id: this.open.id, at: new Date(this.open.since).toISOString(), asking: true } : undefined;
  }

  /** `again` asks for something that shows whether the store answers now. It is used only when the person wants to try again. */
  ask<T>(work: () => Promise<T>, again: () => Promise<unknown>): Promise<T> {
    const mine = this.last.then(async () => {
      if (this.refused) throw locked();
      const { id, since } = this.open = { id: randomUUID(), since: Date.now() }, timer = this.graceMs === undefined ? undefined : setTimeout(endQuestions, this.graceMs);
      try {
        return await work();
      } catch (error) {
        if (!(error instanceof StoreRefused)) throw error;
        // For the log, because the exit code is all that tells one reason from another.
        console.error(error.message);
        this.refused = { id, at: new Date(since).toISOString(), again };
        throw locked();
      } finally {
        clearTimeout(timer);
        this.open = undefined;
      }
    });
    this.last = mine.catch(() => {});
    return mine;
  }

  /** `signal` ends only the waiting of this reader. */
  async read(key: string, work: () => Promise<string | undefined>, again: () => Promise<unknown>, signal?: AbortSignal): Promise<string | undefined> {
    signal?.throwIfAborted();
    let read = this.reads.get(key);
    if (!read) {
      const mine = read = this.ask(work, again).then((value) => { if (this.reads.get(key) === mine) this.known.set(key, value !== undefined); return value; })
        .finally(() => { if (this.reads.get(key) === mine) this.reads.delete(key); });
      this.reads.set(key, mine);
    }
    if (!signal) return read;
    let stop!: () => void;
    try {
      return await Promise.race([read, new Promise<never>((_, reject) => { stop = () => reject(signal.reason as Error); signal.addEventListener("abort", stop, { once: true }); })]);
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }

  /** A password is saved (`there`) or deleted. Who reads it from now on does not get the answer of a question from before. */
  async change(key: string, there: boolean, work: () => Promise<void>, again: () => Promise<unknown>): Promise<void> {
    this.reads.delete(key);
    await this.ask(work, again);
    this.known.set(key, there);
  }

  /** At once when the store answers, and otherwise as soon as it does. */
  async soon(work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (error) {
      if (!(error instanceof PasswordsLocked)) throw error;
      this.later.push(work);
    }
  }

  /** Only for a press of the person. True when the store answers again. */
  tryAgain(): Promise<boolean> {
    const { refused } = this;
    if (!refused) return this.last.then(() => !this.refused);
    this.trying ??= (async () => {
      try {
        await refused.again();
      } catch (error) {
        if (error instanceof StoreRefused) return false;
        // It has answered, and what is wrong with this one password is said where it is needed.
      }
      this.refused = undefined;
      for (const work of this.later.splice(0)) void this.soon(work).catch((error: Error) => console.error(error.message));
      return true;
    })().finally(() => { this.trying = undefined; });
    this.last = this.trying;
    return this.trying;
  }

  /** Before Solum stops. What is on its way to the store gets there, also what comes from now on. A question that waits for the person ends. */
  async stop(graceMs = 1_000): Promise<void> {
    this.graceMs = graceMs;
    const timer = setTimeout(endQuestions, graceMs);
    await this.last;
    clearTimeout(timer);
  }
}

/** Windows has nothing to unlock and asks nobody. */
const locked = () => process.platform === "win32" ? told(PasswordsLocked, "Solum cannot read its saved passwords, because Windows does not hand them over now. Press “Try again” in the notices.")
  : told(PasswordsLocked, "Solum cannot read its saved passwords, because the keychain is locked. Unlock it, and press “Try again” in the notices.");

const gates = new Map<string, PasswordGate>();
/** By the folder, because several parts of Solum have their passwords in one workspace, and one of them is made anew for each request. */
export function passwordGate(workspaceDir: string): PasswordGate {
  let gate = gates.get(workspaceDir);
  if (!gate) gates.set(workspaceDir, gate = new PasswordGate());
  return gate;
}
