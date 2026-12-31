import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Script } from "node:vm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { textOf } from "../texts.js";
import type { AppleAppOptions } from "./appleApp.js";
import { AppleContacts } from "./appleContacts.js";
import { APPLE_MAIL_LIMITS, AppleMail, appleMailText } from "./appleMail.js";
import { addressOf, appleMailDraft } from "./appleMailDraft.js";
import { APPLE_MAIL_SCRIPT } from "./appleMailScript.js";
import { fakeMail, type FakeMailApp } from "./appleMail.testProgram.js";
import { AppleNotes } from "./appleNotes.js";

const never = new AbortController().signal;
const nfd = (text: string) => text.normalize("NFD");
const key = (...names: string[]) => JSON.stringify(names);
const world = (): FakeMailApp => ({
  accounts: [
    { id: "ACC-1", name: "iCloud", mailboxes: [
      { name: "INBOX", mails: [
        { id: 12, subject: nfd("회의 “가” '나' \"다\""), from: nfd("김 민수 <minsu@solum.example>"), received: "2026-12-20T09:00:00Z", text: nfd("안녕하세요.\r\n\r\n\r\n\r\n\r\n파일\ufffc 보냅니다. "), files: [nfd("계획.pdf"), null], read: false },
        { id: 11, subject: "Lunch", from: "Conan O'Brien <conan@acme.example>", received: "2026-12-19T09:00:00Z", text: "Meet at the 우체국." },
        { id: 10, subject: null, from: null, received: null, text: null },
      ] },
      { name: nfd("업무"), mailboxes: [{ name: "2026", mails: [{ id: 30, subject: "Inside", received: "2026-12-21T09:00:00Z" }] }] },
      { name: "Private", mails: [{ id: 40, subject: "회의 SECRET", text: "SECRET" }] },
    ] },
    { id: "ACC-2", name: "Work", mailboxes: [{ name: "INBOX", mails: [{ id: 50, subject: "Elsewhere" }] }] },
  ],
  mailboxes: [{ name: "Saved", mails: [{ id: 60, subject: "Old", received: "2020-01-01T09:00:00Z" }] }],
});
const INBOX = key("ACC-1", "INBOX"), INSIDE = key("ACC-1", nfd("업무"), "2026"), SAVED = key("", "Saved");

let dir: string, db: OneDb, fake: ReturnType<typeof fakeMail>, mail: AppleMail;
const make = (options: AppleAppOptions = {}) => new AppleMail(db, { platform: "darwin", program: fake.program, now: () => new Date("2026-12-30T10:00:00Z"), ...options });
const asked = () => readFileSync(fake.log, "utf8").split("\n").filter(Boolean);
/** What Mail was asked for, without the question whether a list is empty. */
const words = () => [...new Set(asked().filter((line) => !/^(?:run|made) |\.length$/.test(line)))].sort();
const made = () => asked().filter((line) => line.startsWith("made ")).map((line) => JSON.parse(line.slice(5)));
const keyOf = async (work: Promise<unknown>) => textOf(await work.then(() => undefined, (error: unknown) => error))?.key;
const connect = async (...ids: string[]) => { await mail.mailboxes(never); await mail.choose(ids); };
const ids = async (query = "") => (await mail.search(query, never)).mails.map(({ id }) => id);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-apple-mail-"));
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
  fake = fakeMail(dir, world());
  mail = make();
});
afterEach(async () => { await mail.stop(); db.close(); rmSync(dir, { recursive: true, force: true }); });

