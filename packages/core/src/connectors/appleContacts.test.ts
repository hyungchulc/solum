import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Script } from "node:vm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { textOf } from "../texts.js";
import { APPLE_CONTACTS_LIMITS, AppleContacts } from "./appleContacts.js";
import { APPLE_CONTACTS_SCRIPT } from "./appleContactsScript.js";
import type { AppleAppOptions } from "./appleApp.js";
import { fakeContacts, type FakeContacts } from "./appleContacts.testProgram.js";
import { AppleNotes } from "./appleNotes.js";

const never = new AbortController().signal;
const MINSU = "김 민수".normalize("NFD");
const world = (): FakeContacts => ({ people: [
  { id: "A:ABPerson", name: MINSU, organization: "솔룸 주식회사".normalize("NFD"), modified: "2026-12-20T09:00:00Z", emails: [{ label: "_$!<Work>!$_", value: "minsu@solum.example" }, { label: "_$!<Home>!$_", value: "minsu@home.example" }], phones: [{ label: "_$!<Mobile>!$_", value: "010-1234-5678" }] },
  { id: "B:ABPerson", name: MINSU, organization: null, modified: "2025-01-02T09:00:00Z", phones: [{ label: "낚시 \"배\"".normalize("NFD"), value: "010-9999-0000" }, { label: null, value: null }] },
  { id: "C:ABPerson", name: "Conan O'Brien \"C\"", organization: "Acme", emails: [{ label: "work", value: "conan@acme.example" }] },
  { id: "D:ABPerson", name: "Acme", organization: "Acme" },
  { id: "E:ABPerson", name: null, organization: null },
] });

let dir: string, db: OneDb, fake: ReturnType<typeof fakeContacts>, contacts: AppleContacts;
const make = (options: AppleAppOptions = {}) => new AppleContacts(db, { platform: "darwin", program: fake.program, now: () => new Date("2026-12-30T10:00:00Z"), ...options });
const asked = () => readFileSync(fake.log, "utf8").split("\n").filter(Boolean);
const keyOf = async (work: Promise<unknown>) => textOf(await work.then(() => undefined, (error: unknown) => error))?.key;
const ids = async (query: string) => (await contacts.search(query, never)).people.map(({ id }) => id[0]).join("");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-apple-contacts-"));
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
  fake = fakeContacts(dir, world());
  contacts = make();
});
afterEach(async () => { await contacts.stop(); db.close(); rmSync(dir, { recursive: true, force: true }); });

