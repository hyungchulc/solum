import { automation } from "./automation.js";

/**
 * It has no word that changes something in Contacts. It looks at the names and organizations of all, because the app has no search that
 * knows how a name is composed, and only of those that fit does it ask for the addresses and the time. No other field has a word here.
 */
export const APPLE_CONTACTS_SCRIPT = automation("Contacts", "count: count, find: find", String.raw`
// The least that makes macOS ask the user: no name, only how many there are.
const count = contacts => ({ all: contacts.people.length })
const close = text => text.replace(/\s+/g, '')
function find(contacts, wanted) {
  const all = contacts.people.length, query = plain(wanted.query).trim(), words = query.split(/\s+/), whole = close(query)
  if (!all) return { people: [], all: 0, more: false }
  // One question for each list and not for each person. When one comes or goes in between, the lists do not fit each other.
  const ids = contacts.people.id(), names = contacts.people.name(), organizations = contacts.people.organization()
  if (names.length !== ids.length || organizations.length !== ids.length) throw new Error('changed')
  const found = []
  ids.forEach((id, i) => {
    const name = plain(names[i]), organization = plain(organizations[i]), short = close(name), both = name + ' ' + short + ' ' + organization
    // Korean names are written with and without a space.
    const rank = short === whole ? 0 : short.startsWith(whole) ? 1 : short.includes(whole) ? 2 : close(organization).includes(whole) || words.every(word => both.includes(word)) ? 3 : -1
    if (rank >= 0) found.push({ rank: rank, id: id, name: String(names[i] || ''), organization: String(organizations[i] || '') })
  })
  const order = (a, b) => a < b ? -1 : a > b ? 1 : 0
  found.sort((a, b) => a.rank - b.rank || order(plain(a.name), plain(b.name)) || order(plain(a.organization), plain(b.organization)) || order(a.id, b.id))
  // An empty list is asked for nothing more, and one of somebody who is gone by now throws.
  const lines = list => {
    if (!list.length) return []
    const labels = list.label(), values = list.value()
    if (labels.length !== values.length) throw new Error('changed')
    return values.map((value, i) => ({ label: String(labels[i] || ''), value: String(value || '') })).filter(line => line.value.trim())
  }
  const people = []
  for (const one of found.slice(0, wanted.most)) {
    try {
      const person = contacts.people.byId(one.id), modified = iso(person.modificationDate()), emails = lines(person.emails), phones = lines(person.phones)
      people.push({ id: one.id, name: one.name, organization: one.organization, modified: modified, emails: emails.slice(0, wanted.each), phones: phones.slice(0, wanted.each),
        left: Math.max(0, emails.length - wanted.each) + Math.max(0, phones.length - wanted.each) })
    } catch (error) {
      if (error.errorNumber !== GONE) throw error
    }
  }
  return { people: people, all: all, more: found.length > wanted.most }
}
`);
