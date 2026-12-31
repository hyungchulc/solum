import { McpError } from "../adapters/mcpReach.js";
import type { OneDb } from "../db/oneDb.js";
import { told } from "../texts.js";
import { forgetHomeLooks } from "./homeLooks.js";
import { AppleApp, type AppleAppOptions, type AppleAppState } from "./appleApp.js";
import { APPLE_CONTACTS_SCRIPT } from "./appleContactsScript.js";

/** Whether the user has connected Contacts, and how it answered last. No export, sync or restore takes it along: it is a yes for this Mac. */
export const APPLE_CONTACTS_KEY = "appleContacts.connection";
export const APPLE_CONTACTS_LIMITS = { least: 2, query: 200, found: 20, each: 20 } as const;

export interface AppleContactsStatus {
  /** Only a Mac has Apple Contacts. */
  supported: boolean;
  /** How it was at `at`. macOS is not asked again to show this. */
  state: AppleAppState;
  at?: string;
  /** Whether the user can look somebody up. */
  on: boolean;
  running: boolean;
}
export interface AppleContactLine { /** In the words of Contacts, such as "Work", or the user's own. */ label: string; value: string }
export interface FoundAppleContact {
  id: string;
  name: string;
  organization: string;
  emails: AppleContactLine[];
  phones: AppleContactLine[];
  /** Addresses and numbers that are not shown, because there are too many. */
  left: number;
  modifiedAt?: string;
}
export interface AppleContactsHits { people: FoundAppleContact[]; /** How many people are in Contacts. */ all: number; more: boolean }

/** Apple Contacts did not give what was asked for. */
export class AppleContactsError extends McpError {}

interface Stored { on: boolean; state: AppleAppState; at: string }
interface ReadAppleContact extends Omit<FoundAppleContact, "modifiedAt"> { modified: string | null }

const nfc = (text: string) => text.normalize("NFC");
/** Contacts gives the labels that it knows as `_$!<Work>!$_`. */
const line = ({ label, value }: AppleContactLine): AppleContactLine => ({ label: nfc(label).replace(/^_\$!<(.*)>!\$_$/s, "$1"), value: nfc(value) });

/**
 * People in the Contacts app on this Mac, over its own scripting interface. Solum only looks somebody up when the user does, gives the
 * answer to the one who asked, and keeps nothing of it. Its database is never opened.
 */
export class AppleContacts {
  private readonly app: AppleApp;

  constructor(private readonly db: OneDb, options: AppleAppOptions = {}) {
    this.app = new AppleApp({
      // A person without the right to the contacts themselves may be told so by another number than one without the right to the app.
      script: APPLE_CONTACTS_SCRIPT, maxBytes: 2_000_000, refusals: [-1743, -10004], Failed: AppleContactsError,
      note: (state, at) => db.setSetting(APPLE_CONTACTS_KEY, { on: this.stored()?.on ?? false, state, at } satisfies Stored),
      texts: {
        mac: "Apple Contacts can only be read on a Mac.",
        busy: "Solum is still waiting for Apple Contacts. Wait for it, or stop it first.",
        stopped: "Looking in Apple Contacts was stopped.",
        much: "Apple Contacts sent more than Solum takes at once. Write more of the name.",
        refused: "macOS does not let Solum use Apple Contacts. Open System Settings, Privacy & Security, allow Contacts for Solum under Automation, and Solum under Contacts if it is there, and try again.",
        silent: "Apple Contacts did not answer. Open it, see whether it or macOS waits for you, and try again.",
        code: "Apple Contacts answered with the error {code}.",
        failed: "Apple Contacts could not be read. Try again.",
      },
    }, options);
  }

  private stored() { return this.db.getSetting<Stored>(APPLE_CONTACTS_KEY); }

  /** Only what Solum knows already. This never gets to Contacts. */
  status(): AppleContactsStatus {
    const { supported, running } = this.app, stored = supported ? this.stored() : null;
    return { supported, state: stored?.state ?? "not-asked", ...(stored && { at: stored.at }), on: stored?.on ?? false, running };
  }

  /** Asks Contacts only how many people it has. The first time, macOS asks the user whether Solum may do that. */
  connect(signal: AbortSignal): Promise<{ all: number }> {
    return this.app.during(signal, async (signal) => {
      const { all } = await this.app.ask<{ all: number }>({ what: "count" }, signal, "ask");
      this.db.setSetting(APPLE_CONTACTS_KEY, { ...this.stored()!, on: true } satisfies Stored);
      return { all };
    });
  }

  /** People with these words in the name or the organization. Everyone who fits is there, also when two have the same name. */
  search(query: string, signal: AbortSignal): Promise<AppleContactsHits> {
    return this.app.during(signal, async (signal) => {
      if (!this.stored()?.on) throw told(TypeError, "Connect Apple Contacts first.");
      const words = nfc(query).trim();
      if ([...words.replace(/\s/g, "")].length < APPLE_CONTACTS_LIMITS.least) throw told(TypeError, "Write at least {count} characters of the name.", { count: APPLE_CONTACTS_LIMITS.least });
      const { people, all, more } = await this.app.ask<{ people: ReadAppleContact[]; all: number; more: boolean }>({ what: "find", query: words.slice(0, APPLE_CONTACTS_LIMITS.query), most: APPLE_CONTACTS_LIMITS.found, each: APPLE_CONTACTS_LIMITS.each }, signal);
      return {
        all, more,
        people: people.map(({ id, name, organization, emails, phones, left, modified }) => ({ id, name: nfc(name), organization: nfc(organization), emails: emails.map(line), phones: phones.map(line), left, ...(modified && { modifiedAt: modified }) })),
      };
    });
  }

  /** Ends a lookup, and waits until the program is over. */
  stop(): Promise<void> { return this.app.stop(); }

  /** Nobody is looked up any more until the user connects it again. What macOS allows is changed only there. */
  async disconnect(): Promise<AppleContactsStatus> {
    await this.stop();
    this.db.sqlite.prepare("DELETE FROM settings WHERE key = ?").run(APPLE_CONTACTS_KEY);
    forgetHomeLooks(this.db, "apple-contacts");
    return this.status();
  }
}
