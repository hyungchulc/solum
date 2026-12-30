import { join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * For tests. On macOS and Linux a program is asked to end with SIGTERM. Windows has no such thing: there the same call ends the program in
 * the middle of what it does. So a test gives solumd a channel for the wish, and `stoppable.child.mjs`, loaded in solumd, hands it on as the
 * signal. What follows is the same code of solumd on every system.
 */
const windows = process.platform === "win32";
/** What a test adds to the arguments of Node and to `stdio`, to be able to ask. Nothing where the system can do it. */
export const stoppable = windows ? { args: ["--import", pathToFileURL(join(import.meta.dirname, "stoppable.child.mjs")).href], stdio: ["ipc"] } : { args: [], stdio: [] };

/**
 * What a real solumd needs of a Windows computer, for a test that gives it an environment of its own. Without them PowerShell takes 17
 * seconds to start. Its passwords go into files, so that no test touches the real Credential Manager. Nothing on the other systems.
 */
export const surroundings = windows ? {
  ...Object.fromEntries(["SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "PSModulePath", "PUBLIC", "ALLUSERSPROFILE", "OS"].flatMap((name) => process.env[name] === undefined ? [] : [[name, process.env[name]]])),
  SOLUM_CREDENTIALS: "file",
} : {};

/** Sends a signal, and SIGTERM as a wish to end also on Windows. */
export function signal(child, name) {
  // The channel closes with the program, which can have ended by itself in the meantime.
  if (windows && name === "SIGTERM" && child.connected) child.send(name, () => {});
  else child.kill(name);
}