describe("the connection", () => {
  it("asks Contacts nothing before the user connects it, then only how many there are, and knows nothing of Notes", async () => {
    expect(contacts.status()).toEqual({ supported: true, state: "not-asked", on: false, running: false });
    expect(await keyOf(contacts.search("민수", never))).toBe("Connect Apple Contacts first.");
    expect(asked()).toEqual([]);
    expect(await contacts.connect(never)).toEqual({ all: 5 });
    expect(asked().filter((line) => !line.startsWith("run "))).toEqual(["people.length"]);
    expect(contacts.status()).toEqual({ supported: true, state: "allowed", at: "2026-12-30T10:00:00.000Z", on: true, running: false });
    expect(new AppleNotes(db, { platform: "darwin" }).status().state).toBe("not-asked");
    // It is there after a start, and that asks nothing either.
    const before = asked().length;
    expect(make().status()).toMatchObject({ state: "allowed", on: true });
    expect(asked()).toHaveLength(before);
  });

  it("is only for a Mac", async () => {
    contacts = make({ platform: "linux" });
    expect(contacts.status()).toEqual({ supported: false, state: "not-asked", on: false, running: false });
    expect(await keyOf(contacts.connect(never))).toBe("Apple Contacts can only be read on a Mac.");
    expect(asked()).toEqual([]);
  });

  it("tells a refusal, a silence and anything else apart, is not on before a yes, and works again afterwards", async () => {
    const refused = "macOS does not let Solum use Apple Contacts. Open System Settings, Privacy & Security, allow Contacts for Solum under Automation, and Solum under Contacts if it is there, and try again.", silent = "Apple Contacts did not answer. Open it, see whether it or macOS waits for you, and try again.";
    for (const [answer, key, state] of [
      [{ error: -1743 }, refused, "refused"], [{ error: -10004 }, refused, "refused"], [{ dies: "execution error: Error: Error: Not authorized to send Apple events to Contacts. (-1743)" }, refused, "refused"],
      [{ error: -600 }, silent, "no-answer"], [{ error: -10000 }, "Apple Contacts answered with the error {code}.", "unknown"], [{ dies: "Killed" }, "Apple Contacts could not be read. Try again.", "unknown"],
    ] as const) {
      fake.set({ ...world(), ...answer });
      expect([await keyOf(contacts.connect(never)), contacts.status().state, contacts.status().on]).toEqual([key, state, false]);
    }
    fake.set(world());
    await contacts.connect(never);
    // Taken back in System Settings: the user is told, and has only to allow it there again.
    fake.set({ ...world(), error: -1743 });
    expect(await keyOf(contacts.search("민수", never))).toBe(refused);
    expect(contacts.status()).toMatchObject({ state: "refused", on: true });
    fake.set(world());
    expect(await ids("민수")).toBe("BA");
    expect(contacts.status().state).toBe("allowed");
  });

  it("gives up after a time and after too much, and leaves no program behind", async () => {
    await contacts.connect(never);
    fake.set({ ...world(), hangs: true });
    contacts = make({ waitMs: { ask: 400, read: 400 } });
    expect(await keyOf(contacts.search("민수", never))).toBe("Apple Contacts did not answer. Open it, see whether it or macOS waits for you, and try again.");
    const pid = Number(asked().at(-1)!.split(" ")[1]);
    expect(() => process.kill(pid, 0)).toThrow();
    fake.set({ ...world(), floods: 3_000_000 });
    contacts = make();
    expect(await keyOf(contacts.search("민수", never))).toBe("Apple Contacts sent more than Solum takes at once. Write more of the name.");
  });

  it("stops, takes one question at a time, and is off after it was disconnected", async () => {
    await contacts.connect(never);
    fake.set({ ...world(), hangs: true });
    const waits = keyOf(contacts.search("민수", never)), before = asked().length;
    await expect.poll(() => asked().length).toBeGreaterThan(before);
    expect(await keyOf(contacts.connect(never))).toBe("Solum is still waiting for Apple Contacts. Wait for it, or stop it first.");
    await contacts.stop();
    expect([await waits, contacts.status()]).toMatchObject(["Looking in Apple Contacts was stopped.", { state: "allowed", on: true, running: false }]);
    const last = keyOf(contacts.search("민수", never));
    expect(await contacts.disconnect()).toEqual({ supported: true, state: "not-asked", on: false, running: false });
    expect([await last, db.getSetting("appleContacts.connection")]).toEqual(["Looking in Apple Contacts was stopped.", null]);
    // Also when it was only being connected.
    const connects = keyOf(contacts.connect(never));
    expect(await contacts.disconnect()).toMatchObject({ on: false });
    expect([await connects, contacts.status().state]).toEqual(["Looking in Apple Contacts was stopped.", "not-asked"]);
    expect(await keyOf(contacts.search("민수", never))).toBe("Connect Apple Contacts first.");
  });
});

