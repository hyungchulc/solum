import type { ModelProviderInfo } from "../types.js";
import { accountIn, OWN_LOGIN, programIn } from "./accountIds.js";
import { atAccount } from "./aiAccounts.js";

type Check = { id: string; signedIn: boolean | null };
const evidence = new WeakMap<object, Map<string, { signedIn: boolean; at: number }>>();
/** Somebody can have signed in since in a way that Solum does not see, so a request looks again after this time. */
const SIGNED_OUT_MS = 5 * 60_000;

function loginKey(id: string): string {
  const account = accountIn(id);
  return account && account.account !== OWN_LOGIN ? `${account.program}@${account.account}` : programIn(id);
}

/** Remember only a definite answer. */
export function noteSignIn(scope: object, checks: readonly Check[]): void {
  const known = evidence.get(scope) ?? new Map<string, { signedIn: boolean; at: number }>();
  for (const { id, signedIn } of checks) {
    if (signedIn !== null) known.set(loginKey(id), { signedIn, at: performance.now() });
  }
  evidence.set(scope, known);
}

/** What the program said the last time that it was asked. */
export const signInOf = (scope: object, id: string): boolean | undefined => evidence.get(scope)?.get(loginKey(id))?.signedIn;

/** Presence still counts as installation. Neither this inventory nor an unknown status starts the CLI. `toAsk`: an old no counts as unknown. */
export function withSignIns(scope: object, models: ModelProviderInfo[], { toAsk = false, chosenLogin = atAccount } = {}): ModelProviderInfo[] {
  const known = evidence.get(scope);
  if (!known) return models;
  return models.map(model => {
    const parent = model.provider ?? model.id;
    const login = model.account ? model.id : chosenLogin(parent);
    const found = model.kind === "cli" ? known.get(loginKey(login)) : undefined;
    if (!found || toAsk && !found.signedIn && performance.now() - found.at >= SIGNED_OUT_MS) return model;
    const { signedIn } = found;
    return model.available ? { ...model, installed: true, available: signedIn, signedIn } : { ...model, signedIn };
  });
}
