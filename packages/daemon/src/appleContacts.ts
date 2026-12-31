import { AppleContacts } from "@solum/core";
import type { SolumContext } from "./app.js";
import { allow, until, type Call } from "./appleNotes.js";
import { reqString } from "./validate.js";

/**
 * People in the Contacts app on this Mac (#490), for the user in the app. No agent and no job gets here, and Home only over `homeConnected.ts`, and nothing of an answer
 * is kept. Each of these but the first needs the header of `startsPrograms`. That the user has connected it or not is in the audit log.
 * A lookup is not, because its words can be a name.
 */
export const appleContactsOf = (ctx: SolumContext) => (ctx.appleContacts ??= new AppleContacts(ctx.db));

export const appleContactsStatus = ({ ctx }: Call) => ({ status: appleContactsOf(ctx).status() });

/** The first time, macOS asks the user whether Solum may use Contacts. */
export async function connectAppleContacts(call: Call) {
  allow(call.ctx, "look up people in Apple Contacts on this Mac when the user searches there");
  const { all } = await appleContactsOf(call.ctx).connect(until(call));
  return { all, status: appleContactsOf(call.ctx).status() };
}

export const searchAppleContacts = async (call: Call) => ({ hits: await appleContactsOf(call.ctx).search(reqString(call.body, "query"), until(call)) });

export async function stopAppleContacts({ ctx }: Call) {
  await appleContactsOf(ctx).stop();
  return { status: appleContactsOf(ctx).status() };
}

export async function disconnectAppleContacts({ ctx }: Call) {
  allow(ctx, "look up nobody in Apple Contacts any more");
  return { status: await appleContactsOf(ctx).disconnect() };
}