describe("a lookup", () => {
  beforeEach(() => contacts.connect(never));

  it("shows both people of one name with what tells them apart, composed and in plain words", async () => {
    expect(await contacts.search(" 김민수 ", never)).toEqual({ all: 5, more: false, people: [
      { id: "B:ABPerson", name: "김 민수", organization: "", emails: [], phones: [{ label: "낚시 \"배\"", value: "010-9999-0000" }], left: 0, modifiedAt: "2025-01-02T09:00:00.000Z" },
      { id: "A:ABPerson", name: "김 민수", organization: "솔룸 주식회사", emails: [{ label: "Work", value: "minsu@solum.example" }, { label: "Home", value: "minsu@home.example" }], phones: [{ label: "Mobile", value: "010-1234-5678" }], left: 0, modifiedAt: "2026-12-20T09:00:00.000Z" },
    ] });
    // Contacts got no word that would change it, and none for a photo, a birthday, an address or a note.
    expect([...new Set(asked().filter((line) => !line.startsWith("run ")))].sort()).toEqual(["emails.label", "emails.length", "emails.value", "people.id", "people.length", "people.name", "people.organization", "person.modificationDate", "phones.label", "phones.length", "phones.value"]);
  });

  it("goes by the name and the organization, the nearest name first, and by nothing else", async () => {
    // Composed or not, with or without the space, in any case and in any order.
    for (const [query, found] of [["민수".normalize("NFD"), "BA"], ["김민수 솔룸", "A"], ["솔룸주식", "A"], ["ACME", "DC"], ["brien conan", "C"], ["o'brien \"c\"", "C"], ["home.example", ""], ["010-1234", ""], ["누구", ""], ["\"); $.exit(1); //'\n", ""]] as const) expect([query, await ids(query)]).toEqual([query, found]);
  });

  it("needs two characters, and asks nothing with fewer", async () => {
    const before = asked().length;
    for (const query of ["", " ", "김", "김".normalize("NFD"), " a \n", "😀"]) expect([query, await keyOf(contacts.search(query, never))]).toEqual([query, "Write at least {count} characters of the name."]);
    expect(asked()).toHaveLength(before);
  });

  it("gives at most 20 people and asks for the addresses of no others, and says what is left", async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `${i}`, name: `Kim ${String(i).padStart(2, "0")}`, emails: Array.from({ length: i ? 1 : 25 }, (_, n) => ({ label: "other", value: `k${i}-${n}@example.com` })) }));
    fake.set({ people: many });
    const { people, more, all } = await contacts.search("kim", never);
    expect([people.length, more, all, people[0]!.emails.length, people[0]!.left, people[1]!.left]).toEqual([APPLE_CONTACTS_LIMITS.found, true, 30, APPLE_CONTACTS_LIMITS.each, 5, 0]);
    expect(asked().filter((line) => line === "emails.value")).toHaveLength(APPLE_CONTACTS_LIMITS.found);
  });

  it("goes on without somebody who is deleted meanwhile, and with nobody at all", async () => {
    const next = world();
    next.people[0]!.goes = true;
    fake.set(next);
    expect(await ids("민수")).toBe("B");
    fake.set({ people: [] });
    expect(await contacts.search("민수", never)).toEqual({ people: [], all: 0, more: false });
    expect(await contacts.connect(never)).toEqual({ all: 0 });
  });

  it("leaves nothing of it in the database", async () => {
    await contacts.search("민수", never);
    const tables = db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(({ name }) => name as string);
    const text = tables.map((table) => { try { return JSON.stringify(db.sqlite.prepare(`SELECT * FROM "${table}"`).all()); } catch { return ""; } }).join("\n");
    expect(text).toContain("appleContacts.connection");
    expect(text).not.toMatch(/민수|minsu|010-1234|솔룸 주식/);
  });
});

it("is a script that is always the same, with no word that changes something and no field that nobody needs", () => {
  expect(() => new Script(APPLE_CONTACTS_SCRIPT)).not.toThrow();
  expect(APPLE_CONTACTS_SCRIPT).not.toMatch(/\$\{|\.(?:make|delete|move|add|remove|duplicate|show|activate|launch|quit|save|doShellScript|includeStandardAdditions)\b|\.(?:name|label|value|organization)\s*=[^=]|sqlite|System Events/);
  expect(APPLE_CONTACTS_SCRIPT).not.toMatch(/\b(?:note|image|birthDate|addresses|relatedNames|vcard|urls|socialProfiles|instantMessages|jobTitle|homePage)\b/);
});
