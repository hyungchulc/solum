import type { ChildProcess } from "node:child_process";

/** Whether a program gets a group of its own, so that what it has started can be ended with it. Windows has none. */
export const OWN_GROUP = process.platform !== "win32";
const running = new Set<() => void>();
process.on("exit", () => { for (const end of running) end(); });

/** Ends a program that was started with `detached: OWN_GROUP`, with all that it has started. It also happens when the program ends by itself, and when solumd does. */
export function endsWithGroup(child: ChildProcess): () => void {
  // Only until the program was collected: after that, the same number can belong to another group.
  let owned = child.pid !== undefined;
  const end = () => {
    if (!owned) return;
    try { if (OWN_GROUP) process.kill(-child.pid!, "SIGKILL"); else child.kill("SIGKILL"); } catch { /* Nothing of it is left. */ }
  };
  running.add(end);
  child.once("exit", () => { end(); owned = false; running.delete(end); });
  child.once("error", () => { if (child.pid === undefined) running.delete(end); });
  return end;
}
