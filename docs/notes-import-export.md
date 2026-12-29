# Import and Export Notes

One DB, Import or export. Everything happens on this computer.

## Import

Choose a folder, a zip file or notes, or give the path of a folder or zip file. Solum reads

- an Obsidian vault: `[[links]]`, `![[files]]`, `#tags` and the lines at the top of a note,
- an export of Notion, as HTML or as "Markdown & CSV" ([more below](#moving-from-notion)),
- any folder with Markdown notes, and
- an export of Solum itself.

You see first what would happen to each note. The import then does exactly that or, when a note, one of its files, the records, the memory or the workspace changed since, nothing. You get a new preview in that case.

**Records.** The title is `title` at the top, or else the heading that the note starts with, or else its file name. `tags`, `status`, `type`, `priority`, `due`, `start` and `end` get the fields of a record. Everything else, also a status that Solum does not know, becomes a property. Lines at the top that Solum does not understand stay in the text. Links between the notes become links between the records, and the files that a note links to become its attachments, also a table (`.csv`). A table that no note links to becomes a record for each row. All records of an import are made together with their files, or none.

**Memory pages.** They go into a folder `imported` of the memory in use, through the same approval as every other page, and only where there is no page. Files are not copied into a memory.

**What is here already.** The same note with the same content is not imported twice, also from another copy of the folder or from a zip. One that has the title of another record is skipped or imported under another name, as you choose.

**Once more, later.** Import the same folder or a newer export again, and only what is new or has changed there comes. Solum keeps with each record what the import wrote, and so knows what you have changed since:

- A field, a property, a tag or a link that only changed there is brought up to date. The history of the record keeps what it was, and you can go back.
- What only you have changed stays, and so does everything that you have added.
- When both sides have changed the same field, the whole note is skipped or imported under another name, as you choose, and the preview names the fields.
- A record that you have deleted does not come back while it is in the trash.
- A file that has changed there is added. The older one stays with the record.
- What was deleted there stays here. An export can be of only a part, so nobody can tell.

This is for records. A memory page that has changed is skipped or gets another name, as before. Records that a version of Solum before this one has imported are skipped too when they have changed, because it did not note what it wrote.

**All or nothing.** The records of an import are written in one step. When Solum stops in the middle, there is nothing of it, and the next start removes the files that were copied already. Import again then. A memory gets its pages one by one, and Solum says which ones it did not get.

**What is left out.** Links in the file system, hidden files and folders, and notes that are not in UTF-8. A file that a note links to and that is not there is named in the preview. So is a name that several files have when the note does not say which one: Solum does not guess. It takes 20,000 files or 512 MB at once, and 70 MB when you choose the files in the app. With the path of a folder, only notes and the files they link to count for the size.

## Moving from Notion

In Notion: Settings → General → Export all workspace content, or Export in the menu of a page. Choose **HTML**, with subpages and with folders for them. "Markdown & CSV" works too, but it has less: no kinds of columns, icons or covers. Do not unpack the zip file, unless it is larger than 512 MB. Then give the path of its folder.

| In Notion | In Solum |
| --- | --- |
| Page | A record with its text. Its subpages are part of it, in the order in which they are linked on the page. |
| Database | A record with the list of its columns, their kinds and their choices. Its rows are part of it, in the order of the table, and have its name as a tag, so that a view of One DB can show them. |
| Column | A property: a number, a yes or no, a date, a list of choices or a text. A column called Status, Priority, Tags, Due, Date, Start or End, also in Korean or Japanese, goes to that field of the record. |
| Relation, mention, link | A link between the records. A relation also stays as a property with the names. |
| Files, covers | Attachments of the record |

The preview says for every page what comes over in another way and what does not come over, and "Save the whole list" puts all of it into a text file.

- **In another way:** a status that Solum has no name for (it stays as a property), formulas and rollups (the values that they had), people (their names), columns of a page (one below the other), toggles (open lists), callouts (quotes), previews of websites (links) and equations (their TeX). From CSV, the kinds of columns are told from all values together: a select where all choices are "Yes" or "No" becomes a yes or no.
- **Not at all:** other views, filters and sorting of a database, relations to pages that are not in the export (only the names), files that are not in it, colors and underlines. Links to pages that are not in the export still lead to Notion. Solum does not read comments. An export does not say who changed a page and when, unless a column does.
- **Not certain:** two pages of one name can share a folder. When no link tells which of them a page belongs to, it comes without a page above it, and the preview says so.

Notion gives every page an id. So Solum knows a page again when it was moved or renamed, and in the other format too. A row without a page of its own has an id only in HTML. In CSV it is known by its title, and one with a new title is a new record.

Solum has no connection to Notion's own servers. It reads the file that you got from there.

## Chats from ChatGPT and Claude

Home → Chats → Import chats. Choose the zip file that you got from the app, or give the whole path of it, of its unpacked folder or of `conversations.json`. Only the files with chats are read (`conversations.json`, or its numbered parts), and nothing leaves this computer. A zip of more than 512 MB, with many pictures, has to be unpacked first.

- **What comes along:** titles, dates, and what you and the assistant wrote, in order. From a chat with branches, the one that the app showed last. From Claude also the text of attached files, where the export has it.
- **What does not:** pictures, sounds and files (only their names), what tools did, what the model thought, and hidden messages. The preview says how many. Solum keeps no copy of the export, so keep the file if you want these later.
- **Nothing twice.** A chat is known by its ID in the other app. When it has grown there, only the new messages are added, and what is here already stays as it is. When something in it was changed there, also in the text of an attached file, or you went on with it here, the preview says so and the whole chat stays as it is here. All that the preview showed is written, or nothing.
- **Old words are no wishes.** The messages are marked as imported. When you go on with such a chat, its end goes along to the model that you choose, marked as data. The requests that choose tools or search the web never get it, and a Memory Forest does not get it as something said to Solum.

## Export

Records that are shown, all of them or chosen ones, and the pages of the memory in use. They go into a zip file of up to 200 MB, or into a new folder on this computer.

- `records/` has a Markdown note for each record, with its fields and properties at the top. Links to other records in the export become links to their notes.
- `attachments/` has the files of each record in a folder of its own. Those that are missing are named after the export.
- `memory/` has the pages as they are.
- `solum-export.json` tells Solum what this is.

Captures are not exported. They are what Solum saw at that moment, and a file that comes back could not say that. An import into an empty workspace gives back the same titles, texts, fields, properties, links, relations and files. Records get new ids, and the times when they were made and changed, their history and bookmarks do not come along. For all of that there are [backups](backups.md).
