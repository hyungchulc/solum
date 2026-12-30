import { fakeProgram, type FakeEnd } from "./osascript.testProgram.js";

export interface FakeNote { id: string; name: string; body: string; plaintext?: string; modified?: string; locked?: boolean; attachments?: (string | null)[] }
export interface FakeFolder { id: string; name: string; notes?: FakeNote[]; folders?: FakeFolder[] }
export interface FakeNotes extends FakeEnd {
  accounts: { name: string; folders: FakeFolder[] }[];
}

/** A made-up osascript that answers for Notes. */
export const fakeOsascript = (dir: string, notes: FakeNotes) => fakeProgram(dir, "Notes", notes, `
  const { accounts } = world
  const allFolders = list => list.flatMap(folder => [folder, ...allFolders(folder.folders || [])])
  const every = allFolders(accounts.flatMap(account => account.folders))
  const ofNote = {
    id: note => note.id, name: note => note.name, passwordProtected: note => !!note.locked, modificationDate: note => new Date(note.modified || "2026-12-01T09:00:00Z"), creationDate: () => new Date("2026-11-01T09:00:00Z"),
    body: note => { if (note.locked) throw failed(-1728); return note.body }, plaintext: note => { if (note.locked) throw failed(-1728); return note.plaintext === undefined ? note.body.replace(/<[^>]*>/g, "") : note.plaintext },
  }
  const ofFolder = { id: folder => folder.id, name: folder => folder.name }
  const oneNote = note => single("note", note, ofNote, { attachments: many("attachments", () => note.attachments || [], name => name, { name: name => name }) })
  const oneFolder = folder => single("folder", folder, ofFolder, { notes: many("notes", () => folder.notes || [], oneNote, ofNote), folders: many("folders", () => folder.folders || [], oneFolder, ofFolder) })
  return {
    accounts: many("accounts", () => accounts, account => single("account", account, { name: account => account.name }, { folders: many("folders", () => account.folders, oneFolder, ofFolder) }), {}),
    folders: many("folders", () => every, oneFolder, ofFolder), notes: many("notes", () => every.flatMap(folder => folder.notes || []), oneNote, ofNote),
  }
`);
