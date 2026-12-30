import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { endTree, inGroup } from "../processTree.js";
import { startProgram } from "../startProgram.js";
import { isOther, programSaid } from "./programs.js";
import { checkSignIn, findExecutable } from "./providers.js";
import type { ModelLimit } from "./limits.js";
import { accountChangedAt, accountIn } from "./accountIds.js";
import { accountRun, accounts, type AccountRun } from "./aiAccounts.js";
import { accountStatus, bindCodexAccount, noteAccount } from "./accountStatus.js";
import { ACCOUNT_KINDS, readCodexAccount } from "./accountPrograms.js";

export type QuotaRow = ModelLimit & { group?: string };
export type QuotaStatus = { model: string; at: string; signedIn: boolean | null; readings: QuotaRow[]; supported: boolean; /** What was reported before that is about another account. */ since?: string };
type ObjectMap = Record<string, unknown>;
const obj = (x: unknown): ObjectMap => x && typeof x === "object" && !Array.isArray(x) ? x as ObjectMap : {};
const array = (x: unknown): unknown[] => Array.isArray(x) ? x.slice(0, 32) : [];
const percent = (val: unknown): val is number => typeof val === "number" && Number.isFinite(val) && val >= 0 && val <= 100;
const groupName = (x: unknown) => typeof x === "string" && /^[\p{L}\p{N} ._+()/,&:-]{1,192}$/u.test(x) ? x : undefined;

function reading(model: string, window: ModelLimit["window"], usedPct: number, reset: number, now: Date, group?: string): QuotaRow {
  const valid = Number.isFinite(reset) && reset > 0 && reset < now.getTime() + 32 * 86_400_000;
  return { model, window, usedPct, at: now.toISOString(), reached: false, over: valid && reset <= now.getTime(),
    room: false, ...(valid && { resetsAt: new Date(reset).toISOString() }), ...(group && {group}) };
}

/** Codex account/rateLimits/read, default Codex subscription bucket only. Never infer window from primary/secondary position. */
export function codexQuota(value: unknown, now: Date): QuotaRow[] {
  const response = obj(value), byId = obj(response.rateLimitsByLimitId);
  const primary = obj(byId.codex ?? response.rateLimits);
  if (typeof primary.limitId === "string" && primary.limitId !== "codex") return [];
  const found = new Map<string, QuotaRow>();
  for (const candidate of [primary.primary, primary.secondary]) {
    const x = obj(candidate), window = x.windowDurationMins === 300 ? "five_hour" : x.windowDurationMins === 10080 ? "seven_day" : undefined;
    if (!window || !percent(x.usedPercent)) continue;
    if (found.has(window)) return []; // Ambiguous duplicate window, not a safe account-wide reading.
    found.set(window, reading("codex", window, x.usedPercent, typeof x.resetsAt === "number" ? x.resetsAt * 1000 : NaN, now));
  }
  return [...found.values()];
}

/** Antigravity usage --json. Distinct model groups remain distinct. Only explicit 5h/weekly buckets are understood. */
export function agyQuota(value: unknown, now: Date): QuotaRow[] {
  const root = obj(value);
  if (root.status !== "SUCCESS") return [];
  const groups = array(obj(obj(root.command).data).groups), result: QuotaRow[] = [];
  for (const item of groups) {
    const group = obj(item), name = groupName(group.description);
    if (!name) continue;
    const seen = new Set<string>();
    const rows: QuotaRow[] = [];
    for (const bucket of array(group.buckets)) {
      const x = obj(bucket), window = x.window === "5h" ? "five_hour" : x.window === "weekly" ? "seven_day" : undefined;
      if (!window || typeof x.remaining_fraction !== "number" || !percent(x.remaining_fraction * 100)) continue;
      if (seen.has(window)) { rows.length = 0; break; }
      seen.add(window);
      const reset = typeof x.reset_time === "string" && /(?:Z|[+-]\d\d:\d\d)$/.test(x.reset_time) ? Date.parse(x.reset_time) : NaN;
      rows.push(reading("agy", window, 100 - x.remaining_fraction * 100, reset, now, name));
    }
    if (!result.some(x => x.group === name)) result.push(...rows);
  }
  return result;
}

