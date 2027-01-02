import {
  bareReasonOf, Conversations, getSettings, inEnglish, homePolicy, requireHomePolicy, hasExcludedWords, isDashboardRequest, LOCAL_MODEL, ModelError, modelLabel, modelsHere, nobodyGot, placeOf, reachOf, reasonOf, told,
  type AnswerQueued, type Reach, type Routing, type SolumText,
} from "@solum/core";
import type { ChatParts, ChatQuestion, SolumContext } from "./app.js";
import { refuse, HttpError } from "./refuse.js";

const WAITED = "Chosen by you. It waited until the service could be reached, as you chose in Settings.";
const HERE = "Solum could not reach the service, so a model on this computer answered, as you chose in Settings.";
const HERE_ALONE = "Solum could not reach the service, so a model on this computer answered without the web and without your tools, as you chose in Settings.";

const unreached = (error: unknown): error is ModelError => error instanceof ModelError && error.kind === "offline";
const choice = ({ db }: SolumContext) => getSettings(db).models.whenOffline;

/** Who a message is written for, if it may wait. Asked before it is first tried, because the user can change the settings meanwhile. */
export async function writtenFor(ctx: SolumContext, { onDevice, chosen, message }: ChatQuestion, consent: string): Promise<WrittenFor | undefined> {
  return onDevice || chosen === LOCAL_MODEL || !consent ? undefined : { reach: await reachOf(ctx.db, chosen, message), consent };
}
/** `consent` is what the user had said about waiting when the message came in. Switched off and on again since, it is not for this one. */
export interface WrittenFor { reach: Reach; consent: string }

/** How a message of Home may wait for a connection, asked when it is sent. Without an answer it may not. */
export async function waitsFor(ctx: SolumContext, question: Pick<ChatQuestion, "message" | "chosen" | "onDevice">, tools: string | undefined, consent: string): Promise<WrittenFor | "here" | undefined> {
  if (question.onDevice || question.chosen === LOCAL_MODEL || (await placeOf(question.chosen)).at === "here") return "here";
  return tools || hasExcludedWords(ctx.db, [question.message]) ? undefined : writtenFor(ctx, { ...question, files: [], history: [] }, consent);
}

function queue({ db, chatQueue }: SolumContext, { message, modelId, chosen, web, conversationId, files, localSearchSession, canonicalToken }: ChatQuestion, written: WrittenFor, tried: boolean) {
  // Home has a queue of its own, with an order for all that was sent there. Whoever runs the turn puts it back into that one.
  if(canonicalToken)return chatQueue.consent()===written.consent?{queued:written}:null;
  if(localSearchSession)throw new HttpError(409,"This shared turn cannot wait for a connection. Retry when the model is available.");
  const added = chatQueue.add({ ...written, message, modelId, chosen, web: !!web, conversationId, files: files.map(({ id, name }) => ({ id, name })) }, { tried });
  if (!added && conversationId !== undefined && !new Conversations(db).get(conversationId)) throw refuse(409, "This chat was deleted while Solum was answering.");
  return added;
}

/** Puts a message for a service behind one of its chat that still waits, so that they arrive in their order. */
export async function queueBehind(ctx: SolumContext, question: ChatQuestion, written: WrittenFor | undefined, tools: string | undefined) {
  const { conversationId, onDevice, chosen, web, message } = question;
  const waits = () => conversationId !== undefined && !question.canonicalToken && ctx.chatQueue.waitsIn(conversationId);
  if (!written || !waits() || onDevice || chosen === LOCAL_MODEL || isDashboardRequest(message)) return undefined;
  // Neither what nobody has allowed for the web, nor a model on this computer.
  if ((web && web !== chosen) || (await placeOf(chosen)).at === "here" || !waits()) return undefined;
  if (tools || await excluded(ctx, question)) throw refuse(409, "An earlier message of this chat still waits for a connection. This one cannot wait behind it, because it may use your tools or has words that you exclude. Take the earlier one back first.");
  return queue(ctx, question, written, false) ?? undefined;
}

/** Asked when it is written, so that the user knows at once. It is asked again when it goes out, about all that goes along. */
const excluded = async ({ db }: SolumContext, { message, attached }: ChatQuestion) => hasExcludedWords(db, [message, ...await attached?.texts() ?? []]);

