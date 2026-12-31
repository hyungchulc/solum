import { McpError } from "../adapters/mcpReach.js";
import type { OneDb } from "../db/oneDb.js";
import { told } from "../texts.js";
import { forgetHomeLooks } from "./homeLooks.js";
import { AppleApp, type AppleAppOptions, type AppleAppState } from "./appleApp.js";
import { appleMailDraft, type AppleMailDraft } from "./appleMailDraft.js";
import { APPLE_MAIL_SCRIPT } from "./appleMailScript.js";
import { htmlToText } from "./mailText.js";

/** Whether the user has connected Mail, the chosen mailboxes, and how it answered last. No export, sync or restore takes it along: it is a yes for this Mac. */
export const APPLE_MAIL_KEY = "appleMail.connection";
/** `whole` is up to how many mails a mailbox is looked at at once. In a larger one, up to `each` of the newest are. */
export const APPLE_MAIL_LIMITS = { mailboxes: 500, chosen: 20, found: 20, query: 200, whole: 5000, each: 2000, texts: 100, chars: 100_000 } as const;

/** `account` is empty for a mailbox of this Mac. `within` has the mailboxes that it is in, from the top. */
export interface AppleMailbox { id: string; name: string; account: string; within: string[] }
export interface AppleMailStatus {
  /** Only a Mac has Apple Mail. */
  supported: boolean;
  /** How it was at `at`. macOS is not asked again to show this. */
  state: AppleAppState;
  at?: string;
  /** Whether Mail has answered since the user pressed Connect. */
  on: boolean;
  chosen: AppleMailbox[];
  running: boolean;
}
export interface FoundAppleMail { id: number; /** The id of its mailbox. */ mailbox: string; subject: string; sender: string; receivedAt?: string }
export interface AppleMailHits {
  mails: FoundAppleMail[];
  /** Mails in the chosen mailboxes. */
  all: number;
  /** Chosen mailboxes that are not there any more. */
  missing: number;
  more: boolean;
  /** Older mails of which nothing was looked through, because there are too many. */
  unseen: number;
  /** Mails with other words in the sender and the subject whose text was not looked through. */
  unread: number;
  /** Mail has taken an unread mail for read when it was asked for its text. */
  marked: boolean;
}
export interface OpenAppleMail {
  subject: string;
  sender: string;
  receivedAt?: string;
  text: string;
  /** The text goes on in Mail. */
  more: boolean;
  /** Their names. Nothing when Mail did not say. */
  attachments?: string[];
  marked: boolean;
}
/** Whether what is open in Mail is what the user has seen here, and who else gets it by a setting of Mail. */
export interface PutAppleMailDraft { same: boolean; copies: string[] }

/** Who gets a reply that is open in Mail, as Mail says. `to` is empty when it did not say. */
export interface AppleMailReply { to: string[]; copies: string[] }

/** Apple Mail did not give what was asked for. */
export class AppleMailError extends McpError {}

interface Stored { on: boolean; state: AppleAppState; at: string; chosen: AppleMailbox[] }
interface ReadMail { id: number; box: string; subject: string; from: string; date: string | null }

const nfc = (text: string) => text.normalize("NFC");

/**
 * Mail gives the text of a mail that is only HTML as it shows it. Should HTML come after all, only its words are taken, in the way
 * of every mail service. Quotes stay: this is one mail that the user reads, and nobody can look whether what it quotes is somewhere else.
 */
export function appleMailText(text: string): string {
  const plain = /^\s*<(?:!doctype\s+html|html|head|body)\b/i.test(text) ? htmlToText(text) : text;
  // U+FFFC stands where a picture or a file is.
  return nfc(plain).replace(/\r\n?/g, "\n").replaceAll("\ufffc", "").replace(/\n{4,}/g, "\n\n\n").trim();
}

/**
 * The mail of the Mail app on this Mac, over its own scripting interface. Solum looks only in mailboxes that the user has chosen, only when
 * the user does, and keeps nothing of it. It can open a draft or a reply in Mail, and only the user can let that go out, there. Its files are never opened.
 */
