import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSignIn, CODEX_OFF, findExecutable } from "./providers.js";
import type { ModelLimit } from "./limits.js";
import { endsWithGroup, OWN_GROUP } from "./ownGroup.js";
import { askClaudeUsage, askGrokOrCursorUsage, type UsageAnswer } from "./usagePrograms.js";

export type QuotaRow = ModelLimit & { group?: string };
export type QuotaStatus = { model: string; at: string; signedIn: boolean | null; readings: QuotaRow[]; supported: boolean;
  /** When the asking began. What the program says cannot be older than that by its own fault. */
  asked?: string;
  /** Every limit in the answer was understood. Only such a reading can say that there is room again. */
  whole?: boolean;
  /** Asking did not work, so nothing is known. An answer without a number is not that. */
  failed?: boolean;
  /** The command cursor-agent led to Grok Build, which has a sign-in and a limit of its own. */
  grokBuild?: boolean;
};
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
export function codexQuota(value: unknown, now: Date, odd = () => {}): QuotaRow[] {
  const response = obj(value), byId = obj(response.rateLimitsByLimitId);
  const primary = obj(byId.codex ?? response.rateLimits);
  if (primary.rateLimitReachedType) odd();
  if (typeof primary.limitId === "string" && primary.limitId !== "codex") return [];
  const found = new Map<string, QuotaRow>();
  for (const candidate of [primary.primary, primary.secondary]) {
    const x = obj(candidate), window = x.windowDurationMins === 300 ? "five_hour" : x.windowDurationMins === 10080 ? "seven_day" : undefined;
    if (!window || !percent(x.usedPercent)) { if (candidate) odd(); continue; }
    if (found.has(window)) return []; // Ambiguous duplicate window, not a safe account-wide reading.
    found.set(window, reading("codex", window, x.usedPercent, typeof x.resetsAt === "number" ? x.resetsAt * 1000 : NaN, now));
  }
  return [...found.values()];
}

/** Antigravity usage --json. Distinct model groups remain distinct. Only explicit 5h/weekly buckets are understood. */
export function agyQuota(value: unknown, now: Date, odd = () => {}): QuotaRow[] {
  const root = obj(value);
  if (root.status !== "SUCCESS") return [];
  const groups = array(obj(obj(root.command).data).groups), result: QuotaRow[] = [];
  for (const item of groups) {
    const group = obj(item), name = groupName(group.description);
    if (!name) { odd(); continue; }
    const seen = new Set<string>();
    const rows: QuotaRow[] = [];
    for (const bucket of array(group.buckets)) {
      const x = obj(bucket), window = x.window === "5h" ? "five_hour" : x.window === "weekly" ? "seven_day" : undefined;
      if (!window || typeof x.remaining_fraction !== "number" || !percent(x.remaining_fraction * 100)) { odd(); continue; }
      if (seen.has(window)) { odd(); rows.length = 0; break; }
      seen.add(window);
      const reset = typeof x.reset_time === "string" && /(?:Z|[+-]\d\d:\d\d)$/.test(x.reset_time) ? Date.parse(x.reset_time) : NaN;
      rows.push(reading("agy", window, 100 - x.remaining_fraction * 100, reset, now, name));
    }
    if (!result.some(x => x.group === name)) result.push(...rows);
  }
  return result;
}

/** A time with its zone, or nothing. */
const moment = (x: unknown) => typeof x === "string" && /(?:Z|[+-]\d\d:\d\d)$/.test(x) ? Date.parse(x) : NaN;
/** More than all of it is all of it. */
const usedOf = (x: unknown) => typeof x === "number" && x > 100 && x <= 1000 ? 100 : x;
const CLAUDE_WINDOWS = ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"] as const;

/** Claude Code get_usage: percent of 100, and a week for single models by name. It may change without notice, and a form that is not this one gives no number. */
export function claudeQuota(value: unknown, now: Date, odd = () => {}): QuotaRow[] {
  const limits = obj(obj(value).rate_limits), rows: QuotaRow[] = [];
  const add = (window: ModelLimit["window"], x: ObjectMap, group?: string) => {
    const used = usedOf(x.utilization);
    // Its answers to messages give a part of 1. One here could be either.
    if (!percent(used) || used > 0 && used < 1) return odd();
    const row = reading("claude", window, used, moment(x.resets_at), now, group), before = rows.findIndex(one => one.window === window && one.group === group);
    if (before < 0) rows.push(row); else if (rows[before]!.usedPct! < used) rows[before] = row;
  };
  // One that is null is not in this plan.
  for (const window of CLAUDE_WINDOWS) if (limits[window] !== null && limits[window] !== undefined) add(window, obj(limits[window]));
  for (const item of array(limits.model_scoped)) {
    const x = obj(item), name = groupName(x.display_name), only = /\b(opus|sonnet)\b/i.exec(name ?? "")?.[1]?.toLowerCase();
    if (!name) odd(); else if (only) add(`seven_day_${only as "opus" | "sonnet"}`, x); else add("seven_day", x, name);
  }
  return rows;
}

/** Of its billing period, for the plan as a whole: Cursor gives one number, also where the plan has several allowances. */
export function cursorQuota(value: unknown, now: Date, odd = () => {}): QuotaRow[] {
  const { usedPercent, resetsAt, status } = obj(value), used = usedOf(usedPercent);
  if (!percent(used)) { odd(); return []; }
  const row = reading("cursor-agent", "billing_period", used, moment(resetsAt), now);
  return [/limit|exceeded|exhausted|depleted/i.test(typeof status === "string" ? status : "") ? { ...row, reached: true } : row];
}