/** What the user has chosen for a message that did not reach the service. Any other failure stays what it is. */
export async function unreachedChat(parts: ChatParts, question: ChatQuestion, written: WrittenFor | undefined, tools: string | undefined, error: unknown, signal: AbortSignal) {
  const { ctx, finish } = parts;
  if (!unreached(error) || question.onDevice || signal.aborted) throw error;
  switch (choice(ctx)) {
    // Also a turn of Home, and also when the message may have arrived: what answers here sends nothing on.
    case "local":
      return finish(question, await answerHere(parts, question, !!tools, error, signal));
    case "wait": {
      if (tools) throw told(ModelError, "{reason} It does not wait for a connection, because you decide about the calls of your tools while they are made.", { reason: reasonOf(error) });
      if (await excluded(ctx, question)) throw told(ModelError, "{reason} It does not wait for a connection, because it has words that you exclude.", { reason: reasonOf(error) });
      // It would arrive twice.
      if (!nobodyGot(error)) throw told(ModelError, "{reason} It may have arrived, so Solum does not send it again by itself.", { reason: reasonOf(error) });
      const queued = written && queue(ctx, question, written, true);
      if (queued) return queued;
    }
  }
  throw error;
}

/** The same choice for an incognito chat. Nothing of it can wait, because that would be kept. */
export function unreachedIncognito(parts: ChatParts, question: ChatQuestion, error: unknown, signal: AbortSignal) {
  if (unreached(error) && !question.onDevice && choice(parts.ctx) === "wait") throw told(ModelError, "{reason} It does not wait for a connection, because nothing of an incognito chat is kept.", { reason: reasonOf(error) });
  return answerHere(parts, question, false, error, signal);
}

/**
 * Lets a model on this computer answer in place of a service that was not reached, when the user has chosen that. The next one is
 * asked when one cannot answer.
 */
export async function answerHere({ ctx, answer }: ChatParts, question: ChatQuestion, withoutTools: boolean, error: unknown, signal: AbortSignal) {
  if (!unreached(error) || question.onDevice || signal.aborted || choice(ctx) !== "local") throw error;
  const reason = reasonOf(error), models = await modelsHere(ctx.db), reasons: SolumText[] = [];
  if (!models.length) throw told(ModelError, "{reason} There is no model on this computer that could answer instead.", { reason });
  // The user can switch it off meanwhile.
  const check = () => { if (choice(ctx) !== "local") throw error; };
  const because = question.web || withoutTools ? HERE_ALONE : HERE;
  for (const modelId of models) {
    try {
      const reply = await answer({ ...question, modelId, onDevice: true, standsIn: true, web: undefined, because }, signal, check);
      const { routing } = saying(because, reply);
      return !routing ? reply : { ...reply, routing: { ...routing, skipped: [{ model: question.chosen, reason: error.message }] } };
    } catch (failure) {
      if (!(failure instanceof ModelError) || failure.kind !== "failed") throw failure;
      reasons.push({ key: "{name}: {reason}", params: { name: modelLabel(modelId), reason: bareReasonOf(failure) } });
    }
  }
  throw told(ModelError, "{reason} No model on this computer could answer instead. {reasons}", { reason, reasons });
}

/** On Home the answer can come from the plan, which knows only that it was asked. */
function saying<T extends { routing?: Routing }>(because: typeof WAITED | typeof HERE | typeof HERE_ALONE, reply: T): T {
  if (!reply.routing) return reply;
  const why: SolumText[] = [{ key: because }, ...(reply.routing.why ?? []).filter(({ key }) => key !== because && key !== "Chosen by you.")];
  return { ...reply, routing: { ...reply.routing, why, reason: why.map(inEnglish).join(" ") } };
}
/** An answer to a message that has waited says so. Why it was this model stays there too. */
export const afterWaiting = <T extends { routing?: Routing }>(reply: T): T => saying(WAITED, reply);

/** Sends one that has waited, as an ordinary message of its chat as it is now. */
export async function sendQueued({ ctx, answer, finish, files: read }: ChatParts, { conversationId, message, modelId, chosen, web, files }: Parameters<AnswerQueued>[0], { signal, check, take }: Parameters<AnswerQueued>[1]) {
  const home = homePolicy(ctx.db);
  if (home.localOnly || web && !home.web) throw told(ModelError,"Home chat privacy settings changed. Nothing more was sent. Check Settings and try again.",undefined,"stopped");
  await ctx.followSettings();
  requireHomePolicy(ctx.db,home);
  const attached = await read(files.map(({ id }) => id), chosen).catch(() => { throw told(ModelError, "A file of this message cannot be read any more, so Solum did not send it."); });
  const question: ChatQuestion = {
    message, modelId, chosen, onDevice: false, conversationId, home, ...(web && { web: chosen }), because: WAITED,
    history: new Conversations(ctx.db).history(conversationId, false), ...attached,
  };
  return finish(question, await answer({ ...question, modelId: chosen }, signal!, check), take);
}