export class AppleMail {
  /** The mailboxes as the user saw them last. Only one of these can be chosen. */
  private seen = new Map<string, AppleMailbox>();
  /** What the last search has shown, by number and mailbox. Only one of these can be opened. */
  private found = new Map<number, string>();
  private readonly app: AppleApp;

  constructor(private readonly db: OneDb, options: AppleAppOptions = {}) {
    this.app = new AppleApp({
      script: APPLE_MAIL_SCRIPT, maxBytes: 4_000_000, refusals: [-1743], Failed: AppleMailError,
      note: (state, at) => db.setSetting(APPLE_MAIL_KEY, { on: this.stored()?.on ?? false, chosen: this.stored()?.chosen ?? [], state, at } satisfies Stored),
      texts: {
        mac: "Apple Mail can only be used on a Mac.",
        busy: "Solum is still waiting for Apple Mail. Wait for it, or stop it first.",
        stopped: "Asking Apple Mail was stopped.",
        much: "Apple Mail sent more than Solum takes at once. Choose fewer mailboxes.",
        refused: "macOS does not let Solum use Apple Mail. Open System Settings, Privacy & Security, Automation, allow Mail for Solum, and try again.",
        silent: "Apple Mail did not answer. Open it, see whether it or macOS waits for you, and try again.",
        code: "Apple Mail answered with the error {code}.",
        failed: "Apple Mail did not do what Solum asked for. Try again.",
      },
    }, options);
  }

  private stored() { return this.db.getSetting<Stored>(APPLE_MAIL_KEY); }

  /** Only what Solum knows already. This never gets to Mail. */
  status(): AppleMailStatus {
    const { supported, running } = this.app, stored = supported ? this.stored() : null;
    return { supported, state: stored?.state ?? "not-asked", ...(stored && { at: stored.at }), on: stored?.on ?? false, chosen: stored?.chosen ?? [], running };
  }

  /** Asks Mail for its mailboxes. The first time, macOS asks the user whether Solum may do that. */
  mailboxes(signal: AbortSignal): Promise<AppleMailbox[]> {
    return this.app.during(signal, async (signal) => {
      const { mailboxes } = await this.app.ask<{ mailboxes: AppleMailbox[] }>({ what: "mailboxes", most: APPLE_MAIL_LIMITS.mailboxes }, signal, "ask");
      const all = mailboxes.map(({ id, name, account, within }) => ({ id, name: nfc(name), account: nfc(account), within: within.map(nfc) }));
      this.seen = new Map(all.map((mailbox) => [mailbox.id, mailbox]));
      this.db.setSetting(APPLE_MAIL_KEY, { ...this.stored()!, on: true } satisfies Stored);
      return all;
    });
  }

  /** From now on only these. What is being read from others ends. */
  async choose(ids: readonly string[]): Promise<AppleMailStatus> {
    const chosen = [...new Set(ids)].map((id) => this.seen.get(id));
    if (!this.stored()?.on || chosen.some((mailbox) => !mailbox)) throw told(TypeError, "Look at the mailboxes of Apple Mail again before you choose.");
    if (chosen.length > APPLE_MAIL_LIMITS.chosen) throw told(TypeError, "Choose at most {count} mailboxes of Apple Mail.", { count: APPLE_MAIL_LIMITS.chosen });
    await this.stop();
    const stored = this.stored();
    if (!stored?.on) throw told(TypeError, "Connect Apple Mail first.");
    this.found.clear();
    this.db.setSetting(APPLE_MAIL_KEY, { ...stored, chosen: chosen as AppleMailbox[] } satisfies Stored);
    return this.status();
  }

