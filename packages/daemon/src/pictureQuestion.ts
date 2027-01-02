import { randomUUID } from "node:crypto";
import {
  isPictureConsentAnswer, told, updateSettings, type PictureConsent, type PictureConsentAnswer, type ToolCall, type ToolStep,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { refuse } from "./refuse.js";
import type { Input } from "./validate.js";

/**
 * A picture of a marked part of a Timeline picture that would go to a model that is not on this computer (#520).
 *
 * The owner chose how this is asked: the first time a picture would go to a model that is not certainly on this
 * computer, Solum asks with the picture, the model and the company or computer that gets it. Nothing is sent before a
 * choice. The five answers are `always`, `this_time` (this message only), `text_only` (only the text on the screen),
 * `local_only` (only an AI on this computer) and `never` (not allowed).
 *
 * The same waiting protocol as where the user is (homeLocation.ts): the request stops before the model is called and
 * comes back with a `ToolCall` whose `picture` the window shows; the user's answer comes through the tool-call route
 * (`decideCall` → `take`), and the turn continues. A closed question (Stop, or the answer time runs out) aborts the
 * request before anything was sent, and the next message asks again.
 */

/** Who would get the picture: the company that runs the model, another computer on the network, or unknown. */
export interface PictureConsentTo {
  kind: "company" | "computer" | "unknown";
  name?: string;
}

/** What the asking code knows: the model, who gets the picture, and the attachments of the marked part and of the whole screen (#954) to show. */
export interface PictureAskTarget {
  model: string;
  to: PictureConsentTo;
  attachmentId: string;
  attachmentName: string;
  /** The whole screen beside the marked part, when it also goes out (#954): the window shows both. */
  wholeAttachmentId?: string;
  wholeAttachmentName?: string;
}

/** Asks the user; resolves with their answer, or undefined when the question was closed without one. */
export type AskPicture = (target: PictureAskTarget) => Promise<PictureConsentAnswer | undefined>;

/** Something of a chat that waits for the user. Kept compatible with the waiting runs of tools and of where the user is. */
export interface PictureWaitingRun {
  readonly steps: ToolStep[];
  next(answer?: { id: string; approved: boolean }): Promise<ToolCall | undefined>;
  allowAlways(id: string, warned: boolean, yes?: unknown): void;
  take?(id: string, approved: boolean, body: Input): void;
  close(): void;
}

/** Lets an answer that is being written stop once, until the user has answered about the picture. */
export class PictureQuestion implements PictureWaitingRun {
  /** The answer, when it is written. */
  readonly work: Promise<object>;
  readonly steps: ToolStep[] = [];
  private readonly stop = new AbortController();
  private readonly asked: Promise<ToolCall>;
  private open?: { call: ToolCall; settle: (answer: PictureConsentAnswer | undefined) => void; fail: (reason: unknown) => void };
  private taken?: PictureConsentAnswer;

  constructor(private readonly ctx: SolumContext, signal: AbortSignal, write: (ask: AskPicture) => Promise<object>) {
    const during = AbortSignal.any([signal, this.stop.signal]);
    let show!: (call: ToolCall) => void;
    this.asked = new Promise((resolve) => { show = resolve; });
    during.addEventListener("abort", () => this.open?.fail(during.reason), { once: true });
    this.work = write((target) => new Promise<PictureConsentAnswer | undefined>((settle, fail) => {
      during.throwIfAborted();
      const call: ToolCall = {
        id: randomUUID(), server: { id: "solum", name: "Solum" }, tool: "picture_consent", readOnly: true, input: {},
        picture: {
          model: target.model, to: target.to, attachmentId: target.attachmentId, attachmentName: target.attachmentName,
          ...(target.wholeAttachmentId && target.wholeAttachmentName ? { wholeAttachmentId: target.wholeAttachmentId, wholeAttachmentName: target.wholeAttachmentName } : {}),
        },
      };
      this.open = { call, settle, fail };
      show(call);
    }));
    // Nobody may be waiting for it when the user takes too long or stops it.
    this.work.catch(() => {});
  }

  async next(answer?: { id: string; approved: boolean }): Promise<ToolCall | undefined> {
    if (!answer) return Promise.race([this.work.then(() => undefined), this.asked]);
    const { open, taken } = this;
    if (!open || open.call.id !== answer.id) throw told(Error, "Stale question: this call does not wait for an answer any more.");
    this.open = undefined;
    // An approved answer always has one of the five choices (take threw otherwise); without one the picture is not sent.
    open.settle(taken);
    this.taken = undefined;
    return undefined;
  }

  /** The picture of the question while it is still open, for the window to show; undefined once it is answered or closed. */
  openPicture(): PictureConsent | undefined {
    return !this.stop.signal.aborted && !this.taken ? this.open?.call.picture : undefined;
  }

  allowAlways(): void { throw refuse(409, "Solum asks about pictures of the screen, and remembers the answer in Settings."); }

  /** Records the user's answer before the question is closed; a refused or unknown answer leaves the question open. */
  take(id: string, approved: boolean, body: Input): void {
    const { open, ctx } = this;
    if (open?.call.id !== id) return;
    if (!approved || !isPictureConsentAnswer(body.pictureChoice)) {
      throw refuse(400, "pictureChoice must be one of always, this_time, text_only, local_only or never.");
    }
    const choice = body.pictureChoice;
    // The answer is remembered before the turn goes on, except "this time only": it counts for this message alone.
    if (choice !== "this_time") {
      updateSettings(ctx.db, { privacy: { pictureOutside: choice } });
      void ctx.followSettings();
    }
    this.taken = choice;
  }

  close(): void { this.stop.abort(); }
}
