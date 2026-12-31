import { automation } from "./automation.js";

/**
 * Of Mail it reads, and it can put one new draft there, or have Mail open its own reply to one mail. Both stay open for the user. It has no word that lets a mail go out, and none that
 * moves, deletes, flags or marks one. Whatever Mail does by itself when it is asked for a text is looked at and said, not believed.
 */
export const APPLE_MAIL_SCRIPT = automation("Mail", "mailboxes: mailboxes, find: find, read: read, draft: draft, answer: answer", String.raw`
const away = error => error.errorNumber === GONE || error.errorNumber === -1719
// Not allowed, too slow or not running: that is so for every mail. Anything else is only about this one, such as a text that is not on this Mac.
const ends = error => [-1743, -1712, -600, -609].includes(error.errorNumber)
const cut = text => String(text || '').slice(0, 1000)
// An empty list is asked for nothing more, because a question to nothing may be an error.
const all = (list, ask) => list.length ? ask(list) : []
// A list and the names in it are two questions. When a mailbox comes or goes in between, they do not fit each other.
function named(list) {
  const names = all(list, list => list.name()), items = all(list, list => list())
  if (items.length !== names.length) throw new Error('changed')
  return items.map((item, i) => ({ item: item, name: String(names[i] || '') }))
}
// A mailbox has no id of its own in Mail, so it is the way to it: the account, and the names from the top. Mail may list one that is in
// another one at the top as well, and then it is there twice. What it holds is found once.
function mailboxes(mail, wanted) {
  const found = [], seen = {}
  const into = (list, id, account, within) => {
    for (const box of named(list)) {
      if (found.length >= wanted.most) return
      const key = JSON.stringify([id].concat(within, box.name))
      if (seen[key]) continue
      seen[key] = true
      found.push({ id: key, name: box.name, account: account, within: within })
      if (within.length < 10) into(box.item.mailboxes, id, account, within.concat(box.name))
    }
  }
  for (const account of mail.accounts()) into(account.mailboxes, account.id(), String(account.name() || ''), [])
  // Those of this Mac, which are in no account.
  into(mail.mailboxes, '', '', [])
  return { mailboxes: found }
}
function boxAt(mail, key) {
  const names = JSON.parse(key), id = names.shift()
  let at = id ? mail.accounts.byId(id) : mail
  try {
    for (const name of names) {
      const box = named(at.mailboxes).find(box => box.name === name)
      if (!box) return null
      at = box.item
    }
  } catch (error) {
    if (!away(error)) throw error
    return null
  }
  return at
}
// One question for each list and not for each mail.
function whole(box) {
  const mails = box.messages, ids = mails.id(), subjects = mails.subject(), from = mails.sender(), times = mails.dateReceived()
  if ([subjects, from, times].some(list => list.length !== ids.length)) throw new Error('changed')
  return ids.map((id, i) => ({ id: id, subject: cut(subjects[i]), from: cut(from[i]), date: iso(times[i]) }))
}
// In a mailbox with very many, one after the other from its newest end, for as long as there is time.
function newest(box, number, most, until) {
  const time = i => iso(box.messages.at(i).dateReceived()), found = [], seen = {}, last = number - 1, up = String(time(last)) > String(time(0))
  let i = 0
  for (; i < Math.min(number, most) && Date.now() < until; i++) {
    try {
      const mail = box.messages.at(up ? last - i : i), id = mail.id()
      if (seen[id]) continue
      const one = { id: id, subject: cut(mail.subject()), from: cut(mail.sender()), date: iso(mail.dateReceived()) }
      // A new mail has moved the others on meanwhile, so these words may be of two. This place is looked at again.
      if (mail.id() !== id) { i--; continue }
      seen[id] = true
      found.push(one)
    } catch (error) {
      if (!away(error)) throw error
    }
  }
  return { found: found, looked: i }
}
// Whether Mail takes a mail for read when it is asked for the text is seen at the first unread one. If it does, no other text is asked for.
const quiet = { sure: false, marks: false }
function textIn(mail) {
  const unread = !quiet.sure && mail.readStatus() === false, text = String(mail.content() || '')
  if (unread) {
    quiet.marks = mail.readStatus() === true
    quiet.sure = true
  }
  return text
}
function find(mail, wanted) {
  const query = plain(wanted.query).trim(), end = Date.now() + wanted.lookMs, boxes = [], missing = [], mails = [], seen = {}
  let count = 0, unseen = 0
  for (const id of wanted.boxes) {
    const box = boxAt(mail, id)
    if (box) boxes.push({ id: id, box: box })
    else missing.push(id)
  }
  boxes.forEach(({ id, box }, i) => {
    const number = box.messages.length
    count += number
    if (!number) return
    // Without words or days only the newest are wanted. Each mailbox has its part of the time that is left.
    const now = Date.now(), narrow = query || wanted.since || wanted.until, most = narrow ? wanted.each : wanted.most + 1
    if (now >= end) { unseen += number; return }
    const { found, looked } = number <= wanted.whole ? { found: whole(box), looked: number } : newest(box, number, most, now + (end - now) / (boxes.length - i))
    if (narrow || looked < most) unseen += number - Math.min(looked, number)
    for (const one of found) {
      if (seen[one.id]) continue
      seen[one.id] = true
      mails.push({ id: one.id, box: id, subject: one.subject, from: one.from, date: one.date, at: box })
    }
  })
  mails.sort((a, b) => a.date === b.date ? 0 : String(a.date || '') < String(b.date || '') ? 1 : -1)
  const found = [], until = Date.now() + wanted.textMs
  let texts = 0, more = false, untold = 0
  for (const one of mails) {
    // Times are written alike, so their order is that of their letters. A mail without one is of no day.
    if ((wanted.since && !(one.date >= wanted.since)) || (wanted.until && !(one.date && one.date < wanted.until))) continue
    let fits = !query || plain(one.subject).includes(query) || plain(one.from).includes(query)
    if (!fits) {
      if (quiet.marks || texts >= wanted.texts || Date.now() > until) { untold++; continue }
      texts++
      try { fits = plain(textIn(one.at.messages.byId(one.id))).includes(query) } catch (error) {
        if (ends(error)) throw error
        untold++
      }
    }
    if (!fits) continue
    if (found.length >= wanted.most) { more = true; break }
    found.push({ id: one.id, box: one.box, subject: one.subject, from: one.from, date: one.date })
  }
  return { mails: found, all: count, missing: missing, more: more, unseen: unseen, untold: untold, marks: quiet.marks }
}
function read(mail, wanted) {
  const box = boxAt(mail, wanted.box)
  if (!box) return { mail: null }
  try {
    const one = box.messages.byId(wanted.id), subject = cut(one.subject()), from = cut(one.sender()), date = iso(one.dateReceived()), text = textIn(one)
    // Mail is known to fail here for some mails that it can show.
    let files = null
    try { files = all(one.mailAttachments, list => list.name()).slice(0, 100).map(cut) } catch (error) { if (ends(error)) throw error }
    return { mail: { subject: subject, from: from, date: date, text: text.slice(0, wanted.chars), more: text.length > wanted.chars, files: files, marks: quiet.marks } }
  } catch (error) {
    if (!away(error)) throw error
    return { mail: null }
  }
}
// It is open from the beginning, so nothing is ever in Mail that the user does not see. What Mail has then is read again, because Mail can
// add somebody by a setting of its own.
function draft(mail, wanted) {
  const one = mail.OutgoingMessage({ subject: wanted.subject, content: wanted.text, visible: true })
  mail.outgoingMessages.push(one)
  for (const address of wanted.to) one.toRecipients.push(mail.ToRecipient({ address: address }))
  mail.activate()
  return Object.assign(people(one), { subject: cut(one.subject()) })
}
const people = one => {
  const has = list => all(list, list => list.address()).map(cut)
  return { to: has(one.toRecipients), copies: has(one.ccRecipients).concat(has(one.bccRecipients)) }
}
// Mail makes it itself, so it stands in the thread of that mail, with the quote and the signature that Mail puts there. No text goes in from
// here, because putting one in could take the quote away without anybody seeing it. It is for who has written the mail and nobody else, and
// its window is open from the beginning.
function answer(mail, wanted) {
  const box = boxAt(mail, wanted.box)
  if (!box) return { opened: null }
  const one = box.messages.byId(wanted.id)
  try { one.id() } catch (error) {
    if (!away(error)) throw error
    return { opened: null }
  }
  const made = mail.reply(one, { openingWindow: true, replyToAll: false })
  mail.activate()
  // It is open now, also when Mail does not say for whom.
  try { return { opened: people(made) } } catch (error) { return { opened: { to: [], copies: [] } } }
}
`);
