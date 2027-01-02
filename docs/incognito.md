# Incognito

Part of #293. Incognito is one session for all of Solum. There is no incognito for a single chat only.

## A session

Switch it on in **Settings → Privacy & Security**, with *Go incognito* in the command palette, or in the menu of the icon in the menu bar or tray. A bar stands at the top of every page until you leave it, and on a Mac and on Linux desktops that show it, *Incognito* stands beside the icon. The menu says it in its first line everywhere. `solumd` owns the session, so every window and every program on the workspace is in it. It is a row in One DB (`incognito.session`), not a setting: a reset of the settings, a change of settings and an agent cannot reach it.

Below the switch, Settings says in one sentence what a session means, and behind **What is kept and what waits** the rest in three parts: what is not kept, what waits until you leave, and what is kept. The table has the same with its reasons, and both have to change together.

It stays on until you leave it, also after a crash, a restart, a restore of a backup or the recovery of a damaged database. What it held in memory is gone then, and the bar says so. Only when a database is so damaged that this row cannot be read any more does Solum start without the session.

| | While it is on |
| --- | --- |
| Chats, their files, searches | Only in the memory of `solumd`. Home is that chat while the session is on, up to 200 MB of files for all such chats together, and it is discarded when you leave. Older chats can be read, renamed and deleted in Settings → Advanced, and none are imported meanwhile. |
| The shared Home conversation | Left as it was. Its draft, its turn that is under way, its rolling summary and its Task proposals wait until you leave; nothing of the session goes into it. A turn that was running is stopped and marked interrupted. |
| Text in the message field | The field of the incognito chat is only in the memory of the app. A draft that was in the shared conversation before stays in it, on the server, and comes back when you leave. |
| Writes that the shared conversation makes by itself | Stopped: no rolling summary is prepared, saved or removed, no draft is saved, a task proposal is not offered and a Task receipt is not committed, and meeting completion is not enrolled, claimed, renewed, completed or retried. |
| Tasks that work in the background | Not admitted, not started, not dispatched. A Task admitted before the session waits (`policy_changed`, so ask for a new proposal): its start is refused, and the check right before each worker's send refuses too, so a worker claimed before the session sends nothing, and a worker that depended on it never goes out. What was already sent reports its own outcome honestly, and nothing is replayed; a run that could not finish reads as uncertain. Cancelling a Task still works. The results are not put together and nothing is written into the chat meanwhile; once the session is over, Solum lists what came back, without a model. Entering and leaving each move the Task policy revision on, so an approval given before the session does not come back after it. |
| What Home, Settings and the Dashboard read (#527, #519/#518, #631) | Nothing of a read is recorded: a new-model check answers what it would suggest but writes no `model-updates.json` (it asks the live session again after reading the providers), and the daily look of solumd for new models is left out, the workspace summary, the layout reads and the exports create neither a table nor a row — a workspace that never used those stores gets the empty answer instead — and the Memory Forest queue is counted as stored, not reconciled into. |
| Capture and OCR | Refused where a capture gets its permission, in `NativeCaptureWriter`, and the native helper is ended and not asked for anything, not even for the open windows. Captions can be shown and translated, and nothing of them is stored. Who listens when the session begins or ends stops at that moment, and starts again only after another press. The window above other apps is hidden, and its shortcuts are given back to the system, until you leave. A message can be spoken, and its words are only in the message field. The helper of the Mac app that recognizes speech on the Mac needs the sound in a file, so Solum does not use it in a session, and `solumd` refuses it. What is left is the recognition of the window, under the same rules as outside a session: only after your yes where it may send the sound away. |
| Recording a meeting | Refused. One that is running is ended, and what came until then is kept. |
| Scheduled jobs | None starts, also not by hand. One with steps ends early, also a pass in a Memory Forest, of which nothing gets there then. One of an app plugin is stopped at once. Any other one ends its present work. Both runs are noted. What was missed is caught up once afterwards. |
| Calendars | Solum does not read them by itself. One that is being read is stopped: the events that are in stay, and the rest comes afterwards. **Read now**, and a calendar that you add or choose, still read it. |
| Messengers | Solum does not look for messages. They wait at their service, and are answered afterwards, unless they are older than a day by then. What Solum remembered of a chat there is forgotten when a session begins. |
| Updates of the app ([docs](updates.md)) | Solum does not look for a newer version by itself. After a press it does, and writes nothing down about it. An update waits until you leave, because it closes Solum. |
| A paired phone | Everything of the Home chat and of the records answers it with “not now”, and that is all that it hears. It gets nothing of an incognito chat, also not later. A note, a photo or a spoken note that you send from it is kept, and no text is written of what was spoken. It still sees what is due. |
| Messages that wait for a connection | They wait on, and Solum sends them afterwards. One that was already on its way when the session began may have arrived, so it is held for you. A message of an incognito chat never waits: when its model cannot be reached, a model on this computer answers if you have chosen that, and else Solum says so. |
| Feedback on answers, ratings and saved answer eval cases (#230, #390) | Not taken: a rating is not saved, changed or removed, an eval case is not saved, changed or removed, and a run of the saved cases asks no case and keeps no result. The list of rated answers can still be read. |
| Live activity on the Dashboard | A chat is shown only as "Incognito" with its model while it is answered, and is not among what has just finished. It is only in memory in any case. |
| Models | Only Claude, Codex, the models of Ollama and models with [your own API key](security.md#models) get a request; Grok CLI, Grok Build, Antigravity (`agy`) and OpenCode get nothing, see [below](#what-solum-cannot-promise). That holds for each of their models too, such as `opencode/…` and `agy/…`, and for everything that asks a model, not only for chats. They are not in the menu there, and Quota passes them over. |
| Agents through MCP | They can read. Every tool that changes something is refused before anything is written, also into the audit log and the log of permissions. A read that needs a Memory Forest grant asks for nothing and records no prompt. The refusal does not say why. |
| The inbox for agents | It answers `503`, without a reason. You cannot leave a task either, because its text would be stored. |
| [Quick write](quick-write.md) | Works, and keeps nothing: its list gets no entry. Without "answers may use what is there", no memory goes to the model. The Mac app recognizes no speech by itself then. |
| Imports | Refused: chats, notes and captures from Reprise. A running import from Reprise is stopped and can go on later. |
| Tools of MCP servers | Off, because Solum cannot see what a tool or its server keeps. A call that waited for your yes is dropped. |
| Plugins of the app | They run, but they can make no record and change nothing in their storage, and are told no reason. An import with one is refused, and a connector looks nothing up, also not for Home. What one prints when it fails is not noted. |
| Dashboards and widgets from a chat | None, because they are saved in One DB. The model is told so, no tool for them is offered, and `solumd` refuses to add or change a widget that comes from a chat. What you add, change or remove by hand on the first screen is kept, like other things that you do yourself. |
| The Memory Forest | Gets no chats. The ones from before wait. |
| Vectors for the search by meaning | None are made or removed. New pages are found by their words. |

**What you do yourself is kept**: records, notes, quick captures, memory pages, settings, rules, saved views, connections, skills and servers for other programs, what you allow or take back, Setup, exports and backups. An export or a backup has nothing of the incognito chats, because they are not in One DB. You do these on purpose, and losing them would be worse than keeping them. A new record also gets into the word index, or the search could not find it. What you delete for good is overwritten at once, as always.

Leaving asks first and shows how many chats, messages, files and unanswered questions go. The yes is for exactly that: when another window has added something meanwhile, nothing is discarded and Solum asks again. An answer that is on its way is stopped, and nothing of it is written when it comes all the same. Every write looks at the session at the moment when it is made, in the same transaction.

## Memory and records

Answers may use what is in memory and in One DB already. Switch that off in the session, and a model gets only what you write and attach in the incognito chat, and your rules. A connected Agent Memory Forest or a memory plugin gets the words of your message when it is searched, and what it keeps of them is its own matter. Switch memory off if that is a concern.

## What is still written

For each request to a model, one row in `model_usage` and one in `sent_requests`: the time, how long it took, the model, where that runs, the tokens, the cost and how it ended, with an id that joins the two. If a limit of the model was hit, which one it was and when it resets. The kind of request is only "Incognito". There are no words, titles, names of files, sizes, reasons, error texts, words of web searches or versions of rules, also when `privacy.keepSentText` is on. Without this, the budget and the list of what left your computer would be wrong. Agents do not see these requests in `usage_status`.

Besides that, in a session:

- the row of the session itself, until you leave it,
- in the log of permissions and in the security audit, that an agent has read something through MCP: the time, the way in, the agent's own name, the name of the tool and the scope of its grant, never what it asked or got. Without it, an agent could read unseen just then. Changes that you make to what is allowed are there too, and so is that a plugin was started. When you look at the permissions for the first time, it notes what was allowed before,
- when Solum tells that a task is due or an event begins: the id of the record, its date and the moment. The message itself has no title then. Without it, it would come again,
- a counter that makes permissions for a capture from before invalid (`native_capture_policy`),
- a message that was on its way for a connection when the session began is marked as held, or as waiting again,
- that solumd is running, by the time of a small file in `recovery/`, so that the next start knows of a crash and about when it was. The log of errors gets nothing,
- the word index of records catches up when the session begins, with what was saved before,
- what goes by time still goes: entries of the list that are older than you want them, and tasks of the inbox that nobody picked up.

`packages/daemon/src/incognito.test.ts` compares every row of every table and every file of the workspace before, during and after a session, and looks for the words of the test in the raw database. It also calls every GET of the API in a session. Some of them make their table when it is not there yet, and it stays empty.

## What Solum cannot promise

- **The provider of a model** gets what you ask and keeps what it keeps. Choose a model on this computer to avoid that.
- **The programs of the models.** Claude is started with [`--no-session-persistence`](https://code.claude.com/docs/en/cli-reference), [`CLAUDE_CODE_SKIP_PROMPT_HISTORY`](https://code.claude.com/docs/en/claude-directory#plaintext-storage) and [`CLAUDE_CODE_DISABLE_AUTO_MEMORY`](https://code.claude.com/docs/en/env-vars), whatever your own environment says, so by its documentation it writes no transcript, no history of prompts and no memory. Some files of a session can still be written, such as debug logs while debug logging is on. Codex is started with [`--ephemeral`](https://learn.chatgpt.com/docs/non-interactive-mode.md), which is documented to leave no session files on the disk, and without your configuration. All of this holds for every chat, not only here. Grok [saves every run](https://docs.grok.com/build/cli/headless-scripting.md) as a session, Antigravity [lists saved conversations](https://antigravity.google/docs/cli-conversations), and OpenCode is not documented to leave no history either. None documents a switch against that, so Solum gives them nothing in an incognito session. A program that Solum learns to run later is left out as well until it has such a switch. Ollama can write its own log.
- **A model with your own API key** runs in no program, so nothing of it is kept on this computer. Solum asks OpenAI, xAI and Google not to store the request. What a company keeps all the same, such as to look for abuse, is in its own terms.
- **Memory of the computer.** The system can put the memory of a program into its swap file.
- **Backups, snapshots and other programs.** What was saved before stays where it is, and another program can watch the screen or the network.
- **A crash** can leave the temporary folder of a request behind (`solum-model-…`). For an incognito request, it has your rules, never the message.
- **The recording of the screen** waits, and goes on by itself when you leave the session, see [Recording the screen](native-capture-ingest.md#incognito-and-a-full-disk).

## For developers

The menu bar has no state of its own. It asks `GET /api/tray-status` every two seconds, which reads the same row, and while solumd does not answer it keeps showing what was on last. A click only tells the window what was asked for. The window asks solumd what is on now, and then begins the session or asks the question before leaving, by the way that the palette takes. When a click has begun no session after six seconds, such as in Setup, the window comes to the front. When the menu sees a session begin or end that the window has not seen, it wakes the window.

`GET /api/incognito` says what is on, which chats are held and how much, with a `mark`. `PUT` begins a session or changes `reads`. `DELETE` leaves it and needs the `mark`. While a session is on, `POST /api/chat` is the chat in memory (`incognito: true` in the body is not needed and does not make one outside a session); the routes of the shared Home conversation answer `409`. New code that writes by itself, or for somebody else than the user, has to call `isIncognito(db)` or `assertNotIncognito(db)` in the transaction of the write.
