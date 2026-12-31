import { randomUUID } from "node:crypto";
import { networkInterfaces } from "node:os";
import { hasExcludedWords } from "../captions/withheld.js";
import { Conversations, type Conversation, type ConversationTurn } from "../db/conversations.js";
import type { OneDb } from "../db/oneDb.js";
import { GENERATION_KEY, keyOf, workspaceKey } from "../db/workspaceKey.js";
import { IncognitoError, isIncognito } from "../incognito/session.js";
import { lockJob } from "../scheduler/jobLock.js";
import { getSettings, isChoosing } from "../settings/settings.js";
import { reasonOf, textOf, told, type SolumText } from "../texts.js";
import { ModelError, nobodyGot, type CallOptions, type Destination } from "./providers.js";
import { bounds, chosenNow, reachOf, sameDestination, staysWithin, type Reach } from "./routing.js";
import { HOME_LOCAL, HOME_CHANGES, installHomePolicy } from "./homePolicy.js";
import { budgetStatus } from "./usage.js";

/** A chat message that nobody has got yet. */
export interface QueuedMessage {
  id: number;
  message: string;
  /** Who it is for. `modelId` is there when the user picked the model for the message. */
  chosen: string;
  modelId?: string;
  web: boolean;
  files: ConversationTurn["files"];
  /** Only one that waits is sent by Solum. */
  state: "waiting" | "sending" | "held";
  /** Why it is held. A text of Solum has a key. */
  reason?: string | SolumText;
  createdAt: string;
}
export type NewQueued = Pick<QueuedMessage, "message" | "chosen" | "modelId" | "web" | "files"> & {
  conversationId?: string;
  /** Both from before it was first tried: `consent()` as it was then, and who the message was written for. */
  consent: string;
  reach: Reach;
};

/** Right before a request goes out, with every text that is in it and who gets it. Throws when it may not go out any more. */
export type QueueCheck = (texts: readonly string[], to: Destination) => void;
/** Answers one and keeps the answer. `take` goes to `Conversations.add`. */
export type AnswerQueued = (queued: QueuedMessage & { conversationId: string }, options: Pick<CallOptions, "signal"> & { check: QueueCheck; take: () => boolean }) => Promise<unknown>;

type Row = Record<string, unknown>;
/** The choice, and how often it has changed. The second is no setting, so nothing puts it back. */
const CHOICE = "models.whenOffline", CHOICES = "chat.offlineChoices";
const FIRST_WAIT_MS = 15_000, LONGEST_WAIT_MS = 15 * 60_000;
const stopped = (key: SolumText["key"], params?: SolumText["params"]) => told(ModelError, key, params, "stopped");
const OTHERS = "Your models or their limits have changed since you wrote this, and it could go to others or cost more now. Solum does not send it by itself.";
const HELD = {
  consent: "The setting for messages without a connection has changed since, or a backup was restored. Solum does not send this by itself.",
  homeConsent: "Home chat privacy or offline settings changed, or a backup was restored. Solum does not send this by itself.",
  chat: "This chat went on with another model or only on this computer, so Solum does not send this by itself.",
  earlier: "An earlier message of this chat was not sent, so Solum did not send this one either.",
  midway: "This was stopped while it was on its way, so it may have arrived. Solum does not send it again by itself.",
  unsure: "{reason} It may have arrived, so Solum does not send it again by itself.",
} as const satisfies Record<string, SolumText["key"]>;
const MAY_HAVE_ARRIVED: readonly string[] = [HELD.midway, HELD.unsure];

/**
 * The addresses of this computer in a network. None means that nothing can be reached, and other ones that it is worth a try. Those
 * that a computer gives itself are left out: a Mac has some without any network, and they change.
 */
const addresses = () => Object.values(networkInterfaces()).flatMap((all) => all ?? []).filter(({ internal, address }) => !internal && !/^(fe[89ab]|169\.254\.)/i.test(address)).map(({ address }) => address).sort().join();

/**
 * Chat messages that wait until the service of their model can be reached, when the user wants that. Nobody can tell from here
 * whether it can be, and Solum asks no other host to find out. So the message itself is the try, less and less often, and sooner
 * when something says that the connection may be back.
 *
 * Each is sent on what holds at that moment, and else it is held with the reason, for the user to take back. Switching the setting
 * off and on again is no new yes, and neither is a restore: `consent` stands for the one that was given. `reach` is who the message
 * was written for, and it goes to nobody else. A claim in the database makes sure that it goes out once. It waits on after a try only
 * when it is proven that nobody has got it. One that was under way when Solum stopped may have arrived, so it is held too.
 */
