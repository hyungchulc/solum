import { spawn } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { told, type SolumText } from "../texts.js";
import { accountIn, withoutAccount, type AccountProgram } from "./accountIds.js";
import { accountById, accountIsThere, accountMark, accountRun, sameAccountAs, seeAccount, type AccountRun } from "./aiAccounts.js";
import { catalogIdentity, findExecutable } from "./catalogProcess.js";
import type { SignInCheck } from "./providers.js";

type Json = Record<string, unknown>;
const object = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
/** Words of a program for the user to read. */
const words = (value: unknown) => typeof value === "string" && value.trim() && value.length <= 200 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value) ? value.trim() : undefined;

/** Only what the program itself says of the account. It is shown and never written down. */
export interface AccountWho { email?: string; organization?: string; plan?: string }
export interface AccountStatus {
  /** Null when the program gave no clear answer. */
  signedIn: boolean | null;
  who?: AccountWho;
  /** Why Solum does not use it, although somebody is signed in. */
  problem?: SolumText;
  /** Another account of the same program that is the same one. */
  same?: string;
}

export const PROGRAM_NAMES: Record<AccountProgram, string> = { claude: "Claude Code", codex: "Codex" };
const OUTPUT = 128 * 1024;

/** One of the program's own commands about its login. Nothing of it is kept, and it gets an empty folder to work in. */
async function command(path: string, args: readonly string[], env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<{ code: number | null; stdout: string }> {
  const cwd = await mkdtemp(join(tmpdir(), "solum-quota-"));
  try {
    return await new Promise((resolve) => {
      const group = process.platform !== "win32", child = spawn(path, args, { cwd, env, stdio: ["ignore", "pipe", "ignore"], windowsHide: true, detached: group });
      let stdout = "";
      const end = () => { if (child.pid) try { if (group) process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); } catch { /* It has ended by itself. */ } };
      const over = (code: number | null) => { signal.removeEventListener("abort", end); resolve({ code: signal.aborted ? null : code, stdout }); };
      if (signal.aborted) end(); else signal.addEventListener("abort", end, { once: true });
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => { if ((stdout += chunk).length > OUTPUT) { stdout = ""; end(); } });
      child.on("error", () => over(null));
      child.on("close", over);
    });
  } finally { await rm(cwd, { recursive: true, force: true }); }
}

/**
 * What `claude auth status` says. `apart` tells whether the login is one that Claude Code keeps by folder: its documentation says so of
 * a login with claude.ai and of an API key, and of nothing else.
 */
export function readClaudeStatus(stdout: string, code: number | null): { signedIn: boolean | null; who?: AccountWho; mark?: unknown[]; folder?: string; apart: boolean } {
  let said: Json = {};
  try { said = object(JSON.parse(stdout)); } catch { /* An older version, which has only its exit code. */ }
  const signedIn = typeof said.loggedIn === "boolean" ? said.loggedIn : code === 0 ? true : code === 1 ? false : null;
  const email = words(said.email), organization = words(said.orgName), plan = words(said.subscriptionType), id = words(said.orgId);
  return {
    signedIn, apart: said.authMethod === "claude.ai" || said.authMethod === "api_key", ...(typeof said.configDirectory === "string" && { folder: said.configDirectory }),
    ...(signedIn && { who: { ...(email && { email }), ...(organization && { organization }), ...(plan && { plan }) } }),
    ...(signedIn && (email || id) && { mark: ["claude", said.authMethod, email, id, plan] }),
  };
}

/** `account/read` of the app server of Codex. Null for nobody. Undefined when this version does not say. */
export function readCodexAccount(value: unknown): { who: AccountWho; mark?: unknown[] } | null | undefined {
  const { account, userId } = object(value);
  if (account === null) return null;
  const { type, email, planType, workspaceName } = object(account);
  if (typeof type !== "string") return undefined;
  const mail = words(email), organization = words(workspaceName), plan = words(planType), user = words(userId) ?? mail;
  return { who: { ...(mail && { email: mail }), ...(organization && { organization }), ...(plan && { plan }) }, ...(user && { mark: ["codex", type, user, organization, plan] }) };
}

/** Notes who it is, by the answer of the program. One that says nothing about that changes nothing. */
export function noteAccount(ledger: string, signedIn: boolean | null, mark?: readonly unknown[]): void {
  if (signedIn === false) seeAccount(ledger, null);
  else if (signedIn && mark) seeAccount(ledger, accountMark(mark));
}

/** Asks the app server of Codex who is signed in. It is a part of `quotaStatus.ts`, which speaks with that server. */
type AskCodex = (path: string, run: AccountRun | undefined, signal: AbortSignal) => Promise<unknown>;
let askCodex: AskCodex = async () => undefined;
export const bindCodexAccount = (ask: AskCodex): void => { askCodex = ask; };

const same = async (one: string, other: string) => one === other || await realpath(one).catch(() => one) === await realpath(other).catch(() => other);

