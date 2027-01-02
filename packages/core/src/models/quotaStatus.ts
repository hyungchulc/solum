import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { endsWithAll, inGroup } from "../processTree.js";
import { startProgram } from "../startProgram.js";
import { isOther, programSaid } from "./programs.js";
import { checkSignIn, CODEX_OFF, findExecutable } from "./providers.js";
import type { ModelLimit } from "./limits.js";
import { accountChangedAt, withoutAccount } from "./accountIds.js";
import { accountById, accountIsThere, accountRun, accounts, useAccount, type AccountRun } from "./aiAccounts.js";
import { accountStatus, bindCodexAccount, noteAccount, type AccountStatus } from "./accountStatus.js";
import { readCodexAccount } from "./accountPrograms.js";
import { askClaudeUsage, askGrokOrCursorUsage, type UsageAnswer } from "./usagePrograms.js";

export type QuotaRow = ModelLimit & {
  /** What the program says is in it. This tells one group from another. */
  group?: string;
  /** The short name that the program has for it, such as "Gemini Models". Only for the eye. */
  groupName?: string;
};
export type QuotaStatus = { model: string; at: string; signedIn: boolean | null; readings: QuotaRow[]; supported: boolean;
  /** What was reported before that is about another account. */
  since?: string;
  /** Of an account that was added, as the user has called it. */
  name?: string;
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
const nameIn = (x: unknown) => typeof x === "string" && /^[\p{L}\p{N} ._+()/,&:-]{1,192}$/u.test(x) ? x : undefined;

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
  const raw = obj(obj(root.command).data).groups, groups = array(raw), result: QuotaRow[] = [];
  if (Array.isArray(raw) && raw.length !== groups.length) odd();
  for (const item of groups) {
    const group = obj(item), name = nameIn(group.description), short = nameIn(group.name)?.trim();
    if (!name) { odd(); continue; }
    const seen = new Set<string>();
    const rows: QuotaRow[] = [];
    for (const bucket of array(group.buckets)) {
      const x = obj(bucket), window = x.window === "5h" ? "five_hour" : x.window === "weekly" ? "seven_day" : undefined;
      if (!window || typeof x.remaining_fraction !== "number" || !percent(x.remaining_fraction * 100)) { odd(); continue; }
      if (seen.has(window)) { odd(); rows.length = 0; break; }
      seen.add(window);
      const reset = typeof x.reset_time === "string" && /(?:Z|[+-]\d\d:\d\d)$/.test(x.reset_time) ? Date.parse(x.reset_time) : NaN;
      const row: QuotaRow = { ...reading("agy", window, 100 - x.remaining_fraction * 100, reset, now, name), ...(short && { groupName: short }) };
      if (x.reset_time != null && x.reset_time !== "" && (!Number.isFinite(reset) || window === "five_hour" && !row.resetsAt)) odd();
      rows.push(row);
    }
    if (!rows.length || result.some(x => x.group === name)) odd();
    else result.push(...rows);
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
    const x = obj(item), name = nameIn(x.display_name), only = /\b(opus|sonnet)\b/i.exec(name ?? "")?.[1]?.toLowerCase();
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
async function cliQuota(path: string, model: string, signal: AbortSignal, { run, only }: { run?: AccountRun; /** Of Codex, ask only who is signed in. */ only?: "account" } = {}): Promise<{ quota?: unknown; account?: unknown }> {
  const cwd = await mkdtemp(join(tmpdir(), "solum-quota-"));
  try {
    return await new Promise<{ quota?: unknown; account?: unknown }>((resolve) => {
      if (signal.aborted) return resolve({});
      const codex = model === "codex";
      const child = startProgram(path, [...run?.args ?? [], ...codex ? ["app-server", "--listen", "stdio://", ...CODEX_OFF] : ["usage", "--json"]],
        { cwd, ...(run && { env: run.env }), stdio: [codex ? "pipe" : "ignore", "pipe", "ignore"], windowsHide: true, detached: inGroup() });
      const end = endsWithAll(child);
      let finished = false, data = "", bytes = 0, answer: { quota?: unknown; account?: unknown } = {}, account: unknown, quota: unknown;
      const finish = (value: typeof answer = {}, soon = false) => {
        if (soon) end(true);
        if (finished) return;
        finished = true; answer = value;
        end(soon);
      };
      const stop = () => finish(undefined, true);
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
      child.on("error", () => { signal.removeEventListener("abort", stop); finish(); resolve({}); });
      child.on("close", code => {
        signal.removeEventListener("abort", stop);
        if (!codex && !finished && code === 0) { try { answer = { quota: JSON.parse(data) }; } catch { /* unknown */ } }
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

const PARSERS = { codex: codexQuota, claude: claudeQuota, grok: grokQuota, agy: agyQuota, "cursor-agent": cursorQuota };
/** The programs that are asked for their usage. Solum asks Grok and Cursor nothing else. */
export const QUOTA_PROGRAMS = Object.keys(PARSERS) as readonly (keyof typeof PARSERS)[];
const isAsked = (program: string): program is keyof typeof PARSERS => Object.hasOwn(PARSERS, program);

/** Of the login of this computer ("claude"), or of one account that was added: that is asked in its own folder, and stands under its own id. */
async function quotaOf(id: string, signal: AbortSignal): Promise<QuotaStatus | undefined> {
  const program = withoutAccount(id), run = accountRun(id), name = accountById(id)?.name;
  if (!isAsked(program) || id !== program && name === undefined) return undefined;
  const path = await findExecutable(program), said = path && await programSaid(path) || undefined;
  // Grok Build under the name of Cursor is asked as what it is.
  if (!path || signal.aborted || isOther(program, said) && !(program === "cursor-agent" && said?.is === "grok")) return undefined;
  // It must not be removed while its program could write into its folder.
  const over = run && useAccount(id);
  try {
    if (run && !accountIsThere(run)) return undefined;
    const apart = program === "grok" || program === "cursor-agent", bounds = { signal, timeoutMs: run ? 8_000 : 4_000 };
    // Those two say with their usage whether somebody is signed in. An unknown word as a command could be a prompt, so their help is read first.
    // Claude Code names the account with its answer. What was reported for another one before no longer counts then.
    const { signedIn, problem, who }: AccountStatus = apart ? { signedIn: null } : run || program === "claude" ? await accountStatus(id, bounds) : await checkSignIn(program, bounds) ?? { signedIn: null };
    if (program === "codex" && signedIn === false) noteAccount(id, false);
    const asked = new Date(), before = accountChangedAt(id);
    let answer: UsageAnswer = signedIn === false ? { signedOut: true } : problem ? {} : { failed: true };
    if ((apart || signedIn === true && !problem) && !signal.aborted) {
      try {
        if (apart) answer = await askGrokOrCursorUsage(program, path, signal, run?.env);
        else if (program === "claude") {
          answer = await askClaudeUsage(path, signal, run?.env);
          // Its usage names nobody, and somebody else can have signed in meanwhile. The numbers are only used when it is still the same account.
          if (answer.data !== undefined && (who?.email || who?.organization) && ((await accountStatus(id, bounds)).signedIn !== true || accountChangedAt(id) !== before)) answer = { failed: true };
        } else {
          const { quota, account } = await cliQuota(path, program, signal, { run }), now = readCodexAccount(account);
          if (program === "codex" && now !== undefined) noteAccount(id, now !== null, now?.mark);
          answer = quota === undefined ? { failed: true } : { data: quota };
        }
      } catch { /* no raw error or account information */ }
    }
    // It named its account with these numbers. When that is another one than before, they are of the one that is there now.
    const at = new Date(), since = accountChangedAt(id), began = asked.toISOString();
    let whole = answer.data !== undefined;
    const parse = answer.grokPlan ? cursorQuota : PARSERS[answer.grokBuild ? "grok" : program];
    const readings = whole ? parse(answer.data, at, () => { whole = false; }).map((row) => ({ ...row, model: id })) : [];
    return { model: id, ...(name !== undefined && { name }), at: at.toISOString(), asked: since > began ? since : began, signedIn: answer.signedOut ? false : apart ? readings.length ? true : null : problem ? null : signedIn,
      // Without a number of its own, what Claude has reported with its answers is still the best that is known.
      supported: program !== "claude" || readings.length > 0, readings, ...(since && { since }),
      ...(whole && readings.length && { whole }), ...(answer.failed && { failed: true }), ...(answer.grokBuild && { grokBuild: true }) };
  } finally { over?.(); }
}

/** Explicit read only, not a model request. All that can be asked, or `only` some, by program or by account. What it means for a limit that was hit is in limitChecks.ts. */
export async function refreshQuotaStatus(signal?: AbortSignal, { only = [...QUOTA_PROGRAMS, ...accounts().map(({ id }) => id)] }: { only?: readonly string[] } = {}): Promise<QuotaStatus[]> {
  const deadline = AbortSignal.timeout(20_000), bounded = signal ? AbortSignal.any([deadline, signal]) : deadline;
  return (await Promise.all(only.map((id) => quotaOf(id, bounded)))).flatMap((status) => status ?? []);
}
