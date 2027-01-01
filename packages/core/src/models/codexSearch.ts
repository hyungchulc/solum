import { catalogIdentity, findExecutable, metadataCommand, type CatalogIdentity } from "./catalogProcess.js";
import { cleanProbeText, hasCodexSearchMode } from "./cliCapabilityProbe.js";
import { inspectProgram } from "./programs.js";

// The chat path may consume an observation, never start a discovery command or replay a prompt to try the other spelling.
let observed: { key: string; mode: boolean; at: number } | undefined;
const pending = new Map<string, Promise<void>>();
const REFRESH_MS = 5 * 60_000;

export function rememberCodexSearch(identity: CatalogIdentity, help: string | undefined): void {
  observed = { key: identity.key, mode: hasCodexSearchMode(help), at: performance.now() };
}

export async function discoverCodexSearch(): Promise<void> {
  const path = await findExecutable("codex");
  if (!path) return;
  const identity = await catalogIdentity(path);
  if (!identity) return;
  const age = observed ? performance.now() - observed.at : Infinity;
  if (observed?.key === identity.key && age >= 0 && age < REFRESH_MS) return;
  const existing = pending.get(identity.key);
  if (existing) return existing;
  const probe = (async () => {
    const version = await inspectProgram("codex", path);
    if ((await catalogIdentity(path))?.key !== identity.key) return;
    const help = version.is === "codex" ? await metadataCommand(path, "codex-help") : undefined;
    if ((await catalogIdentity(path))?.key === identity.key) rememberCodexSearch(identity, help?.stdout);
  })();
  pending.set(identity.key, probe);
  try { await probe; } finally { pending.delete(identity.key); }
}

export function codexSearchArgs(args: string[], identity: CatalogIdentity): string[] {
  const index = args.indexOf("--web-search"), mode = args[index + 1];
  if (index < 0 || (mode !== "disabled" && mode !== "live")) throw new TypeError("Expected an explicit Codex search mode.");
  // A long chat can outlast the refresh interval. A replacement invalidates the observation immediately.
  return observed?.key === identity.key && observed.mode ? args : args.toSpliced(index, 2, "-c", 'web_search="' + mode + '"');
}

export function codexDiagnostic(text: string): string {
  return cleanProbeText(text, text.length).split(/\r?\n/).filter((line) =>
    !/^\s*warning:\s*-c\/--config for web_search is deprecated\.\s*Use --web-search <MODE>(?: instead)?\.?\s*$/i.test(line)).join("\n").trim();
}

export function codexSignedOut(text: string): boolean {
  return /^(?:error:\s*)?not logged in\.?(?:\s+run [\x60"']?codex login[\x60"']?(?: or set [\x60"']?CODEX_API_KEY[\x60"']?)?\.?)?$/i.test(codexDiagnostic(text).split("\n").at(-1)?.trim() ?? "");
}