  /**
   * The newest mails, or those with these words in the sender, in the subject, or in the text of the newest ones. `days` are the first
   * moment and the first one after it, as Home asks. `found` keeps what was shown apart from what the user has on the screen meanwhile.
   */
  search(query: string, signal: AbortSignal, { days = {}, found = this.found }: { days?: { since?: string; until?: string }; found?: Map<number, string> } = {}): Promise<AppleMailHits> {
    return this.app.during(signal, async (signal) => {
      const { chosen } = this.connected(), { found: at, query: long, whole, each, texts } = APPLE_MAIL_LIMITS;
      if (!chosen.length) throw told(TypeError, "Choose a mailbox of Apple Mail first.");
      const { mails, all, missing, more, unseen, untold, marks } = await this.app.ask<{ mails: ReadMail[]; all: number; missing: string[]; more: boolean; unseen: number; untold: number; marks: boolean }>(
        { what: "find", boxes: chosen.map(({ id }) => id), query: query.slice(0, long), ...days, most: at, whole, each, texts, lookMs: 25_000, textMs: 12_000 }, signal);
      if (found === this.found) found.clear();
      for (const { id, box } of mails) found.set(id, box);
      return { mails: mails.map(({ id, box, subject, from, date }) => ({ id, mailbox: box, subject: nfc(subject), sender: nfc(from), ...(date && { receivedAt: date }) })), all, missing: missing.length, more, unseen, unread: untold, marked: marks };
    });
  }

  /** One mail that the last search has shown. */
  open(id: number, signal: AbortSignal, found: ReadonlyMap<number, string> = this.found): Promise<OpenAppleMail> {
    return this.app.during(signal, async (signal) => {
      const box = found.get(id);
      if (!this.connected().chosen.some((mailbox) => mailbox.id === box)) throw told(TypeError, "Search Apple Mail again before you open this mail.");
      const { mail } = await this.app.ask<{ mail: { subject: string; from: string; date: string | null; text: string; more: boolean; files: string[] | null; marks: boolean } | null }>({ what: "read", box, id, chars: APPLE_MAIL_LIMITS.chars }, signal);
      if (!mail) throw told(AppleMailError, "This mail is not in that mailbox any more. Search again.");
      const { subject, from, date, text, more, files, marks } = mail;
      return { subject: nfc(subject), sender: nfc(from), ...(date && { receivedAt: date }), text: appleMailText(text), more, ...(files && { attachments: files.map(nfc) }), marked: marks };
    });
  }

  /** Opens a draft in Mail. Nothing goes out: the script has no word for that. */
  draft(written: AppleMailDraft, signal: AbortSignal): Promise<PutAppleMailDraft> {
    return this.app.during(signal, async (signal) => {
      this.connected();
      const draft = appleMailDraft(written), { to, copies, subject } = await this.app.ask<{ to: string[]; copies: string[]; subject: string }>({ what: "draft", ...draft }, signal);
      const lines = (list: readonly string[]) => list.map((address) => nfc(address).toLowerCase()).sort().join("\n");
      return { same: !copies.length && lines(to) === lines(draft.to) && nfc(subject) === draft.subject, copies: copies.map(nfc) };
    });
  }

  /** Has Mail open its own reply to one mail that the last search on the screen has shown. The user writes it there. Nothing goes out. */
  reply(id: number, signal: AbortSignal): Promise<AppleMailReply> {
    return this.app.during(signal, async (signal) => {
      const box = this.found.get(id);
      if (!this.connected().chosen.some((mailbox) => mailbox.id === box)) throw told(TypeError, "Search Apple Mail again before you open this mail.");
      const { opened } = await this.app.ask<{ opened: AppleMailReply | null }>({ what: "answer", box, id }, signal);
      if (!opened) throw told(AppleMailError, "This mail is not in that mailbox any more. Search again.");
      return { to: opened.to.map(nfc), copies: opened.copies.map(nfc) };
    });
  }

  /** Ends what is being asked, and waits until the program is over. */
  stop(): Promise<void> { return this.app.stop(); }

  /** Nothing is asked any more and the choice is forgotten. What macOS allows is changed only there. */
  async disconnect(): Promise<AppleMailStatus> {
    await this.stop();
    this.seen.clear();
    this.found.clear();
    this.db.sqlite.prepare("DELETE FROM settings WHERE key = ?").run(APPLE_MAIL_KEY);
    forgetHomeLooks(this.db, "apple-mail");
    return this.status();
  }

  private connected(): Stored {
    const stored = this.stored();
    if (!stored?.on) throw told(TypeError, "Connect Apple Mail first.");
    return stored;
  }
}
