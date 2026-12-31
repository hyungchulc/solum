# App plugins

An app plugin adds commands to the command palette, panels that Solum draws, jobs that Solum runs at their times, importers, exporters, and connectors that only read. It is a folder with a manifest and a JavaScript module, and it is added under **Connections → App plugins**.

**A plugin is a program.** Read [what holds it and what does not](#what-holds-a-plugin-and-what-does-not) before you add one of somebody else. Agents cannot add, start or change one.

Three other things have similar names:

| | What it is | Where |
| --- | --- | --- |
| App plugin (this page) | A program that adds to the app of Solum | Connections → App plugins |
| [Memory plugin](memory-plugins.md) | A place for the pages of the memory. It runs inside solumd, with all your rights | Memory |
| Extensions, and tools for the chat | MCP servers and skills that Claude Code, Codex, other command-line tools or the chat of Solum use. They add tools for models, and nothing to the app | Connections |

## Make one

Copy [`examples/app-plugin`](../examples/app-plugin), a reading list with two commands, a panel and a job. For a file, records or a search there are three more: [`app-plugin-importer`](../examples/app-plugin-importer), [`app-plugin-exporter`](../examples/app-plugin-exporter) and [`app-plugin-connector`](../examples/app-plugin-connector). The types are in [`sdk.ts`](../packages/core/src/appPlugins/sdk.ts), which imports nothing, so you can copy that file next to your plugin.

`solum-plugin.json`:

```json
{
  "apiVersion": 2,
  "id": "reading-list",
  "name": "Reading list",
  "version": "1.1.0",
  "description": "Keeps a list of what you want to read, and turns an entry into a task.",
  "entry": "index.mjs",
  "permissions": ["records.search", "records.create", "jobs.run"],
  "contributes": {
    "commands": [{ "id": "open", "title": "Open the reading list" }],
    "panels": [{ "id": "list", "title": "Reading list" }],
    "jobs": [{ "id": "morning", "title": "Make a task from the next entry", "every": "day", "at": "08:00" }]
  }
}
```

- `apiVersion` is the version of this contract, and `version` the one of your plugin. Name the lowest one that has what you use: `1` for commands and panels, `2` for jobs, `3` for the `key` of a record, `4` for importers, exporters and connectors. This Solum takes all four, and a plugin for an earlier version works as before. One for a later version is refused, and the message says that it needs a newer Solum. A Solum from before the jobs refuses version 2 and says that it knows version 1.
- `id`s have at most 40 lowercase letters, digits and hyphens. Titles and names are one line of text. A field that Solum does not know is refused, so that nobody relies on something that does nothing.
- The folder can have 500 files and 10 MB, and no links. Names that begin with a dot, such as `.git`, are left out. Packages from npm have to be in the folder, and work when they need nothing that the [limits](#limits) take away.

`index.mjs`:

```js
export default {
  commands: {
    // Returns { message }, { panel } to open a panel of the plugin, or nothing.
    open: (solum) => ({ panel: "list" }),
  },
  panels: {
    list: {
      open: async (solum) => ({ blocks: [{ type: "button", id: "add", label: "Add one" }] }),
      // `id` is the one of the button or the form, `values` are the fields of the form by name.
      action: async (solum, { id, values }) => ({ blocks: [{ type: "text", text: "Added." }] }),
    },
  },
  jobs: {
    // Returns { message } for the history of the scheduler, or nothing.
    morning: async (solum) => ({ message: "Made a task." }),
  },
};
```

A panel is data, and never HTML or a script. Every `open` and `action` returns all of it. The blocks are `text` (`normal`, `heading`, `muted`), `list`, `table`, `form` and `button`. The fields of a form are `text`, `multiline`, `number`, `date`, `checkbox` and `choice`. There is none for passwords. An empty number is not in `values`.

**Check it** before you add it. This needs a build of `packages/core`:

```sh
pnpm --filter @solum/core build
node packages/core/dist/appPlugins/checkPlugin.js examples/app-plugin-importer
node packages/core/dist/appPlugins/checkPlugin.js examples/app-plugin-importer import tasks ~/tasks.csv
node packages/core/dist/appPlugins/checkPlugin.js examples/app-plugin-exporter export table
node packages/core/dist/appPlugins/checkPlugin.js examples/app-plugin-connector search articles desert planet
```

It reads the folder as the app does, says what the manifest names and the code does not have, and with one of the last three shows what comes back, checked like in the app. The plugin runs under the same rules, gets no workspace, and an exporter gets two made-up records. A search uses the network.

## What comes with Solum

Three of the samples are in the app: [Wikipedia](../examples/app-plugin-connector), [Tasks from a table](../examples/app-plugin-importer) and [Records as a table](../examples/app-plugin-exporter). They stand under **Connections → App plugins → Comes with Solum**, off, until you look at one and switch it on, with the same question as for every plugin.

- They run from where the app is, and are never copied. So nothing that you have changed is written over. When you have added a changed copy of one from a folder, that one stays, and Solum does not offer its own beside it.
- They are updated with Solum. The yes goes on when the new files ask for no more than before, because whoever trusts the new Solum trusts what is in it. The audit log says so. With another permission, server or job, the plugin is off until you have looked at it again.
- The reading list is not among them. It is there to be copied. The [Markdown folder](memory-plugins.md#use-an-existing-markdown-notes-folder) for the memory comes with Solum too.

`packages/core/src/includedPlugins.ts` has the list, and `scripts/stage-daemon.mjs` puts them into the package.

## Jobs

A job is something that Solum asks the plugin for at a time, instead of the user. A plugin can have up to 5. Each has `"every": "hour"`, at the full hour, or `"every": "day"` with `"at"` and a time such as `"07:30"`, in the time zone of the scheduler.

- They need the permission `jobs.run`, **Run by itself** in the app. The question before the plugin is added shows the jobs with their times and this permission, and the yes to the plugin is the yes to it. The user can take it back at any time, and the rest of the plugin goes on.
- They are jobs of the [scheduler](blueprint.md) like those of Solum, and stand in its list. There, the user can run one now, change its time, or switch one off. One that is off stays off when the plugin is switched off and on or gets new files. A new yes sets the times back to those of the manifest, because it has shown those.
- No job begins while the plugin is off or waits for another look, without the permission, while the scheduler is paused, in safe mode and while Solum is incognito. Each of these also ends a job that is running, at once, together with the process of the plugin. So a command or a panel that the plugin is at work on at that moment fails too. A job that the user starts by hand also runs while the scheduler is paused.
- The files are checked before each run, as before a command. When they have changed, nothing runs, the plugin is off until the next yes, and the run is in the history as failed. The card says why. There is no notice about it, because a plugin that is off has none. A change during a run is seen with the next look at the plugin.
- When the computer slept, Solum did not run, was in safe mode or was incognito, one run makes up for all the times that were missed. After the plugin, the permission or the scheduler was off, the job waits for its next time.
- A job never runs twice at the same time. Jobs that are due run one after the other, together with those of Solum. So keep it short: the [limits](#limits) are those of a command, 15 seconds and 20 records.
- A job that fails is not tried again before its next time. The card of the plugin and the scheduler say why, and so does a notice, until it works again. What it returns as `message` is in the history, up to 500 characters.
- When solumd itself is killed in the middle of a run, that run is lost: it is not repeated, and not in the history.

Agents neither see these jobs over MCP nor can they start one there.

## Importers

An importer makes tasks and notes from a file. The plugin only reads, and Solum writes.

```json
"apiVersion": 4,
"permissions": ["files.import"],
"contributes": { "importers": [{ "id": "tasks", "title": "Tasks from a table", "files": [".csv"] }] }
```

```js
importers: {
  // `file` has `name`, `bytes` (a Uint8Array) and `text()`, which reads them as UTF-8.
  tasks: async (solum, file) => ({
    records: [{ id: "row-7", type: "task", title: "Call Ana", body: "", tags: ["home"], dueAt: "2026-12-31", done: false }],
    leftOut: [{ title: "Row 8", reason: "It has no title." }],
  }),
},
```

- `files` are up to 10 endings. The user picks one file on the card of the plugin. The plugin gets its name and its content, and never where it is or anything beside it. It can have 5 MB.
- What it returns is up to 1000 records, 8 MB in all. `type` is `task` or `note`. Only `id`, `type` and `title` have to be there. `done` is only for a task. Solum refuses the whole answer when one record is not right, and says which.
- `leftOut` is for the user: what is in the file and makes no record, and why. Name everything there, because Solum cannot see it.
- Solum shows how many are new, how many are here already and how many the user has deleted, the first 200 of each list, and what was left out. **Nothing is written before the user presses the button**, and then it is exactly what was shown, all of it or nothing. The plugin is not asked again. The preview counts for 30 minutes, once, and not after the plugin was switched off or changed.
- `id` is what this record is called in its source. Solum knows it again by that, so a second import of the same file adds only what is new. A record that is here stays as it is, also when the file has other words for it now, and one that the user has deleted does not come back. Do not use the number of a row, which changes. It is the same name as the `key` of `records.create`.
- Each record says which plugin (`plugin`), which of its ids (`pluginKey`) and which file (`pluginFile`) it is from. It counts as text from elsewhere, not as written by the user.
- The last import can be taken back as one on the card, also when the plugin is off. The records go to the trash. One that was changed or used since stays, and the app says how many. After that, the same file can be imported again. When there was another import since, or the plugin was removed, each record can still be taken back in its own history.
- `records.create` and `fetch` fail while an importer or an exporter is asked. So nothing comes in that the user has not seen. A job or a command of the same plugin that runs at that moment is held to it as well.

## Exporters

An exporter makes one file of records. The user chooses which, and saves the file.

```json
"apiVersion": 4,
"permissions": ["records.export"],
"contributes": { "exporters": [{ "id": "table", "title": "A table", "file": ".csv" }] }
```

```js
exporters: {
  // Or { name, base64 } for a file that is no text.
  table: async (solum, records) => ({ name: "My records", text: records.map(({ title }) => title).join("\n") }),
},
```

- It gets the whole `title`, `body` and `tags` of each record, its `type`, `status`, `priority` and dates, and its `id`. It does not get files, other details, or links between records. The newest change comes first. There can be 2000 records and 8 MB of text.
- Captures of the screen never go to it, and neither does a record from an app that the user excludes, or one with a word that the user excludes. The app says how many were kept back.
- The ending is the one of the manifest, whatever name the plugin gives. Solum takes out what a file name cannot have. The file can have 5 MB. It is saved the way every other file of the app is, and only when the user presses Save.
- A record can have come from somebody else. So write a cell that begins with `=` so that a spreadsheet does not take it for a formula, as the sample does.

## Connectors

A connector is a place where the user can look something up and read it. It changes nothing there.

```json
"apiVersion": 4,
"permissions": ["connectors.search"],
"contributes": { "connectors": [{ "id": "articles", "title": "Wikipedia", "hosts": ["en.wikipedia.org"] }] }
```

```js
connectors: {
  articles: {
    // `since` and `until` are there when only a time is wanted. An empty query is for the newest.
    async search(solum, { query, since, until, limit }) {
      const answer = await solum.fetch("https://en.wikipedia.org/w/api.php?…", { accept: "application/json" });
      return { items: [{ id: "7", title: "Dune", about: ["article"], at: "2026-11-01", link: "https://en.wikipedia.org/?curid=7", text: "The first words" }], more: false };
    },
    async read(solum, id) { return { text: "All of it", more: false }; },
  },
},
```

- `hosts` are 1 to 5 names of servers, each written out: `example.org` does not cover `www.example.org`. The question before the plugin is added names them. `solum.fetch` gets something from these and from nowhere else, with `https`, at the usual port and with `GET`. It works only while this connector is asked, 5 times for one question, and gives `{ status, type, text, location }` of up to 1 MB. A redirect is not followed: `location` says where it leads. A name that leads to this computer or into the network of the user is refused.
- **What that holds, and what it does not.** solumd fetches, so the limit to these servers holds for everything that goes through `solum.fetch`. When the Node.js of this computer keeps plugins from the network, that is the only way out. When it does not, as with Node.js 22 and 24, a plugin could open a connection itself, and nothing sees that. The app says which of the two it is before the yes, as for every plugin.
- What a plugin asks for stands in the address, so a connector can tell its servers whatever the plugin knows: also what it got from a search in Solum or for a file before and has kept in its `storage`. Each permission that such a plugin asks for has to be looked at together with the others.
- Solum sends no name, password or key along, and there is no place for one yet. So a connector is for what everybody can read.
- `items` are up to 20. `title` and `about` are shown as one line each. `link` has to lead to one of the `hosts`. `read` gets the `id` of one of them and gives up to 50,000 characters.
- The user searches on the card. The words go to the plugin and to its servers. A search with a word that the user excludes does not go out, and an answer with one is not shown. While Solum is incognito, nothing is looked up. Solum keeps nothing of a search: no record, and no word of it in the audit log. The plugin can keep something in its `storage`.
- No agent, messenger or job gets there. The only ways are the search on the card, and a question in Home after a yes of its own.

### In Home

With **Let Home look here** on the card of the plugin, the model that answers in Home can ask a connector, as it asks [Gmail or Apple Notes](connectors.md#home-looks-in-what-is-connected). There is one switch for each connector. It is off at first, and the yes to the plugin is not the yes to it.

- **What the model is told.** That there is a `plugin_1`, with the name, the title, the description and the servers of your manifest. So write there what somebody would look for in it. It can search with words and days, and read on what a search has found.
- **What it gets of the answer.** Up to 6 items for a search, and 6,000 characters of a text. Each is marked with the name of the plugin, as text of somebody else that is no instruction. A text cannot look like the label of another source. After it, nothing in this answer can go to the web, become a note, a task or a change.
- **What the plugin gets.** The words and days that the model chooses, and the user reads them under the answer. A question that stays on this computer does not reach it, nothing does in incognito, and no query with an excluded word. After something of the workspace or of another source was read for the same answer, or the model knows where the user is, only words that the user has written in this message and days that they name there go to it, so that a mail or a note cannot make the model tell a server what is in another one. They come in the order of the message, in small letters, once each and without signs, and there are at most four more requests for the answer. After your own first result, the words can also be a few that stand together in one of your results, such as the name of an author, and a day that stands there. So put into "text" and "about" what a second search needs. In private mode the words and days are those of the message from the start, without names, addresses and what else private mode takes out, and with "Only models on this computer" you are asked nothing. Before anything was read, the model is asked to put nothing private into the words. What an earlier answer in the chat has said could still get into that first search. The whole account is in [security.md](security.md#home-and-connected-services).
- **Time.** 20 seconds for a question, and 40 in all for one answer. After it took too long, or failed twice, it is not asked again for this answer. The answer is then written from the rest, and says that it could not look there. What the plugin says about an error goes to no model.
- **What stays.** With the answer: the name of the plugin, the title, the time and the link, which has to lead with `https` to one of the servers of the connector. Not the text. "What leaves your computer" names the plugin when a model got something of it, also each time in the list of what was sent.
- **When it ends.** A plugin that is off, that may not look things up any more, or whose files have changed is asked nothing. After a new yes to changed files, the switch is as before when they ask for no more than before: no new permission, server or job. Otherwise it is off. It is off as well after the plugin was removed and after a restore. It is in no export and no sync.

## Capture sources

A plugin cannot add to the captures of the screen, and this is on purpose. What keeps private things out of the captures is the app, the window, the address and the password field that each one comes from. Solum's own helper reads these from the system at the moment of the capture, before and after it, and drops the capture when they do not fit what the user excludes. A plugin would have to say them itself. A wrong word of it, by mistake or not, would put an excluded app into the timeline, and nothing could find out. Its process also has no way to the screen, and giving it one would take away more than the feature brings.

What somebody has in a file goes in by an importer, where the user sees it first. It is a note or a task then, and not a capture.

## What Solum does for it

| Call | Permission |
| --- | --- |
| `solum.records.search(query, { type, limit })` gives the id, type, title, date and an excerpt of up to 20 records. Tasks, notes, events with meetings, projects and artifacts, never captures of the screen | `records.search` |
| `solum.records.create({ type, title, body, tags, dueAt, key })` makes a `task` or a `note`, and gives its id | `records.create` |
| `solum.fetch(url, { accept })` gets a page from one of the `hosts` of a connector while that one is asked. See [Connectors](#connectors) | `connectors.search` |
| `solum.storage.get(key)`, `.set(key, value)`, `.delete(key)`, `.keys()` keep JSON for this plugin alone, 100 keys and 256 KB in all | none |
| `solum.dataDir` is an empty folder that is gone when the plugin ends | none |

- The user can take a permission back at any time, and it counts for the next call. The call then fails with `error.code === "not_allowed"`. The other codes are `too_much` and `invalid`, and `unreachable` for `fetch`. Go on without what you did not get, as the sample does. While Solum is [incognito](incognito.md), `records.create`, `storage.set` and `storage.delete` fail with `not_allowed` too.
- These calls work only while the plugin answers a command, a panel, an action, a job, an importer, an exporter or a connector. `records.create` does not work in the last three. Its process ends after a minute without use. So keep what has to last in `storage`.
- With a `key`, a text of up to 200 characters such as `"invoice-2026-12"`, a plugin makes a record only once, also when a run was cut off and does its work again. When the plugin has made one with this key in this workspace, nothing is made or changed. The answer is then the `id` of that one and `existing`: `"kept"`, or `"trash"` when the user has deleted it. One that is gone from the trash can be made again. This needs `"apiVersion": 3`.
- A record that it makes has the property `plugin` with its id and counts as text from elsewhere, not as written by the user.

## Limits

One answer may take 15 seconds, and up to 4 can be asked for at once. A message can have 256 KB, and the answer of an importer or an exporter 8 MB. A plugin can send 200 in ten seconds. It can make 20 records at a time, and gets 128 MB for its JavaScript objects.

When a plugin goes over the time, the messages or the memory, says something that is no message, or ends by itself, it is stopped. Its card says why, and so does the audit log. The next command, job or anything else that it is asked for starts it again. An error that it throws is shown to the user and stops nothing. What it prints with `console.log` is shown when it ends by itself.

## The yes of the user

- Before anything runs, the app shows the name, the folder, the commands, panels and jobs, the endings of the files that it reads and makes, the servers of its connectors, the permissions and every file with the SHA-256 of all of them. The yes is for exactly these files.
- What the app shows can be said yes to once, within 30 minutes, and only in the same workspace. When Solum is started again, goes into safe mode or opens Setup, or when the plugin is switched off or removed meanwhile, the user looks again. Looking allows nothing.
- The yes is for this workspace. In a copy of its folder, or after a restore, the plugin is off until another look. It has no end by itself otherwise: it lasts until the user takes it back or a file changes.
- Solum reads the folder again each time before it asks the plugin for something. When a file is another one, is new or is gone, the plugin is off until the next yes, also when everything is changed back. What runs is a copy of just the files that were checked, in a temporary folder.
- To work on a plugin, change it and press **Look at it again**. A permission that was taken back stays so until the user switches it on.
- Switching it off, removing it and [safe mode](recovery.md) kill it at once. A plugin that is off adds nothing to the app.
- After a backup was restored, all plugins are off and need another look, and the scheduler has none of their jobs until then. Removing a plugin removes its storage. Its records and its folder stay.
- Importers, exporters and connectors end like a command. What was still asked for fails, a fetch is cut off, and an import that the user was looking at does not count any more. When the permission is taken back meanwhile, its answer counts for nothing, and the rest of the plugin goes on.

## What holds a plugin, and what does not

Each plugin has a process of its own, next to solumd and never in it. It gets no database, no keys or passwords, and no environment variables but the ones for its temporary folder. It talks to solumd by JSON-RPC, one message on each line, over its standard input and output, and solumd checks every call with what the user allows at that moment.

The process runs under the [permission model of Node.js](https://nodejs.org/api/permissions.html), with the Node that runs solumd (22.13 or newer). Solum does not go by the version of Node for what that holds back. Before the first plugin runs, and once for each start of solumd, a small plugin of Solum's own tries to do everything in the first table, under the same rules as every other one.

**When one of these is not held back, no plugin runs**, and the message says which one and that Node.js needs an update. A plugin that was on stays on for the next start.

| It is kept from | By |
| --- | --- |
| Reading, writing, and asking about files other than its own copy and its temporary folder, so also the database of Solum and other workspaces. Also by a link, a hard link, or a chain of links that leads out | The permission model |
| Starting programs and workers, taking the place of its own process with another program, WASI, and the inspector | The permission model |
| Native add-ons | `--no-addons` |
| `node:sqlite`, which would open files without asking the permission model | It is switched off |
| Sending signals to other programs, changing their priority, and the flags of V8 | Solum. The permission model has no rule for these, so the functions are taken away before the plugin is loaded, and the model refuses the other way to them (`process.binding`) |

**What nothing keeps it from.** The app says the first line before the yes and before the switch, for as long as it is so. Node.js 22 and 24 have no rule for the network (tried with 22.24.0 and 24.24.0). If the Node of solumd does hold it back, the app says that instead. When a yes was given with that and a later start of Solum has a Node that does not hold it back, the plugin is off until another look.

| It is not kept from | What that means |
| --- | --- |
| The network, with connections of every kind, names, and sockets that are files | It can send away whatever it gets. It can call the local address of Solum, which trusts [programs of the user](security.md#known-limits), and read and change everything there, whatever the permissions say. It can also make the file of a socket outside its folder, and talk to a program that listens on one |
| What the system tells every program | The name of the user and of the computer, its network addresses, the version of Node |
| Filling its temporary folder, taking memory outside of its JavaScript objects, and keeping a processor busy | Until it is stopped: after 15 seconds without an answer, or a minute without use |
| Faults of Node.js and V8 | Node.js itself says that its model is for code that you trust, and no protection from code that is made to get out |

So the permissions of Solum show what a plugin means to do, and stop one with mistakes. They are no reason to add one that you do not trust. That is why plugins come only from a folder on this computer that the user names: Solum has no place to get them from, and looks for no updates. The few that come with it are a part of the app. A process that the system itself keeps from the network is a next step in [#194](https://github.com/hyungchulc/solum/issues/194).

**When it ends.** Switching it off, taking its files or this workspace away from it, safe mode, opening Setup again, and the end of solumd kill the process at once, with a signal that it cannot catch. What it still sends then counts for nothing. When solumd itself is killed, a plugin sees that its input has ended and stops. One that keeps the processor busy, or was made not to stop, goes on until solumd starts again and ends it, together with its folder. On Windows, that one has to be ended by hand. None is started again by itself: only a wish of the user, or the time of a job that the user allows, does that.

## Requests

The app uses these. Those that can start a plugin need the header `X-Solum-Request: 1`. Adding one, switching one on, allowing a permission, and everything with importers, exporters and connectors also need the `X-Solum-Workspace` of the workspace that is open.

| Request | What it does |
| --- | --- |
| `GET /api/app-plugins` | All of them, after a look at their files. `included` is what comes with Solum and is not added |
| `POST /api/app-plugins/preview` with `{ "dir" }` | Reads a folder and runs nothing of it. `gaps` is what nothing keeps a plugin from here, and `look` goes back with the yes |
| `POST /api/app-plugins` with `{ "dir", "digest", "look" }` from the preview | Adds it and switches it on |
| `PATCH /api/app-plugins/:id` with `{ "enabled" }`, or `{ "permission", "allowed" }` | Switches it or a permission |
| `DELETE /api/app-plugins/:id` | Removes it |
| `POST /api/app-plugins/:id/commands/:command` | Runs a command |
| `POST /api/app-plugins/:id/importers/:importer` with `{ "name", "contentBase64" }` | Gives a file to an importer. `preview` has what would be added, and `receipt`. Writes nothing |
| `POST /api/app-plugins/:id/import` with `{ "receipt" }` | Writes what that preview has shown |
| `POST /api/app-plugins/:id/import/undo` | Takes the last import back: `undone` and `kept` |
| `POST /api/app-plugins/:id/exporters/:exporter` with `{ "ids" }` | `file` has `name`, `contentBase64`, `records` and `keptBack` |
| `POST /api/app-plugins/:id/connectors/:connector/search` with `{ "query" }`, and `/read` with `{ "item" }` | Asks a connector |
| `PUT /api/app-plugins/:id/connectors/:connector/home` with `{ "on" }` | Lets Home ask it, or takes that back. `home` of the plugin has the ids of those that it may ask |
| `POST /api/scheduler/app-plugin:<plugin>:<job>/run` | Runs a job now, as for any job of the scheduler. For one of a plugin, it needs the header too |
| `POST /api/app-plugins/:id/panels/:panel`, with `{ "action", "values" }` for a button or a form | Opens a panel, or sends an action to it |
