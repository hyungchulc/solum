import { fakeProgram, type FakeEnd } from "./osascript.testProgram.js";

export interface FakeLine { label: string | null; value: string | null }
export interface FakePerson { id: string; name: string | null; organization?: string | null; modified?: string; emails?: FakeLine[]; phones?: FakeLine[]; /** It is deleted between the lists and the question about it. */ goes?: boolean }
export interface FakeContacts extends FakeEnd { people: FakePerson[] }

/** A made-up osascript that answers for Contacts. It knows only the words that Solum may use: another one, such as `note` or `image`, ends the script. */
export const fakeContacts = (dir: string, contacts: FakeContacts) => fakeProgram(dir, "Contacts", contacts, `
  const ofLine = { label: line => line.label, value: line => line.value }
  const ofPerson = { id: person => person.id, name: person => person.name, organization: person => person.organization, modificationDate: person => { if (person.goes) throw failed(-1728); return new Date(person.modified || "2026-12-01T09:00:00Z") } }
  const lines = (name, list) => many(name, () => list || [], () => { throw new Error("No line alone") }, ofLine)
  return { people: many("people", () => world.people, person => single("person", person, ofPerson, { emails: lines("emails", person.emails), phones: lines("phones", person.phones) }), ofPerson) }
`);
