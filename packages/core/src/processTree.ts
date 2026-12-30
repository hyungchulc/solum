import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { win32 } from "node:path";

/**
 * Ends a program with everything that it has started, on all three systems. On macOS and Linux it is started as a group of its own
 * (`detached: inGroup()`), and the group is ended. Windows has no such groups, so its own `taskkill` looks for what the program has
 * started, and for what that has started. It cannot find what a program has left behind that has ended by itself before, and nothing is
 * ended when Solum itself is ended from outside. A job object would do both, but needs a helper of Solum's (#758).
 */
export const inGroup = (platform: NodeJS.Platform = process.platform) => platform !== "win32";

/** How long Windows may take for it. After that the program itself is ended at least. */
const TREE_MS = 4000;

/** Windows' own tool, and never one of that name from the PATH. */
export function taskkillPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const root = env.SystemRoot ?? env.windir;
  return root && win32.isAbsolute(root) ? win32.join(root, "System32", "taskkill.exe") : undefined;
}

export function endTree(child: ChildProcess, { platform = process.platform, taskkill = taskkillPath(), atExit = false }: {
  platform?: NodeJS.Platform;
  taskkill?: string;
  /** Solum is ending, so nothing that waits would still happen. */
  atExit?: boolean;
} = {}): void {
  const { pid } = child;
  if (pid === undefined) return;
  if (inGroup(platform)) {
    try { process.kill(-pid, "SIGKILL"); } catch { /* It has ended by itself. */ }
    return;
  }
  const gone = () => child.exitCode !== null || child.signalCode !== null;
  // At last the program itself. What of it is out of reach could keep its output open for ever, and nobody waits for that.
  const last = () => { if (!gone()) child.kill("SIGKILL"); child.stdout?.destroy(); child.stderr?.destroy(); };
  // When it has ended, the same number can belong to another program. First the others, because they are found only through it.
  if (gone() || !taskkill) return last();
  const args = ["/PID", String(pid), "/T", "/F"], how = { stdio: "ignore", windowsHide: true, timeout: TREE_MS } as const;
  if (atExit) { spawnSync(taskkill, args, how); return last(); }
  spawn(taskkill, args, how).once("error", last).once("close", last);
}

const running = new Set<(atExit?: boolean) => void>();
process.on("exit", () => { for (const end of running) end(true); });

/**
 * For a program that is only asked something and leaves nothing behind. What it has started also ends when it ends by itself, and when
 * Solum does. On Windows only as far as `endTree` can. The answer ends it at once.
 */
export function endsWithAll(child: ChildProcess): () => void {
  // Only until the program was collected: after that, the same number can belong to another group.
  let owned = child.pid !== undefined;
  const end = (atExit = false) => { if (owned) endTree(child, { atExit }); };
  running.add(end);
  child.once("exit", () => {
    // Windows finds what it has started only through the program itself, and that is gone.
    if (inGroup()) end();
    owned = false; running.delete(end);
  });
  child.once("error", () => { if (child.pid === undefined) running.delete(end); });
  return () => end();
}