/** Grok's own answer for the period that runs now. It leaves out a value of zero, so none beside a period that is as it should be is 0% used. */
export function grokQuota(value: unknown, now: Date, odd = () => {}): QuotaRow[] {
  const root = obj(value), config = root.config === undefined ? root : obj(root.config), end = moment(obj(config.currentPeriod).end);
  const left = !Object.hasOwn(config, "creditUsagePercent"), used = left ? 0 : usedOf(config.creditUsagePercent);
  // Something that was left out is good enough for the screen, and never for saying that a limit is over.
  if (left) odd();
  // With credit that was paid ahead, it can leave out a number that is not zero.
  const isPaidAhead = Object.entries(config).some(([name, amount]) => /prepaid/i.test(name) && !!amount);
  if (!percent(used) || left && (!(end > now.getTime()) || isPaidAhead)) { odd(); return []; }
  return [reading("grok", "billing_period", used, end, now)];
}

const MAX_BYTES = 128 * 1024;
/** No prompt, login, auth-file parsing, raw account details or stderr retention. Bounded child with disposable cwd. */
async function cliQuota(path: string, model: string, signal: AbortSignal): Promise<unknown> {
  const cwd = await mkdtemp(join(tmpdir(), "solum-quota-"));
  try {
    return await new Promise<unknown>((resolve) => {
      if (signal.aborted) return resolve(undefined);
      const codex = model === "codex";
      const child = spawn(path, codex ? ["app-server", "--listen", "stdio://", ...CODEX_OFF] : ["usage", "--json"],
        { cwd, stdio: [codex ? "pipe" : "ignore", "pipe", "ignore"], windowsHide: true, detached: OWN_GROUP });
      const end = endsWithGroup(child);
      let finished = false, data = "", bytes = 0, answer: unknown;
      const finish = (value?: unknown, soon = false) => {
        if (soon) end(true);
        if (finished) return;
        finished = true; answer = value;
        end(soon);
      };
      const stop = () => finish(undefined, true);
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
      child.on("error", () => { signal.removeEventListener("abort", stop); finish(); resolve(undefined); });
      child.on("close", code => {
        signal.removeEventListener("abort", stop);
        if (!codex && !finished && code === 0) { try { answer = JSON.parse(data); } catch { /* unknown */ } }
        finish(answer); resolve(answer);
      });
      // It has closed its input, so it is about to end.
      child.stdin?.on("error", () => finish());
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
            send({ id: 2, method: "account/rateLimits/read", params: { excludeResetCreditDetails: true } });
          } else if (value.id === 2 && initialized) return finish(value.error ? undefined : value.result);
          // Notifications/server requests are never acted upon.
        }
      });
    });
  } finally { await rm(cwd, { recursive: true, force: true }); }
}

const PARSERS = { codex: codexQuota, claude: claudeQuota, grok: grokQuota, agy: agyQuota, "cursor-agent": cursorQuota };
/** The programs that are asked for their usage. Solum asks Grok and Cursor nothing else. */
export const QUOTA_PROGRAMS = Object.keys(PARSERS) as readonly (keyof typeof PARSERS)[];

/** Explicit read only, not a model request. What it means for a limit that was hit is in limitChecks.ts. */
export async function refreshQuotaStatus(signal?: AbortSignal, { only = QUOTA_PROGRAMS }: { only?: readonly (keyof typeof PARSERS)[] } = {}): Promise<QuotaStatus[]> {
  const deadline = AbortSignal.timeout(20_000), bounded = signal ? AbortSignal.any([deadline, signal]) : deadline;
  return (await Promise.all(only.map(async (model): Promise<QuotaStatus | undefined> => {
    const path = await findExecutable(model);
    if (!path || bounded.aborted) return undefined;
    const apart = model === "grok" || model === "cursor-agent";
    // Those two say with their usage whether somebody is signed in. An unknown word as a command could be a prompt, so their help is read first.
    const signIn = apart ? null : await checkSignIn(model, { signal: bounded, timeoutMs: 4_000 });
    const asked = new Date();
    let answer: UsageAnswer = signIn?.signedIn === false ? { signedOut: true } : { failed: true };
    if ((apart || signIn?.signedIn === true) && !bounded.aborted) {
      try {
        const data = apart || model === "claude" ? undefined : await cliQuota(path, model, bounded);
        answer = apart ? await askGrokOrCursorUsage(model, path, bounded) : model === "claude" ? await askClaudeUsage(path, bounded) : data === undefined ? { failed: true } : { data };
      } catch { /* no raw error or account information */ }
    }
    const at = new Date();
    let whole = answer.data !== undefined;
    const readings = whole ? PARSERS[answer.grokBuild ? "grok" : model](answer.data, at, () => { whole = false; }).map(row => ({ ...row, model })) : [];
    return { model, at: at.toISOString(), asked: asked.toISOString(), signedIn: answer.signedOut ? false : apart ? readings.length ? true : null : signIn?.signedIn ?? null,
      // Without a number of its own, what Claude has reported with its answers is still the best that is known.
      supported: model !== "claude" || readings.length > 0, readings,
      ...(whole && readings.length && { whole }), ...(answer.failed && { failed: true }), ...(answer.grokBuild && { grokBuild: true }) };
  }))).filter((x): x is QuotaStatus => !!x);
}
