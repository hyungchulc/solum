import { AppleMail, appleMailDraft } from "@solum/core";
import type { SolumContext } from "./app.js";
import { allow, ids, until, type Call } from "./appleNotes.js";
import { InputError, optCount, optString } from "./validate.js";

/**
 * Mail of the Mail app on this Mac (#489), for the user in the app. No agent, no job and no model gets here, and nothing of an answer is
 * kept. Each of these but the first needs the header of `startsPrograms`. What the user allows, and that a draft was put into Mail, is in the
 * audit log, without the name of a mailbox, an address or a word of a mail. None of these lets a mail go out: only the user can, in Mail.
 */
const of = (ctx: SolumContext) => (ctx.appleMail ??= new AppleMail(ctx.db));

export const appleMailStatus = ({ ctx }: Call) => ({ status: of(ctx).status() });

/** The first time, macOS asks the user whether Solum may use Mail. */
export async function appleMailboxes(call: Call) {
  allow(call.ctx, "ask Apple Mail on this Mac for the names of its mailboxes");
  const mailboxes = await of(call.ctx).mailboxes(until(call));
  return { mailboxes, status: of(call.ctx).status() };
}

export async function chooseAppleMailboxes({ ctx, body }: Call) {
  const mailboxes = ids(body, "mailboxes");
  allow(ctx, `look for mail in ${new Set(mailboxes).size} mailboxes of Apple Mail, and in no other`);
  return { status: await of(ctx).choose(mailboxes) };
}

export const searchAppleMail = async (call: Call) => ({ hits: await of(call.ctx).search(optString(call.body, "query") ?? "", until(call)) });

export async function openAppleMail(call: Call) {
  const id = optCount(call.body, "id");
  if (id === undefined) throw new InputError("id is required.");
  return { mail: await of(call.ctx).open(id, until(call)) };
}

export async function draftInAppleMail(call: Call) {
  const { ctx, body } = call, written = appleMailDraft({ to: ids(body, "to"), subject: optString(body, "subject") ?? "", text: optString(body, "text") ?? "" });
  allow(ctx, "open one draft in Apple Mail, which only the user can send there");
  return { draft: await of(ctx).draft(written, until(call)) };
}

export async function stopAppleMail({ ctx }: Call) {
  await of(ctx).stop();
  return { status: of(ctx).status() };
}

export async function disconnectAppleMail({ ctx }: Call) {
  allow(ctx, "look for no mail in Apple Mail any more and forget the chosen mailboxes");
  return { status: await of(ctx).disconnect() };
}
