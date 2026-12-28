# Import and Export Notes

One DB, Import or export. Everything happens on this computer.

## Import

Choose a folder, a zip file or notes, or give the path of a folder or zip file. Solum reads

- an Obsidian vault: `[[links]]`, `![[files]]`, `#tags` and the lines at the top of a note,
- a "Markdown & CSV" export of Notion: without the ids in the names, with nested pages and the rows of its tables,
- any folder with Markdown notes, and
- an export of Solum itself.

You see first what would happen to each note. The import then does exactly that or, when a note, one of its files, the records, the memory or the workspace changed since, nothing. You get a new preview in that case.

**Records.** The title is `title` at the top, or else the heading that the note starts with, or else its file name. `tags`, `status`, `type`, `priority`, `due`, `start` and `end` get the fields of a record. Everything else, also a status that Solum does not know, becomes a property. Lines at the top that Solum does not understand stay in the text. Links between the notes become links between the records, and the files that a note links to become its attachments, also a table (`.csv`). A table that no note links to becomes a record for each row. All records of an import are made together with their files, or none.

**Memory pages.** They go into a folder `imported` of the memory in use, through the same approval as every other page, and only where there is no page. Files are not copied into a memory.

**What is here already.** The same note with the same content is not imported twice, also from another copy of the folder or from a zip. A note that has changed since its last import, or that has the title of another record, is skipped or imported under another name, as you choose. Nothing is overwritten.

**What is left out.** Links in the file system, hidden files and folders, and notes that are not in UTF-8. A file that a note links to and that is not there is named in the preview. So is a name that several files have when the note does not say which one: Solum does not guess. It takes 20,000 files or 512 MB at once, and 70 MB when you choose the files in the app. With the path of a folder, only notes and the files they link to count for the size.

## Export

Records that are shown, all of them or chosen ones, and the pages of the memory in use. They go into a zip file of up to 200 MB, or into a new folder on this computer.

- `records/` has a Markdown note for each record, with its fields and properties at the top. Links to other records in the export become links to their notes.
- `attachments/` has the files of each record in a folder of its own. Those that are missing are named after the export.
- `memory/` has the pages as they are.
- `solum-export.json` tells Solum what this is.

Captures are not exported. They are what Solum saw at that moment, and a file that comes back could not say that. An import into an empty workspace gives back the same titles, texts, fields, properties, links, relations and files. Records get new ids, and the times when they were made and changed, their history and bookmarks do not come along. For all of that there are [backups](backups.md).
