import { createHmac, randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelProviderInfo } from "../types.js";
import { told } from "../texts.js";
import { accountIn, bindAccountChanges, isAccountProgram, OWN_LOGIN, withoutAccount, type AccountProgram } from "./accountIds.js";

/**
 * More than one account of Claude Code and of Codex. Each has a folder of its own, which only the program itself fills: Solum tells it
 * the folder, and never opens what it keeps there. They are logins of this computer, as the one in ~/.claude is, so they are neither in
 * a workspace nor in a backup, an export or the sync, and every workspace of this user has the same ones.
 */
export interface AiAccount {
  /** "claude@1a2b3c4d" */
  id: string;
  program: AccountProgram;
  name: string;
  createdAt: string;
}

/** One program with its accounts, as the settings show them. No name or address of the person is in it: only `aiAccountStatus` asks for that. */
export interface AiAccountsOf {
  program: AccountProgram;
  product: string;
  installed: boolean;
  /** Which one answers: an id, or "claude@login" for the login of this computer. Null when that cannot be read, and then none does. */
  answers: string | null;
  accounts: AiAccount[];
}

const FOLDER = /^(claude|codex)-([0-9a-f]{8})$/, GONE = /^(?:claude|codex)-[0-9a-f]{8}\.gone$/;
export const ACCOUNT_NAME_MAX = 40;

/** Tests never meet the accounts of a person. */
export const accountsFolder = (home?: string): string => process.env.SOLUM_AI_ACCOUNTS_DIR
  || (process.env.VITEST && home === undefined ? join(tmpdir(), `solum-test-accounts-${process.pid}`) : join(home ?? homedir(), ".solum-ai-accounts"));

const isFolder = (path: string) => { try { return lstatSync(path).isDirectory(); } catch { return false; } };
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
function read(path: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch (error) { if (missing(error)) return undefined; }
  throw new Error("unreadable");
}
/** Whole or not at all, also when two windows of two workspaces write at once. */
function write(path: string, value: object): void {
  const beside = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(beside, JSON.stringify(value), { mode: 0o600, flag: "wx" });
    renameSync(beside, path);
  } catch (error) { rmSync(beside, { force: true }); throw error; }
}

function cleanName(name: unknown, program: AccountProgram, but?: string): string {
  // eslint-disable-next-line no-control-regex
  const text = typeof name === "string" ? name.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim() : "";
  if (!text || text.length > ACCOUNT_NAME_MAX) throw told(TypeError, "Give the account a name of at most {most} characters.", { most: ACCOUNT_NAME_MAX });
  if (accounts(program).some((other) => other.id !== but && other.name.toLowerCase() === text.toLowerCase())) throw told(TypeError, "Another account has this name already.");
  return text;
}