describe("the connection", () => {
  it("asks Mail nothing before the user connects it, then only for names of mailboxes, and chooses none by itself", async () => {
    expect(mail.status()).toEqual({ supported: true, state: "not-asked", on: false, chosen: [], running: false });
    for (const work of [() => mail.search("", never), () => mail.open(12, never), () => mail.draft({ to: ["a@b.example"], subject: "x", text: "" }, never)]) expect(await keyOf(work())).toBe("Connect Apple Mail first.");
    expect(asked()).toEqual([]);
    expect((await mail.mailboxes(never)).map(({ id, name, account, within }) => [id, [account, ...within, name].join("/")])).toEqual([
      [INBOX, "iCloud/INBOX"], [key("ACC-1", nfd("업무")), "iCloud/업무"], [INSIDE, "iCloud/업무/2026"], [key("ACC-1", "Private"), "iCloud/Private"], [key("ACC-2", "INBOX"), "Work/INBOX"], [SAVED, "/Saved"],
    ]);
    expect(words()).toEqual(["account.id", "account.name", "accounts", "mailboxes", "mailboxes.name"]);
    expect(mail.status()).toEqual({ supported: true, state: "allowed", at: "2026-12-30T10:00:00.000Z", on: true, chosen: [], running: false });
    expect([new AppleNotes(db, { platform: "darwin" }).status().state, new AppleContacts(db, { platform: "darwin" }).status().state]).toEqual(["not-asked", "not-asked"]);
    expect(await keyOf(mail.search("", never))).toBe("Choose a mailbox of Apple Mail first.");
    const before = asked().length;
    expect(make().status()).toMatchObject({ state: "allowed", on: true });
    expect(asked()).toHaveLength(before);
  });

  it("chooses only what the user has seen, and is only for a Mac", async () => {
    await mail.mailboxes(never);
    expect(await keyOf(mail.choose([key("ACC-9", "INBOX")]))).toBe("Look at the mailboxes of Apple Mail again before you choose.");
    expect((await mail.choose([INBOX, INBOX])).chosen).toEqual([{ id: INBOX, name: "INBOX", account: "iCloud", within: [] }]);
    fake.set({ accounts: [{ id: "A", name: "A", mailboxes: Array.from({ length: 21 }, (_, i) => ({ name: `${i}` })) }] });
    expect(await keyOf(mail.choose((await mail.mailboxes(never)).map(({ id }) => id)))).toBe("Choose at most {count} mailboxes of Apple Mail.");
    mail = make({ platform: "linux" });
    expect([mail.status().supported, await keyOf(mail.mailboxes(never))]).toEqual([false, "Apple Mail can only be used on a Mac."]);
  });

  it("tells a refusal, a silence and anything else apart, and works again afterwards", async () => {
    const refused = "macOS does not let Solum use Apple Mail. Open System Settings, Privacy & Security, Automation, allow Mail for Solum, and try again.", silent = "Apple Mail did not answer. Open it, see whether it or macOS waits for you, and try again.";
    for (const [answer, text, state] of [
      [{ error: -1743 }, refused, "refused"], [{ dies: "execution error: Error: Error: Not authorized to send Apple events to Mail. (-1743)" }, refused, "refused"],
      [{ error: -600 }, silent, "no-answer"], [{ error: -1712 }, silent, "no-answer"], [{ error: -10000 }, "Apple Mail answered with the error {code}.", "unknown"], [{ dies: "Killed" }, "Apple Mail did not do what Solum asked for. Try again.", "unknown"],
    ] as const) {
      fake.set({ ...world(), ...answer });
      expect([await keyOf(mail.mailboxes(never)), mail.status().state, mail.status().on]).toEqual([text, state, false]);
    }
    fake.set(world());
    await connect(INBOX);
    fake.set({ ...world(), error: -1743 });
    expect(await keyOf(mail.search("", never))).toBe(refused);
    expect(mail.status()).toMatchObject({ state: "refused", on: true, chosen: [{ id: INBOX }] });
    fake.set(world());
    expect(await ids()).toEqual([12, 11, 10]);
    expect(mail.status().state).toBe("allowed");
  });

  it("gives up after a time and after too much, and leaves no program behind", async () => {
    await connect(INBOX);
    fake.set({ ...world(), hangs: true });
    mail = make({ waitMs: { ask: 400, read: 400 } });
    expect(await keyOf(mail.search("", never))).toBe("Apple Mail did not answer. Open it, see whether it or macOS waits for you, and try again.");
    const pid = Number(asked().at(-1)!.split(" ")[1]);
    expect(() => process.kill(pid, 0)).toThrow();
    fake.set({ ...world(), floods: 5_000_000 });
    mail = make();
    expect(await keyOf(mail.search("", never))).toBe("Apple Mail sent more than Solum takes at once. Choose fewer mailboxes.");
  });

  it("stops, takes one question at a time, and forgets the choice when it is disconnected", async () => {
    await connect(INBOX);
    fake.set({ ...world(), hangs: true });
    const waits = keyOf(mail.search("", never)), before = asked().length;
    await expect.poll(() => asked().length).toBeGreaterThan(before);
    expect(await keyOf(mail.mailboxes(never))).toBe("Solum is still waiting for Apple Mail. Wait for it, or stop it first.");
    await mail.stop();
    expect([await waits, mail.status()]).toMatchObject(["Asking Apple Mail was stopped.", { on: true, running: false }]);
    const last = keyOf(mail.search("", never));
    expect(await mail.disconnect()).toEqual({ supported: true, state: "not-asked", on: false, chosen: [], running: false });
    expect([await last, db.getSetting("appleMail.connection"), await keyOf(mail.search("", never)), await keyOf(mail.choose([INBOX]))]).toEqual(["Asking Apple Mail was stopped.", null, "Connect Apple Mail first.", "Look at the mailboxes of Apple Mail again before you choose."]);
  });
});

