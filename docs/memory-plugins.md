# Memory plugins

This is about the place where the memory is kept. For commands and panels in the app, see [app plugins](plugins.md).

A memory plugin lets Solum keep its memory somewhere else, such as in a database or in another app's notes. You write where pages are stored. Solum adds proposals, approvals, search and migration on top, the same for every memory. Going back to an earlier version, deleting a page in the app, and removing old text for good are only there for pages that Solum keeps itself, see [below](#what-is-kept-of-earlier-texts).

**A plugin is a program.** Solum runs it with all the rights you have on this computer, so add only plugins you trust. Agents cannot add one.

**Connections → Memory** lists built-in memories, bundled plugins and any plugins you add. **SQLite** keeps its pages in `memory-plugins/one-file/data/pages.db` in the workspace. **A folder of Markdown notes** asks which folder to use. **Mem0** asks for your server and consent. To review a separate plugin, choose **Add another memory**, enter the folder and review its permissions. Each workspace connects to one memory. Before replacing it, check the current memory and the proposed destination, acknowledge the change and choose **Replace memory**. In Setup the selection takes effect when you finish.

Solum remembers the choice across restarts. Other registered memories stay available without starting their plugins or checking their contents. Existing pages and pending changes stay with the original memory. Copying pages is a separate action.

## Make one

Copy [`examples/memory-plugin`](../examples/memory-plugin), a complete plugin in one short file. A plugin is a folder with two things:

1. `solum-memory.json` with an `id` (lowercase letters, digits and hyphens), a `name` and `main`, the JavaScript module to load. Two more fields tell the user what to expect, in up to 300 characters each:
   - `keeps`: how long something stays there, such as `"On your server, until you delete it."`
   - `outside`: what leaves this computer and where it goes, or `false` when nothing does.

   Solum shows both before it runs the plugin, says that they are the plugin's own words, and cannot check them. Without them it says that this is not known.
2. That module. Its default export gets `{ dataDir }`, an empty folder in the workspace for this plugin alone, and returns a store.

| Method | What it does |
|---|---|
| `list()` | Returns the paths of all pages |
| `read(path)` | Returns the exact text of a page, or `null` |
| `write(path, content)` | Creates or replaces a page. It is stored when the call returns |
| `remove(path)` | Deletes a page, if it exists |
| `search(query, { limit })` | Optional. Returns `{ path, score, line?, excerpt? }`, best first. It replaces the search settings of Solum. Without it, Solum reads and ranks the pages |
| `updatedAt(path)` | Optional. Returns an ISO date |

Several Solum processes can use a store at the same time, such as the app and an agent's connection. So read the data each time instead of keeping a copy in memory.

A `list`, `read`, `search` or `updatedAt` that takes longer than 10 seconds counts as failed. Solum always waits for `write` and `remove`, because a page must never be stored after Solum has reported that it was not. So let them fail by themselves when something they need is out of reach. A plugin that keeps the processor busy without a pause, also while it loads, holds up all of Solum, and no time limit can stop that.

Paths look like `02-ltm/travel.md`. Pages under `01-xltm`, `02-ltm`, `03-mtm`, `04-stm` and `05-daily` belong to those layers, and all others count as wiki pages. The types are in [`plugin.ts`](../packages/core/src/memory/plugin.ts).

If your plugin works with data outside `dataDir`, read its own settings from a file in the plugin's folder.

## Use an existing Markdown notes folder

The plugin **Markdown folder** treats a folder of Markdown files (Obsidian, Logseq, git notes, …) as Solum pages. It comes with Solum. Under **Settings → Memory → Memory folders, plugins and migration**, or in Setup, write the path of your notes into **A folder of Markdown notes**, look at what it says, and press **Run and add**. Then switch to it.

It runs from where the app is and is updated with it. Solum keeps only the path of your folder. Another path takes the place of the one before, and the notes in both stay. In the requests below its name is `solum:memory-plugin-markdown#/path/to/your/notes`, in place of a folder. After a restore it is there only when it was in use with the same folder before.

To change how it works, copy [`examples/memory-plugin-markdown`](../examples/memory-plugin-markdown), which is the same one, and add your copy. It takes the place of the one that comes with Solum, and is never written over. In a copy, set `"folder"` in its `config.json` to the absolute path of your notes folder. Leave `"folder"` empty to keep pages in Solum's own workspace data folder instead.

- Only `.md` files inside the folder are pages; paths are relative to the folder and become layer folders (`02-ltm/…`) or wiki pages like any other memory.
- Files and folders whose name starts with `.`, such as `.git` or `.obsidian`, and symbolic links are never pages: they are not listed, read, written or removed. A page path that would leave the folder is refused.
- The folder has to exist. If it is missing, or `config.json` cannot be read, the memory says so and does nothing, so a typing mistake or a disk that is not connected never looks like an empty memory.
- A note is written to a temporary file beside it, which then takes its place, so other apps never see half a note. The access of that file is settled before any text goes in.
- A new note gets the mode 0600, which is for you only, and with it the access rules that its folder passes on to new files (an inherited ACL on macOS or Linux, the usual rules on Windows). So in a folder that is shared that way, others can open new notes too.
- A note that was there keeps its owner, group and mode. If it has access rules beyond those (an ACL) that the new file would not have too, the note is not changed and the call fails. On the Mac, rules that both get from the folder are fine. On Linux any ACL counts, because it can't be compared there. On Windows this is not checked: a note that is written has the rules of its folder afterwards, so don't use the plugin for notes with rules of their own.
- A note that is read-only or not UTF-8 text is not changed. Other things that are tied to the old file, such as a hard link or a Finder tag, do not carry over.
- The new text is on the disk before it takes its place, so a crash leaves either the old note or the new one. Where the system can't store the folder at once, that can be the old one shortly after a write.
- A name with a backslash in it, which macOS and Linux allow, is not listed, because it is no page path on every system.
- These checks look at the folder just before each step. They keep Solum's own paths inside, but they are no protection against another program that swaps a folder for a link at that same moment. Use a folder that only you and programs you trust can change.
- The folder is read and written in place: Solum's proposals, approvals and revisions are kept in the workspace, so edits to your files are seen directly. Run `solum-memory-check` against an empty folder (or with the default empty config) because the check expects a new, empty store.

