import {
  ACCOUNT_KINDS, ACCOUNT_PROGRAMS, accountById, accountIn, accountInUse, accounts, accountStatus, addAccount, chooseAccount, chosenAccount, findExecutable, programSaid, forgetAccountCheck, getSettings, isAccountProgram,
  assertExecutionAllowed, OWN_LOGIN, ONE_LOGIN, removeAccount, renameAccount, signOutAccount, tidyAccounts, updateSettings, workspaceKey, type AccountProgram, type AccountStatus, type AiAccount, type AiAccountsOf, type AiInstallState, type AiOneLogin, type ModelRole, type OneDb,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { refuse } from "./refuse.js";
import { InputError, reqString, type Input } from "./validate.js";

interface Call { ctx: SolumContext; params: string[]; body: Input; signal: AbortSignal; asked: boolean; taskAuthorized?: boolean }

const UI = "desktop_ui";
const productOf = (program: AccountProgram) => ACCOUNT_KINDS[program].product;
/** Only the window itself. Whoever else is on this computer must not lead what the user writes to another account. */
function owner({ ctx, asked, taskAuthorized }: Call): void {
  if (ctx.recoveryOnly || !asked || !taskAuthorized || workspaceKey(ctx.db) !== ctx.workspaceKey) throw refuse(403, "Only the app itself can change the accounts of your AI programs.");
}
const note = (ctx: SolumContext, target: string) =>
  assertExecutionAllowed({ action: "settings_change", target, provenance: "user_direct", actor: UI }, (decision) => ctx.db.recordAudit({ ...decision, actor: UI }));
const known = (id: string): AiAccount => {
  const found = accountById(id);
  if (!found) throw refuse(404, "This account is not here any more.");
  return found;
};

async function list(): Promise<{ programs: AiAccountsOf[] }> {
  return { programs: await Promise.all(ACCOUNT_PROGRAMS.map(async (program): Promise<AiAccountsOf> => {
    const answers = chosenAccount(program);
    return { program, product: productOf(program), asked: ACCOUNT_KINDS[program].asked, installed: await findExecutable(program) !== undefined, answers: answers === undefined ? null : `${program}@${answers}`, accounts: accounts(program) };
  })) };
}

export async function listAiAccounts(call: Call): Promise<{ programs: AiAccountsOf[]; oneLogin: AiOneLogin[] }> {
  owner(call); tidyAccounts();
  // Those that are here and cannot have a second login are named too, or it would look as if Solum had forgotten them. A cursor-agent that has said it is not Cursor is not named so. This starts nothing.
  const others = await Promise.all(Object.entries(ONE_LOGIN).map(async ([program, about]) => {
    const path = await findExecutable(program), said = path && await programSaid(path);
    return !path || program === "cursor-agent" && said && said.is !== "cursor" ? [] : [{ program, ...about }];
  }));
  return { ...await list(), oneLogin: others.flat() };
}

export async function addAiAccount(call: Call) {
  owner(call);
  const program = reqString(call.body, "program"), name = reqString(call.body, "name");
  if (!isAccountProgram(program)) throw new InputError("Solum keeps no accounts for this program.");
  const added = addAccount(program, name);
  note(call.ctx, `add the account ${added.name} (${added.id}) for ${productOf(program)}`);
  return { added: added.id, ...await list() };
}

export async function renameAiAccount(call: Call) {
  owner(call);
  const { id } = known(call.params[0]!), { name } = renameAccount(id, reqString(call.body, "name"));
  note(call.ctx, `call the account ${id} from now on: ${name}`);
  return list();
}

/** From the next start on, in every workspace of this user. */
export async function chooseAiAccount(call: Call) {
  owner(call);
  const id = reqString(call.body, "account"), found = accountIn(id);
  if (!found || found.model) throw new InputError("account must be one of the accounts.");
  const name = found.account === OWN_LOGIN ? "the login of this computer" : `the account ${known(id).name} (${id})`;
  note(call.ctx, `let ${name} answer for ${productOf(found.program)}`);
  chooseAccount(id);
  return list();
}

/** Asks the program itself who is signed in. The answer is for the screen, and nothing of it is written down. */
export async function aiAccountStatus(call: Call): Promise<{ status: AccountStatus }> {
  owner(call);
  const id = call.params[0]!, found = accountIn(id);
  if (!found || found.model) throw refuse(404, "This account is not here any more.");
  if (found.account !== OWN_LOGIN) known(id);
  forgetAccountCheck(id);
  return { status: await accountStatus(id, { signal: call.signal }) };
}

/** The program's own sign-in, in the folder of this account. It opens the page of its maker in the browser. */
export function signInAiAccount(call: Call): { install: AiInstallState } {
  owner(call);
  const { id, program, name } = known(call.params[0]!), installer = call.ctx.aiInstaller, workspace = call.ctx.workspaceKey;
  if (installer.busyFor(workspace)) throw refuse(409, "Another AI is being installed. Wait until that is done, or stop it.");
  assertExecutionAllowed({ action: "shell_exec", target: `Sign in to ${productOf(program)} with the account ${name} (${id})`, provenance: "user_direct", actor: UI }, (decision) => call.ctx.db.recordAudit({ ...decision, actor: UI }));
  return { install: installer.signIn(program, undefined, workspace, id) };
}

/** Out of the lists of this workspace too. In another workspace Auto passes it over, because it is not there. */
function takeOut(db: OneDb, id: string): void {
  const { providerPriority, roles, taskOverrides } = getSettings(db).models, without = (list: string[]) => list.filter((other) => other !== id);
  const orders = Object.entries(roles).filter(([, { order }]) => order.includes(id)).map(([role, { order }]) => [role, { order: without(order) }]);
  const picked = Object.entries(taskOverrides).filter(([, model]) => accountIn(model) && model.startsWith(id)).map(([role]) => [role, ""]);
  if (!providerPriority.includes(id) && !orders.length && !picked.length) return;
  updateSettings(db, { models: {
    ...(providerPriority.includes(id) && { providerPriority: without(providerPriority) }),
    ...(orders.length && { roles: Object.fromEntries(orders) as Record<ModelRole, { order: string[] }> }),
    ...(picked.length && { taskOverrides: Object.fromEntries(picked) as Record<ModelRole, string> }),
  } });
}

export async function removeAiAccount(call: Call) {
  owner(call);
  const { id, program, name } = known(call.params[0]!);
  if (accountInUse(id)) throw refuse(409, "This account is answering or signing in now. Wait until that is done, or stop it.");
  note(call.ctx, `remove the account ${name} (${id}) of ${productOf(program)}`);
  const { signedOut } = await removeAccount(id, signOutAccount);
  forgetAccountCheck(id);
  takeOut(call.ctx.db, id);
  return { signedOut, ...await list() };
}

type AccountRoute = readonly ["GET" | "POST" | "PATCH" | "DELETE", string, (call: Call) => unknown];
const root = "/api/ai-accounts";
export const AI_ACCOUNT_ROUTES: readonly AccountRoute[] = [
  ["GET", root, listAiAccounts],
  ["POST", root, addAiAccount],
  ["POST", `${root}/choice`, chooseAiAccount],
  ["PATCH", `${root}/:id`, renameAiAccount],
  ["DELETE", `${root}/:id`, removeAiAccount],
  ["POST", `${root}/:id/status`, aiAccountStatus],
  ["POST", `${root}/:id/sign-in`, signInAiAccount],
];
