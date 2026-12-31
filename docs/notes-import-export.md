# Import and Export Notes

One DB, Import or export. Everything happens on this computer.

## Import

Choose a folder, a zip file or notes, or give the path of a folder or zip file. Solum reads

- an Obsidian vault: `[[links]]`, `![[files]]`, `#tags` and the lines at the top of a note,
- an export of Notion, as HTML or as "Markdown & CSV" ([more below](#moving-from-notion)), or a workspace of Notion [directly](#from-notion-directly),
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

## From Apple Notes

On a Mac, Connections, Apple Notes copies chosen notes by the same rules. See [apple-connections.md](apple-connections.md#apple-notes).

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
- **Not at all:** views, filters and sorting of a database (an export has only the rows of one view, see [views](#views)), relations to pages that are not in the export (only the names), files that are not in it, colors and underlines. Links to pages that are not in the export still lead to Notion. An export does not say who changed a page and when, unless a column does.
- **Comments** are in an HTML export only when it was made with them. Those within the text of a page come as text where they stand, and those beside it below "Comments" at its end. Notion does not describe the form that it writes them in, and nobody has tried this with a real export yet.
- **Not certain:** two pages of one name can share a folder. When no link tells which of them a page belongs to, it comes without a page above it, and the preview says so.

Notion gives every page an id. So Solum knows a page again when it was moved or renamed, and in the other format too. A row without a page of its own has an id only in HTML. In CSV it is known by its title, and one with a new title is a new record.

### From Notion directly

Without an export, Solum can read the pages through Notion's official API, with a token of your own that you can take back at any time.

1. Open notion.so/my-integrations and make an internal connection for your workspace. Of its capabilities, leave only "Read content" on, and "Read comments" if you want those. With "Read user information" as well, people come with their names instead of an id.
2. Open each page that you want at the top of its tree, and add the connection in the menu of the page (•••) under Connections. The pages below come along.
3. Copy the token (`ntn_…`) into Import → "Or read a workspace from Notion directly".

Solum reads first and shows how many pages it has. This takes a while: Notion allows about three requests a second, and each page needs at least one, so 1,000 pages take six minutes or more. You can stop it, and you can close the window meanwhile. Then comes the same preview as for an export, and nothing is written before you press Import. What was read stays in the memory of `solumd` until you import it, choose something else, or an hour has passed.

All of the table above holds here too, and both ways know each other's pages by the ids of Notion. So a page that came from an export is brought up to date, and does not come twice. Small differences in form, such as the order of the columns, can count as a change the first time. In CSV, a row without a page has no id and is known by its title.

What is different from an export:

- **The token** goes only to `api.notion.com`, is kept only in memory, and is forgotten when the reading ends. For another import you give it again. Solum only reads: nothing in Notion is changed.
- **Views** of a database come too, see [below](#views).
- **Comments** that are open come to the end of their page, with who wrote them and when (in UTC). Notion does not give resolved ones. Those beside a text have to be asked for paragraph by paragraph, about a third of a second each, so they are read only when you tick that, and then come below the words that they are about. Without the right to read comments, none come, and the preview says so. Comments are a part of the text of a record: what changed in Notion is brought up to date, unless you have changed the text here. What an earlier import has brought stays when a later one does not have it, such as an export or a reading without the tick.
- **A database with more than one source** comes as a page with a database for each source below it. The preview names each source with its number of rows.
- **Not given by Notion:** views of a database that is elsewhere, buttons, blocks of AI, and more than 10,000 rows of one database. The preview names them where they were. Its people come without names when the connection may not see them, and relations to pages that it cannot see come as addresses.
- **Files** that Notion keeps are downloaded at once, because their addresses are good for an hour. Pictures and files from other websites stay links. One that does not come, or for which there is no room, is named.
- **When only a part comes.** A page of which Notion did not give everything is not imported and not changed, and neither are the rows of such a database. The preview says so, and the next import can bring them. When Notion cannot be reached at all, there is nothing to import, instead of half of it.
- **Copies** of a synced block are their own text in Solum.

### Views

A view of Notion becomes a saved view of One DB, called "Database · View", that shows the rows of its database by their tag. The preview lists each one with what it loses, and you can untick it. Two databases of one name have one tag, so their views show the rows of both.

| In Notion | In One DB |
| --- | --- |
| Table, list | Table |
| Board | Board, when its columns are a status, a priority or a type that Solum knows. Otherwise a table |
| Gallery | Gallery |
| Calendar, timeline | Calendar, when it goes by the date that Solum takes as due or as the start. Otherwise a table |
| Chart, form, map, dashboard | Nothing. They are named |
| Filter | A status, priority, type or tag, a property that is exactly something or is there at all, and a date that is empty or within the next week. All of them have to be true at once. "Or", "not", "contains", "more than", people and relations are left out and named, so the view shows more than in Notion |
| Sorting | The first one |
| Shown columns, groups within groups | Nothing. Columns that are hidden in Notion are named, because One DB shows them |

A view comes once. When it changes in Notion, it is brought up to date, unless you have changed the same view here. One that you have deleted here comes back only when you tick it. For a database of which no view came, as from an export, Solum offers a board by its status and a calendar by its date, and makes them only when you tick them.

Views and databases with several sources are read with version 2026-03-11 of the API, and everything else with 2022-06-28. All of this was tried with a made-up Notion and not yet with a real account.

## Chats from ChatGPT and Claude

Settings → Advanced → Chats → Import chats, or **Import chats** in the import window of One DB. Choose the zip file that you got from the app, or give the whole path of it, of its unpacked folder or of `conversations.json`. Only the files with chats are read (`conversations.json`, or its numbered parts), and nothing leaves this computer. A zip of more than 512 MB, with many pictures, has to be unpacked first.

- **What comes along:** titles, dates, and what you and the assistant wrote, in order. From a chat with branches, the one that the app showed last. From Claude also the text of attached files, where the export has it.
- **What does not:** pictures, sounds and files (only their names), what tools did, what the model thought, and hidden messages. The preview says how many. Solum keeps no copy of the export, so keep the file if you want these later.
- **Nothing twice.** A chat is known by its ID in the other app. When it has grown there, only the new messages are added, and what is here already stays as it is. When something in it was changed there, also in the text of an attached file, or it was continued here in an earlier version, the preview says so and the whole chat stays as it is here. All that the preview showed is written, or nothing.
- **Old words are no wishes.** The messages are marked as imported. The chat on Home does not get them, and a Memory Forest does not get it as something said to Solum.
- **Where they are.** Settings → Advanced → Chats → Show older chats, by the date that they had. Search, read, rename, pin or delete each of them, together with your chats from before Home was one conversation. They can only be read: to go on with something, copy it to Home.

## Export

Records that are shown, all of them or chosen ones, and the pages of the memory in use. They go into a zip file of up to 200 MB, or into a new folder on this computer. Give a folder for more, such as with many pictures.

In the packaged app, solumd keeps the finished zip in memory for up to five minutes and gives its page only an id (`hold` in `POST /api/notes/export`). The app itself takes the bytes from solumd (`GET /api/desktop/download/:id`, once, with its own key), asks, and writes them into Downloads: first whole into a folder of its own there, then in one step under a name that is free. So nothing is overwritten, and a file that was cut off is never there. The list of what was sent and the rated answers are saved in the same way, because they can be large too.

- `records/` has a Markdown note for each record, with its fields and properties at the top. Links to other records in the export become links to their notes.
- `attachments/` has the files of each record in a folder of its own. Those that are missing are named after the export.
- `memory/` has the pages as they are.
- `solum-export.json` tells Solum what this is.

Captures are not exported. They are what Solum saw at that moment, and a file that comes back could not say that. An import into an empty workspace gives back the same titles, texts, fields, properties, links, relations and files. Records get new ids, and the times when they were made and changed, their history and bookmarks do not come along. For all of that there are [backups](backups.md).

## Everything

Settings, Advanced, Export everything. This takes out all that a workspace has, to read it without Solum. The panel says first what goes in, that it is not encrypted, and roughly how large it is. Then give the path of a folder that exists, outside the workspace. solumd makes a new folder `solum-export-` with the date in it, in the background, also when the window is closed. It never writes over anything, and the folder gets its name only when it is complete.

| In the export | What it is |
| --- | --- |
| `README.md` | What is where, in the language of the app |
| `notes/` | Every record but captures as Markdown, with its files, also the sound of meetings. The summary and the transcript of a meeting are in its text. It has the form of an export of notes, so Solum can import this folder, within the limits above |
| `chats/` | Every chat as Markdown, with links to its files and sources |
| `memory/` | The pages of the memories in the workspace, those of plugins by what the plugin says, and the folders elsewhere that you chose |
| `files/` | The files of captures, chats and the trash |
| `data/` | Everything as JSON, one entry in each line: records with captures, links, history and trash, chats, meetings, settings, rules, saved views, project profiles with their folders, dashboards and your own widgets with the words that they came from, searches, jobs and their runs, usage, the audit log and the list of what left the computer. `memory-history/` has proposals and what memory pages were before |
| `manifest.json` | Size and SHA-256 of every file, and what is not in it and why |

All of the database is read at one moment, while Solum goes on working. When something is deleted for good meanwhile, the export begins anew without it.

What is not in it:

- Passwords, tokens and keys of messengers and tool servers. Of a tool server there is the name, the start of its address or its program, and its tools, but not the rest of the address or command, because those can hold a key. What you wrote yourself is not searched for secrets.
- How new backups are encrypted, and the locked key for it. Each encrypted backup has its own.
- Where the sync folder is, and which versions sync knows. Conflicts that wait for you are in the export.
- What you have allowed tools, skills, connectors and agents, and the log of that ([permissions](permissions.md)). A yes counts only in the workspace where you gave it, and a command that was allowed can hold a key.
- Memory folders elsewhere, unless you tick them. They are named. One that you ticked and that is not there, is empty or cannot be read is named as not copied. Hidden files and links in a memory are left out and named.
- Files that are missing, cannot be read or are only partly there. They are named, in the app too.
- What a link in the workspace leads to, also when a whole folder such as `memory-forest` or `uploads` is one. When a connected folder has a link in its path, the app shows first where it leads, and only that place is copied. A workspace inside of a connected folder is left out, because it has passwords.
- Backups, workspaces from before a restore, and what Solum makes again by itself, such as the search index.
- A table, column or setting of the database that this version does not know, such as after a newer one was used. It is named.

Which table, column and setting goes out is decided one by one in `packages/core/src/transfer/exportTables.ts`. A test fails when there is a new one that nobody has decided about.

An export cannot be restored. To move a workspace or to go back, use a [backup](backups.md).
