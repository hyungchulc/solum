import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { endTree, inGroup } from "../processTree.js";
import { startProgram } from "../startProgram.js";
import { told, type SolumText } from "../texts.js";
import { accountIn, withoutAccount, type AccountProgram } from "./accountIds.js";
import { accountById, accountIsThere, accountMark, accountRun, sameAccountAs, seeAccount, type AccountRun } from "./aiAccounts.js";
import { ACCOUNT_KINDS, type AccountWho } from "./accountPrograms.js";
import { catalogIdentity, findExecutable } from "./catalogProcess.js";
import { programProblem } from "./programs.js";
import type { SignInCheck } from "./providers.js";

export interface AccountStatus {
  /** Null when the program gave no clear answer. */
  signedIn: boolean | null;
  who?: AccountWho;
  /** Why Solum does not use it, although somebody is signed in. */
  problem?: SolumText;
  /** Another account of the same program that is the same one. */
  same?: string;
}

const OUTPUT = 128 * 1024;

/** One of the program's own commands about its login. Nothing of it is kept, and it gets an empty folder to work in. */
async function command(path: string, args: readonly string[], env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<{ code: number | null; stdout: string }> {
  const cwd = await mkdtemp(join(tmpdir(), "solum-quota-"));
  try {
    return await new Promise<{ code: number | null; stdout: string }>((resolve) => {
      const child = startProgram(path, args, { cwd, env, stdio: ["ignore", "pipe", "ignore"], windowsHide: true, detached: inGroup() });
      let stdout = "";
      const end = () => endTree(child);
      const over = (code: number | null) => { signal.removeEventListener("abort", end); resolve({ code: signal.aborted ? null : code, stdout }); };
      if (signal.aborted) end(); else signal.addEventListener("abort", end, { once: true });
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => { if ((stdout += chunk).length > OUTPUT) { stdout = ""; end(); } });
      child.on("error", () => over(null));
      child.on("close", over);
      // Windows throws at once when the file is no program.
    }).catch(() => ({ code: null, stdout: "" }));
  } finally { await rm(cwd, { recursive: true, force: true }); }
}

/** Notes who it is, by the answer of the program. One that says nothing about that changes nothing. */
export function noteAccount(ledger: string, signedIn: boolean | null, mark?: readonly unknown[]): void {
  if (signedIn === false) seeAccount(ledger, null);
  else if (signedIn && mark) seeAccount(ledger, accountMark(mark));
}

/** Whether its own help lists each of these words as a command, for a program that would take an unknown one for a message. */
async function lists(program: AccountProgram, path: string, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<boolean> {
  const { listed, signIn, signOut, status } = ACCOUNT_KINDS[program];
  if (!listed) return true;
  const { code, stdout } = await command(path, ["--help"], env, signal), part = stdout.split(/^Commands:\s*$/m)[1]?.split(/^\S/m)[0] ?? "";
  return code === 0 && [signIn, signOut, status].every(([word]) => part.split(/\r?\n/).some((line) => /^ {2,}([a-z-]+)(?:\s|$)/.exec(line)?.[1] === word));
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
  const kind = ACCOUNT_KINDS[program], { product } = kind, path = given ?? await findExecutable(program);
  const wrong = given ? undefined : await programProblem(program);
  if (wrong) return { signedIn: null, problem: wrong };
  if (!path) return { signedIn: null, problem: { key: "The {command} command was not found on PATH.", params: { command: program } } };
  const deadline = AbortSignal.timeout(timeoutMs), bounded = signal ? AbortSignal.any([signal, deadline]) : deadline, ledger = run?.id ?? program, from = run?.env ?? env ?? process.env;
  if (!await lists(program, path, from, bounded)) return { signedIn: null, ...(!bounded.aborted && { problem: { key: "This version of {product} does not name the commands that Solum needs for its accounts. Update {product}, and check again.", params: { product } } }) };
  const said = await kind.read(await command(path, [...run?.args ?? [], ...kind.status], from, bounded), () => askCodex(path, run, bounded));
  const problem: SolumText | undefined = !run || said.signedIn !== true ? undefined
    : kind.namesFolder && (said.folder === undefined || !await same(said.folder, run.home)) ? { key: "This version of {product} does not say that it uses the folder of this account, so Solum cannot be sure that your accounts stay apart. Update {product}, and check again.", params: { product } }
      : said.apart === false ? { key: "This sign-in is of a kind that {product} does not keep for each folder, so it could mix with your other accounts. Solum does not use it. Remove the account, add it again, and sign in with your subscription.", params: { product } } : undefined;
  // Meanwhile it can have been stopped, or the account can have been removed.
  if (bounded.aborted || run && !accountIsThere(run)) return { signedIn: null };
  noteAccount(ledger, said.signedIn, said.mark);
  const other = said.signedIn ? sameAccountAs(ledger) : undefined;
  return { signedIn: said.signedIn, ...(said.signedIn && said.who && { who: said.who }), ...(problem && { problem }), ...(other && { same: other }) };
}

/** Has the program end its own login. True when it says that it did. */
export async function signOutAccount(run: AccountRun, timeoutMs = 20_000): Promise<boolean> {
  const { program } = accountIn(run.id)!, path = await findExecutable(program);
  const signal = AbortSignal.timeout(timeoutMs);
  if (!path || await programProblem(program) || !await lists(program, path, run.env, signal)) return false;
  return (await command(path, [...run.args, ...ACCOUNT_KINDS[program].signOut], run.env, signal)).code === 0;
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
