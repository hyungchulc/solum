import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface FakeNote { id: string; name: string; body: string; plaintext?: string; modified?: string; locked?: boolean; attachments?: (string | null)[] }
export interface FakeFolder { id: string; name: string; notes?: FakeNote[]; folders?: FakeFolder[] }
export interface FakeNotes {
  accounts: { name: string; folders: FakeFolder[] }[];
  /** An error number of macOS for the first word to Notes. */
  error?: number;
  /** It ends as osascript does when the script cannot catch the error. */
  dies?: string;
  /** It never answers. */
  hangs?: boolean;
  /** It answers with this many characters. */
  floods?: number;
}

/**
 * A made-up osascript. It takes the arguments of the real one, runs the very script that Solum gives it, and answers for Notes from a
 * file. Every word to Notes goes into another file, so a test sees what was asked and that nothing was written. It says how the script
 * behaves with these answers, and nothing about the real app.
 */
export function fakeOsascript(dir: string, notes: FakeNotes) {
  const program = join(dir, "osascript"), data = join(dir, "notes.json"), log = join(dir, "asked.log");
  writeFileSync(log, "");
  const set = (next: FakeNotes) => writeFileSync(data, JSON.stringify(next));
  set(notes);
  writeFileSync(program, `#!${process.execPath}
const fs = require("node:fs"), vm = require("node:vm")
const [flag, language, how, script, ...more] = process.argv.slice(2)
if (flag !== "-l" || language !== "JavaScript" || how !== "-e" || more.length) process.exit(64)
const { accounts, error, dies, hangs, floods } = JSON.parse(fs.readFileSync(${JSON.stringify(data)}, "utf8"))
const input = fs.readFileSync(0)
fs.appendFileSync(${JSON.stringify(log)}, "run " + process.pid + " " + Object.keys(process.env).sort().join(",") + "\\n")
if (dies) { process.stderr.write(dies + "\\n"); process.exit(1) }
if (hangs) { setInterval(() => {}, 1000) }
else if (floods) process.stdout.write("x".repeat(floods))
else {
  const failed = number => Object.assign(new Error("Error."), { errorNumber: number })
  const word = name => { fs.appendFileSync(${JSON.stringify(log)}, name + "\\n"); if (error) throw failed(error) }
  const allFolders = list => list.flatMap(folder => [folder, ...allFolders(folder.folders || [])])
  const every = allFolders(accounts.flatMap(account => account.folders))
  // A list of things in Notes: called it gives each, and a property of it gives that of each.
  const many = (name, items, one, properties) => new Proxy(() => { word(name); return items().map(one) }, {
    get(_, key) {
      if (key === "byId") return id => { const item = items().find(item => item.id === id); return item ? one(item) : new Proxy({}, { get: (_, key) => () => { word(name + "." + key); throw failed(-1728) } }) }
      if (!(key in properties)) throw new Error("No such word: " + String(key))
      return () => { word(name + "." + key); return items().map(properties[key]) }
    },
  })
  const single = (name, item, properties, lists) => new Proxy({}, {
    get(_, key) {
      if (key in lists) return lists[key]
      if (!(key in properties)) throw new Error("No such word: " + String(key))
      return () => { word(name + "." + key); return properties[key](item) }
    },
  })
  const ofNote = {
    id: note => note.id, name: note => note.name, passwordProtected: note => !!note.locked, modificationDate: note => new Date(note.modified || "2026-12-01T09:00:00Z"), creationDate: () => new Date("2026-11-01T09:00:00Z"),
    body: note => { if (note.locked) throw failed(-1728); return note.body }, plaintext: note => { if (note.locked) throw failed(-1728); return note.plaintext === undefined ? note.body.replace(/<[^>]*>/g, "") : note.plaintext },
  }
  const ofFolder = { id: folder => folder.id, name: folder => folder.name }
  const oneNote = note => single("note", note, ofNote, { attachments: many("attachments", () => note.attachments || [], name => name, { name: name => name }) })
  const oneFolder = folder => single("folder", folder, ofFolder, { notes: many("notes", () => folder.notes || [], oneNote, ofNote), folders: many("folders", () => folder.folders || [], oneFolder, ofFolder) })
  const Application = name => {
    if (name !== "Notes") throw new Error("Another app: " + name)
    return {
      accounts: many("accounts", () => accounts, account => single("account", account, { name: account => account.name }, { folders: many("folders", () => account.folders, oneFolder, ofFolder) }), {}),
      folders: many("folders", () => every, oneFolder, ofFolder), notes: many("notes", () => every.flatMap(folder => folder.notes || []), oneNote, ofNote),
    }
  }
  const ObjC = { import() {}, unwrap: value => value }
  const $ = { NSUTF8StringEncoding: 4, NSFileHandle: { fileHandleWithStandardInput: { readDataToEndOfFile: input } }, NSString: { alloc: { initWithDataEncoding: data => data.toString("utf8") } } }
  const run = vm.runInNewContext(script + "\\nrun", { Application, ObjC, $, Date })
  process.stdout.write(run([]) + "\\n")
}
`);
  chmodSync(program, 0o755);
  return { program, log, set };
}