/** Who is signed in, and whether Solum can be sure that it is apart from the other accounts. Starts only the program's own commands about its login. */
export async function accountStatus(id: string, { signal, timeoutMs = 15_000, program: given, env }: { signal?: AbortSignal; timeoutMs?: number; program?: string; env?: NodeJS.ProcessEnv } = {}): Promise<AccountStatus> {
  const { program } = accountIn(id) ?? { program: withoutAccount(id) as AccountProgram }, run = accountRun(id, env);
  if (run && !accountIsThere(run)) return { signedIn: false, problem: { key: "This account is not here any more." } };
  const path = given ?? await findExecutable(program), product = PROGRAM_NAMES[program];
  if (!path) return { signedIn: null, problem: { key: "The {command} command was not found on PATH.", params: { command: program } } };
  const deadline = AbortSignal.timeout(timeoutMs), bounded = signal ? AbortSignal.any([signal, deadline]) : deadline, ledger = run?.id ?? program;
  const done = (status: AccountStatus, mark?: readonly unknown[]): AccountStatus => {
    if (bounded.aborted || run && !accountIsThere(run)) return { signedIn: null };
    noteAccount(ledger, status.signedIn, mark);
    const other = status.signedIn ? sameAccountAs(ledger) : undefined;
    return { ...status, ...(other && { same: other }) };
  };
  if (program === "claude") {
    const { code, stdout } = await command(path, [...run?.args ?? [], "auth", "status"], run?.env ?? env ?? process.env, bounded), said = readClaudeStatus(stdout, code);
    const problem: SolumText | undefined = !run || said.signedIn !== true ? undefined
      : said.folder === undefined || !await same(said.folder, run.home) ? { key: "This version of {product} does not say that it uses the folder of this account, so Solum cannot be sure that your accounts stay apart. Update {product}, and check again.", params: { product } }
        : !said.apart ? { key: "This sign-in is of a kind that {product} does not keep for each folder, so it could mix with your other accounts. Solum does not use it. Remove the account, add it again, and sign in with your subscription.", params: { product } } : undefined;
    return done({ signedIn: said.signedIn, ...(said.who && { who: said.who }), ...(problem && { problem }) }, said.mark);
  }
  const { code } = await command(path, [...run?.args ?? [], "login", "status"], run?.env ?? env ?? process.env, bounded), signedIn = code === 0 ? true : code === 1 ? false : null;
  const account = signedIn ? readCodexAccount(await askCodex(path, run, bounded)) : undefined;
  return done(account === null ? { signedIn: false } : { signedIn, ...(account && { who: account.who }) }, account?.mark);
}

/** Has the program end its own login. True when it says that it did. */
export async function signOutAccount(run: AccountRun, timeoutMs = 20_000): Promise<boolean> {
  const { program } = accountIn(run.id)!, path = await findExecutable(program);
  if (!path) return false;
  const { code } = await command(path, [...run.args, ...(program === "claude" ? ["auth", "logout"] : ["logout"])], run.env, AbortSignal.timeout(timeoutMs));
  return code === 0;
}

const CHECKED_MS = 5 * 60_000;
const checked = new Map<string, { key: string; at: number }>();
/**
 * Right before a request goes to an account that was added: is it signed in, and is it apart from the others? Undefined when it is.
 * The answer holds for five minutes and for exactly this file of the program, since an update can keep its logins in another way.
 */
export async function accountProblem(id: string, path: string, signal: AbortSignal): Promise<SolumText | undefined> {
  const run = accountRun(id);
  if (!run) return undefined;
  const name = accountById(run.id)?.name;
  if (name === undefined) return { key: "The account that is to answer is not on this computer any more. Choose another one in the settings, under Models." };
  const key = (await catalogIdentity(path))?.key, before = checked.get(run.id);
  if (key && before?.key === key && performance.now() - before.at < CHECKED_MS) return undefined;
  checked.delete(run.id);
  const { signedIn, problem } = await accountStatus(run.id, { signal, program: path });
  if (problem) return problem;
  if (!signedIn) return { key: signedIn === false ? "Nobody is signed in to the account “{name}”. Sign in to it in the settings, under Models." : "The program did not say whether anybody is signed in to the account “{name}”. Check it in the settings, under Models.", params: { name } };
  if (key) checked.set(run.id, { key, at: performance.now() });
  return undefined;
}
/** After a failure, or once somebody has changed something about it. */
export const forgetAccountCheck = (id: string): void => { checked.delete(id); };

/** The same answer as for the login of this computer, in the words of `checkSignIn`. */
export async function accountSignIn(id: string, options: { signal?: AbortSignal; timeoutMs?: number }): Promise<SignInCheck> {
  const { program } = accountIn(id)!, { signedIn } = await accountStatus(id, options);
  return { signedIn, note: signedIn ? `${program} is signed in.` : signedIn === false ? `${program} is not signed in.` : `${program} did not say whether an account is signed in.` };
}
