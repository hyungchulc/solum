import { spawn } from "node:child_process";
import type { ModelProviderInfo } from "../types.js";
import { told, type SolumText } from "../texts.js";
import { reporter, type AnswerLive } from "./liveAnswer.js";
import { APPLE_MODEL } from "./modelsHere.js";
import { ModelError, type ModelAnswer, type ModelRequest } from "./providers.js";

export const APPLE_NAME = "Apple Intelligence";

/** The program of the Mac app that asks Apple's model, and whether it is still the one that came with the app. */
export interface AppleHelper { path: string; current(): boolean }

/** As the program says it, see native/macos-speech. "broken" is only about the program itself. */
export const APPLE_NOTES = {
  ready: "Apple's own model on this Mac. What it gets stays on this Mac, and it costs nothing. It can take in less at once than other models.",
  notBuilt: "This copy of Solum was built without Apple Intelligence.",
  oldSystem: "Apple Intelligence needs macOS 26 or newer.",
  notEligible: "This Mac cannot run Apple Intelligence.",
  switchedOff: "Apple Intelligence is off. Turn it on in the System Settings of this Mac, then check again.",
  notReady: "macOS is still getting the model of Apple Intelligence ready, which can take a while. Check again later.",
  language: "The model of Apple Intelligence does not know the language of this Mac yet.",
  unknown: "macOS did not say whether Apple Intelligence can answer now. Check again.",
  broken: "The program of Solum that asks Apple Intelligence could not be started. Install Solum again.",
} as const satisfies Record<string, SolumText["key"]>;
export interface AppleState { is: keyof typeof APPLE_NOTES; /** In tokens, where macOS says it. */ window?: number }

/** Why there is no answer. What only asks for the state is above. */
const FAILURES = {
  tooLong: "This is too long for it. Ask for less at once, or choose another model.",
  declined: "It declined to answer this. Say it in other words, or choose another model.",
  busy: "macOS does not let it answer right now. Try again in a moment.",
  languageOfText: "It does not know the language of this text.",
  failed: "It broke off without an answer. Try again.",
} as const satisfies Record<string, SolumText["key"]>;

const STATE_MS = 5000, KEEP_MS = 5000, MOST = 2_000_000;
let helper: AppleHelper | undefined, seen: { at: number; state: Promise<AppleState> } | undefined;
/** Only solumd of the Mac app has one. Without it there is no such model here, and none is shown. */
export function useAppleModel(next: AppleHelper | undefined): void { helper = next; seen = undefined; }

type Line = Partial<Record<"state" | "more" | "text" | "failed", string> & Record<"window" | "input" | "output", number> & { done: boolean }>;
const has = <T extends object>(all: T, key: unknown): key is keyof T => typeof key === "string" && Object.hasOwn(all, key);
const whole = (value: unknown) => (Number.isSafeInteger(value) && (value as number) > 0 ? value as number : undefined);

/** Runs the program for one request, which goes in on its input and never as an argument. Once this returns, it has ended. */
function run(request: unknown[], signal: AbortSignal, read: (line: Line) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(helper!.path, ["apple-model"], { env: { PATH: "/usr/bin:/bin" }, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    let failed: Error | undefined, rest = "", size = 0;
    const stop = (error: Error) => { failed ??= error; child.kill("SIGKILL"); };
    const aborted = () => stop(new Error("It was stopped."));
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (failed) return;
      const lines = (rest + chunk).split("\n");
      rest = lines.pop()!;
      try {
        if ((size += chunk.length) > MOST) throw told(ModelError, "It wrote more than Solum can take in, so it was stopped.");
        for (const line of lines) read(JSON.parse(line) as Line);
      } catch (error) { stop(error as Error); }
    });
    child.stdin.on("error", () => {});
    child.on("error", () => { failed ??= notStarted(); });
    child.on("close", () => { signal.removeEventListener("abort", aborted); if (failed) reject(failed); else resolve(); });
    if (signal.aborted) { aborted(); return; }
    signal.addEventListener("abort", aborted, { once: true });
    child.stdin.end(JSON.stringify(request));
  });
}
const notStarted = () => Object.assign(told(ModelError, APPLE_NOTES.broken), { unsent: true as const });