## Use a Mem0 server

Solum includes the [experimental Mem0 plugin](../examples/memory-plugin-mem0). It keeps pages on a server you run and can show memories from other agents under the same user ID. A hosted embedding model can receive pages and search terms even when the server runs locally. Read [the guide](memory-mem0.md) for setup, testing limits and the reasons Honcho and Zep cannot yet serve as page stores.

## What is kept of earlier texts

Before every change that goes through Solum, it keeps the whole page as it was, and the text of every proposal once you have decided on it. That is in `.solum-meta` in the folder of the memory, for a plugin in `memory-plugins/<id>/.solum-meta` in the workspace. So a word that somebody takes out of a page is still there. It stays without an end, until you remove it or set a number of days.

| | Memory Forest and LLM Wiki in Solum, also in a folder that you connected | A plugin | A connected Agent Memory Forest |
|---|---|---|---|
| **Earlier versions** of a page in Memory: when, who, what was different, and the way back | Yes | No | No |
| **Delete** a page, and bring it back | Yes | No | No |
| **Remove earlier versions for good**, of one page or all | Yes | No | No |
| Settings, Advanced, "Keep earlier versions of memory pages for (days)" | Yes | Yes, for what Solum has kept of the pages | No. Solum keeps nothing of them |

A plugin decides itself what becomes of a page that was replaced or removed, such as in the versions of a server. Solum cannot know that, so it promises nothing there, and Memory says so.

- **Going back** is a change like any other. It has its own entry, and can be undone. When the page has another text by now than right after that change, both texts are shown first, and only the page that you have seen is replaced.
- **A deleted page** is listed under "History", with a way back. It goes by "Keep the trash for (days)", like a deleted record. The pages that link to it are named below its text, and their links lead nowhere while it is gone.
- **Removing for good** takes the earlier versions, the texts of decided proposals with what an agent gave as evidence, pages in the trash, damaged lists of proposals that Solum had put aside, files of a save that was cut off, the copies of all that in the database (the queue of proposals of agents, and the vectors of the search by meaning), and what SQLite keeps of deleted rows. It shows the list first. Of one page, it leaves the versions of the others, which can have the same words. After it, Solum cannot always tell who wrote a line. The names of pages stay, such as in `log.md` of a wiki and in the audit log.
- **It cannot reach** [backups](backups.md#earlier-versions-of-memory-pages) from before, a workspace that a restore has set aside, copies on other devices or in a cloud or sync folder, and what chats, records or a model have taken from a page. A file is removed, not overwritten, see [security](security.md#deleted-and-changed-records).
- **What is older than the days in the settings** goes with the step "Empty the old trash" of the nightly run. The days count from when a text was replaced. 0, as at first, keeps everything.
- Only you do any of this, in the app. An agent can only propose. `memory_rollback` over MCP is refused and noted.

## Check it

```sh
pnpm --filter @solum/core build
node packages/core/dist/memory/checkPlugin.js /path/to/your/plugin
```

This tries your store with an empty temporary folder as `dataDir` and lists what does not work the way Solum needs it. If your plugin writes somewhere else, point it at test data first.

## Use it

Adding, reloading or selecting a plugin runs its code. Send the `X-Solum-Request: 1` header with those POST requests.

Read `memoryStatuses` from `GET /api/bootstrap`. If one entry has `connected: true`, get the user's confirmation before replacing it. Send that entry's `instance` as `replace` along with the request to connect, add or select a different memory. For `/api/memory/switch`, also send the destination's `instance` as `instance`. If the choice has changed, refresh and review it again.

| Request | What it does |
|---|---|
| `POST /api/memory/plugins/look` with `{ "dirPath": "/path/to/your/plugin" }` | Answers with what the plugin says of itself, and a `digest` of its description and main file. Runs nothing. With that `digest`, the request below refuses when either has changed since. Files that the main file loads are not in it |
| `POST /api/memory/plugins` with `{ "dirPath": "/path/to/your/plugin" }` | Adds and connects it. Send it again after you change the main file, and restart agents that are connected. With `"reload": "custom:your-id"` it only loads that plugin again, and refuses if it now comes from another folder |
| `POST /api/memory/switch` with `{ "kind": "custom:your-id" }` | Makes it the active memory |
| `POST /api/memory/migrate` with `{ "from": "memory-forest", "to": "custom:your-id" }` | Copies pages into it. `POST /api/memory/migrate/preview` with the same body says what that would do and gives a `digest`, with which only exactly that is copied |
| `POST /api/memory/mem0` with `address`, `user`, optional `key` and `consent: true` | Checks the [self-hosted server](memory-mem0.md) and connects the bundled adapter. Requires the same request header and user consent |
| `GET /api/memory/plugins` | Lists registrations and, in `included`, the bundled adapters that require a folder |
| `DELETE /api/memory/plugins/your-id` | Removes it from Solum. Its data stays |

Home, the timeline and Quick Ask do not search a plugin by themselves, because it gets words of the question. **Settings → Memory → Let Home search this memory** allows it for that one plugin. Until then the answer says that the memory was left out. A question that stays on this computer never reaches it.

Solum loads added plugins again when it starts. If one cannot be loaded, Solum says so in the memory status and writes nothing until it works again. It does not fall back to another memory by itself.
