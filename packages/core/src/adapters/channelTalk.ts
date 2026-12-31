import type { ChannelMessage } from "./channels.js";

/** One turn of a connected chat, as it goes along with the next message. */
export interface EarlierTurn {
  at: number;
  asked: string;
  answered: string;
  /** A model on this computer wrote the answer, so only such a model gets it later. */
  here: boolean;
}

/** What is kept of a chat, in the memory of the process alone. */
const MOST_TURNS = 12, TURN_MS = 24 * 60 * 60_000, MOST_CHARS = 16_000, MOST_SIDE = 4_000;
/** What was written during a pause, until it is answered. The number of what no longer fits is known all the same. */
const MOST_HELD = 50, MOST_HELD_CHARS = 20_000;
/** A thumb or a keyboard writes no more in a second, and a voice hardly. Below that length it says nothing. */
const HAND_CHARS_PER_SECOND = 10, SHORT = 40;
/** Fewer letters than these can be the same by chance, such as "yes, please". */
const SAME = 20;
/** So many turns in a row that look like a program end in a pause, however slowly they come. */
export const PROGRAM_TURNS = 6;
/** Another program answers once and then waits for its turn. Whoever writes later than this, or again after a while, does not wait. */
export const OWN_PACE_MS = 60_000;
const AGAIN_MS = 5_000, FREE_AGAIN_MS = 60 * 60_000;

const plain = (text: string) => text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const cut = (text: string) => text.length <= MOST_SIDE ? text : `${text.slice(0, MOST_SIDE / 2)}\n…\n${text.slice(-MOST_SIDE / 2)}`;

/** The last turns, of one chat or of all chats that the user has put together. */
export class ChatTurns {
  private turns: EarlierTurn[] = [];

  /** Oldest first. */
  earlier(now: number): EarlierTurn[] {
    this.turns = this.turns.filter(({ at }) => now - at < TURN_MS && at - now < TURN_MS).slice(-MOST_TURNS);
    const size = () => this.turns.reduce((sum, { asked, answered }) => sum + asked.length + answered.length, 0);
    while (size() > MOST_CHARS) this.turns.shift();
    return [...this.turns];
  }

  add({ asked, answered, ...turn }: EarlierTurn) {
    this.turns.push({ ...turn, asked: cut(asked), answered: cut(answered) });
    this.earlier(turn.at);
  }
}

/**
 * What Solum remembers of one chat for as long as one consent lasts: the last turns, and what tells a person from a program that
 * answers whatever Solum says. Nothing of it is ever stored, so after a restart there is none of it.
 */
export class ChannelTalk {
  /** Those of this chat alone, or the ones that it shares. */
  turns = new ChatTurns();
  /** The last texts of both sides without signs and spaces, to know them again. */
  private solum: string[] = [];
  private person: string[] = [];
  /** When Solum last said something there. */
  private saidAt?: number;
  private signs = 0;
  private freedAt?: number;
  /** Written during a pause and not answered yet. */
  held: ChannelMessage[] = [];
  private readonly fixed: string[];

  /** `consent` is the one that all of this belongs to. `fixed` are sentences that Solum may have said before it was started. */
  constructor(readonly consent: string, fixed: readonly string[] = []) {
    this.fixed = fixed.map(plain);
  }

  hold(messages: readonly ChannelMessage[]) {
    this.held.push(...messages);
    while (this.held.length > MOST_HELD || this.held.reduce((sum, { text }) => sum + text.length, 0) > MOST_HELD_CHARS) this.held.shift();
  }

  /** Right after Solum has written `text` there. `signs` are those of the message that it answers. */
  said(text: string, now: number, messages: readonly ChannelMessage[] = [], signs = this.signs) {
    this.solum = [...this.solum, plain(text)].slice(-MOST_TURNS);
    this.person = [...this.person, ...messages.flatMap((message) => plain(message.text) || [])].slice(-MOST_TURNS);
    this.saidAt = now;
    this.signs = signs;
  }

  /** It repeats what was said there, or it is longer than a person writes since the last words of Solum. */
  private byProgram({ text, sentAt }: ChannelMessage): boolean {
    const words = plain(text);
    if (words.length >= SAME && [...this.solum, ...this.fixed].some((said) => said.includes(words) || said.length >= SAME && words.includes(said))) return true;
    if (words.length >= SAME && this.person.includes(words)) return true;
    if (this.saidAt === undefined || sentAt < this.saidAt || text.length < SHORT) return false;
    return text.length / Math.max(1, (sentAt - this.saidAt) / 1000) > HAND_CHARS_PER_SECOND;
  }

  /** How many turns in a row look like those of a program, with this one. A picture alone says nothing about who sent it. */
  signsWith(messages: readonly ChannelMessage[]): number {
    const written = messages.filter(({ text }) => text);
    if (!written.length) return this.signs;
    return written.every((message) => this.byProgram(message)) ? this.signs + 1 : 0;
  }

  /**
   * Whether these cannot all be answers to what Solum last said, at `since`. A program that answers sends its one answer and waits. Two
   * that are apart count only once in a while, because some programs say first that they are thinking. One that comes much later always counts.
   */
  ownPace(messages: readonly ChannelMessage[], since: number, now: number): boolean {
    const written = messages.filter((message) => message.sentAt >= since && !this.byProgram(message)).map(({ sentAt }) => sentAt).sort((a, b) => a - b);
    if (written.some((at) => at - since >= OWN_PACE_MS)) return true;
    if (this.freedAt !== undefined && now - this.freedAt < FREE_AGAIN_MS) return false;
    return written.length > 1 && written.at(-1)! - written[0]! >= AGAIN_MS;
  }

  /** When Solum said its last words. After a restart nobody knows, so nothing can be told from the time since then. */
  lastWords(messages: readonly ChannelMessage[]) { return this.saidAt ?? messages[0]!.sentAt; }

  freed(now: number) {
    this.freedAt = now;
    this.signs = 0;
  }
}
