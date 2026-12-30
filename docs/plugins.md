# App plugins

An app plugin adds commands to the command palette, panels that Solum draws, and jobs that Solum runs at their times. It is a folder with a manifest and a JavaScript module, and it is added under **Connections → App plugins**.

**A plugin is a program.** Read [what holds it and what does not](#what-holds-a-plugin-and-what-does-not) before you add one of somebody else. Agents cannot add, start or change one.

Three other things have similar names:

| | What it is | Where |
| --- | --- | --- |
| App plugin (this page) | A program that adds to the app of Solum | Connections → App plugins |
| [Memory plugin](memory-plugins.md) | A place for the pages of the memory. It runs inside solumd, with all your rights | Memory |
| Extensions, and tools for the chat | MCP servers and skills that Claude Code, Codex, other command-line tools or the chat of Solum use. They add tools for models, and nothing to the app | Connections |

## Make one

Copy [`examples/app-plugin`](../examples/app-plugin), a reading list with two commands, a panel and a job. The types are in [`sdk.ts`](../packages/core/src/appPlugins/sdk.ts), which imports nothing, so you can copy that file next to your plugin.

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

- `apiVersion` is the version of this contract, and `version` the one of your plugin. Name the lowest one that has what you use: `1` for commands and panels, `2` for jobs. This Solum takes both, and a plugin for version 1 works as before. One for a later version is refused, and the message says that it needs a newer Solum. A Solum from before the jobs refuses version 2 and says that it knows version 1.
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

## What Solum does for it

| Call | Permission |
| --- | --- |
| `solum.records.search(query, { type, limit })` gives the id, type, title, date and an excerpt of up to 20 records. Tasks, notes, events with meetings, projects and artifacts, never captures of the screen | `records.search` |
| `solum.records.create({ type, title, body, tags, dueAt })` makes a `task` or a `note` | `records.create` |
| `solum.storage.get(key)`, `.set(key, value)`, `.delete(key)`, `.keys()` keep JSON for this plugin alone, 100 keys and 256 KB in all | none |
| `solum.dataDir` is an empty folder that is gone when the plugin ends | none |

- The user can take a permission back at any time, and it counts for the next call. The call then fails with `error.code === "not_allowed"`. The other codes are `too_much` and `invalid`. Go on without what you did not get, as the sample does. While Solum is [incognito](incognito.md), `records.create`, `storage.set` and `storage.delete` fail with `not_allowed` too.
- These calls work only while the plugin answers a command, a panel, an action or a job. Its process ends after a minute without use. So keep what has to last in `storage`.
- A record that it makes has the property `plugin` with its id and counts as text from elsewhere, not as written by the user.

## Limits

One answer may take 15 seconds, and up to 4 can be asked for at once. A message can have 256 KB, and a plugin can send 200 in ten seconds. It can make 20 records at a time, and gets 128 MB for its JavaScript objects.

When a plugin goes over the time, the messages or the memory, says something that is no message, or ends by itself, it is stopped. Its card says why, and so does the audit log. The next command or job starts it again. An error that it throws is shown to the user and stops nothing. What it prints with `console.log` is shown when it ends by itself.

## The yes of the user

- Before anything runs, the app shows the name, the folder, the commands, panels and jobs, the permissions and every file with the SHA-256 of all of them. The yes is for exactly these files.
- Solum reads the folder again each time before it asks the plugin for something. When a file is another one, is new or is gone, the plugin is off until the next yes, also when everything is changed back. What runs is a copy of just the files that were checked, in a temporary folder.
- To work on a plugin, change it and press **Look at it again**. A permission that was taken back stays so until the user switches it on.
- Switching it off, removing it and [safe mode](recovery.md) kill it at once. A plugin that is off adds nothing to the app.
- After a backup was restored, all plugins are off and need another look, and the scheduler has none of their jobs until then. Removing a plugin removes its storage. Its records and its folder stay.

## What holds a plugin, and what does not

Each plugin has a process of its own, next to solumd and never in it. It gets no database, no keys or passwords, and no environment variables but the ones for its temporary folder. It talks to solumd by JSON-RPC, one message on each line, over its standard input and output, and solumd checks every call with what the user allows at that moment.

The process runs under the [permission model of Node.js](https://nodejs.org/api/permissions.html), with the Node that runs solumd (22.13 or newer).

| It keeps the plugin from | It does not keep it from |
| --- | --- |
| Reading files other than its own copy and its temporary folder, so also the database of Solum | The network. A plugin can send away whatever it gets |
| Writing outside its temporary folder | The local address of Solum. solumd trusts [programs of the user](security.md#known-limits), so a plugin that calls its REST API can read and change everything, whatever the permissions say |
| Starting programs, workers and native add-ons | Sending signals to other processes of the user, such as ending them |
| `node:sqlite`, which is switched off because it would open files without asking the permission model | Filling its temporary folder, or taking memory outside of its JavaScript objects until it is stopped |

The process ends with solumd. When solumd itself is killed by force, a plugin that keeps the processor busy at that moment goes on until you end it, and its temporary folder stays.

Node.js itself says that this model is for code that you trust, and no protection from code that is made to get out. So the permissions of Solum show what a plugin means to do, and stop one with mistakes. They are no reason to add one that you do not trust. A process that the system itself keeps from the network is the next step in [#194](https://github.com/hyungchulc/solum/issues/194).

## Requests

The app uses these. Those that can start a plugin need the header `X-Solum-Request: 1`.

| Request | What it does |
| --- | --- |
| `GET /api/app-plugins` | All of them, after a look at their files |
| `POST /api/app-plugins/preview` with `{ "dir" }` | Reads a folder and runs nothing |
| `POST /api/app-plugins` with `{ "dir", "digest" }` from the preview | Adds it and switches it on |
| `PATCH /api/app-plugins/:id` with `{ "enabled" }`, or `{ "permission", "allowed" }` | Switches it or a permission |
| `DELETE /api/app-plugins/:id` | Removes it |
| `POST /api/app-plugins/:id/commands/:command` | Runs a command |
| `POST /api/scheduler/app-plugin:<plugin>:<job>/run` | Runs a job now, as for any job of the scheduler. For one of a plugin, it needs the header too |
| `POST /api/app-plugins/:id/panels/:panel`, with `{ "action", "values" }` for a button or a form | Opens a panel, or sends an action to it |
