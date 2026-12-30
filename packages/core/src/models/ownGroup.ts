import type { ChildProcess } from "node:child_process";

/** Whether a program gets a group of its own, so that what it has started can be ended with it. Windows has none. */
export const OWN_GROUP = process.platform !== "win32";
const running = new Set<() => void>();
process.on("exit", () => { for (const end of running) end(); });

/** How long a program may take to end by itself after its input was closed, and then after SIGTERM. */
export const QUIET_MS = 2000, TERM_MS = 1000;

/**
 * Ends a program that was started with `detached: OWN_GROUP`, with all that it has started: first by closing its input, then with SIGTERM
 * and at the last with SIGKILL, so that it can finish what it has begun. With `soon` it begins with SIGTERM, for when somebody waits.
 * What is left of its group goes when the program has ended by itself, and when solumd does.
 */
export function endsWithGroup(child: ChildProcess): (soon?: boolean) => void {
  // Only until the program was collected: after that, the same number can belong to another group.
  let owned = child.pid !== undefined, ending = false, late: NodeJS.Timeout | undefined;
  const send = (signal: NodeJS.Signals) => {
    if (!owned) return;
    try { if (OWN_GROUP) process.kill(-child.pid!, signal); else child.kill(signal); } catch { /* Nothing of it is left. */ }
  };
  const end = () => {
    send("SIGKILL");
    // What has left the group could keep them open for ever.
    child.stdout?.destroy(); child.stderr?.destroy();
  };
  const term = () => { send("SIGTERM"); late = setTimeout(end, TERM_MS); };
  running.add(end);
  child.once("exit", () => { clearTimeout(late); if (ending) end(); else send("SIGKILL"); owned = false; running.delete(end); });
  child.once("error", () => { if (child.pid === undefined) running.delete(end); });
  return (soon = false) => {
    if (child.pid === undefined || ending && !soon) return;
    ending = true;
    clearTimeout(late);
    child.stdin?.end();
    if (soon) term(); else late = setTimeout(term, QUIET_MS);
  };
}