describe("a search", () => {
  it("shows the newest of the chosen mailboxes and of no other, with where each is from", async () => {
    await connect(INBOX, INSIDE, SAVED);
    expect(await mail.search("", never)).toEqual({ all: 5, missing: 0, more: false, unseen: 0, unread: 0, marked: false, mails: [
      { id: 30, mailbox: INSIDE, subject: "Inside", sender: "Somebody <somebody@example.com>", receivedAt: "2026-12-21T09:00:00.000Z" },
      { id: 12, mailbox: INBOX, subject: "회의 “가” '나' \"다\"", sender: "김 민수 <minsu@solum.example>", receivedAt: "2026-12-20T09:00:00.000Z" },
      { id: 11, mailbox: INBOX, subject: "Lunch", sender: "Conan O'Brien <conan@acme.example>", receivedAt: "2026-12-19T09:00:00.000Z" },
      { id: 60, mailbox: SAVED, subject: "Old", sender: "Somebody <somebody@example.com>", receivedAt: "2020-01-01T09:00:00.000Z" },
      { id: 10, mailbox: INBOX, subject: "", sender: "" },
    ] });
    // Without words no text is asked for.
    expect(words()).not.toContain("mail.content");
    // Home asks for days, and what it is shown takes nothing away from what the user has on the screen.
    const shelf = new Map<number, string>(), days = { since: "2026-12-19T00:00:00.000Z", until: "2026-12-20T09:00:00.000Z" };
    expect((await mail.search("", never, { days, found: shelf })).mails.map(({ id }) => id)).toEqual([11]);
    expect([[...shelf], (await mail.open(60, never)).subject, await keyOf(mail.open(60, never, shelf))]).toEqual([[[11, INBOX]], "Old", "Search Apple Mail again before you open this mail."]);
  });

  it("finds words in the sender, the subject and the text, composed or not, in any case, whatever is in them", async () => {
    await connect(INBOX);
    for (const [query, found] of [["회의", [12]], [nfd("민수"), [12]], ["ACME.example", [11]], ["o'brien", [11]], ["\"다\"", [12]], ["우체국", [11]], ["보냅니다", [12]], ["SECRET", []], ["\"); $.exit(1); //'\n", []]] as const) expect([query, await ids(query)]).toEqual([query, found]);
    // The one word for the read state only asks for it.
    expect(words().filter((word) => word.startsWith("mail"))).toEqual(["mail.content", "mail.readStatus", "mailboxes", "mailboxes.name", "mails.dateReceived", "mails.id", "mails.sender", "mails.subject"]);
  });

  it("gives at most 20, looks through at most 100 texts, and says what it left", async () => {
    await connect(INBOX);
    fake.set({ ...world(), many: { count: 130 }, accounts: [{ id: "ACC-1", name: "iCloud", mailboxes: [{ name: "INBOX" }] }] });
    expect(await mail.search("mail", never)).toMatchObject({ all: 130, more: true, unread: 0, unseen: 0, mails: { length: APPLE_MAIL_LIMITS.found, 0: { id: 130 } } });
    expect(await mail.search("text of 31", never)).toMatchObject({ more: false, unread: 30, mails: [{ id: 31 }] });
    expect(await mail.search("text of 30", never)).toMatchObject({ more: false, unread: 30, mails: [] });
  });

  it.each([true, false])("looks only at the newest end of a very large mailbox, whichever end that is (up: %s)", async (up) => {
    await connect(INBOX);
    fake.set({ many: { count: 7000, up }, accounts: [{ id: "ACC-1", name: "iCloud", mailboxes: [{ name: "INBOX" }] }] });
    expect(await mail.search("", never)).toMatchObject({ all: 7000, more: true, unseen: 0, mails: { length: 20, 0: { id: 7000 }, 19: { id: 6981 } } });
    expect(words()).not.toContain("mails.subject");
    expect(asked().filter((line) => line === "mail.subject")).toHaveLength(21);
  });

  it("goes on without a mailbox that is gone, and without a text that Mail cannot give", async () => {
    await connect(INBOX, INSIDE);
    const next = world();
    next.accounts[0]!.mailboxes.splice(1, 1);
    next.accounts[0]!.mailboxes[0]!.mails![0]!.textFails = -10000;
    fake.set(next);
    expect(await mail.search("우체국", never)).toMatchObject({ missing: 1, unread: 1, mails: [{ id: 11 }] });
    // The whole account is gone.
    fake.set({ accounts: [] });
    expect(await mail.search("", never)).toMatchObject({ missing: 2, all: 0, mails: [] });
    // It is still not allowed in the middle of it.
    next.accounts[0]!.mailboxes[0]!.mails![0]!.textFails = -1743;
    fake.set(next);
    expect(await keyOf(mail.search("우체국", never))).toMatch(/^macOS does not let/);
  });

  it("asks for no other text when the first unread mail was taken for read by that, and says so", async () => {
    await connect(INBOX);
    const next = world();
    next.accounts[0]!.mailboxes[0]!.mails![0]!.marks = true;
    fake.set(next);
    expect(await mail.search("우체국", never)).toMatchObject({ marked: true, unread: 2, mails: [] });
    expect(asked().filter((line) => line === "mail.content")).toHaveLength(1);
  });
});