export class ChatQueue {
  private current: { id: number; conversationId: string; stop: AbortController; out: boolean } | undefined;
  private tries = 0;
  private notBefore = 0;
  private seen: string | undefined;

  constructor(
    private readonly db: OneDb,
    private readonly answer: AnswerQueued,
    private readonly now: () => number = Date.now,
    private readonly network: () => string = addresses,
  ) {
    // It makes the table.
    void new Conversations(db);
    installHomePolicy(db);
    // Counts every change of the choice, also one of another Solum and one that puts it back to the default. The time of a change
    // cannot tell two in the same millisecond apart, or two around a new time of the clock.
    db.sqlite.exec(Object.entries({ insert: "NEW.key", delete: "OLD.key", update: "OLD.value <> NEW.value AND NEW.key" }).map(([write, key]) => `
      CREATE TRIGGER IF NOT EXISTS offline_choice_${write} AFTER ${write} ON settings WHEN ${key} = '${CHOICE}'
      BEGIN
        INSERT INTO settings (key, value, updated_at) VALUES ('${CHOICES}', '1', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
          ON CONFLICT (key) DO UPDATE SET value = CAST(value AS INTEGER) + 1, updated_at = excluded.updated_at;
      END;`).join(""));
  }

  /** What the user has said about waiting, as it is now. Empty when messages are not to wait. */
  consent(): string { return this.consentState().consent; }

  private consentState() {
    // Makes sure that there is one.
    workspaceKey(this.db);
    // One statement, so that all three are of the same moment. Another Solum can take the yes back and give a new one between two.
    const of = (key: string) => `(SELECT value FROM settings WHERE key = '${key}')`;
    const { choice, changes, generation, local, policyChanges } = this.db.sqlite.prepare(`SELECT ${of(CHOICE)} AS choice, ${of(CHOICES)} AS changes, ${of(GENERATION_KEY)} AS generation, ${of(HOME_LOCAL)} AS local, ${of(HOME_CHANGES)} AS policyChanges`).get()!;
    const localOnly = local!==null && local!=="false", policyTag=String(policyChanges??"");
    const consent=choice===JSON.stringify("wait") && !localOnly ? `${changes??0} ${keyOf(this.db,JSON.parse(generation as string) as string)}${policyTag?` home:${policyTag}`:""}` : "";
    return {consent, localOnly, policyTag};
  }

  private consentReason(saved:string, state:ReturnType<ChatQueue["consentState"]>) {
    return state.localOnly || (saved.split(" home:")[1]??"")!==state.policyTag ? HELD.homeConsent : HELD.consent;
  }

  /** In the order in which they were written. */
  of(conversationId: string): QueuedMessage[] {
    this.settle();
    return this.db.sqlite.prepare("SELECT * FROM chat_queue WHERE conversation_id = ? ORDER BY id").all(conversationId).map(toQueued);
  }

  /** Whether another message for a service has to go behind one of this chat. */
  waitsIn(conversationId: string): boolean {
    return this.of(conversationId).some(({ state }) => state !== "held");
  }

  /** Every message that still waits, is on its way, or is held, oldest first. */
  open(): (QueuedMessage & { conversationId: string })[] {
    this.settle();
    return this.db.sqlite.prepare("SELECT * FROM chat_queue ORDER BY id").all()
      .map((row) => ({ ...toQueued(row), conversationId: row.conversation_id as string }));
  }

  /** `tried` says that the service was just out of reach. Null when the user does not want messages to wait now, or when the chat is gone. */
  add({ conversationId, message, chosen, modelId, web, files, consent, reach }: NewQueued, { tried = false } = {}): { queued: QueuedMessage; conversation: Conversation } | null {
    const conversations = new Conversations(this.db);
    if (tried) this.notBefore = Math.max(this.notBefore, this.now() + FIRST_WAIT_MS);
    return this.db.transaction(() => {
      if (isIncognito(this.db) || !consent || consent !== this.consent()) return null;
      const chat = conversations.touch(conversationId, message, modelId, false);
      if (chat === null) return null;
      const { lastInsertRowid } = this.db.sqlite.prepare(`INSERT INTO chat_queue (conversation_id, message, model, chosen, web, files, consent, reach, state, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?)`).run(chat, message, modelId ?? null, chosen, Number(web), JSON.stringify(files), consent, JSON.stringify(reach), new Date(this.now()).toISOString());
      return { queued: toQueued(this.db.sqlite.prepare("SELECT * FROM chat_queue WHERE id = ?").get(lastInsertRowid)!), conversation: conversations.get(chat)! };
    });
  }

