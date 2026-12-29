# Incognito

Part of #293. There are two kinds: a **session** for all of Solum, and a **single chat** while the rest of Solum goes on as always.

## A session

Switch it on in **Settings → Privacy & Security** or with *Go incognito* in the command palette. A bar stands at the top of every page until you leave it. `solumd` owns the session, so every window and every program on the workspace is in it. It is a row in One DB (`incognito.session`), not a setting: a reset of the settings, a change of settings and an agent cannot reach it.

It stays on until you leave it, also after a crash, a restart, a restore of a backup or the recovery of a damaged database. What it held in memory is gone then, and the bar says so. Only when a database is so damaged that this row cannot be read any more does Solum start without the session.

| | While it is on |
| --- | --- |
| Chats, their files, searches | Only in the memory of `solumd`. A chat that is saved can be read, and nothing can be added to it. |
| Text in the message field | Not put away in the app either. A draft from before leaves the storage of the app when the session begins, and stays in the field. |
| Capture and OCR | Refused where a capture gets its permission, in `NativeCaptureWriter` and `RepriseCaptureController`. Captions can be shown and translated, and nothing of them is stored. |
| Recording a meeting | Refused. One that is running is ended, and what came until then is kept. |
| Scheduled jobs | None starts, also not by hand. One with steps ends early, also a pass in a Memory Forest, of which nothing gets there then. Any other one ends its present work, and that run is noted. What was missed is caught up once afterwards. |
| Messengers | Solum does not look for messages. They wait at their service, and are answered afterwards, unless they are older than a day by then. |
| Messages that wait for a connection | They wait on, and Solum sends them afterwards. One that was already on its way when the session began may have arrived, so it is held for you. A message of an incognito chat never waits: when its model cannot be reached, a model on this computer answers if you have chosen that, and else Solum says so. |
| Feedback on answers | Not taken. |
| Live activity on the Dashboard | A chat is shown only as "Incognito" with its model while it is answered, and is not among what has just finished. It is only in memory in any case. |
| Models | Grok and Gemini (`agy`) get nothing, see [below](#what-solum-cannot-promise). Auto passes them over. |
| Agents through MCP | They can read. Every tool that changes something is refused before anything is written, also into the audit log and the log of permissions. The refusal does not say why. |
| The inbox for agents | It answers `503`, without a reason. You cannot leave a task either, because its text would be stored. |
| Imports | Refused: chats, notes and captures from Reprise. A running import from Reprise is stopped and can go on later. |
| Tools of MCP servers | Off, because Solum cannot see what a tool or its server keeps. A call that waited for your yes is dropped. |
| Dashboards from a chat | None, because they are saved in One DB. |
| The Memory Forest | Gets no chats. The ones from before wait. |
| Vectors for the search by meaning | None are made or removed. New pages are found by their words. |

**What you do yourself is kept**: records, notes, quick captures, memory pages, settings, rules, saved views, connections, skills and servers for other programs, what you allow or take back, Setup, exports and backups. An export or a backup has nothing of the incognito chats, because they are not in One DB. You do these on purpose, and losing them would be worse than keeping them. A new record also gets into the word index, or the search could not find it. What you delete for good is overwritten at once, as always.

Leaving asks first and shows how many chats, messages, files and unanswered questions go. The yes is for exactly that: when another window has added something meanwhile, nothing is discarded and Solum asks again. An answer that is on its way is stopped, and nothing of it is written when it comes all the same. Every write looks at the session at the moment when it is made, in the same transaction.

## A single chat

Mark **Incognito** below the message in a new chat, or take *New incognito chat* in the command palette. The chat and its files are only in the memory of `solumd`, up to 200 MB of files for all such chats together. It ends when you press *End and discard* or when `solumd` stops, and until then it is in the list of chats of every window. A chat that is saved cannot become incognito, and an incognito one cannot be saved later.

Everything else goes on. A capture can show other windows. Solum's own window is never captured in any case, but a browser that shows the app is a window like any other. When the search by meaning is on, looking for pages that fit can bring their vectors up to date, as with any chat. Nothing of the chat is in them.

## Memory and records

Answers may use what is in memory and in One DB already. Switch that off for a session or for a chat, and a model gets only what you write and attach there, and your rules. A connected Agent Memory Forest or a memory plugin gets the words of your message when it is searched, and what it keeps of them is its own matter. Switch memory off if that is a concern.

## What is still written

For each request to a model, one row in `model_usage` and one in `sent_requests`: the time, how long it took, the model, where that runs, the tokens, the cost and how it ended, with an id that joins the two. If a limit of the model was hit, which one it was and when it resets. The kind of request is only "Incognito". There are no words, titles, names of files, sizes, reasons, error texts, words of web searches or versions of rules, also when `privacy.keepSentText` is on. Without this, the budget and the list of what left your computer would be wrong. Agents do not see these requests in `usage_status`.

Besides that, in a session:

- the row of the session itself, until you leave it,
- in the log of permissions, that an agent has read something through MCP: the time, the way in and the name of the tool, never what it asked or got. Without it, an agent could read unseen just then. Changes that you make to what is allowed are there too,
- a counter that makes permissions for a capture from before invalid (`native_capture_policy`),
- a message that was on its way for a connection when the session began is marked as held, or as waiting again,
- the word index of records catches up when the session begins, with what was saved before,
- what goes by time still goes: entries of the list that are older than you want them, and tasks of the inbox that nobody picked up.

`packages/daemon/src/incognito.test.ts` compares every row of every table and every file of the workspace before, during and after a session, and looks for the words of the test in the raw database.

## What Solum cannot promise

- **The provider of a model** gets what you ask and keeps what it keeps. Choose a model on this computer to avoid that.
- **The programs of the models.** Claude is started with [`--no-session-persistence`](https://code.claude.com/docs/en/cli-reference), [`CLAUDE_CODE_SKIP_PROMPT_HISTORY`](https://code.claude.com/docs/en/claude-directory#plaintext-storage) and [`CLAUDE_CODE_DISABLE_AUTO_MEMORY`](https://code.claude.com/docs/en/env-vars), whatever your own environment says, so by its documentation it writes no transcript, no history of prompts and no memory. Some files of a session can still be written, such as debug logs while debug logging is on. Codex is started with [`--ephemeral`](https://learn.chatgpt.com/docs/non-interactive-mode.md), which is documented to leave no session files on the disk, and without your configuration. All of this holds for every chat, not only here. Grok [saves every run](https://docs.grok.com/build/cli/headless-scripting.md) as a session, and Antigravity [lists saved conversations](https://antigravity.google/docs/cli-conversations). Neither documents a switch against that, so Solum gives them nothing of an incognito chat or session. A program that Solum learns to run later is left out as well until it has such a switch. Ollama can write its own log.
- **Memory of the computer.** The system can put the memory of a program into its swap file.
- **Backups, snapshots and other programs.** What was saved before stays where it is, and another program can watch the screen or the network.
- **A crash** can leave the temporary folder of a request behind (`solum-model-…`). For an incognito request, it has your rules, never the message.
- **Native capture** is not connected in this build. Its owner has to ask before each capture and must end what it does when it is refused, see [native capture](native-capture-ingest.md). The icon in the menu bar of macOS and in the tray of Windows does not show the session yet: it says "Idle", or that agents are running.

## For developers

`GET /api/incognito` says what is on, which chats are held and how much, with a `mark`. `PUT` begins a session or changes `reads`. `DELETE` leaves it and needs the `mark`. `POST /api/chat` with `incognito: true` makes a single chat. New code that writes by itself, or for somebody else than the user, has to call `isIncognito(db)` or `assertNotIncognito(db)` in the transaction of the write.