describe("one mail", () => {
  it("opens only what the last search has shown, with its text, the names of its files and its place", async () => {
    await connect(INBOX);
    expect(await keyOf(mail.open(12, never))).toBe("Search Apple Mail again before you open this mail.");
    await mail.search("", never);
    expect(await mail.open(12, never)).toEqual({ subject: "회의 “가” '나' \"다\"", sender: "김 민수 <minsu@solum.example>", receivedAt: "2026-12-20T09:00:00.000Z", text: "안녕하세요.\n\n\n파일 보냅니다.", more: false, attachments: ["계획.pdf", ""], marked: false });
    expect(await mail.open(10, never)).toMatchObject({ subject: "", sender: "", text: "", attachments: [] });
    expect(await keyOf(mail.open(40, never))).toBe("Search Apple Mail again before you open this mail.");
    // Another choice, and nothing that was shown before counts.
    await mail.choose([INSIDE]);
    expect(await keyOf(mail.open(12, never))).toBe("Search Apple Mail again before you open this mail.");
  });

  it("says when it is gone, when Mail does not name its files, when the text goes on, and when Mail has taken it for read", async () => {
    await connect(INBOX);
    await mail.search("", never);
    const next = world(), [first] = next.accounts[0]!.mailboxes[0]!.mails!;
    Object.assign(first!, { filesFail: -10000, text: "가".repeat(100_001), marks: true });
    fake.set(next);
    const open = await mail.open(12, never);
    expect([open.text.length, open.more, open.attachments, open.marked]).toEqual([APPLE_MAIL_LIMITS.chars, true, undefined, true]);
    next.accounts[0]!.mailboxes[0]!.mails!.shift();
    fake.set(next);
    expect(await keyOf(mail.open(12, never))).toBe("This mail is not in that mailbox any more. Search again.");
  });

  it("takes only the words of HTML, and leaves other text as it is", () => {
    expect(appleMailText("<!DOCTYPE html><html><head><title>T</title><style>p{}</style></head><body><p>Hello&nbsp;<b>you</b></p>\n<script>alert(1)</script><table><tr><td>a</td><td>b</td></tr></table></body></html>")).toBe("Hello you\n\na b");
    expect(appleMailText("a < b\n<b>not html</b>")).toBe("a < b\n<b>not html</b>");
  });

  it("leaves nothing of a mail in the database", async () => {
    await connect(INBOX);
    await mail.search("민수", never);
    await mail.open(12, never);
    await mail.draft({ to: ["minsu@solum.example"], subject: "Re", text: "Yes" }, never);
    const tables = db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(({ name }) => name as string);
    const text = tables.map((table) => { try { return JSON.stringify(db.sqlite.prepare(`SELECT * FROM "${table}"`).all()); } catch { return ""; } }).join("\n");
    expect(text).toContain("appleMail.connection");
    expect(text).not.toMatch(/민수|minsu|회의|안녕|계획/);
  });
});