  /** The user takes it back. Solum does not send it from then on. `late` means that it may have arrived already. Null when it is not there. */
  take(id: number): { message: string; files: QueuedMessage["files"]; late: boolean; conversation: Conversation | null } | null {
    const taken = this.db.transaction(() => {
      const row = this.db.sqlite.prepare("DELETE FROM chat_queue WHERE id = ? RETURNING *").get(id);
      if (!row) return null;
      // A chat that was only this message.
      this.db.sqlite.prepare(`DELETE FROM conversations WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM conversation_turns WHERE conversation_id = ?1)
        AND NOT EXISTS (SELECT 1 FROM chat_queue WHERE conversation_id = ?1)`).run(row.conversation_id!);
      const { message, files, state, reason } = toQueued(row);
      return { message, files, late: state === "sending" || (typeof reason === "object" && MAY_HAVE_ARRIVED.includes(reason.key)), conversation: new Conversations(this.db).get(row.conversation_id as string) };
    });
    if (taken && this.current?.id === id) this.current.stop.abort();
    return taken;
  }

  /** The chat stays on this computer from now on, or went on with this other model. */
  chatChanged(conversationId: string, to?: { modelId?: string }): void {
    const other = "conversation_id = ? AND (? OR model IS NOT ?)", which = [conversationId, Number(!to), to?.modelId ?? null];
    this.db.sqlite.prepare(`UPDATE chat_queue SET state = 'held', reason = ? WHERE state = 'waiting' AND ${other}`).run(JSON.stringify({ key: HELD.chat }), ...which);
    // Another model for what comes next takes nothing back that is out already. Staying here does.
    const { current } = this;
    if (current && (!to || !current.out) && this.db.sqlite.prepare(`SELECT 1 FROM chat_queue WHERE id = ? AND ${other}`).get(current.id, ...which)) current.stop.abort(HELD.chat);
  }

  /** Whatever waits on a choice that is not the user's any more is held. Asked again before each one is sent, so this is for the eye. */
  settle(): void {
    const state = this.consentState(), { consent, localOnly, policyTag }=state;
    // An UPDATE takes the lock for writing even when it finds nothing, and each look at the queue comes by here.
    if (this.db.sqlite.prepare("SELECT 1 FROM chat_queue WHERE state = 'waiting' AND consent <> ? LIMIT 1").get(consent)) {
      // Keep the old, translated reason for an offline/restore-only change, including old stored queues.
      // A Home privacy generation mismatch gets its distinct reason; it is display metadata, not the authorization check.
      this.db.sqlite.prepare(`UPDATE chat_queue SET state='held', reason=CASE
        WHEN ? OR COALESCE(CASE WHEN instr(consent,' home:')>0 THEN substr(consent,instr(consent,' home:')+6) END,'')<>?
        THEN ? ELSE ? END WHERE state='waiting' AND consent<>?`).run(localOnly?1:0,policyTag,
          JSON.stringify({key:HELD.homeConsent}),JSON.stringify({key:HELD.consent}),consent);
    }
    if (this.current) {
      const row=this.db.sqlite.prepare("SELECT consent FROM chat_queue WHERE id=?").get(this.current.id);
      if (!row || row.consent!==consent) this.current.stop.abort(this.consentReason(String(row?.consent??""),state));
    }
  }

  /** What waits on Home is in its own queue (`home_next`), so this one no longer sends there. Call only
   * while holding exclusive workspace ownership, before starting any worker. Keep the
   * original messages and distinguish an attempt that may already have arrived. */
  holdLegacyForCanonicalHome(): void {
    this.db.transaction(()=>{
      this.db.sqlite.prepare("UPDATE chat_queue SET state='held',claim=NULL,reason=? WHERE state='sending'").run(JSON.stringify({key:HELD.midway}));
      this.db.sqlite.prepare("UPDATE chat_queue SET state='held',claim=NULL,reason=? WHERE state='waiting'").run(JSON.stringify("An older queued chat is held. Solum does not send it by itself."));
    });
  }

  /** Something says that the connection may be back, such as the window of the app. It is no more than a hint. */
  hint(): void {
    this.tries = this.notBefore = 0;
  }

  /** Whether it is time for another try. It looks only at this computer: a network that was not there before is worth one at once. */
  due(): boolean {
    const network = this.network();
    if (this.seen !== undefined && network !== this.seen) this.hint();
    this.seen = network;
    // Without a network it would only fail. A clock that was set back does not make the wait longer.
    return !!network && (this.now() >= this.notBefore || this.notBefore - this.now() > LONGEST_WAIT_MS);
  }

