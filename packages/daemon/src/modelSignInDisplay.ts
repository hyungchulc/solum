import { accountIn, atAccount, OWN_LOGIN, type ModelProviderInfo } from "@solum/core";

type Check = { id: string; signedIn: boolean | null };
const evidence = new WeakMap<object, Map<string, boolean>>();

function loginKey(id: string): string {
  const account = accountIn(id);
  return account && account.account !== OWN_LOGIN ? `${account.program}@${account.account}` : id.split(/[@/]/, 1)[0]!;
}

/** Remember only a definite answer from an explicitly requested status check. */
export function noteModelSignIn(scope: object, checks: readonly Check[]) {
  const known = evidence.get(scope) ?? new Map<string, boolean>();
  for (const { id, signedIn } of checks) {
    if (signedIn !== null) known.set(loginKey(id), signedIn);
  }
  evidence.set(scope, known);
}

/** Presence still counts as installation. Neither this inventory nor an unknown status starts the CLI. */
export function displayModelSignIns(scope: object, models: ModelProviderInfo[], chosenLogin = atAccount): ModelProviderInfo[] {
  const known = evidence.get(scope);
  if (!known) return models;
  return models.map(model => {
    const parent = model.provider ?? model.id;
    const login = model.account ? model.id : chosenLogin(parent);
    const signedIn = model.kind === "cli" ? known.get(loginKey(login)) : undefined;
    if (signedIn === undefined) return model;
    return model.available ? { ...model, installed: true, available: signedIn, signedIn } : { ...model, signedIn };
  });
}
