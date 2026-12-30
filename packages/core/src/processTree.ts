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

/** One of Windows' own tools, and never one of that name from the PATH. */
export function systemTool(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const root = env.SystemRoot ?? env.windir;
  return root && win32.isAbsolute(root) ? win32.join(root, "System32", name) : undefined;
}
export const taskkillPath = (env?: NodeJS.ProcessEnv) => systemTool("taskkill.exe", env);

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
