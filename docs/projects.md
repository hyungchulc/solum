# Projects that come out of the talk

Part of #187. Home stays one conversation. When a message is called a project, or begins or goes on with work that will
last, Solum puts it in a durable project, and the conversation goes on about anything. There is nothing to switch.

## What a project is

A project is a record of One DB with the type `project`: its id is its identity, its title and its text say what it is for,
and its status is a status like that of any record. There is no table of its own.

- **Tasks and notes** are part of it with the ordinary links between records (`record_links`).
- **Messages** say it themselves: the turn holds a tool step `keep_project` with the id of the project and a receipt id.
  Undo and a move write this step again, so a turn always says what is so now.
- **Sources** are what the answers of these messages were given: records, memory pages and web pages.
- **The result of a Task** stays with the Task. A Task that is part of a project shows it there from the moment it ends, and
  deleting the Task takes it away in both places.

A backup, a restore, sync, the trash and an export have all of it with the records and the chat.

## Who decides

The model that has the message anyway decides, in the same separate call that looks for a Task
(`packages/daemon/src/homeTaskPlanner.ts`, `homeProjects.ts`). It sees the current message alone and up to twelve projects
that are neither done nor archived: their ids, their titles and the first line of their text. Those that the message names
come first. What leaves your computer lists the titles.

- It names a project by the exact id from that list, or a new one with a title and one sentence. Anything else counts as none.
- A new one with the name of a project that is there is not made, and that one is not taken for it either. The receipt says so.
- When it is not sure, it names none.
- solumd reads the project again when the answer is written. One that was deleted, done or archived meanwhile gets nothing.
- The project, its link to the Task, and the message with its answer are written together or not at all.

None is made, and no title is sent, for a message that stays on this computer, with Home kept on this computer, in incognito,
in safe mode, or with **Settings → Models → Tasks from Home** off. Somebody who can work on a Task must be there, a connected
program or a model on this computer, because the same offer is used for Tasks.

A project is a place and nothing more. It starts no worker, allows nothing and changes no permission. What it does not let work on its
Tasks holds from the start, so a Task whose project has no place yet waits for the user ([task-admission.md](task-admission.md)).

## What a project may use

In the record of the project, **What this project may use** takes away from what the settings allow. It can never add.

- **Private mode** for its Tasks and messages, see [security.md](security.md#private-mode).
- **Programs that may work on its Tasks**: Claude, Codex, Antigravity CLI, Grok CLI, Grok Build, OpenCode, and Ollama for the models on this
  computer. Solum gives the parts of a Task only to these, and checks it again when the Task starts and right before each worker is asked. A Task
  with another program, because nobody else was there or the rule came later, cannot start and says which one it is. The results are put together
  by the model of the chat, or by a worker when that one may not. For a Task in more than one project, all of them have to agree.

There is no choice of tools or sources: a worker gets the message and its instructions, and no records, memory or files. It can look
things up on the web while the settings let Home do that. The card of a Task says under **Details** what the project has set. It does not touch what Home itself does with a message.

It is kept as the [profile](profiles.md) with the id of the project, on this device: a sync does not take it along. It goes with the project
when that is deleted for good. `PUT /api/projects/:id/rules` with `privateMode` and `programs` (left out: every one of the settings) sets all of it at once. With `seen`,
what the user saw before, it saves nothing (409) when that has changed.

**Export**, **Import** and **Copy from another project** are under it. The file has the form of an exported [profile](profiles.md#export-and-import), with these two
settings and the name of the project and nothing else (`GET /api/projects/:id/rules/file`). A file is only read at first (`POST /api/projects/rules/read`),
and what it would change is shown. What would let the project do more than now, such as private mode going off, is left out unless the user ticks that.
Settings in the file that no project reads yet, such as models or MCP servers, are not taken over, and Solum says so: they would count one day without anybody
having seen them.

## Undo and move

Under the answer a line names the project. **Undo** takes the message and its Task out. A project that this message made goes to
the trash with it, but only when nobody has changed it and nothing else is in it. The Task stays, because the user asked for it.
**Move to another project** does the same and puts both in the one that you choose.

`GET /api/projects/:id` gives what the record of a project shows. `PUT /api/project-receipts/:id` with `projectId` (or null) moves a
message or takes it out. Both need the open workspace in `X-Solum-Workspace`.
