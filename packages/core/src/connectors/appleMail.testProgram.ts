import { fakeProgram, type FakeEnd } from "./osascript.testProgram.js";

export interface FakeMail {
  id: number; subject?: string | null; from?: string | null; received?: string | null; text?: string | null; read?: boolean; files?: (string | null)[];
  /** Asking for the text makes Mail take it for read. */
  marks?: boolean;
  /** Mail fails with this number when it is asked for the text, or for the files. */
  textFails?: number; filesFail?: number;
}
export interface FakeMailbox { name: string; mails?: FakeMail[]; mailboxes?: FakeMailbox[] }
export interface FakeMailApp extends FakeEnd {
  accounts: { id: string; name: string; mailboxes: FakeMailbox[] }[];
  /** On this Mac. */
  mailboxes?: FakeMailbox[];
  /** This many mails stand where a list of many would be, each with a number as its subject. The newest is the last one with `up`. */
  many?: { count: number; up?: boolean };
  /** A setting of Mail that puts another one into each draft. */
  copies?: string[];
  /** Whom a reply goes to, and a Mail that does not say it. */
  replyTo?: string; replyFails?: boolean;
}

/** A made-up osascript that answers for Mail. Any word beside these ends the script, so also one that would let a mail go out. What was put into Mail is in the log, after "made ". */
export const fakeMail = (dir: string, mail: FakeMailApp) => fakeProgram(dir, "Mail", mail, `
  const log = text => fs.appendFileSync(${JSON.stringify(`${dir}/Mail.log`)}, text + "\\n")
  const texts = mail => { if (mail.textFails) throw failed(mail.textFails); if (mail.marks) mail.read = true; return mail.text === undefined ? "Text of " + mail.id : mail.text }
  const ofMail = { id: mail => mail.id, subject: mail => mail.subject === undefined ? "Mail " + mail.id : mail.subject, sender: mail => mail.from === undefined ? "Somebody <somebody@example.com>" : mail.from, readStatus: mail => mail.read !== false, content: texts,
    dateReceived: mail => mail.received === null ? null : new Date(mail.received || Date.UTC(2026, 0, 1) + mail.id * 60000) }
  const oneMail = mail => single("mail", mail, ofMail, { mailAttachments: many("files", () => { if (mail.filesFail) throw failed(mail.filesFail); return mail.files || [] }, name => name, { name: name => name }) })
  const crowd = world.many ? Array.from({ length: world.many.count }, (_, i) => ({ id: world.many.up ? i + 1 : world.many.count - i })) : []
  const ofBox = { name: box => box.name }
  const oneBox = box => single("mailbox", box, ofBox, { mailboxes: many("mailboxes", () => box.mailboxes || [], oneBox, ofBox), messages: many("mails", () => box.mails || crowd, oneMail, ofMail) })
  const boxes = list => many("mailboxes", () => list || [], oneBox, ofBox)
  const made = [], people = list => { const all = many("people", () => list, one => one, { address: one => one.address }); return new Proxy(all, { get: (_, key) => key === "push" ? one => { word("people.push"); list.push(one); log("made " + JSON.stringify(one)) } : all[key] }) }
  const app = {
    accounts: many("accounts", () => world.accounts, account => single("account", account, { id: account => account.id, name: account => account.name }, { mailboxes: boxes(account.mailboxes) }), {}), mailboxes: boxes(world.mailboxes),
    OutgoingMessage: given => single("draft", given, { subject: given => given.subject }, { given, toRecipients: people([]), ccRecipients: people([]), bccRecipients: people((world.copies || []).map(address => ({ address }))) }),
    ToRecipient: given => given, outgoingMessages: { push: one => { word("drafts.push"); log("made " + JSON.stringify(one.given)) } }, activate: () => word("activate"),
    // Mail has the sender of that mail, or whom its Reply-To names, and may not say who it is.
    reply: (mail, how) => { word("reply"); const id = mail.id(), given = { reply: id, ...how }; log("made " + JSON.stringify(given)); if (world.replyFails) return {}
      return { toRecipients: people([{ address: world.replyTo || "somebody@example.com" }]), ccRecipients: people((world.copies || []).map(address => ({ address }))), bccRecipients: people([]) } },
  }
  return new Proxy(app, { get(_, key) { if (!(key in app)) throw new Error("No such word: " + String(key)); return app[key] } })
`);
