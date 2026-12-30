import type { HomeDoing } from "../db/homeConversationState.js";

/**
 * Shows an answer while it is written. It decides nothing about the answer: what counts, with its usage and its limits, is what the
 * program has said at its end.
 */
export interface AnswerLive {
  /** All of the text up to now. It is only read when somebody looks. Nothing takes away what was shown before. */
  text(read: (() => string) | undefined): void;
  /** What is going on before the next word, only when the program or Solum has said so. */
  doing(what: HomeDoing | undefined): void;
  /** From here on, something outside of Solum can have changed, so the same is not simply asked again. */
  acts(): void;
}

/** What the events of a program have brought up to now. */
export interface Written {
  text: string;
  doing?: HomeDoing;
  /** The step that the text belongs to, for a program that writes in several. */
  step?: unknown;
}

/** Tells `live` only what has changed. A word ends what was going on before it. */
export function reporter(live: AnswerLive | undefined): { written: Written; tell(): void } {
  const written: Written = { text: "" };
  let length = 0, start = "", doing: HomeDoing | undefined;
  return {
    written,
    tell() {
      if (!live) return;
      const { text } = written;
      if (text.length !== length || !text.startsWith(start)) {
        if (text) written.doing = undefined;
        length = text.length;
        start = text.slice(0, 20);
        live.text(text ? () => whole(written.text) : undefined);
      }
      if (written.doing !== doing) live.doing(doing = written.doing);
    },
  };
}

/** Never half a character. */
const whole = (text: string) => (/[\uD800-\uDBFF]$/.test(text) ? text.slice(0, -1) : text);

/** The same, with its text as it may be shown. */
export const liveThrough = (live: AnswerLive, change: (text: string) => string): AnswerLive => ({
  text: (read) => live.text(read && (() => change(read()))), doing: (what) => live.doing(what), acts: () => live.acts(),
});

/** For a request on the way to the answer: what goes on is shown, and what it says is not. */
export const liveSteps = (live: AnswerLive): AnswerLive => ({ text() {}, doing: (what) => live.doing(what), acts: () => live.acts() });