const MAX_BYTES = 128 * 1024;
/** No prompt, login, auth-file parsing, raw account details or stderr retention. Bounded child with disposable cwd. */
async function cliQuota(path: string, model: string, signal: AbortSignal, { run, only }: { run?: AccountRun; /** Of Codex, ask only who is signed in. */ only?: "account" } = {}): Promise<{ quota?: unknown; account?: unknown }> {
  const cwd = await mkdtemp(join(tmpdir(), "solum-quota-"));
  try {
    return await new Promise<{ quota?: unknown; account?: unknown }>((resolve) => {
      if (signal.aborted) return resolve({});
      const codex = model === "codex";
      const child = startProgram(path, [...run?.args ?? [], ...codex ? ["app-server", "--listen", "stdio://"] : ["usage", "--json"]],
        { cwd, ...(run && { env: run.env }), stdio: [codex ? "pipe" : "ignore", "pipe", "ignore"], windowsHide: true, detached: inGroup() });
      let finished = false, data = "", bytes = 0, answer: { quota?: unknown; account?: unknown } = {}, account: unknown, quota: unknown;
      const finish = (value: typeof answer = {}) => {
        if (finished) return;
        finished = true; answer = value;
        signal.removeEventListener("abort", stop);
        child.stdin?.end();
        if (child.exitCode === null && child.signalCode === null) endTree(child);
      };
      const stop = () => finish();
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
      child.on("error", () => { finish(); resolve({}); });
      child.on("close", code => {
        if (!codex && !finished && code === 0) { try { answer = { quota: JSON.parse(data) }; } catch { /* unknown */ } }
        finish(answer); resolve(answer);
      });
      child.stdin?.on("error", stop);
      const send = (value: ObjectMap) => { if (!finished) child.stdin?.write(JSON.stringify(value) + "\n"); };
      if (codex) send({ id: 1, method: "initialize", params: { clientInfo: { name: "solum", version: "0.1.0" }, capabilities: { experimentalApi: false, requestAttestation: false, explicitGatewayOauth: true } } });
      let initialized = false;
      child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
        if (finished) return;
        bytes += Buffer.byteLength(chunk);
        if (bytes > MAX_BYTES) return finish();
        data += chunk;
        if (!codex) return;
        let nl: number;
        while ((nl = data.indexOf("\n")) >= 0) {
          let value: ObjectMap;
          try { value = obj(JSON.parse(data.slice(0, nl))); } catch { return finish(); }
          data = data.slice(nl + 1);
          if (value.id === 1 && !initialized) {
            if (!value.result || value.error) return finish();
            initialized = true;
            send({ method: "initialized" });
            send({ id: 3, method: "account/read", params: {} });
          } else if (value.id === 3 && initialized) {
            // An older version does not know the question. Then nobody knows who it is.
            account = value.error ? undefined : value.result;
            if (only) return finish({ account });
            send({ id: 2, method: "account/rateLimits/read", params: { excludeResetCreditDetails: true } });
          } else if (value.id === 2 && initialized) {
            quota = value.error ? undefined : value.result;
            if (account === undefined) return finish({ quota });
            send({ id: 4, method: "account/read", params: {} });
          } else if (value.id === 4 && initialized) {
            // Somebody else can have signed in meanwhile. The numbers are only used when it was one and the same account all the time.
            const who = (from: unknown) => JSON.stringify(readCodexAccount(from));
            return finish(!value.error && who(value.result) === who(account) ? { quota, account } : {});
          }
          // Notifications/server requests are never acted upon.
        }
      });
      // Windows throws at once when the file is no program.
    }).catch(() => ({}));
  } finally { await rm(cwd, { recursive: true, force: true }); }
}

bindCodexAccount(async (path, run, signal) => (await cliQuota(path, "codex", signal, { run, only: "account" })).account);

/** One account that was added. Its numbers are asked in its own folder and stand under its own id. */
async function accountQuota(id: string, signal: AbortSignal): Promise<QuotaStatus | undefined> {
  const run = accountRun(id), program = accountIn(id)!.program, path = await findExecutable(program);
  if (!path || !run || signal.aborted) return undefined;
  const { signedIn, problem } = await accountStatus(id, { signal, timeoutMs: 8_000 });
  const found = program === "codex" && signedIn && !problem && !signal.aborted ? await cliQuota(path, program, signal, { run }).catch(() => undefined) : undefined;
  return { model: id, at: new Date().toISOString(), signedIn: problem ? null : signedIn, supported: program === "codex", readings: found ? codexQuota(found.quota, new Date()) : [] };
}

/** Explicit read only, not a model request. Results stay separate from routing's traffic-derived limit log. */
export async function refreshQuotaStatus(signal?: AbortSignal, {supportedOnly=false,watch=[]}:{supportedOnly?:boolean;/** Beside the supported ones: only whether it is still the same account. */watch?:readonly string[]}={}): Promise<QuotaStatus[]> {
  const deadline = AbortSignal.timeout(20_000), bounded = signal ? AbortSignal.any([deadline, signal]) : deadline;
  return (await Promise.all([...(supportedOnly ? ["codex", "agy", ...watch] : ["codex", "claude", "grok", "agy"]).map(async model => {
    const path = await findExecutable(model);
    if (!path || bounded.aborted || isOther(model, await programSaid(path))) return undefined;
    const supported = model === "codex" || model === "agy";
    // Current Grok Build help does not expose whoami; an unknown positional command could be a prompt.
    // Claude Code names the account with its answer. What was reported for another one before no longer counts then.
    const signIn = model === "grok" ? null : model === "claude" ? await accountStatus(model, { signal: bounded, timeoutMs: 4_000 }) : await checkSignIn(model, { signal: bounded, timeoutMs: 4_000 });
    if (model === "codex" && signIn?.signedIn === false) noteAccount(model, false);
    let readings: QuotaRow[] = [];
    if (supported && signIn?.signedIn === true && !bounded.aborted) {
      try {
        const { quota: data, account } = await cliQuota(path, model, bounded), now = new Date(), who = readCodexAccount(account);
        if (model === "codex" && who !== undefined) noteAccount(model, who !== null, who?.mark);
        readings = model === "codex" ? codexQuota(data, now) : agyQuota(data, now);
      } catch { /* no raw error or account information */ }
    }
    return { model, at: new Date().toISOString(), signedIn: signIn?.signedIn ?? null, supported, readings };
  }), ...accounts().filter(({ program }) => supportedOnly ? program === "codex" : ACCOUNT_KINDS[program].asked).map(({ id }) => accountQuota(id, bounded))])).flatMap((status) => status ? { ...status, ...(accountChangedAt(status.model) && { since: accountChangedAt(status.model) }) } : []);
}