  /** The service was out of reach again, so the next try comes later. */
  missed(): void {
    this.notBefore = this.now() + Math.min(FIRST_WAIT_MS * 2 ** this.tries++, LONGEST_WAIT_MS);
  }

  /** Why one that waits on this yes is held now, if it is. Home asks this for the messages of its own queue. */
  ended(consent: string): SolumText | undefined {
    const state = this.consentState();
    return consent === state.consent ? undefined : { key: this.consentReason(consent, state) };
  }

  /**
   * What has to hold right before a request goes out for one that has waited: the yes, the same model and no further than when it was
   * written, the budget, and none of the words that the user excludes. Throws with the reason, and whoever sent it holds it then.
   */
  requireAllowed({ consent, reach, chosen, modelId }: Pick<NewQueued, "consent" | "reach" | "chosen" | "modelId">, texts: readonly string[], to = reach.to[0]): void {
    if (isIncognito(this.db)) throw new IncognitoError();
    const ended = this.ended(consent);
    if (ended) throw stopped(ended.key);
    if (chosenNow(this.db, modelId) !== chosen) throw stopped("Another model would get this now than the one that you wrote it for, so Solum does not send it by itself.");
    this.checkBudget(chosen);
    if (hasExcludedWords(this.db, texts)) throw stopped("This goes out with words that you exclude, so Solum does not send it by itself.");
    if (!to || !reach.to.some((other) => sameDestination(to, other)) || !staysWithin({ to: reach.to, ...bounds(this.db, reach.to, chosen) }, reach)) throw stopped(OTHERS);
  }

  /** The same for the whole choice of models, before the first of them is asked. */
  async requireReach({ reach, chosen, message }: Pick<NewQueued, "reach" | "chosen" | "message">): Promise<void> {
    if (!staysWithin(await reachOf(this.db, chosen, message, new Date(this.now())), reach)) throw stopped(OTHERS);
  }

  /** For the beginning of an incognito session. What is not out yet waits until its end. */
  rest(): void {
    this.current?.stop.abort();
  }

  /** Sends what waits, in its order, when it is time for another try. Its answers belong into chats that are saved, so nothing goes out in an incognito session. */
  async run(signal: AbortSignal): Promise<void> {
    if (isIncognito(this.db)) return;
    await this.db.scrubbing;
    if (!this.db.sqlite.prepare("SELECT 1 FROM chat_queue WHERE state <> 'held' LIMIT 1").get()) return;
    // Another Solum on this workspace may be at it.
    const release = lockJob(this.db, "chat queue");
    if (!release) return;
    try {
      // Whoever had claimed one is gone, because the lock goes with it.
      this.db.sqlite.prepare("UPDATE chat_queue SET state = 'held', claim = NULL, reason = ? WHERE state = 'sending'").run(JSON.stringify({ key: HELD.midway }));
      if (!this.due()) return;
      const missed = new Set<string>();
      while (!signal.aborted && !isIncognito(this.db)) {
        this.settle();
        const next = this.next(missed);
        if (!next) break;
        if (!await this.send(next, signal)) missed.add(next.chosen);
      }
      if (missed.size) this.missed();
      else this.tries = 0;
    } finally {
      release();
    }
  }

  /** The oldest one that is the first of its chat, and whose model was not just out of reach. */
  private next(missed: Set<string>) {
    const row = this.db.sqlite.prepare(`SELECT * FROM chat_queue q WHERE state = 'waiting' AND chosen NOT IN (SELECT value FROM json_each(?))
      AND NOT EXISTS (SELECT 1 FROM chat_queue WHERE conversation_id = q.conversation_id AND state <> 'held' AND id < q.id) ORDER BY id LIMIT 1`).get(JSON.stringify([...missed]));
    return row && { ...toQueued(row), conversationId: row.conversation_id as string, consent: row.consent as string, reach: JSON.parse(row.reach as string) as Reach };
  }

