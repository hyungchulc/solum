import { spawn } from "node:child_process";

/**
 * A script for /usr/bin/osascript, in JavaScript for Automation, for one app of macOS. It is made once, from text of this program alone:
 * what to look for comes as JSON over stdin, never as a part of the script and never as an argument, which other accounts of the computer
 * could see. `words` are the names of its functions that Solum can ask for.
 */
export const automation = (app: "Notes" | "Contacts" | "Mail", words: string, script: string) => String.raw`
ObjC.import('Foundation')
function run() {
  const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
  const wanted = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)))
  try {
    return said({ answer: { ${words} }[wanted.what](Application('${app}'), wanted) })
  } catch (error) {
    return said({ code: Number(error.errorNumber) || 0 })
  }
}
const GONE = -1728
// Only plain characters go over the pipe, so it does not matter in which encoding osascript writes.
const said = value => JSON.stringify(value).replace(/[^\x20-\x7e]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
const iso = date => date instanceof Date && !isNaN(date) ? date.toISOString() : null
const plain = text => String(text || '').normalize('NFC').toLowerCase()
${script}`;

export const OSASCRIPT = "/usr/bin/osascript";

export interface ScriptOptions {
  /** Only a test gives another one. */
  program?: string;
  timeoutMs: number;
  maxBytes: number;
  signal: AbortSignal;
}

/** How the program ended. `code` is an error number of macOS, or 0. */
export type ScriptEnd = { answer: unknown } | { failed: "stopped" | "late" | "much" } | { failed: "error"; code: number };

/** Runs one of these scripts once. Whatever happens, the program is over when this answers. */
export const runAutomation = (script: string, wanted: object, { program = OSASCRIPT, ...options }: ScriptOptions): Promise<ScriptEnd> =>
  askProgram(program, ["-l", "JavaScript", "-e", script], wanted, options);

/** One question to a program that takes it as JSON over stdin, and says `answer` or `code` as JSON over stdout. */
export function askProgram(program: string, args: readonly string[], wanted: object, { timeoutMs, maxBytes, signal }: Omit<ScriptOptions, "program">): Promise<ScriptEnd> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve({ failed: "stopped" });
    const { HOME, USER, LOGNAME, TMPDIR } = process.env;
    // Nothing else of what solumd was started with. macOS asks about the app that started solumd, not about osascript.
    const child = spawn(program, [...args], { env: { PATH: "/usr/bin:/bin", ...(HOME && { HOME }), ...(USER && { USER }), ...(LOGNAME && { LOGNAME }), ...(TMPDIR && { TMPDIR }) }, stdio: ["pipe", "pipe", "pipe"] });
    const parts: Buffer[] = [];
    let size = 0, complaint = "", why: "stopped" | "late" | "much" | undefined;
    const end = (reason: typeof why) => { why ??= reason; child.kill("SIGKILL"); };
    const stop = () => end("stopped"), timer = setTimeout(() => end("late"), timeoutMs);
    const over = (result: ScriptEnd) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      resolve(result);
    };
    signal.addEventListener("abort", stop, { once: true });
    child.stdin.on("error", () => {});
    child.stdout.on("data", (chunk: Buffer) => {
      if (why) return;
      if ((size += chunk.byteLength) > maxBytes) return end("much");
      parts.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => { complaint = (complaint + chunk.toString("utf8")).slice(-2000); });
    child.on("error", () => over({ failed: "error", code: 0 }));
    child.on("close", () => {
      if (why) return over({ failed: why });
      try {
        const said = JSON.parse(Buffer.concat(parts).toString("utf8")) as { answer?: unknown; code?: number };
        return over(said.answer === undefined ? { failed: "error", code: Number(said.code) || 0 } : { answer: said.answer });
      } catch {
        // Some errors, such as a missing permission, can end osascript before the script can catch them: "… (-1743)".
        over({ failed: "error", code: Number(/\((-\d{1,6})\)\s*$/.exec(complaint)?.[1] ?? 0) });
      }
    });
    child.stdin.end(JSON.stringify(wanted));
  });
}