/** Undefined where Solum has no such program. It is asked again after a few seconds, because the user can have switched it on meanwhile. */
export async function appleState(): Promise<AppleState | undefined> {
  if (!helper) return undefined;
  if (seen && performance.now() - seen.at < KEEP_MS) return seen.state;
  const state = (async (): Promise<AppleState> => {
    if (!helper!.current()) return { is: "broken" };
    let is: AppleState["is"] = "unknown", window: number | undefined;
    try {
      await run([1, "state"], AbortSignal.timeout(STATE_MS), (line) => { if (has(APPLE_NOTES, line.state)) is = line.state; window = whole(line.window); });
    } catch (error) { return { is: error instanceof ModelError && error.unsent ? "broken" : "unknown" }; }
    return { is, ...(window && { window }) };
  })();
  seen = { at: performance.now(), state };
  return state;
}

export async function appleModels(): Promise<ModelProviderInfo[]> {
  const state = await appleState();
  return state ? [{ id: APPLE_MODEL, name: APPLE_NAME, kind: "local", available: state.is === "ready", note: APPLE_NOTES[state.is] }] : [];
}

/** The end of the line for the one model of this Mac: it answers one request at a time, whoever asks. */
let last: Promise<unknown> = Promise.resolve();

/** Asks Apple's model with a session of its own. Nothing else ever answers in its place. */
export async function runApple({ system, prompt }: ModelRequest, signal: AbortSignal, check: () => void, live?: AnswerLive): Promise<ModelAnswer> {
  if (!helper) throw Object.assign(told(ModelError, "It answers only in the Solum app on a Mac."), { unsent: true as const });
  const before = last;
  let leave!: () => void;
  last = Promise.all([before, new Promise<void>((resolve) => { leave = resolve; })]);
  try {
    await new Promise<void>((resolve, reject) => {
      const stopped = () => reject(new Error("It was stopped."));
      if (signal.aborted) stopped(); else signal.addEventListener("abort", stopped, { once: true });
      void before.then(() => { signal.removeEventListener("abort", stopped); resolve(); });
    });
    if (!helper.current()) throw notStarted();
    signal.throwIfAborted();
    check();
    return await answerOf([1, "answer", system, prompt], signal, live);
  } finally { leave(); }
}

async function answerOf(request: unknown[], signal: AbortSignal, live?: AnswerLive): Promise<ModelAnswer> {
  const report = reporter(live), { written } = report;
  let text = "", end: Line | undefined, window: number | undefined, input: number | undefined;
  await run(request, signal, (line) => {
    if (end) return;
    window ??= whole(line.window);
    input ??= whole(line.input);
    if (typeof line.text === "string") text = line.text;
    if (typeof line.more === "string") text += line.more;
    if (line.done === true || typeof line.failed === "string") end = line;
    written.text = text;
    report.tell();
  });
  const failed = (end as Line | undefined)?.failed;
  if (failed !== undefined) {
    const error = failed === "tooLong" && window && input && !text
      ? told(ModelError, "This is too long for it: {input} of the {window} tokens that it can take in, together with its answer. Ask for less at once, or choose another model.", { input, window })
      : told(ModelError, has(FAILURES, failed) ? FAILURES[failed] : has(APPLE_NOTES, failed) ? APPLE_NOTES[failed] : FAILURES.failed);
    // What the state says, or that it is too long, comes before the model has done anything with it.
    throw Object.assign(error, !text && (failed === "tooLong" || has(APPLE_NOTES, failed)) && { unsent: true });
  }
  if (!end || !text.trim()) throw told(ModelError, FAILURES.failed);
  const output = whole((end as Line).output);
  return { text, ...(input && output && { usage: { inputTokens: input, cachedInputTokens: 0, outputTokens: output } }) };
}
