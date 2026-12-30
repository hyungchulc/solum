import { automation } from "./automation.js";

/**
 * It has no word that changes something in Notes. A note with a password is only counted, and nothing of it, not even its title, goes out.
 */
export const APPLE_NOTES_SCRIPT = automation("Notes", "folders: folders, list: list, read: read", String.raw`
// Notes has folders in folders. Whether an account lists those at its top as well, each is taken once.
function folders(notes, wanted) {
  const found = [], seen = {}
  const into = (among, account, within) => {
    for (const folder of among()) {
      if (found.length >= wanted.most) return
      const id = folder.id()
      if (seen[id]) continue
      seen[id] = true
      const name = folder.name()
      found.push({ id: id, name: name, account: account, within: within })
      if (within.length < 20) into(folder.folders, account, within.concat(name))
    }
  }
  for (const account of notes.accounts()) into(account.folders, account.name(), [])
  return { folders: found }
}
// One question for each list and not for each note. When a note comes or goes in between, the lists do not fit each other.
function notesIn(folder) {
  const all = folder.notes, ids = all.id(), locked = all.passwordProtected()
  if (locked.length !== ids.length) throw new Error('changed')
  return { ids: ids, locked: locked }
}
function each(notes, wanted, use) {
  const missing = []
  for (const id of wanted.folders) {
    const folder = notes.folders.byId(id)
    let name
    try { name = folder.name() } catch (error) {
      if (error.errorNumber !== GONE) throw error
      missing.push(id)
      continue
    }
    use(folder, id, name)
  }
  return missing
}
function list(notes, wanted) {
  const all = [], until = Date.now() + wanted.lookMs, query = plain(wanted.query).trim()
  let locked = 0
  const missing = each(notes, wanted, (folder, id) => {
    const here = notesIn(folder), titles = folder.notes.name(), times = folder.notes.modificationDate()
    if (titles.length !== here.ids.length || times.length !== here.ids.length) throw new Error('changed')
    here.ids.forEach((note, i) => {
      if (here.locked[i]) locked++
      else all.push({ id: note, folder: id, title: String(titles[i] || ''), modified: iso(times[i]) })
    })
  })
  all.sort((a, b) => a.modified === b.modified ? 0 : String(a.modified) < String(b.modified) ? 1 : -1)
  const found = []
  let texts = 0, more = false, unread = 0
  for (const note of all) {
    let fits = !query || plain(note.title).includes(query)
    if (!fits) {
      if (texts >= wanted.texts || Date.now() > until) { unread++; continue }
      texts++
      try { fits = plain(notes.notes.byId(note.id).plaintext()).includes(query) } catch (error) { if (error.errorNumber !== GONE) throw error }
    }
    if (!fits) continue
    if (found.length >= wanted.most) { more = true; break }
    found.push(note)
  }
  return { notes: found, all: all.length, locked: locked, missing: missing, more: more, unread: unread }
}
// Only notes that are in a chosen folder at this moment, whatever was asked for.
function read(notes, wanted) {
  const where = {}, left = [], found = []
  each(notes, wanted, (folder, id, name) => {
    const here = notesIn(folder)
    here.ids.forEach((note, i) => { where[note] = { folder: id, name: name, locked: here.locked[i] } })
  })
  let room = wanted.room
  for (const id of wanted.notes) {
    const at = Object.prototype.hasOwnProperty.call(where, id) ? where[id] : null
    if (!at || at.locked) { left.push({ id: id, reason: at ? 'locked' : 'gone' }); continue }
    try {
      const note = notes.notes.byId(id), title = note.name()
      // Pictures are in the text as data. They do not come along, and are named below.
      const html = String(note.body() || '').replace(/\ssrc="data:[^"]*"/g, '')
      if (html.length > wanted.each || html.length > room) { left.push({ id: id, title: title, reason: 'long' }); continue }
      room -= html.length
      found.push({ id: id, title: title, html: html, folder: at.name, created: iso(note.creationDate()), modified: iso(note.modificationDate()),
        attachments: note.attachments.name().slice(0, 100).map(name => String(name || '')) })
    } catch (error) {
      if (error.errorNumber !== GONE) throw error
      left.push({ id: id, reason: 'gone' })
    }
  }
  return { notes: found, left: left }
}
`);
