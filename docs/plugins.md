# App plugins

An app plugin adds commands to the command palette, and panels that Solum draws. It is a folder with a manifest and a JavaScript module, and it is added under **Connections → App plugins**.

**A plugin is a program.** Read [what holds it and what does not](#what-holds-a-plugin-and-what-does-not) before you add one of somebody else. Agents cannot add, start or change one.

Three other things have similar names:

| | What it is | Where |
| --- | --- | --- |
| App plugin (this page) | A program that adds to the app of Solum | Connections → App plugins |
| [Memory plugin](memory-plugins.md) | A place for the pages of the memory. It runs inside solumd, with all your rights | Memory |
| Extensions, and tools for the chat | MCP servers and skills that Claude Code, Codex, other command-line tools or the chat of Solum use. They add tools for models, and nothing to the app | Connections |

## Make one

Copy [`examples/app-plugin`](../examples/app-plugin), a reading list with two commands and a panel. The types are in [`sdk.ts`](../packages/core/src/appPlugins/sdk.ts), which imports nothing, so you can copy that file next to your plugin.

`solum-plugin.json`:

```json
{
  "apiVersion": 1,
  "id": "reading-list",
  "name": "Reading list",
  "version": "1.0.0",
  "description": "Keeps a list of what you want to read, and turns an entry into a task.",
  "entry": "index.mjs",
  "permissions": ["records.search", "records.create"],
  "contributes": {
    "commands": [{ "id": "open", "title": "Open the reading list" }],
    "panels": [{ "id": "list", "title": "Reading list" }]
  }
}
```

- `apiVersion` is the version of this contract, and `version` the one of your plugin. Solum refuses a plugin for another `apiVersion`, and says which one it knows. The number goes up when a plugin for the one before would stop working.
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
};
```

A panel is data, and never HTML or a script. Every `open` and `action` returns all of it. The blocks are `text` (`normal`, `heading`, `muted`), `list`, `table`, `form` and `button`. The fields of a form are `text`, `multiline`, `number`, `date`, `checkbox` and `choice`. There is none for passwords. An empty number is not in `values`.

## What Solum does for it

| Call | Permission |
| --- | --- |
| `solum.records.search(query, { type, limit })` gives the id, type, title, date and an excerpt of up to 20 records. Tasks, notes, events with meetings, projects and artifacts, never captures of the screen | `records.search` |
| `solum.records.create({ type, title, body, tags, dueAt })` makes a `task` or a `note` | `records.create` |
| `solum.storage.get(key)`, `.set(key, value)`, `.delete(key)`, `.keys()` keep JSON for this plugin alone, 100 keys and 256 KB in all | none |
| `solum.dataDir` is an empty folder that is gone when the plugin ends | none |

- The user can take a permission back at any time, and it counts for the next call. The call then fails with `error.code === "not_allowed"`. The other codes are `too_much` and `invalid`. Go on without what you did not get, as the sample does. While Solum is [incognito](incognito.md), `records.create`, `storage.set` and `storage.delete` fail with `not_allowed` too.
- These calls work only while the plugin answers a command, a panel or an action. A plugin does nothing by itself, and its process ends after a minute without use. So keep what has to last in `storage`.
- A record that it makes has the property `plugin` with its id and counts as text from elsewhere, not as written by the user.

## Limits

One answer may take 15 seconds, and up to 4 can be asked for at once. A message can have 256 KB, and a plugin can send 200 in ten seconds. It can make 20 records at a time, and gets 128 MB for its JavaScript objects.

When a plugin goes over the time, the messages or the memory, says something that is no message, or ends by itself, it is stopped. Its card says why, and so does the audit log. The next command of the user starts it again. An error that it throws is shown to the user and stops nothing. What it prints with `console.log` is shown when it ends by itself.

## The yes of the user

- Before anything runs, the app shows the name, the folder, the commands and panels, the permissions and every file with the SHA-256 of all of them. The yes is for exactly these files.
- Solum reads the folder again each time before it asks the plugin for something. When a file is another one, is new or is gone, the plugin is off until the next yes, also when everything is changed back. What runs is a copy of just the files that were checked, in a temporary folder.
- To work on a plugin, change it and press **Look at it again**. A permission that was taken back stays so until the user switches it on.
- Switching it off, removing it and [safe mode](recovery.md) kill it at once. A plugin that is off adds nothing to the app.
- After a backup was restored, all plugins are off and need another look. Removing a plugin removes its storage. Its records and its folder stay.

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
| `POST /api/app-plugins/:id/panels/:panel`, with `{ "action", "values" }` for a button or a form | Opens a panel, or sends an action to it |