  /** False when nobody was reached. Then it waits on. */
  private async send({ consent, reach, ...queued }: QueuedMessage & { conversationId: string; consent: string; reach: Reach }, signal: AbortSignal): Promise<boolean> {
    const { id, conversationId } = queued, { sqlite } = this.db, claim = randomUUID(), stop = new AbortController();
    if (!sqlite.prepare("UPDATE chat_queue SET state = 'sending', claim = ? WHERE id = ? AND state = 'waiting' AND consent = ?").run(claim, id, consent).changes) return true;
    const current: NonNullable<ChatQueue["current"]> = this.current = { id, conversationId, stop, out: false };
    const mine = "id = ? AND state = 'sending' AND claim = ?";
    const allowed = (texts: readonly string[], to?: Destination) => {
      // No row means that the user took it back, or deleted the chat.
      if (sqlite.prepare(`SELECT c.on_device FROM chat_queue JOIN conversations c ON c.id = conversation_id WHERE chat_queue.id = ? AND state = 'sending' AND claim = ?`).get(id, claim)?.on_device !== 0) throw isIncognito(this.db) ? new IncognitoError() : stopped(HELD.chat);
      this.requireAllowed({ ...queued, consent, reach }, texts, to);
    };
    const check: QueueCheck = (texts, to) => { allowed(texts, to); current.out = true; };
    const hold = (reason: string | SolumText) => this.db.transaction(() => {
      if (!sqlite.prepare(`UPDATE chat_queue SET state = 'held', claim = NULL, reason = ? WHERE ${mine}`).run(JSON.stringify(reason), id, claim).changes) return;
      // What comes after it was most likely written with its answer in mind.
      sqlite.prepare("UPDATE chat_queue SET state = 'held', reason = ? WHERE conversation_id = ? AND state = 'waiting' AND id > ?").run(JSON.stringify({ key: HELD.earlier }), conversationId, id);
    });
    const wait = () => sqlite.prepare(`UPDATE chat_queue SET state = 'waiting', claim = NULL WHERE ${mine}`).run(id, claim);
    try {
      allowed([queued.message]);
      await this.requireReach({ ...queued, reach });
      stop.signal.throwIfAborted();
      await this.answer(queued, { signal: AbortSignal.any([signal, stop.signal]), check, take: () => sqlite.prepare(`DELETE FROM chat_queue WHERE ${mine}`).run(id, claim).changes === 1 });
      return true;
    } catch (error) {
      if (error instanceof IncognitoError || isIncognito(this.db)) current.out ? hold({ key: HELD.midway }) : wait();
      else if (stop.signal.aborted) hold({ key: current.out ? HELD.midway : stop.signal.reason as typeof HELD.chat });
      else if (signal.aborted) current.out ? hold({ key: HELD.midway }) : wait();
      else if (nobodyGot(error)) { wait(); return false; }
      // What stopped it may have come after an earlier request of the same message, such as one of another model in the list of Auto.
      else if (current.out && error instanceof ModelError && ["offline", "timeout", "stopped"].includes(error.kind)) hold({ key: HELD.unsure, params: { reason: reasonOf(error) } });
      else {
        const known = error instanceof ModelError || textOf(error);
        if (!known) console.error("A message that waited could not be sent:", error);
        hold(known ? reasonOf(error as Error) : { key: "Something went wrong in Solum. Its log says more." });
      }
      return true;
    } finally {
      this.current = undefined;
    }
  }

  /** The user is not there to see what it costs. Auto looks at this itself, and may ask a model on this computer then. */
  private checkBudget(chosen: string) {
    if (isChoosing(chosen)) return;
    const { limitUsd, usedUp, models, caps } = budgetStatus(this.db, new Date(this.now())), limit = models.find(({ model }) => model === chosen);
    if (usedUp) throw stopped("This month's budget of ${limit} is used up.", { limit: limitUsd });
    const cap=caps?.find(cap=>cap.usedUp&&(!cap.model||cap.model===chosen));
    if(cap)throw stopped(cap.model?"Your limit for Auto of {limit} tokens a day for it is reached.":cap.period==="day"?"Your limit for Auto of {limit} tokens a day for all models is reached.":"Your limit for Auto of {limit} tokens a month for all models is reached.",{limit:cap.limitTokens.toLocaleString("en-US")});
    if (limit?.usedUp) throw stopped("Your limit for Auto of {limit} tokens a month for it is reached.", { limit: limit.limitTokens.toLocaleString("en-US") });
  }
}

const toQueued = (row: Row): QueuedMessage => ({
  id: row.id as number, message: row.message as string, chosen: row.chosen as string, ...(row.model !== null && { modelId: row.model as string }), web: row.web === 1,
  files: JSON.parse(row.files as string) as QueuedMessage["files"], state: row.state as QueuedMessage["state"],
  ...(row.reason !== null && { reason: JSON.parse(row.reason as string) as string | SolumText }), createdAt: row.created_at as string,
});

export function startChatQueue(queue: ChatQueue, { intervalMs = 5_000 }: { intervalMs?: number } = {}): () => Promise<void> {
  const stop = new AbortController();
  let current: Promise<unknown> | undefined;
  const check = () => {
    current ??= queue.run(stop.signal).catch(console.error).finally(() => { current = undefined; });
  };
  const timer = setInterval(check, intervalMs);
  timer.unref();
  check();
  return async () => {
    clearInterval(timer);
    stop.abort();
    await current;
  };
}
