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
in safe mode, or with **Settings → Models → Automatically propose Tasks** off. Claude or Codex must be installed and in the
list of providers, because the same offer is used for Tasks.

A project is a place and nothing more. It starts no worker, approves nothing and changes no permission. A Task in it still needs
the yes to its exact payloads ([task-admission.md](task-admission.md)). A [profile](profiles.md) is not connected to it yet.

## Undo and move

Under the answer a line names the project. **Undo** takes the message and its Task out. A project that this message made goes to
the trash with it, but only when nobody has changed it and nothing else is in it. The Task stays, because the user asked for it.
**Move to another project** does the same and puts both in the one that you choose.

`GET /api/projects/:id` gives what the record of a project shows. `PUT /api/project-receipts/:id` with `projectId` (or null) moves a
message or takes it out. Both need the open workspace in `X-Solum-Workspace`.