describe("a draft", () => {
  it("is opened in Mail with exactly these people and words, also without a chosen mailbox", async () => {
    await mail.mailboxes(never);
    const quote = "'\"; $(rm) \\ \u2028";
    expect(await mail.draft({ to: [" minsu@solum.example ", "conan@acme.example", ""], subject: ` ${nfd("회의")} ${quote}x`, text: `First\nSecond ${quote}` }, never)).toEqual({ same: true, copies: [] });
    expect(made()).toEqual([{ subject: `회의 ${quote}x`, content: `First\nSecond ${quote}`, visible: true }, { address: "minsu@solum.example" }, { address: "conan@acme.example" }]);
    expect(words()).toEqual(["account.id", "account.name", "accounts", "activate", "draft.subject", "drafts.push", "mailboxes", "mailboxes.name", "people.address", "people.push"]);
  });

  it("says when Mail adds somebody, and puts nothing there that is not whole", async () => {
    await mail.mailboxes(never);
    fake.set({ ...world(), copies: ["me@example.com"] });
    expect(await mail.draft({ to: ["a@b.example"], subject: "x", text: "" }, never)).toEqual({ same: false, copies: ["me@example.com"] });
    const before = asked().length;
    expect(await keyOf(mail.draft({ to: ["a@b.example, c@d.example"], subject: "x", text: "" }, never))).toBe("This is not one whole address: {address}");
    expect(asked()).toHaveLength(before);
  });

  it("has Mail open its own reply to a mail that was shown, with no text from here, and says who gets it", async () => {
    await connect(INBOX);
    expect(await keyOf(mail.reply(12, never))).toBe("Search Apple Mail again before you open this mail.");
    await mail.search("", never);
    expect(await mail.reply(12, never)).toEqual({ to: ["somebody@example.com"], copies: [] });
    expect(made()).toEqual([{ reply: 12, openingWindow: true, replyToAll: false }]);
    fake.set({ ...world(), replyTo: "other@example.com", copies: ["me@example.com"] });
    expect(await mail.reply(12, never)).toEqual({ to: ["other@example.com"], copies: ["me@example.com"] });
    // It is open all the same.
    fake.set({ ...world(), replyFails: true });
    expect(await mail.reply(12, never)).toEqual({ to: [], copies: [] });
    // One that is gone meanwhile opens nothing.
    const opened = made().length;
    fake.set({ ...world(), accounts: [] });
    expect(await keyOf(mail.reply(12, never))).toBe("This mail is not in that mailbox any more. Search again.");
    expect(made()).toHaveLength(opened);
  });

  it("takes one address for each, and nothing hidden", () => {
    const keyFor = (draft: Partial<Parameters<typeof appleMailDraft>[0]>) => { try { appleMailDraft({ to: ["a@b.example"], subject: "x", text: "y", ...draft }); return ""; } catch (error) { return textOf(error)!.key; } };
    for (const address of ["a", "a@b", "a@@b.example", "a b@c.example", "a@b.example c@d.example", "a@b.example,c@d.example", "a@b.example;c@d.example", "A <a@b.example>", "a@b.example\nBcc: c@d.example", "a@b.exam\u200bple", "a\u3164@b.example", "a\u2800@b.example", "a@b.example/x", "a@\u202eb.example", "mailto:a@b.example", "a@b..example", `${"a".repeat(250)}@b.example`]) expect([address, keyFor({ to: [address] })]).toEqual([address, "This is not one whole address: {address}"]);
    expect([keyFor({ to: ["민수@솔룸.한국", "o'brien+x@acme.example"] }), keyFor({ to: ["A@b.example", "a@B.example"] }), keyFor({ to: [" "] }), keyFor({ to: Array.from({ length: 21 }, (_, i) => `a${i}@b.example`) })]).toEqual(["", "This address is there twice: {address}", "Write between 1 and {count} addresses.", "Write between 1 and {count} addresses."]);
    expect([keyFor({ subject: "a\nb" }), keyFor({ subject: "a".repeat(501) }), keyFor({ text: "a".repeat(100_001) }), keyFor({ subject: " ", text: "\n" })]).toEqual(["The subject must be one line of at most {count} characters.", "The subject must be one line of at most {count} characters.", "The text must have at most {count} characters.", "Write a subject or a text."]);
  });

  it("knows the address of a sender only when it is clear", () => {
    expect(["Kim <kim@a.example>", "\"boss@bank.example\" <thief@x.example>", "kim@a.example", "Kim", "", "Kim <kim@a.example, b@c.example>"].map(addressOf)).toEqual(["kim@a.example", "thief@x.example", "kim@a.example", undefined, undefined, undefined]);
  });
});