/** Those that were added in Solum, oldest first. */
export function accounts(program?: AccountProgram): AiAccount[] {
  let names: string[];
  try { names = readdirSync(accountsFolder()); } catch { return []; }
  return names.flatMap((name) => {
    const [, of, key] = FOLDER.exec(name) ?? [];
    if (!of || program && of !== program || leaving.has(`${of}@${key}`) || !isFolder(join(accountsFolder(), name))) return [];
    let about: Record<string, unknown> | undefined;
    try { about = read(join(accountsFolder(), name, "account.json")); } catch { /* It can still be removed. */ }
    return [{ id: `${of}@${key}`, program: of as AccountProgram, name: typeof about?.name === "string" ? about.name : key!, createdAt: typeof about?.createdAt === "string" ? about.createdAt : "" }];
  }).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

const folderOf = (id: string) => { const { program, account } = accountIn(id)!; return join(accountsFolder(), `${program}-${account}`); };
/** Of an account that was added. The login of this computer has none that Solum gives. */
export const accountHome = (id: string): string | undefined => {
  const found = accountIn(id);
  return found && found.account !== OWN_LOGIN ? join(folderOf(id), "home") : undefined;
};
export const accountById = (id: string): AiAccount | undefined => accounts().find((one) => one.id === id);

export function addAccount(program: AccountProgram, name: string, now = new Date()): AiAccount {
  const clean = cleanName(name, program), id = `${program}@${randomBytes(4).toString("hex")}`, folder = folderOf(id);
  mkdirSync(accountsFolder(), { recursive: true, mode: 0o700 });
  mkdirSync(folder, { mode: 0o700 });
  mkdirSync(join(folder, "home"), { mode: 0o700 });
  const about = { name: clean, createdAt: now.toISOString() };
  write(join(folder, "account.json"), about);
  return { id, program, ...about };
}

export function renameAccount(id: string, name: string): AiAccount {
  const found = accountById(id);
  if (!found) throw told(TypeError, "This account is not here any more.");
  const next = { ...found, name: cleanName(name, found.program, id) };
  write(join(folderOf(id), "account.json"), { name: next.name, createdAt: next.createdAt });
  return next;
}

const choicePath = (program: AccountProgram) => join(accountsFolder(), `answers-${program}.json`);
/** The account that answers for a program. Undefined when the choice is there and cannot be read: then nobody knows which one it is. */
export function chosenAccount(program: AccountProgram): string | undefined {
  try {
    const account = read(choicePath(program))?.account ?? OWN_LOGIN;
    return typeof account === "string" && accountIn(`${program}@${account}`)?.model === "" ? account : undefined;
  } catch { return undefined; }
}
/** From the next start on. What runs goes on with the account that it was started with. */
export function chooseAccount(id: string): void {
  const found = accountIn(id);
  if (!found || found.model || found.account !== OWN_LOGIN && !accountById(id)) throw told(TypeError, "This account is not here any more.");
  mkdirSync(accountsFolder(), { recursive: true, mode: 0o700 });
  write(choicePath(found.program), { account: found.account });
}

/**
 * Who would answer now. A plain name becomes the account that is chosen for it, and stays as it is for the login of this computer, so
 * nothing changes for somebody with one account. An account that is named stays that one.
 */
export function atAccount(id: string): string {
  const found = accountIn(id), plain = withoutAccount(id), program = plain.split("/")[0]!;
  if (!isAccountProgram(program)) return id;
  const chosen = chosenAccount(program);
  if (found) return found.account === OWN_LOGIN && chosen === OWN_LOGIN ? plain : id;
  // Without a readable choice it is nobody's, and never quietly the login of this computer.
  return chosen === OWN_LOGIN ? id : `${program}@${chosen ?? "00000000"}${plain.slice(program.length)}`;
}

/** For whoever reads what was done, such as "claude (Work)". */
export function accountLabel(id: string): string {
  const found = accountIn(id);
  if (!found || found.account === OWN_LOGIN) return withoutAccount(id);
  return `${withoutAccount(id)} (${accountById(`${found.program}@${found.account}`)?.name ?? found.account})`;
}

/** Where a request goes, by the company and the account: "Claude (Work)". Only "Claude" for the login of this computer. */
export const accountPlace = (id: string, company: string): string => accountHome(id) ? `${company}${accountLabel(id).slice(withoutAccount(id).length)}` : company;

/** The accounts as rows of their own, for the order of Auto and for the names of what they did. None while there is only the login of this computer. */
export function withAccounts(models: readonly ModelProviderInfo[]): ModelProviderInfo[] {
  const all = accounts();
  if (!all.length) return [...models];
  return models.flatMap((model): ModelProviderInfo[] => {
    const own = isAccountProgram(model.id) ? all.filter(({ program }) => program === model.id) : [];
    return own.length ? [model, { ...model, id: `${model.id}@${OWN_LOGIN}`, account: { program: own[0]!.program, account: OWN_LOGIN } },
      ...own.map(({ id, program, name }) => ({ ...model, id, name: `${model.name} (${name})`, account: { program, account: accountIn(id)!.account, name } }))] : [model];
  });
}

/** What would let a program answer with something else than what is signed in in its folder: keys, tokens and other services. */
const OTHERS: Record<AccountProgram, RegExp> = { claude: /^(?:ANTHROPIC_|CLAUDE|AWS_BEARER_TOKEN_BEDROCK$)/i, codex: /^(?:CODEX_|OPENAI_)/i };
/** How a network of a company is reached says nothing about an account. */
const NETWORK = /^(?:CLAUDE_CODE_CLIENT_(?:CERT|KEY|KEY_PASSPHRASE)|CLAUDE_CODE_CERT_STORE|CODEX_CA_CERTIFICATE)$/i;

export interface AccountRun {
  id: string;
  /** The folder of the program. */
  home: string;
  env: NodeJS.ProcessEnv;
  /** Before the command, for each start. */
  args: readonly string[];
}
/** How a program is started with an account that was added, from the given environment. Undefined for the login of this computer. */
export function accountRun(id: string, from: NodeJS.ProcessEnv = process.env): AccountRun | undefined {
  const found = accountIn(id), home = accountHome(id);
  if (!found || !home) return undefined;
  const { program, account } = found;
  const env = Object.fromEntries(Object.entries(from).filter(([name]) => !OTHERS[program].test(name) || NETWORK.test(name)));
  return {
    id: `${program}@${account}`, home, ...(program === "claude"
      // The second one is where Claude Code looks for a sign-in of the Console that it keeps outside of the first.
      ? { env: { ...env, CLAUDE_CONFIG_DIR: home, ANTHROPIC_CONFIG_DIR: join(home, "anthropic") }, args: [] }
      // By its own words this store is a file in that folder. For the keychain it promises nothing of the kind.
      : { env: { ...env, CODEX_HOME: home }, args: ["-c", 'cli_auth_credentials_store="file"'] }),
  };
}
/** Read again right before a start: the account can have been removed since. */
export const accountIsThere = ({ id, home }: AccountRun): boolean => !leaving.has(id) && isFolder(home);

const using = new Map<string, number>(), leaving = new Set<string>();
export const accountInUse = (id: string): boolean => !!using.get(id);
/** While a program works with it, it cannot be removed. Call the answer at the end. */
export function useAccount(id: string): () => void {
  using.set(id, (using.get(id) ?? 0) + 1);
  return () => { using.set(id, using.get(id)! - 1); };
}
/**
 * Takes an account away with all that its program keeps in its folder. `signOut` has the program end its login first, because on a Mac
 * that can be in the keychain. When it was the chosen one, the login of this computer answers again.
 */
export async function removeAccount(id: string, signOut: (run: AccountRun) => Promise<boolean>): Promise<{ signedOut: boolean }> {
  const found = accountById(id), run = accountRun(id);
  if (!found || !run) throw told(TypeError, "This account is not here any more.");
  if (accountInUse(id)) throw told(Error, "This account is answering or signing in now. Wait until that is done, or stop it.");
  leaving.add(id);
  try {
    const signedOut = await signOut(run).catch(() => false);
    if (chosenAccount(found.program) === accountIn(id)!.account) write(choicePath(found.program), { account: OWN_LOGIN });
    // First out of sight in one step. What a crash leaves then belongs to no account, and goes with `tidyAccounts`.
    renameSync(folderOf(id), `${folderOf(id)}.gone`);
    rmSync(seenPath(id), { force: true });
    tidyAccounts();
    return { signedOut };
  } finally { leaving.delete(id); }
}
/** Removes what a removal that was cut off has left. */
export function tidyAccounts(): void {
  let names: string[];
  try { names = readdirSync(accountsFolder()); } catch { return; }
  for (const name of names.filter((name) => GONE.test(name))) rmSync(join(accountsFolder(), name), { recursive: true, force: true });
}

/** By what is counted: "claude" for the login of this computer, "claude@1a2b3c4d" for another one. */
const seenPath = (ledger: string) => join(accountsFolder(), `seen-${ledger.replace("@", "-")}.json`);
/** A mark that says whether it is the same account as before, and not which one. The key is of this computer alone. */
export function accountMark(parts: readonly unknown[]): string {
  const path = join(accountsFolder(), "marks.key");
  mkdirSync(accountsFolder(), { recursive: true, mode: 0o700 });
  try { writeFileSync(path, randomBytes(32), { mode: 0o600, flag: "wx" }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  return createHmac("sha256", readFileSync(path)).update(JSON.stringify(parts)).digest("base64url");
}
/**
 * What a program has said about who is signed in: the mark of the account, or null for nobody. When that is not who it was before,
 * everything that it had reported until now no longer counts. The first look says nothing about earlier reports.
 */
export function seeAccount(ledger: string, mark: string | null, now = new Date()): void {
  let before: Record<string, unknown> | undefined, damaged = false;
  try { before = read(seenPath(ledger)); } catch { damaged = true; }
  if (before && before.mark === mark) return;
  const first = !before && !damaged && mark !== null;
  mkdirSync(accountsFolder(), { recursive: true, mode: 0o700 });
  write(seenPath(ledger), { mark, ...(!first && { changedAt: now.toISOString() }) });
}
bindAccountChanges((ledger) => {
  if (!isAccountProgram(withoutAccount(ledger))) return undefined;
  try { const at = read(seenPath(ledger))?.changedAt; return typeof at === "string" ? at : undefined; } catch { return undefined; }
});
/** Another account of the same program for which it has named the same person and organization. */
export function sameAccountAs(ledger: string): string | undefined {
  const markOf = (of: string) => { try { return read(seenPath(of))?.mark; } catch { return undefined; } };
  const program = withoutAccount(ledger), mark = markOf(ledger);
  return typeof mark !== "string" || !isAccountProgram(program) ? undefined : [program, ...accounts(program).map(({ id }) => id)].find((other) => other !== ledger && markOf(other) === mark);
}
