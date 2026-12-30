import { spawn } from "node:child_process";

/**
 * What runs in /usr/bin/osascript, in JavaScript for Automation. It is always this text: what to look for comes as JSON over stdin, never
 * as a part of the script and never as an argument, which other accounts of the computer could see. It has no word that changes something
 * in Notes. A note with a password is only counted, and nothing of it, not even its title, goes out.
 */
export const APPLE_NOTES_SCRIPT = String.raw`
ObjC.import('Foundation')
function run() {
  const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
  const wanted = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)))
  try {
    return said({ answer: { folders: folders, list: list, read: read }[wanted.what](Application('Notes'), wanted) })
  } catch (error) {
    return said({ code: Number(error.errorNumber) || 0 })
  }
}
const GONE = -1728
// Only plain characters go over the pipe, so it does not matter in which encoding osascript writes.
const said = value => JSON.stringify(value).replace(/[^\x20-\x7e]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
const iso = date => date instanceof Date && !isNaN(date) ? date.toISOString() : null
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
const plain = text => String(text || '').normalize('NFC').toLowerCase()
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
`;

export const OSASCRIPT = "/usr/bin/osascript";

export interface ScriptOptions {
  /** Only a test gives another one. */
  program?: string;
  timeoutMs: number;
  maxBytes: number;
  signal: AbortSignal;
}

/** How the program ended. `code` is an error number of macOS, or 0. */
export type ScriptEnd = { answer: unknown } | { failed: "stopped" | "late" | "much" } | { failed: "error"; code: number };

/** Runs the script once. Whatever happens, the program is over when this answers. */
export function askAppleNotes(wanted: object, { program = OSASCRIPT, timeoutMs, maxBytes, signal }: ScriptOptions): Promise<ScriptEnd> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve({ failed: "stopped" });
    const { HOME, USER, LOGNAME, TMPDIR } = process.env;
    // Nothing else of what solumd was started with. macOS asks about the app that started solumd, not about osascript.
    const child = spawn(program, ["-l", "JavaScript", "-e", APPLE_NOTES_SCRIPT], { env: { PATH: "/usr/bin:/bin", ...(HOME && { HOME }), ...(USER && { USER }), ...(LOGNAME && { LOGNAME }), ...(TMPDIR && { TMPDIR }) }, stdio: ["pipe", "pipe", "pipe"] });
    const parts: Buffer[] = [];
    let size = 0, complaint = "", why: "stopped" | "late" | "much" | undefined;
    const end = (reason: typeof why) => { why ??= reason; child.kill("SIGKILL"); };
    const stop = () => end("stopped"), timer = setTimeout(() => end("late"), timeoutMs);
    const over = (result: ScriptEnd) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      resolve(result);
    };
    signal.addEventListener("abort", stop, { once: true });
    child.stdin.on("error", () => {});
    child.stdout.on("data", (chunk: Buffer) => {
      if (why) return;
      if ((size += chunk.byteLength) > maxBytes) return end("much");
      parts.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => { complaint = (complaint + chunk.toString("utf8")).slice(-2000); });
    child.on("error", () => over({ failed: "error", code: 0 }));
    child.on("close", () => {
      if (why) return over({ failed: why });
      try {
        const said = JSON.parse(Buffer.concat(parts).toString("utf8")) as { answer?: unknown; code?: number };
        return over(said.answer === undefined ? { failed: "error", code: Number(said.code) || 0 } : { answer: said.answer });
      } catch {
        // Some errors, such as a missing permission, can end osascript before the script can catch them: "… (-1743)".
        over({ failed: "error", code: Number(/\((-\d{1,6})\)\s*$/.exec(complaint)?.[1] ?? 0) });
      }
    });
    child.stdin.end(JSON.stringify(wanted));
  });
}