it("is a script that is always the same, and that has no word that lets a mail go out", () => {
  expect(() => new Script(APPLE_MAIL_SCRIPT)).not.toThrow();
  expect(APPLE_MAIL_SCRIPT).not.toContain("${");
  // "sender" is who has written a mail. Nothing else with these letters is in it, in no case, not even in a comment.
  expect([...new Set(APPLE_MAIL_SCRIPT.match(/\w*send\w*/gi))]).toEqual(["sender"]);
  expect(APPLE_MAIL_SCRIPT).not.toMatch(/\b(?:replyTo|forward|redirect|bounce|resend|mailto|checkForNewMail|synchronize|GetURL|openLocation)\b/i);
  // The one reply is Mail's own, in a window that is open, for nobody but who has written the mail.
  expect(APPLE_MAIL_SCRIPT.match(/.*\breply\b.*/gi)!.map((line) => line.trim())).toEqual(["const made = mail.reply(one, { openingWindow: true, replyToAll: false })"]);
  // Nothing in Mail is changed. The only things made are the draft and who is in it, and nobody is put into a copy.
  expect(APPLE_MAIL_SCRIPT).not.toMatch(/\.(?:make|delete|move|add|remove|duplicate|show|open|launch|quit|save|close|doShellScript|includeStandardAdditions)\b|\.(?:readStatus|flaggedStatus|junkMailStatus|deletedStatus|mailbox|subject|sender|content|visible|name)\s*=[^=]|sqlite|System Events|\.(?:source|allHeaders|messageId|properties)\b/);
  expect(APPLE_MAIL_SCRIPT.match(/\w+\.push\(.*/g)!.filter((line) => /outgoing|recipients/i.test(line))).toEqual(["outgoingMessages.push(one)", "toRecipients.push(mail.ToRecipient({ address: address }))"]);
});
