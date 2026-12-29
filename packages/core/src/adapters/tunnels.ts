import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { findExecutable } from "../models/providers.js";

export type TunnelProgram = "tailscale" | "cloudflared";
export interface TunnelCheck {
  program: TunnelProgram;
  /** "stopped" is signed in and switched off. "unclear" is any other answer, such as without a network. */
  state: "missing" | "signed_out" | "stopped" | "ready" | "unclear";
  /** The public name that Tailscale gives this computer. */
  address?: string;
}

const LOOK_MS = 10_000;
/** These only read. Nothing here opens a tunnel, signs in or changes a setting. */
const QUESTIONS: Record<TunnelProgram, string[]> = { tailscale: ["status", "--json"], cloudflared: ["tunnel", "list", "--output", "json"] };

/** Asks the installed programs whether they are signed in. Only when the user wants to know, because it starts them. */
export async function checkTunnels({ signal, timeoutMs = LOOK_MS }: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<TunnelCheck[]> {
  return Promise.all((Object.keys(QUESTIONS) as TunnelProgram[]).map(async (program) => {
    const path = await findExecutable(program);
    if (!path) return { program, state: "missing" as const };
    const { failed, stdout, stderr } = await ask(path, QUESTIONS[program], timeoutMs, signal);
    return { program, ...(program === "tailscale" ? readTailscale(stdout) : { state: !failed ? "ready" as const : /origin cert|cert\.pem/i.test(stderr) ? "signed_out" as const : "unclear" as const }) };
  }));
}

function ask(path: string, args: string[], timeout: number, signal?: AbortSignal) {
  return new Promise<{ failed: boolean; stdout: string; stderr: string }>((resolve) => {
    execFile(path, args, { cwd: tmpdir(), timeout, killSignal: "SIGKILL", maxBuffer: 8 * 1024 * 1024, windowsHide: true, signal }, (error, stdout, stderr) => resolve({ failed: !!error, stdout, stderr }));
  });
}

/** It exits with an error while it is stopped, and still says why. Nothing else of what it prints is used, such as the other devices. */
function readTailscale(stdout: string): Pick<TunnelCheck, "state" | "address"> {
  let status: { BackendState?: unknown; Self?: { DNSName?: unknown } } | null;
  try { status = JSON.parse(stdout) as typeof status; } catch { return { state: "unclear" }; }
  const state = status?.BackendState, name = status?.Self?.DNSName;
  if (state === "NeedsLogin") return { state: "signed_out" };
  if (state === "Stopped") return { state: "stopped" };
  if (state !== "Running") return { state: "unclear" };
  return { state: "ready", ...(typeof name === "string" && /^[a-z0-9-]+(\.[a-z0-9-]+)+\.?$/i.test(name) && { address: `https://${name.replace(/\.$/, "")}` }) };
}
