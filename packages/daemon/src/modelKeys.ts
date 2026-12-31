import { apiKeyLabel, ApiKeys, assertExecutionAllowed, vendorOf, workspaceKey } from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError, refuse } from "./refuse.js";
import { InputError, optStrings, reqString, type Input } from "./validate.js";

/**
 * The user's own keys for the official APIs of model companies (#516). A key comes in with one request and goes to the secure storage
 * of this computer. No answer, log line or error has it or a part of it: each route answers with the same list, which says only which
 * companies have one, which models they list for it and which of those the user has chosen.
 */
interface KeyCall { ctx: SolumContext; params: string[]; body: Input; workspaceSeen?: string; signal: AbortSignal }

const UI_ACTOR = "desktop_ui";

/** Each change is one press of the user, for the workspace that they see. */
function begin(call: KeyCall, target?: (name: string) => string, slot = call.params[0]!) {
  const { ctx } = call, vendor = vendorOf(slot);
  if (ctx.recoveryOnly || call.workspaceSeen !== ctx.workspaceKey || workspaceKey(ctx.db) !== ctx.workspaceKey) throw refuse(409, "Solum has another workspace open now, or a backup was restored in this one. Nothing was done. Refresh to see it.");
  if (!vendor) throw new HttpError(404, "Unknown model company.");
  const keys = new ApiKeys(ctx.db), name = keys.list().find((key) => key.slot === slot)?.name;
  if (target) assertExecutionAllowed({ action: "settings_change", target: target(apiKeyLabel({ vendor, name })), provenance: "user_direct", actor: UI_ACTOR }, (decision) => ctx.db.recordAudit({ ...decision, actor: UI_ACTOR }));
  return { vendor, slot, keys };
}

export const modelKeys = ({ ctx }: Pick<KeyCall, "ctx">) => ({ keys: new ApiKeys(ctx.db).list() });

export async function saveModelKey(call: KeyCall) {
  // Before the log: what is wrong with a key is said without the key.
  const key = reqString(call.body, "key"), agreed = reqString(call.body, "agreed");
  const { slot, keys } = begin(call, (name) => `use your own key for ${name}, which bills you for each use`);
  await keys.save(slot, key, agreed);
  return modelKeys(call);
}

/** One more key for a company, beside the first. */
export async function addModelKey(call: KeyCall) {
  const company = reqString(call.body, "vendor"), name = reqString(call.body, "name"), key = reqString(call.body, "key"), agreed = reqString(call.body, "agreed");
  if (company.includes("@")) throw new InputError("vendor must be a company.");
  const { vendor, keys } = begin(call, (of) => `use one more key of your own for ${of}, which bills you for each use`, company);
  await keys.add(vendor, name, key, agreed);
  return modelKeys(call);
}

export async function removeModelKey(call: KeyCall) {
  const { slot, keys } = begin(call, (name) => `remove your key for ${name}`);
  await keys.remove(slot);
  return modelKeys(call);
}

/** Reads the list of models with the key. It asks no model. */
export async function checkModelKey(call: KeyCall) {
  const { slot, keys } = begin(call);
  await keys.check(slot, call.signal);
  return modelKeys(call);
}

export function chooseKeyModels(call: KeyCall) {
  const models = optStrings(call.body, "models");
  if (!models) throw new InputError("models is required.");
  const { slot, keys } = begin(call, (name) => `choose which models of ${name} Solum may ask`);
  keys.choose(slot, models);
  return modelKeys(call);
}
