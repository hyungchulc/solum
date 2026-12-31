# Solum

**Solum** is a local-first **Agent OS** desktop workspace. It keeps your notes, tasks, projects, chats, memory, meetings and screen history in one local database, and lets AI models work with them. Models run through their official command-line tools (Claude Code, Codex, Grok, Antigravity) or a local Ollama, each with its own existing login. Other agents, such as Claude Code, Codex or Grok Bot, can reach the same workspace over MCP.

Solum is built with Tauri and Node, not as a Mac-only app. Today it is developed and run on macOS, in the native Tauri window or in a browser during development. Windows and Linux builds, a web app, mobile apps and multi-user use are planned (see [Status](#status)).

---

## Screenshots

These screenshots are from the current build on `main` (7e4890d, 2026-12-29), taken in a browser with the synthetic sample workspace. Each screen is shown in English with the light theme and in Korean with the dark theme.

| Screen | English, light | Korean, dark |
| --- | --- | --- |
| Home chat and live dashboard | ![Home chat and live dashboard, English, light](screenshots/current/01-home-chat-en-light.png) | ![홈 채팅과 라이브 대시보드, 한국어, 다크](screenshots/current/01-home-chat-ko-dark.png) |
| One DB table view | ![One DB table view, English, light](screenshots/current/02-one-db-en-light.png) | ![One DB 표 보기, 한국어, 다크](screenshots/current/02-one-db-ko-dark.png) |
| Memory | ![Memory, English, light](screenshots/current/03-memory-hub-en-light.png) | ![메모리, 한국어, 다크](screenshots/current/03-memory-hub-ko-dark.png) |
| Scheduler and evals | ![Scheduler and evals, English, light](screenshots/current/04-scheduler-evals-en-light.png) | ![스케줄러와 평가, 한국어, 다크](screenshots/current/04-scheduler-evals-ko-dark.png) |
| Connections | ![Connections, English, light](screenshots/current/05-connections-reprise-en-light.png) | ![연결, 한국어, 다크](screenshots/current/05-connections-reprise-ko-dark.png) |
| Security | ![Security, English, light](screenshots/current/06-security-gate-en-light.png) | ![보안, 한국어, 다크](screenshots/current/06-security-gate-ko-dark.png) |
| Command palette | ![Command palette, English, light](screenshots/current/command-palette-en-light.png) | ![명령 팔레트, 한국어, 다크](screenshots/current/command-palette-ko-dark.png) |

---

## Features

### Chat and models

- **Chat on Home.** One conversation that goes on, saved on this computer. Answers are shown as Markdown. Attach files or drop folders into a chat. What you have not sent yet is kept in the workspace database, so it survives closing the app and is there in every window. The answer shows while it is written, with every program that reports it piece by piece, and before the first word stands what is really going on. What you stop stays there, marked as not complete. You can send the next message meanwhile: it waits in its place, can be changed or taken back, and goes out by itself when its turn comes. When the model says that it adds to the running one, both get one answer. A message that was cut off on its way comes back into the field and is not sent again by itself.
- **Older chats.** Under **Settings → Advanced → Chats** are the chats from before Home was one conversation, and those that you import. Search, read, rename, pin or delete each of them, or mark it for your Memory Forest when that takes only marked chats. They cannot be continued: Home is the one place to write in.
- **Speak a message.** Hold the microphone button below the message in Home, or the space bar while that button has the focus, and speak; a short press listens until the next one, and `Esc` cancels. The words come into the message at the cursor and wait for you to read and send them, unless you switch on **Send as soon as I let go** in Settings, General. What is spoken is only text: it approves nothing and starts nothing. Solum keeps no sound of it. The Mac app recognizes it on the Mac itself, with the same helper as recordings: it listens while you hold the button and writes the words down when you let go, once macOS allows speech recognition. The sound is in a private temporary file only for that long. Where that is not possible, such as in a language that the Mac cannot recognize by itself or in incognito, Solum says why. The speech recognition of the app window can take over, but where it cannot promise to keep the sound on this computer, nothing is heard until you allow it, and never in private mode or for a chat that stays on this computer. Not tried on an installed Mac app yet. There is no global shortcut and no cloud service of Solum's own for it ([#184](https://github.com/hyungchulc/solum/issues/184)).
- **Talk without hands.** The button beside the microphone starts a voice conversation in Home. Solum listens, sends what you said after a pause of a little more than a second, waits for the answer and listens again. It goes the way of a typed message, so models, privacy and approvals are the same, and only a button can say yes: when something waits for that, the conversation ends and says so. The microphone is off while Solum thinks. `Esc`, the button, another view, incognito, a recording, captions, an error or three minutes without a word end it. In Settings, General, you can have answers to spoken messages read aloud (off at first), with a voice and a speed of your choice and a test of the microphone. Speak to interrupt. Only voices that are on this computer are used, and without one for the language nothing is read. The limits in a loud room or beside loud speakers are in [docs/meeting-automation.md](docs/meeting-automation.md#a-conversation-without-hands-184). Tested with made-up microphones and voices only, and not on an installed Mac app yet.
- **Bring your chats along.** Import chats from the data export of ChatGPT or Claude, there or in the import window of One DB, with a preview first. They are marked as imported, and nothing comes in twice. See [docs/notes-import-export.md](docs/notes-import-export.md#chats-from-chatgpt-and-claude).
- **Web lookup.** The chat option **Look it up on the web** lets Claude or Codex search for an answer. The answer cites its sources, and the links stay with the chat.
- **Models through their CLIs.** Claude (`claude`), Codex (`codex`), Gemini (`agy`), the free models of OpenCode 2 (`opencode`, no account needed) and local Ollama models answer chat. **Auto** picks by the kind of message and how hard it is (judged alike in English, Korean and Japanese), **Quota** by what is left of each subscription and when that resets, and both can be on. A main model and others for single kinds of work each have a model, a level of thinking, a range of strength and an order of their own. Presets fill in these settings and show first what they change. The default in **Settings → Models** can be an exact version and Fast mode where the program offers them; Home and Timeline use it while nothing is chosen there, and when it is gone Solum says so and asks for another choice. Each answer says who chose its model and why. It asks a new program only after you press **Let Auto ask it** in Settings. For each free model, the app says whether OpenCode may use what you send to improve it, and asks, with **Use once** or **Don’t ask again for this model**, before one that may learn is used. Solum checks a CLI's sign-in before the first message. Grok (`grok`) and the Cursor CLI are detected but not asked yet. When a program is there twice, such as from Homebrew and from its maker, **Settings → Models** shows where each one is and in which version, and lets you choose which one Solum uses. A chosen one that is gone is not replaced by another one in silence. Opened from the Dock, Solum looks for these commands on your login shell's `PATH`, including `~/.grok/bin` and `~/.local/bin`. See [docs/research/cli-programs.md](docs/research/cli-programs.md).
- **Your own API keys, if you want.** Under **Settings → Models**, add a key for the official API of OpenAI, Anthropic, xAI or Google (Gemini), as a second way beside the CLIs. The company bills you for each use, apart from any subscription, and Solum asks for your yes to that first. **Check the key** reads which models it has, which costs nothing, and you choose the ones that you want in Solum. They then stand with your other models; Auto uses one only when you put it in its list. **Add another** keeps a second key of the same company under a name of yours, with models, usage and limits of its own. The key stays in the secure storage of this computer. These models get no tools and no web search, and only xAI reports what an answer has cost. See [Security](docs/security.md#models).
- **Several accounts of one AI program.** Under **Settings → Models → Several accounts**, add an account for Claude Code, Codex or the Grok CLI, give it a name and sign in with the program itself. For Claude Code and Codex, choose which one answers from the next message, job or task on; the conversation goes on. Solum sends nothing to Grok yet, so its accounts only wait there. For Antigravity, OpenCode and Cursor the same card says why there is only one login. Limits, usage and the list of what was sent are kept for each account, and Auto goes on to another one only when you put it into its order. Solum never reads a login, and uses no account of which it cannot be sure that it stays apart. Not tried with real accounts yet. See [docs/research/ai-accounts.md](docs/research/ai-accounts.md).
- **New model suggestions.** Settings → Models can review newly detected models and their verified facts, with **Use it**, ignore, dismiss, snooze, and show-again controls. While solumd runs, it looks once a day by itself, and within the hour after Claude Code or Codex was updated or Codex has new models in its list. What it finds is one notice in the bell, which leads to the list. It reads only lists that are free (the file that Codex keeps, the names in the help of Claude Code, OpenCode, Ollama) and asks no model. There is no look by itself in Incognito or while only models on this computer may be used. “Use it” says what it would change (your default model, or with Auto and Quota the roles with a model of that provider), changes only that, and asks first when the terms of the model need your yes. Undecided suggestions persist across restarts; only models that are currently verified and eligible are shown. Mute or resume future notices for an individual provider without changing its connection, model or routing. The optional notice setting stops detection when off. Nothing is switched automatically; packaged app verification is pending.
- **Local models in Ollama.** Settings, Models shows what is downloaded, how large it is, what it can do and what is loaded now. Get a model with real progress: Ollama tells a size only once it has begun, so Solum stops it there, shows the size and goes on after a yes. Stop a download and go on later. Before Delete asks for confirmation, Settings checks the daemon's reference counts for the model and shows which kinds of saved work still use it. If the check is incomplete or fails, deletion cannot proceed. The daemon checks the workspace's settings, saved chats, waiting messages, scheduled runs and Tasks again when the user confirms; while a delete is under way no new Solum request begins with that model. solumd looks after a download, so it goes on when the window is closed. Solum only asks an Ollama that runs already and does not install or start it. So far this was tried with a made-up Ollama only. When the chosen one is not there, Home has a button that leads to this list.
- **Without a connection.** What is on this computer goes on working: models in Ollama, memory, records, notes and search. When a chat message cannot reach the service of its model, Solum says so. What you wrote on Home then stays in the field to be sent again. With **Auto**, the next model that Auto may ask answers, but only when the message certainly did not reach the first one. **Settings → Models → When there is no connection** can have a model on this computer (in Ollama) answer instead, on Home, in Timeline, in Quick Ask and in incognito. The answer says so and why, and the model that you picked stays picked. Nothing waits on Home to be sent later by itself. Solum asks no other host whether there is a connection. See [docs/decisions.md](docs/decisions.md#without-a-connection).
- **Live dashboards.** Ask in chat for a dashboard, and Solum builds an overview of tasks, projects and events from live One DB queries. It is always the same one, except that a `#tag` narrows it. For anything of your own, ask for a widget.
- **Widgets of your own.** Say in Home what you want to see, such as “make me a widget with the bills of this month that I can check off”. The model writes a [description](docs/widgets.md) from your message alone, without seeing any of your data. Solum checks it, tells the model what is wrong, and shows the widget with your real data. Nothing is saved before you press **Add to the first screen**. “Smaller”, or **Change**, goes on from there. When Solum has no data for a wish, such as the weather, it says so and makes nothing else. A widget can have numbers, lists, check boxes, progress, a chart over days, a clock, a countdown, a text of yours, and buttons that check off a task, open the quick note or put a fixed question into the chat. It never has code or an address of the web. Checking off, adding, changing and removing have an Undo, and once a widget is there it works without a model.
- **First screen.** Solum opens on a dashboard that goes on by itself: what runs now, what today has (events, what is due, jobs that will run) beside a clock, open tasks, notices, the latest notes, connected AI and usage. The button at the bottom left opens the chat of Home beside it, which is the same conversation with the same draft. Enter sends, and Solum goes on in the whole chat. **Arrange the first screen**, at its end, moves its parts by dragging or with arrows, hides and shows them, and puts them back as they were; a hidden part loads nothing. Your widgets are moved and hidden in the same way, and there you change their name, size and number of lines, remove them, or start from a ready one: due this week, done in the last seven days, a countdown to a date, or the latest notes with a tag. **Settings → General → Default landing view** opens Home or another view first instead.
- **Morning brief.** Every morning at eight, the first screen begins with what the day has: today's events with time and place, what is due or overdue, what waits for your decision, and what finished, failed or came in since the last one. Each line opens what it is about. Mark a task as done right there, or say that something is not needed, and the brief never speaks of it again. The same thing is told once, and again only when it changes or its day comes. One notice says that the brief is there; an empty day is one line and no notice. It is made from your data without a model. If you choose one in Settings → Scheduler, it writes one to three sentences above the list, and gets only titles, times and places for that. While Home chats stay on this computer, so does this.
- **Live activity.** The inspector on Home and a compact indicator in the toolbar show chats, jobs and agent tasks while they run: the model or agent, the task, and whether it is running, waiting, done or failed. Work is grouped by the projects it names, and projects that are in progress are listed together. When nothing is running, the inspector says that no agents are currently running. “Earlier” goes back through the background work that is over, also from before a restart.
- **Workspace summary.** Open the disclosure in Home’s Live Dashboard for an on-demand, workspace-scoped snapshot of memory proposals, model notices, saved permission and layout state, task-routing history and team policy. Counts show stored state, not proof of live provider access or permission enforcement; connection verification and packaged Mac acceptance remain separate.
- **Rules.** Standing instructions for every model, for one model, or for a kind of message, with version history and a preview of what a model gets. Each answer can show which rules it used.
- **Usage.** Tokens, reported cost and daily totals per model, budget, daily and monthly limits per model and for all together, and the log of routing decisions. Claude's 5-hour and weekly limits show how much is used, when they reset and how old the value is, with a hint when one resets soon with room left and, with Quota on, whom it would ask first now. Claude Code, Codex, Gemini, Grok and Cursor are asked for their usage when the window comes to the front, each by a command of its own and never with a prompt, and so is every account that you have added to Claude Code, Codex or Grok, for itself; Grok and Cursor are asked for nothing else. Used up, signed out, a failed check and no number are four different texts. Quota goes by the newest of these numbers for Claude, Codex and Gemini alike, and for each of their accounts by its own, keeps the reserve of each, and says when a number is from earlier. The reset time is a forecast: when a later reading shows room, Auto asks that program again with the next message, and while Claude Code or Codex is at its limit, Solum looks about every ten minutes, also in the background. A notice warns once for each window (80% unless you change it, or off), and an answer that came from another model because of a limit says which limit, when it resets and who answered. Solum never buys or turns on paid extra use. The usage charts also open as a table.
- **Private mode.** Takes email addresses, phone and card numbers, Korean resident numbers, keys and passwords that it recognizes, and the names in your list out of every request to a model that does not run on this computer, and puts them back into the answer here. It can also keep every request on models of this computer. Off until you switch it on under *Settings → Privacy & Security*, where a text can be tried without sending it. It does not recognize street addresses, health or money matters, or names that are not in the list. While it is on, the toolbar says so. It works for the whole app so far, not for one project or chat.
- **What leaves your computer.** A list, under Usage, of every request to a model, every call of your tools, every answer in a messenger and every task that an agent took: when, where to, what was in it by name, and how much. Each line says whether that recipient got it, certainly did not get it, or whether nobody knows. It can be filtered, exported and deleted. The exact words are kept only if you switch that on.

### One DB

- **First view.** **Settings → General → First view of One DB** says whether it opens as a table (as it does unless you change that), a board, a gallery or a calendar, or as you used it last on this computer. Saved views stay as they were saved.
- **Task execution target.** Choose the target of a One DB task (a named delegate, Auto, this computer, or cloud) when you make it, or open an existing one to preview its current routing and explicitly save or clear the target. A target that you chose is shown on the task in the table and on the board. This changes a preference and records an audit decision; it does not dispatch a task. The app refuses stale selector changes. Actual execution and packaged-app verification remain separate.

- **Tasks through a stop and a sleep.** When Solum crashes or is quit while a Task runs, the Task shows as cut off after the next start, with one notice and a review in its record. Nothing is sent again, what it reserved still counts, and other Tasks start without waiting for it. When the computer sleeps, the time of a worker stands still. If the connection was lost by then, Solum asks once more only when it is certain that nobody got the request, and says what happened otherwise. Tried with stand-in programs, not in a real sleep of a Mac. Solum does not keep the Mac awake. See [docs/task-admission.md](docs/task-admission.md#after-a-stop-of-solum).
- **One local store.** Tasks, events, notes, projects, captures, meetings and dashboards live in one SQLite (WAL) database through Node's built-in `node:sqlite`.
- **Tasks that repeat.** In a task, choose every day, week, month or year, or every few of them, on days of the week, a day of the month, its last day or such as the second Tuesday, until a day or for a number of times, and counted from the due date or from the day it was done. The next three dates are shown before you save. Done closes one time only and the next is there at once, the earlier ones stay with their dates, and what you missed is one open task. Skip a time, stop, or change only one. In Home you can say it: *add “pay the rent” to my tasks, on the first of each month*. See [docs/blueprint.md](docs/blueprint.md).
- **Five views.** Table, Board, Gallery, Calendar and Dashboard. Saved views keep filters, sorting and grouping, and can be pinned to the sidebar. Records can link to each other and carry their own properties.
- **Who made it.** Filter or sort by **Made by** to see what came from a calendar, a plugin, an agent, a paired device, an import or yourself. **Settings → Connections → What adds records by itself** lists what can add records without you, whether it is on, and where to switch it off.
- **Notes.** A block menu (type `/`), checklists you can tick, and properties.
- **Told when it is time.** Solum tells you when a task is due and 10 minutes before an event begins, once each, in the bell and as a small message. A task or event without a time is told at nine in the morning of its day. The hour and the minutes are in Settings → General. What came due while Solum was closed or the computer slept is one message. Connected calendars and lists mostly ring by themselves, so for each of them this is off until you switch it on. It needs no model and no job, and it works while Solum is open.
- **Your other calendars.** Under **Connections → Calendars**, add a calendar by its `.ics` or `webcal:` address, or an account over CalDAV (iCloud, Fastmail, Nextcloud) with a password for apps, and choose which of its calendars Solum reads. Their events come into One DB and stay up to date, with repeating ones for a window of time. In an account, choose for each calendar whether your changes go back (title, notes, time and place), and which one takes new events. Both are off at first. Repeating events and events with guests are only read, so no server sends an invitation because of Solum, and Solum asks before it deletes one there. Tried only with a made-up server so far. See [docs/calendar.md](docs/calendar.md#writing-events).
- **Apple Notes, read only.** On a Mac, under **Connections → Apple Notes**, choose folders, search in them, and copy notes into One DB after a preview. macOS asks you first, nothing is changed in Apple Notes, and a second copy makes no duplicate. The real Notes app has not been tried yet. See [docs/apple-connections.md](docs/apple-connections.md#apple-notes).
- **Apple Contacts, look up only.** On a Mac, under **Connections → Apple Contacts**, look up somebody by name or organization and copy the right email address or phone number. Two people of the same name are both shown, with the organization and the last change. macOS asks you first. Solum changes nothing there, keeps nothing of it, and gives it to no model. The real Contacts app has not been tried yet. See [docs/apple-connections.md](docs/apple-connections.md#apple-contacts).
- **Apple Mail, look and draft.** On a Mac, under **Connections → Apple Mail**, choose mailboxes, search the sender, the subject and the newest texts, and read one mail as plain text. Write a mail and press **Put a draft into Mail**: it opens in the Mail app, and only you can send it there. macOS asks you first. Solum keeps nothing of a mail, gives none to a model, and has no way to send one. The real Mail app has not been tried yet. See [docs/apple-connections.md](docs/apple-connections.md#apple-mail).
- **Your task lists, both ways.** The same CalDAV accounts show their task lists. Choose for each one whether Solum reads it, whether your changes go back (done, title, notes, due date and priority), and which one takes new tasks. All of it is off at first. Alarms and everything else in a task stay as they are at the server, what is deleted there goes to the trash here, and Solum asks before it deletes one there. Tried only with a made-up server so far. See [docs/calendar.md](docs/calendar.md#task-lists).
- **Location, one question at a time.** On a Mac, under **Connections → Location**, let the model in Home ask where you are when a question needs it, such as “a bakery near me”. You see exactly what would go and to which model, rounded to about 1 km unless you choose otherwise, and nothing goes without your yes to that message. Solum does not follow where you are and keeps no position. It has not been tried on a real Mac yet. See [docs/apple-connections.md](docs/apple-connections.md#location).
- **Trash and history.** Deleted records go to the trash and can be restored. Earlier versions of a record can be viewed and restored.
- **Import and export.** Import an Obsidian vault, an export of a Notion workspace (HTML, or Markdown and CSV) or the workspace itself with a read-only token of yours, any folder of Markdown notes, or a Solum export, with a preview first. From Notion come the tree of pages, databases with their kinds of columns and relations, and files, and the preview names what does not. Import again later, and only what is new or has changed there comes; what you have changed in Solum stays. Export records and memory pages as Markdown in a zip file or folder. See [docs/notes-import-export.md](docs/notes-import-export.md).
- **Quick capture.** Save a note or task from anywhere in the app with a shortcut (default `Cmd/Ctrl+Shift+C`). The shortcut works while Solum is in front.
- **Tasks with several workers, and one answer.** Ask for real work in Home, and the model there proposes a Task: which worker does which part, on Claude or Codex and with which model, side by side where the parts allow it. You see every text, every destination and the budgets, and nothing starts before your yes. When the workers are done, the model that you talk to puts their results together in one answer in the same chat, in one request that you approved with the plan: what was done, what failed or is unclear, and where the results contradict each other. Below it, Solum shows from its own receipts who gave which part, and leads to the Task. When that request may not go, because you did not approve it, your settings changed or a worker used too much, Solum lists the results itself and says why. It never asks twice, also after a crash. See [docs/task-admission.md](docs/task-admission.md).
- **One conversation, whoever answers.** Change the model at any time, or let Auto choose. The next one gets the newest messages of the same conversation, a synopsis of the older ones and every correction in its order. How much goes along follows the window of the model where Codex or Ollama tells it, and a careful fixed amount where nobody does. What was said “only on this computer” goes to no other model, also not inside a synopsis.
- **One question over everything.** Ask Home, the timeline or Quick Ask in your own words. The model you chose decides what to look for and can look in notes, tasks and events, meeting transcripts, screen captures and memory in one step, within fixed limits. Solum works out dates such as “지난주 화요일”, “last Tuesday” or “先週の火曜日” itself. Under **Answer details**, each source opens the note, the second of the meeting, the capture on the timeline or the line of the memory page, and says when it was changed or deleted since. The answer also says where nothing was found and where Solum could not look, which are not the same. Quick Ask and the timeline over other apps show captures or lead to Home, where the other sources open. Memory is searched by the method set in **Settings → Memory**, also by meaning. Of two values on one page the newer one counts, with its date and the older one beside it. A page saved while Solum answers does not stop the answer; one that the answer uses is read again. A memory plugin is searched only after you allow it there, and otherwise the answer says that it was left out.
- **Projects from the chat.** Call something a project in Home, or begin work that will last, and Solum puts it in a durable project, or in the one that it belongs to already. The answer names it, with **Undo** and **Move to another project**. In One DB the project shows its Tasks with their state and results, its notes, its messages and what their answers were given, and **Go on with this in Home** writes it into the draft without sending. A project starts nothing and permits nothing. The model that answers decides; tried with stand-ins only, not with real models. See [docs/projects.md](docs/projects.md).
- **Quick write (Mac app).** Three shortcuts that work in every app, off until you turn them on in **Settings → General**: dictate at the cursor, have a model write, rewrite or answer from what you say, select or have open, or type the request instead. You see what a model wrote, and what it got, before anything is inserted. Not tried on a real Mac yet. See [Quick write](docs/quick-write.md).
- **Notes from the chat.** Write “Make a note: buy milk” (메모해줘: 우유 사기, 牛乳を買うってメモして) in the Home chat, and your words are saved at once as a note, with **Undo**. A separate current-message-only AI check confirms your direct note request. Private on-device chats are not converted into ordinary searchable notes.
- **Tasks and events from the chat, with Undo.** Ask in the Home chat to add a task or an event, or to change the status or the date of one that you name (“Mark the weekly report as done”). A small line under the answer shows exactly what was changed. **Undo** takes back just that change while the record is as the change left it. If somebody has changed it since, Solum leaves it alone and shows what differs. What an agent added after your yes has the same Undo, under Connections and in the history of the record. It needs an AI that is not kept on this computer. Nothing is deleted from the chat.
- **Menu bar and system tray.** On macOS, a monochrome menu bar icon shows whether Solum is idle, recording a meeting, or running an agent task, and whether capture is paused. On Windows, the same status and actions sit in the notification-area tray, and on Linux in the tray of a desktop that has one. The menu opens Solum, opens the timeline, pauses or resumes capture, and quits. Closing the main window hides it and leaves the icon in place. On a Linux desktop that shows no tray icons, closing it quits Solum.

### Search

- Ranked search over records.
- Ask a question about your records and get an answer that names its sources.
- Bookmarks. Bookmarked captures are never removed by cleanup.

### Memory

- **Pluggable memory behind one contract:**
  - **Memory Forest** (default): hierarchical Markdown (`01-xltm` to `05-daily`), with an approval queue for writes to upper layers.
  - **LLM Wiki**: an interlinked Markdown wiki (`index.md`, `entities/`, `topics/`, `log.md`).
  - **A folder of Markdown notes**, or **your own memory** as a [plugin](docs/memory-plugins.md).
  - **Mem0**, on a server that you run yourself, with an [example plugin](docs/memory-mem0.md). Tested only against a stand-in for the server so far.
- Connect an existing folder, start fresh, or migrate between Memory Forest and LLM Wiki. A copy between two memories is shown first: what is new, what is there already, and what gets another name.
- **Start with what you already said.** In **Settings → Memory → Earlier conversations** (Setup offers it once), choose which histories of Claude Code and Codex on this computer, or an export of ChatGPT or Claude, Solum may read. It shows how many conversations would come in, from when, and what stays out: tool output, words you name, folders of other people, and what looks like a password. Then it proposes one page for each folder. Without a model a page lists days and first words, and with one that you pick it holds decisions, preferences, facts and open work, each line with its conversation. Nothing is in the memory before you approve the page. You can stop it, it goes on after a restart, and all of it can be taken back at once. See [docs/agent-history-bootstrap.md](docs/agent-history-bootstrap.md).
- **Know a memory before you choose it.** Setup and Settings say for each one how it is searched, whether you can change its pages, whether its links and copies work, how long things stay, and whether anything leaves this computer. What Solum does not know stands there as not known, and what a plugin says of itself is marked as such. In Setup you can look at an existing folder before it is connected, or add a plugin such as Mem0. One memory is in use at a time, and the others stay as they are.
- **Set Solum up in an Agent Memory Forest.** Solum asks the questions of `forest setup` in the app and shows what would be written before it writes anything. It then brings your chats there as you answered, and shows what `forest doctor` finds. Needs [Agent Memory Forest](https://github.com/hyungchulc/agent-memory-forest) on this computer.
- **Let Solum keep that forest.** After a yes of its own, and a second one when another agent keeps it, you can add its three passes to the steps of the nightly run: the daily record, filing it, and upkeep. Each has the model that you choose, Claude or Codex, and is off until you have said yes to exactly this forest, agent, model and pass. The model works on a copy, with a few tools of Solum and nothing else. It works a few days at a time, the oldest first, and each part goes into the forest by itself, when `forest check` and `forest lint` find nothing worse than before. What does not fit into a night goes on in the next one, and the run says how many days are left. A page that makes something worse, or that somebody else has changed meanwhile, stays out, and the log names it. The run shows every page with what has changed in it. See [security](docs/security.md#the-passes-that-keep-a-forest) for what Solum enforces and what is up to the program of the model.
- **One memory for all agents, and who wrote what.** Every agent writes into the same pages. An entry shows who wrote it, and the timeline of the memory can show one author alone. Agents give their name, model and session with each proposal.
- **Take a memory change back, or really remove it.** A page shows its earlier versions, who made each change and what was different, and puts one back. When the page has changed since, both texts are shown first. Delete a page and bring it back. Remove old texts for good, of one page or all, with a list of what goes and what Solum cannot reach. For the memories that Solum keeps itself.
- **Page reader and editor** with backlinks, links between pages and daily notes. Memory also shows what its pages date over time. A page keeps its rights on the disk, and one that is read-only there is not changed.
- **Retrieval** by words, meaning, structure, or a hybrid of them, with adjustable weights.

### Meetings, captions and timeline

- **Meetings.** Record a meeting from the microphone (the sound stays on this computer). A recording becomes a record in One DB with its sound. After a normal completed Stop, the packaged Mac app can attempt on-device transcription with timed pieces and local extraction of decisions, to-dos and main points. Speech permission is requested only from the explicit button; the recording is retained if transcription fails. The working copy of the sound goes at the end, when you stop it, or at the next start after a crash; one that Solum cannot prove to be its own stays, and **Check setup** says so. Actual installed Mac Speech permission and recognition quality require hardware verification. **Settings → Privacy & Security** switches this off. You can also add a transcript by pasting it or choosing a file (plain lines, `[00:12] Ana: Hello`, WebVTT or SRT), and rename speakers.
- **Recording retention.** In **Settings → Advanced**, choose how many days to keep meeting sound. Only the sound is removed; the meeting and its transcript stay. Bookmarked meetings and meetings without a transcript keep their sound.
- **Summaries.** Summarize a meeting into decisions, to-dos and points, on this computer by default or with a model you pick. Tick the to-dos of a saved summary, and they become tasks in One DB that are part of the meeting, each once and with Undo.
- **Live captions.** Captions in the app from the microphone, or from a meeting recording that has a transcript, with translation when you ask for it. A recording and the captions share one microphone where the speech recognition of the platform can. In the Mac app it cannot, so there each opens it, and Solum says so. **Settings → General → Captions over other apps on this device** (off by default) keeps the open captions in a [small window above the app that you use](docs/native-captions.md), and makes their shortcut work in every app.
- **Meeting assistant.** In the captions view, ask for an answer to what was said last, or have Solum look for one after every pause. Answers can use your records and memory, and the web through Claude or Codex, and show their sources. With the captions over other apps, a second switch makes the answer shortcut work in every app too, and the answer shows in that window.
- **Timeline.** Captured moments in time order, with 30-second steps, a jump to a day, bookmarks and what was said. **Ask about this moment** adds the text on that screen to the draft of your question as a file, which you can take out again before you ask. **Draw to ask** lets you draw around a part of the picture first: the question then also says where that part is, and the part is cut out as a second file of the draft. Models get the text of the whole screen (up to 24 KB) and the place, not the picture. For half an hour after you close it, it opens again at the moment you had gone back to. It opens with a shortcut while Solum is in front (default `Cmd/Ctrl+Shift+Space`).
- **Reprise import.** In **Settings → Advanced**, import a Reprise library, including one encrypted by Reprise 0.6 or later with its recovery key, or a JSONL export. Screen pictures and meeting recordings can come along. Before it begins, Solum shows how many pictures and recordings there are, their size, and whether they fit on the drive. For that it needs no recovery key and opens no picture. The import runs in the background with progress and can be stopped.

Solum does not record the screen itself yet (see [Status](#status)). The timeline shows captures imported from Reprise.

### Scheduler and notices

- Scheduled jobs with time zones, a single owner per job, overlap detection, pause and resume, time until the next run, and run history. A run that did not begin on time says when it was planned and why, as far as Solum knows: Solum was not started, the computer slept, safe mode, or an earlier job. Jobs can also start when memory changes.
- **Your own jobs.** Say "every morning at 8, sort my plans for today" in Home, or press *New job* in the Scheduler: a prompt that runs at set times or once, on a model that you pick. A card shows the exact prompt, the next three times with their zone, the model, what the job reads (One DB, memory or nothing) and where the answer goes (a new note, a notice or both). Nothing is saved before your yes, and the yes counts only for what the card shows. Change, pause, run now, stop, delete and the history are in the Scheduler. A job runs only while the computer is awake and Solum runs; of the times that it missed, only the latest runs afterwards. It has no web and no tools: the model on the card gets the prompt and what the job reads, and the job writes its answer and changes nothing else.
- Built-in **Nightly Maintenance**, **Retrieval Eval** (Top-1, Top-3, Hit@5) and **Answer Eval** jobs, with a score history. Both only read, so they also run with a connected Agent Memory Forest.
- **A search score that means something.** Retrieval Eval asks your memory the same questions in every run, as a person would ask them. They come from your saved cases that have to cite a page, and from a model, once you pick one for that: it gets the text of up to 12 random pages once and writes a question for each, some in another language. A question leaves the count when its page has changed or is gone. The list shows each question with the place where its page came, so you see which ones failed.
- **Learn from bad answers.** Give a saved answer on Home a thumbs up or down, in the small row under it, with a reason if you like. **Answers rated down**, in the Scheduler above your saved cases of Answer Eval, lists them with the memory pages, the model and the rules they had. A question can be saved as a case with what a right answer must do, and Answer Eval asks it again on each run with the model that you pick, in the way Home answers: with the same searches in memory, records, meetings and screen captures, and without saving a chat. A right answer can have to cite a record as well as a page. A failed case is a notice. All of it stays in One DB; a list for observability tools is saved as JSONL only when you ask.
- **Steps of the nightly run.** Nightly Maintenance is a list of steps that you put in order by dragging them (with a finger, by the handle), with the arrow keys or with buttons. Switch a step on or off, remove it, or add one: cleanups by your retention settings, highlights from what is new in your daily notes (each line is proposed once, with its note, and at most one page of them waits for you), the two evals, a backup, a check of your Memory Forest, a pass that keeps it, or a prompt of your own for a model that you pick. Each step shows what it does, what goes in and comes out, its model, its last run with what it counted, and its log, and whether a failure ends the run. An order that cannot work is refused with the reason. A run can be watched and stopped, and *Back to the default* brings back the steps from the start.
- Developer [offline retrieval benchmark](docs/retrieval-benchmark.md) for local LongMemEval/LoCoMo-format JSON, in disposable workspaces. Scheduler and answer-scoring integration are still separate work.
- **Notices** in the bell for what is due, tasks that ended in the background, failed jobs, jobs that did not run on time, low eval scores, memory changes waiting for approval, agents that ask to read your memory, and the budget. A job that keeps failing for one reason is one notice with its start and its count, also when several jobs fail for it, and rings again only for another reason or after it had worked for a while. The installed desktop app can also show a generic operating-system notification, off by default. A click on it opens what it was about, or the list when it was about several things.

### Connections

- **Google Workspace.** Open Connections → Google Workspace for read-only account/service status. Configure an initial OAuth desktop client, select a supported service and explicitly open Google consent in the browser; check local status, disable read access or explicitly disconnect the current workspace connection. No sending or editing at Google. Client replacement and advanced Drive Picker configuration, real-account and packaged validation are separate.

- **MCP server.** A JSON-RPC 2.0 endpoint (`POST http://127.0.0.1:47821/mcp`) and `solum-mcp` over stdio, so other agents can search and read records, the timeline, meetings and usage, and list jobs. **Memory pages need a yes for each agent:** the first time one asks, a notice leads you to **Memory Forest access** in Security, where you choose all pages, some layers, folders or tags out of those in your memory, and whether it may also propose changes. You can switch it off and on again without choosing anew. Until then it reads no page, also when it was connected before Solum asked for this. You can take the yes back there, and the next read is refused. An agent with a part of the pages is told when that part cannot be searched, and gets the newest entries of it when it asks for some. Adding a record, running a job or changing how Solum looks waits for your yes, which shows exactly what it is. You can allow it this once or not at all, because Solum cannot check who an agent is. A question waits an hour, or until the evening or a day if you choose that, also through a restart. One that you do not answer in time changes nothing and is listed for a day, so that you can let the agent ask again ([permissions](docs/permissions.md#changes-of-agents-over-mcp)). Memory writes and most settings stay with you. It answers MCP revision 2026-07-28 request bodies (`server/discover` and per-request `_meta` protocol version and client capabilities, with `tools`, `resources` and `prompts`) over both transports, validates the Streamable HTTP headers (`MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name`) for modern requests, and stays compatible with the older `initialize` handshake revisions 2025-06-18, 2025-03-26 and 2024-11-05. Solum's own MCP client (server checks and chat tools) also speaks 2026-07-28: it probes with `server/discover`, sends the per-request `_meta` and HTTP headers (including a Base64 `Mcp-Name` when a name is not safe ASCII, and `Mcp-Param-*` headers for tool parameters a server annotates with `x-mcp-header`, leaving out tool definitions whose annotation breaks the 2026-07-28 rules), uses no session, and falls back to the `initialize` handshake for legacy servers (2025-06-18, 2025-03-26 and 2024-11-05). It remembers what each added server speaks and asks again when that is not right any more, but goes back to the older handshake only when you press **Look again**. The client can list and read a server's resources, resource templates and prompts with bounded payloads (at most 200 items per list and 100,000 characters per read or prompt), though Solum only counts the resources and prompts of outside servers in the check so far. A server that asks something back (a multi-round-trip request) gets no answer, and the call ends with an error that says so. Multi-round-trip requests are still not implemented, so this is partial 2026-07-28 support.
- **Agents on this computer.** Connections adds Solum to Claude Code and Codex with one press, after it has shown the exact command, and takes it out again. Any other agent gets a command, or lines for a JSON file, to copy. Each has a key of its own, so its permission, its questions and what it has added are its own, and you can take back one alone: it is refused from its next request on, also while it runs. This works with the packaged app, after it was moved or updated and while it is closed, and the page shows when each was last there. No key is in a command, a settings file or a backup. Tested with stand-ins for both programs. Not on Windows yet. See [docs/security.md](docs/security.md#agents-on-this-computer).
- **News for connected agents.** An agent that speaks MCP 2026-07-28 can wait on one open stream (`subscriptions/listen`, over HTTP and stdio) and hears within about a second which memory pages have changed, and when the list of pages has, whoever changed them: you, a job or another program. It hears only the address of a page, never what is in it. The stream ends when you switch off access for agents or connect another memory. A connected Agent Memory Forest and older clients have no such stream, and Solum's own client does not listen to other servers yet.
- **Inbox for agents in the cloud.** Leave a task for Pickle, Muse or another agent that cannot reach your computer. The agent looks into the inbox by itself about every 5 minutes, takes the task, says how it goes and leaves its answer. Each agent has a token of its own that you can revoke, and its card says only what is known of it: whether it has come, taken a task and answered one. **Send the test task** tries that out. Solum writes the text to paste into Pickle or Muse, in the language of the app. The inbox is on a port of its own with nothing else of Solum on it, and off until you open it. What you have opened opens again when Solum starts, until you close it; after a restored backup it waits for you. Nothing public opens without a yes to that exact address. One button gives it a public address with Tailscale Funnel, after a yes, and a separate one tries whether that address reaches your computer. Tested with made-up agents and a made-up Tailscale, not with a real Pickle, Muse or Tailscale account yet. See [docs/integrations/agent-inbox.md](docs/integrations/agent-inbox.md).
- **Your own devices.** Let a phone or another device of yours in with a QR code that is good once, a number to compare and a yes on the computer. It can write quick notes, see what is due today and in the next two weeks, check tasks off and send photos and files, whichever you allow and with a switch for each, over a private address such as from Tailscale Serve. A photo comes without the place where it was taken, unless you want to keep that. Each device is listed with its last use and can be cut off at once. Off by default. There is no phone app yet, so for now this is for programs of your own. See [Your phone and other devices](docs/devices.md).
- **Agent services.** Connections lists Grok Bot (with an optional Tailscale SSH VM bridge) and a generic MCP/webhook agent. The *Check an MCP server* card does a read-only `server/discover` or `initialize` handshake plus `tools/list` with an HTTP MCP endpoint, and counts its resources and prompts. The Tailscale bridge has one saved switch in **Connections**, which shows the bridge address and when the last request with the port of the bridge came in. That is a hint and no proof of who asked, and the switch neither starts nor stops the tunnel itself.
- **Your own tools in the chat.** Add MCP servers by address or command under **Connections → Tools for the chat**, and choose tool by tool whether a model may use it. Each call is shown with its exact input and waits for your yes: **Allow once**, **Do not allow**, or **Always allow this tool…**, which says first what that means when the tool can change something or reaches outside. For a tool that acts, that standing yes covers only that exact call under the same message; another input or another message asks again. The model that chooses the calls sees what you wrote and what the tools said, never your notes, files or memory. In a meeting, the assistant can use the tools that change nothing, for what was just said. A server that wants a sign-in (OAuth) gets one in your browser, after Solum has shown you where that leads. An access token of your own still works.
- **Extensions.** Install an MCP server once under **Connections → Extensions**, and Claude Code, Codex, Cursor, Grok, Gemini CLI, Antigravity and OpenCode on this computer have it, and the chat of Solum too. Search the official MCP Registry or paste an address, an npm package or a command. Solum shows every line that would change in each settings file and writes only after your yes, keeps a copy of the file from before, never changes an entry that is not its own, and tells you when somebody else changed one. Secrets are written nowhere: a CLI gets the name of a variable, and Antigravity, which has no documented way for that, gets no server with a secret. Servers that a CLI has already can be taken into the list.
- **Skills for every CLI.** Under **Connections → Extensions → Skills**, give the address of a public repository on GitHub, of a folder in it or of a `SKILL.md`, or a folder on this computer. Solum shows the whole `SKILL.md`, every file with its size, the programs in it, the rights that it asks for and the exact commit, and writes exactly that only after your yes. It uses the fewest folders that reach your CLIs: `~/.agents/skills` for Codex, Cursor, Grok, Gemini CLI, Antigravity and OpenCode (or `$GEMINI_CLI_HOME/.agents/skills` when Gemini CLI has its own home), and `~/.claude/skills` for Claude Code, which Cursor, Grok and OpenCode read too. A folder that somebody else has made or changed is replaced or removed only when you allow it, and a copy is kept. Skills that a CLI has already can be taken into the list, and Solum looks for an update when you ask and shows what is new first. Solum's own chat does not use skills yet.
- **Messaging channels.** Solum answers in chats of yours on **iMessage**, through [BlueBubbles Server](https://bluebubbles.app) on a Mac, on **Telegram**, through a bot of your own, or on **Slack**, through an app of your own and Socket Mode. Messages are treated as untrusted and can only be answered. See [docs/channels.md](docs/channels.md). The Slack part was tested only against a made-up Slack so far. WhatsApp is not there yet.

- **App plugins.** Add commands to the command palette, panels that Solum draws, and jobs that run every hour or every day, from a folder on this computer. The app shows what a plugin is, which files it has and what it may do, and nothing runs before your yes. Each one runs in a process of its own, and a change of its files switches it off. Its jobs need a permission of their own, are in the Scheduler, and stop with the plugin. Solum tries out what Node.js keeps a plugin from and runs none when that is not enough. Node.js 22 and 24 do not keep it from the network, which the app says before your yes, so add only what you trust. See [docs/plugins.md](docs/plugins.md) for how to make one. More kinds of plugins are open in [#194](https://github.com/hyungchulc/solum/issues/194).

### Settings, language and data

- **First launch.** A new workspace opens Setup by itself. It looks for Claude, Codex, Grok, Gemini (`agy`), Cursor, OpenCode and Ollama, asks an installed Claude, Codex, Grok or Gemini whether it is signed in, and chooses that one beforehand, or Auto when there are more. You can pick another one before you finish. When there is none, a button each for Claude Code, Codex, the Antigravity CLI (Gemini) and OpenCode fetches it from its maker on a Mac, checks its signature, and goes on to its sign-in in your browser. OpenCode needs none. Grok can be fetched too, and Cursor has a link, although Solum sends nothing to these two yet. Nothing is fetched before you press that, and the installation belongs to the workspace that began it. Each CLI keeps its own login. Solum never reads a CLI token. Setup does not offer a Grok Bot connection, and it does not show this Solum’s address as one to use. Pickle and Muse count as connected only when that inbox place has an active token and has been seen; a place alone is shown as configured. Setup also lets you pick one memory system. It asks for no permission: your computer asks for each one when you first use what needs it, and Settings → Privacy & Security shows them. Sharing anonymous usage is off unless you switch it on there. That switch is a stored preference: it does not authorize collection, and this version still sends nothing. After you finish, Setup stays closed until you open it again or reset settings.
- **Sidebar presets** in Settings → Appearance: Default, Minimal and Focused apply to the actual navigation and are saved per workspace. Settings and usage remain in the footer. **Export** saves the layout as a file, and **Import** puts one from a file in its place once you confirm it. Presets of the dashboard are not in the app yet.
- **Settings** window with General, Appearance, Models, Memory, Connections, Scheduler, Privacy & Security, Usage and Advanced. Open it from the sidebar **Settings** row or with `Cmd/Ctrl+,`. **Advanced → Run setup again** opens the Setup Wizard.
- **Launch at login.** In the installed Mac app, Settings → General can open Solum when you log in (macOS 13 or later). The switch shows what macOS says, also after a change in System Settings, and is not part of a backup or writable by an agent. Not checked on a real Mac yet.
- **Languages.** English, Korean, Japanese, Simplified and Traditional Chinese, Spanish, Brazilian Portuguese, French and German, picked in Settings or from the system language. All but English and Korean are machine translated, and no native speaker has read them yet; a text that a language lacks is shown in English.
- **Command palette** (`Cmd/Ctrl+K`) to go to any view, record or memory page and run commands.
- **Your own sidebar.** In **Settings → Appearance → Sidebar**, hide and show pages, drag them or move them with arrows, make sections, and add a saved view, a record, a memory page, a job, a settings tab, a command or a web link. You can also make a new view of One DB there, which goes into the sidebar at once, and give any item another name. A click on the heading of a section in the sidebar folds it. It is kept with the workspace, and a built-in layout puts it back.
- **Backups.** Make, check, schedule and restore workspace backups, and encrypt new ones with a passphrase if you want (off by default). Encrypted ones are in the [age](https://age-encryption.org) format, so they also open without Solum. A restore never allows more than the workspace did before it: what you have switched off or narrowed since the backup stays so, and the Backups panel names each such setting and MCP server, and says for how many chats and saved test questions that holds. See [docs/backups.md](docs/backups.md).
- **After a crash of the app.** The packaged app's background service ends with it, also after a force quit, and the next start waits for it. If an earlier one is still running, the window says since when and offers to end it, only when it is proved to be this app's. A start says what it is doing, shows how far a restore is, goes on where one was cut off, and can cancel it. Not tried in the installed Mac app yet. See [docs/recovery.md](docs/recovery.md).
- **Device sync (not available in this build).** The underlying encrypted folder prototype is retained for development, but product sync is disabled pending workspace and canonical-conversation privacy validation. No background sync runs.
- **Export everything.** Take out all of a workspace in open formats: Markdown for notes, chats, memory pages and meetings, JSON for everything else, and your files as they are, with a list of checksums. See [docs/notes-import-export.md](docs/notes-import-export.md#everything).
- **Prepare to remove Solum.** See every place where Solum has stored something, and get a plan for moving what you choose to the trash. Solum deletes none of its own data itself. What it has put into the settings of Claude Code, Codex, Cursor and the others, MCP servers and skills, is shown in one list, and one button takes all of it out. See [docs/removing-solum.md](docs/removing-solum.md).
- **Storage.** Storage overview and cleanup of old captures. A file or folder that you put into a chat goes with that chat, and one that you never sent after 30 days. On a Mac, old capture pictures can also be made half the size every night (`advanced.shrinkCapturePicturesDays`).
- **When the disk gets full.** One notice says so, with what Solum itself uses by kind. Below 2 GB, Solum stops what can wait (captures, new recordings, scheduled backups, indexes), goes on by itself once there is room, and names the gap in the Timeline. A backup or restore that does not fit is refused before the first byte, with both numbers: [when the disk is full](docs/recovery.md#when-the-disk-is-full).
- **Help.** A help button in every view and every Settings tab explains it in a few sentences, in the language of the app. `?` opens the list of all keyboard shortcuts, with those that you changed.
- **Report a problem.** Write what happened, choose what goes along, read the whole report, and save or copy it. Solum never sends it. See [Reporting a problem](#reporting-a-problem).
- **Setup health.** `solum doctor` and Settings → Advanced → Setup health check the setup without changing anything.
- **Offline notice.** When the browser reports that it is offline, a notice at the top of the content area says that local models, memory, records and notes keep working, and that network models and web search need a connection. It follows the browser's own online status (`navigator.onLine`), not a test of whether the internet is reachable.

### Security

- **What command-line programs may do.** For each installed program, choose how Solum starts it when you write in the chat: **Manual** (the default: no tools, it only writes an answer), **Auto (approve for me)** (its own tools, and it checks itself what is safe) or **Bypass permissions** (its own tools without any question, after a warning that names the version). Only what the help of your installed version lists can be chosen, so check the program first. An update of the program puts it back to Manual. Jobs, messengers, meetings, incognito, private mode and answers with the web or your tools always stay in Manual. The answer says how it ran, and taking it back stops what is running. Tried with stand-ins so far, not with the real programs. See [docs/security.md](docs/security.md#when-a-program-may-use-its-own-tools).

- **Privacy at a glance.** A summary in **Settings → Privacy & Security** of what is on this computer, what can leave it and why, and how long things are kept, as it is at that moment. Each line leads to the screen that controls it. It can be copied or saved as Markdown for an IT reviewer, and holds only numbers, switches and fixed sentences: no title, path or name.
- **What you have allowed.** The Security view lists everything that may act or reach beyond the workspace: MCP servers and each of their tools, other agents over MCP, the inbox for agents in the cloud and each agent with a token, your paired devices, connected messengers, memory folders and plugins, a connected Memory Forest, the models that get your messages by default, screen capture, scheduled backups and system notifications. Each has what it may do in plain words, since when, and its last use where Solum records that. **Take back** counts at once, also for a tool call that is under way, and **Take everything back** shows the whole list first and takes back only what was on it with the revision that was shown; what changed since is named and left alone. A record says by name, without contents, what was allowed, refused, taken back and used. See [docs/permissions.md](docs/permissions.md).
- **Provenance Execution Gate.** Only `user_direct` requests or target-bound `approved_plan` requests can authorize outbound or mutating actions. Content from `web`, `mail`, `message`, `notification`, `ocr`, `file`, `tool_output` and external `agent_service` calls is untrusted data.
- **Privacy exclusions.** `Exclude App` and `Exclude Notifications` rules filter sensitive content before it is stored.
- **Incognito.** Switch it on for all of Solum in Settings → Privacy & Security or in the command palette. Chats and their files are only in the memory of `solumd` and are discarded when you leave, with a count of what went; the shared conversation stays as it was. In a session, capture and recordings are refused, and jobs, messengers, calendars, imports, changes by agents and plugins, Task proposals, meeting completion and home summaries wait. Grok, Gemini and other programs that can keep a history of their own get nothing. What you save yourself is kept, and so are the time, the model, the tokens and the cost of each request. Models can be kept away from your memory and records, too. See [docs/incognito.md](docs/incognito.md).
- The daemon listens on loopback only, also for the inbox for agents and for your devices, refuses requests from other websites, and keeps the database private to your account. See [docs/security.md](docs/security.md).
- **Keys and passwords in captures.** What looks like a key or a password is taken out of the text of a capture before it is stored, and each capture says how many there were. It is on by default, and Settings → Privacy & Security can switch it off. It knows common formats and labels such as `password:`, so it cannot find every secret, and it does not look at pictures. A second switch leaves out captures whole while a password field is active; it counts once Solum records the screen itself.

---

## Status

**In progress** (selected open pull requests, as of December 2026; not an exhaustive list):

- Optional encrypted local vault for the database and attachments ([#104](https://github.com/hyungchulc/solum/pull/104), [#16](https://github.com/hyungchulc/solum/issues/16))
- Native global quick capture window ([#121](https://github.com/hyungchulc/solum/pull/121), [#65](https://github.com/hyungchulc/solum/issues/65))
- Native screen capture on macOS ([#29](https://github.com/hyungchulc/solum/pull/29), [#32](https://github.com/hyungchulc/solum/pull/32), [#11](https://github.com/hyungchulc/solum/issues/11)) and macOS packaging ([#145](https://github.com/hyungchulc/solum/pull/145), [#20](https://github.com/hyungchulc/solum/issues/20))
- MCP client sign-in with OAuth ([#207](https://github.com/hyungchulc/solum/pull/207), [#164](https://github.com/hyungchulc/solum/issues/164))
- Optional passphrase-encrypted backups ([#208](https://github.com/hyungchulc/solum/pull/208), [#166](https://github.com/hyungchulc/solum/issues/166))
- Refreshed README screenshots from current `main` ([#202](https://github.com/hyungchulc/solum/pull/202))

The complete list is the pull request list on GitHub.

**On a Mac only, today.** On Windows and Linux, Solum is run from its source, and these are not there:

- The packaged app that starts its own `solumd`.
- Speech recognized by the system itself, for transcripts of meeting recordings and for spoken messages. Spoken messages and captions there need the speech recognition of the app window or browser. It can be missing, or send the sound to its maker, and Solum asks before that.
- Quick write, and the timeline above other apps.
- Apple Notes, Contacts and Mail, and the location.
- Launch at login, fetching the AI programs in Setup, and making old capture pictures smaller.

Capture of the screen is on no system yet. It is being built for the Mac first. A recording uses only the microphone, and whether that works in the native window on Windows and Linux has not been tried.

**Partly done.** These work inside the app, but the parts that live outside it are missing: a window over other apps, a global shortcut that works while another app is in front, system audio, or automatic meeting detection. The captions have such a window and shortcuts now, which are not yet tried on a Mac.

- Timeline overlay ([#12](https://github.com/hyungchulc/solum/issues/12))
- Meeting recording, transcription and summary ([#13](https://github.com/hyungchulc/solum/issues/13))
- Live translated captions overlay ([#14](https://github.com/hyungchulc/solum/issues/14))
- Live meeting assistant overlay ([#15](https://github.com/hyungchulc/solum/issues/15))
- Global quick capture ([#65](https://github.com/hyungchulc/solum/issues/65))

Other open issues have a first slice on `main`:

- Crash recovery ([#190](https://github.com/hyungchulc/solum/issues/190)): unsent chat drafts are kept for each workspace in the app window's local storage after the app closes. After a crash the app names what was cut off, and Settings has safe mode and the crash log ([#724](https://github.com/hyungchulc/solum/issues/724)). The background service no longer outlives the app ([#725](https://github.com/hyungchulc/solum/issues/725)), and a long start is given up only when it goes silent ([#726](https://github.com/hyungchulc/solum/issues/726)).
- Offline mode ([#191](https://github.com/hyungchulc/solum/issues/191)): a notice, shown when the browser reports offline, says what still works without a network connection and what needs one.
- Sync between your own devices ([#189](https://github.com/hyungchulc/solum/issues/189)): encrypted folder prototype, currently disabled pending authorization, record-origin and canonical-conversation privacy work.
- Accessibility pass ([#192](https://github.com/hyungchulc/solum/issues/192)): the usage charts open as a table.

**Planned:**

- Skills in Solum's own chat ([#183](https://github.com/hyungchulc/solum/issues/183))
- More kinds of workers for Tasks ([#486](https://github.com/hyungchulc/solum/issues/486)): only Claude and Codex so far, each with your message and its own part, not with the result of another worker, your records or a model on this computer. Every Task needs its own yes. Not tried with real accounts yet.
- Handing work to external agent services over MCP ([#18](https://github.com/hyungchulc/solum/issues/18)). Their tools can already be used in the chat, and there is an inbox where Pickle, Muse and agents of your own can take tasks. Its cards say how far each agent has got, and a test task shows whether an answer comes back. Not tried with a real account yet.
- Update checks and automatic updates ([#134](https://github.com/hyungchulc/solum/issues/134))
- Writing repeating events and events with guests back to a calendar, and Apple Calendar and Google Calendar as such ([#143](https://github.com/hyungchulc/solum/issues/143))
- Tasks both ways with Apple Reminders, Google Tasks and Microsoft To Do ([#144](https://github.com/hyungchulc/solum/issues/144))
- Windows and Linux desktop builds ([#156](https://github.com/hyungchulc/solum/issues/156)). For capture, meetings and speech there, the [research](docs/research/windows-linux-capture.md) recommends all three for Windows 11, and meetings and speech without capture for Linux ([#763](https://github.com/hyungchulc/solum/issues/763))
- Web app ([#157](https://github.com/hyungchulc/solum/issues/157))
- iOS and Android apps. Solum can already pair devices for them, and the [research](docs/research/mobile.md) recommends one app with React Native and Expo ([#158](https://github.com/hyungchulc/solum/issues/158))
- Team and enterprise use. The [research](docs/research/multi-user.md) recommends one central server for each company, with an access list on every entry ([#159](https://github.com/hyungchulc/solum/issues/159)). The [access control](docs/team-access.md) for that is in the core with tests, and nothing uses it yet
- A backend for opt-in usage and crash reports, licenses and company inquiries. The [research](docs/research/backend.md) recommends a small Cloudflare Worker with its own database in the EU ([#172](https://github.com/hyungchulc/solum/issues/172)). Solum sends nothing today
- Apple's on-device model ([#515](https://github.com/hyungchulc/solum/issues/515)), and your own API keys in Setup, with tools and with web search ([#516](https://github.com/hyungchulc/solum/issues/516))
- More languages ([#31](https://github.com/hyungchulc/solum/issues/31))

The full plan is in [docs/ROADMAP.md](docs/ROADMAP.md).

---

## Architecture

```mermaid
flowchart LR
  UI["apps/desktop<br/>React 19 + Vite + Tauri v2 shell<br/>Dashboard · Home · Search · One DB · Memory · Meetings · Scheduler · Rules · Connections · Usage · Security"]

  subgraph daemon["packages/daemon — solumd (127.0.0.1:47821)"]
    REST["REST /api/*"]
    MCP["MCP JSON-RPC /mcp + stdio"]
    Inbox["Inbox for agents (127.0.0.1:47823, off at first)"]
  end

  subgraph core["packages/core — @solum/core"]
    Gate["Provenance Execution Gate<br/>+ pre-ingest exclusions"]
    DB[("One DB — node:sqlite WAL")]
    Mem["MemoryHub<br/>Memory Forest · LLM Wiki · plugins"]
    Sched["Scheduler · nightly maintenance · evals"]
    Models["Model router + rules"]
    Meetings["Meetings · captions · timeline"]
    Capture["Reprise import / capture boundary"]
    Channels["Channels<br/>iMessage · Telegram · Slack"]
  end

  CLIs["Installed official CLIs · Ollama"]
  Agents["External agents<br/>Grok Bot · Claude Code · Codex · generic MCP"]
  Messengers["iMessage (BlueBubbles) · Telegram · Slack"]

  UI -->|"fetch"| REST
  Agents -->|"MCP"| MCP
  Cloud["Agents in the cloud<br/>Pickle · Muse"] -->|"your public address, a token each"| Inbox
  Inbox --> DB
  REST --> Gate
  MCP --> Gate
  Gate --> DB
  REST --> Mem
  REST --> Sched
  REST --> Models
  REST --> Meetings
  REST --> Capture
  REST --> Channels
  Mem --> DB
  Meetings --> DB
  Capture --> DB
  Models --> CLIs
  Channels --> Messengers
```

`apps/desktop` is a thin React client. `solumd` owns all state in the local One DB and exposes it to the app over loopback REST and to agents over MCP. `@solum/core` holds the memory, retrieval, scheduler, rules, model-routing, meetings, security and capture logic as plain Node libraries. Everything that comes from outside is tagged with its provenance and must pass the execution gate before it can cause an action. See [Architecture & Owner Decisions](docs/decisions.md) and [Security Boundaries](docs/security.md).

---

## Quick Start

### Prerequisites

- **Node.js >= 22.13** (tested on Node 24)
- **pnpm >= 10**
- For models: the Claude Code, Codex, Grok or Gemini CLI, signed in, OpenCode 2, Ollama, or an API key of your own. Without them, your notes, search and live dashboards still work (**Solum Local**), but the chat cannot answer questions. It says so and has a button that connects an AI.
- *(Optional, for native desktop builds)* **Rust + Tauri v2** system prerequisites

### Install and run in a browser

```bash
git clone https://github.com/hyungchulc/solum.git
cd solum
pnpm install --frozen-lockfile
pnpm build
pnpm dev
```

Open `http://127.0.0.1:1420` in your browser. `pnpm dev` starts the local daemon `solumd` on `http://127.0.0.1:47821` and the UI. Workspace data is stored in `~/.solum` (override with `SOLUM_WORKSPACE_DIR`, and the port with `SOLUM_PORT`).

Run `pnpm build` before `pnpm typecheck`: the daemon's type check reads the built `@solum/core` types. The root workspace is the desktop, core and daemon. The independent [website workspace](apps/website/README.md) keeps its own lockfile and has its own frozen install/build/typecheck/test, also required by CI.

### Run as a native desktop app (Tauri v2)

**Packaged desktop workspace access uses the bundled, authenticated native daemon (#20).** The app starts only its own verified bundled runtime, requires authenticated health before opening the workspace, and fails closed rather than adopting an unrelated listener. The explicit development workflow above remains available. Installed-app validation is tracked in the release checklist.

The Tauri CLI is not one of the packages that `pnpm install` brings ([#20](https://github.com/hyungchulc/solum/issues/20)), so `pnpm tauri:dev` and `pnpm tauri:build` need a `tauri` command on your PATH. Without one, run a pinned version once from the folder of the app. On a Mac this has built a debug app:

```bash
cd apps/desktop
pnpm dlx @tauri-apps/cli@2.13.1 build --debug --bundles app
```

On Linux on x64, `pnpm build:linux:local` makes a folder with the app, its Node and its `solumd`. There is no installer yet. See [docs/daemon-packaging.md](docs/daemon-packaging.md#linux).

The native window uses a separately running `solumd`. A packaged app that starts the daemon itself is still in progress ([#20](https://github.com/hyungchulc/solum/issues/20), [docs/daemon-packaging.md](docs/daemon-packaging.md)).

The native app also places a menu bar icon on macOS and a system tray icon on Windows and Linux. Click the icon for the status and the quick actions. Closing the window does not quit Solum while that icon is present; use **Quit Solum** in the menu. Browser development has no menu bar or tray icon. Live status and pause or resume use the development daemon in a debug build. A packaged release does not contact an unverified local service, so those actions stay unavailable until the authenticated daemon connection exists.

### Connect an MCP client

In the app: Connections → **Agents on this computer**. That is the only way in for the packaged app.

When you run Solum from the sources, you can also point your MCP client at its local endpoint:

```json
{
  "mcpServers": {
    "solum": {
      "url": "http://127.0.0.1:47821/mcp"
    }
  }
}
```

Or over stdio:

```bash
node packages/daemon/dist/mcpStdio.js
```

---

## System notifications

The installed Tauri desktop app can optionally show an operating-system notification when new notices arrive while Solum is open. In Settings → General, enable **System notifications on this device** and grant permission if requested. This is off by default and device-local (not included in database backups or writable through an agent's settings API). The OS sees only a generic message, never the notice's job, memory path, author, cost, or summary. Existing notices and notices accumulated before enabling are still in the bell, not sent to the OS. Clicking the system notification brings Solum to the front and opens the notices list, where the notice leads to its own view; the notification itself still carries no notice content. Browser-only development mode has no system-notification switch. Delivery depends on installed-app and operating-system permission settings; the in-app bell always works independently.

## Troubleshooting: `solum doctor`

After building, run `node packages/daemon/dist/solum.js doctor` (or `solum doctor` when the daemon package's CLI is installed). It checks Node, workspace access and database file modes, loopback port availability, where each AI program is and in which version, supported CLI sign-in status, connected memory folder/manifest reachability, scheduler settings, the configured local Ollama inventory, and whether an interrupted transcription has left copies of meeting sound. Use `--json` for a versioned machine-readable report; warnings alone exit 0, failures exit 1. Set `SOLUM_WORKSPACE_DIR` or `SOLUM_PORT` to inspect a non-default setup.

When the daemon is running, open Settings → Advanced → **Setup health** and choose **Check setup**. The same redacted diagnostics are returned by `GET /api/doctor` (requires `X-Solum-Request: 1`), with daemon reachability and the current memory adapter registration checked instead of probing a port that is already in use, and with the whole paths of the AI programs beside the report, so that the app can show them. The panel does not run checks automatically; warnings are not failures. An unreachable daemon can be diagnosed with the offline CLI above.

The report omits user/provider output, and of paths it has only the folder of a program when every computer can have that one, such as `~/.local/bin`; `--full` adds the workspace path and the whole paths of the programs, so review before sharing. It does not initialize or repair the workspace, change settings, open memory pages, load plugin code, call a model or sign in. It asks installed CLIs for their version, and supported ones for their existing sign-in status (output discarded), and only probes local Ollama model inventory when embeddings are configured. SQLite may maintain its normal temporary sidecars for a read-only connection. A manifest check does not verify plugin runtime health; use Memory settings for that. An occupied port may simply mean Solum is already running.

### Reporting a problem

**Help → Report a problem** (also in the command palette and in Settings → Privacy & Security) makes a text for whoever helps you. It can hold the versions of Solum, Node.js and SQLite, the kind of system, the result of `solum doctor` with the versions of the AI programs and the usual folders they are in, how many records and chats there are, the switches and choices in Settings, and which kinds of jobs failed. It holds no names, titles, paths, addresses, model output or error messages; of settings that you typed it says only whether they are changed. What you write yourself goes in unchanged. Solum shows the exact text first and then saves or copies the same text. It cannot send it. The report needs a running daemon; without one, use `solum doctor`.

## Testing & Verification

```bash
pnpm build
pnpm typecheck
pnpm test
```

---

## Documentation

- [Product Design](docs/design.md)
- [Widgets of your own: the format](docs/widgets.md)
- [Design System](docs/design-system.md)
- [Internationalization and translation](docs/i18n.md)
- [Engineering Blueprint](docs/blueprint.md)
- [Architecture & Owner Decisions](docs/decisions.md)
- [Memory Plugins](docs/memory-plugins.md)
- [Mem0 as the Memory](docs/memory-mem0.md)
- [Messaging Channels](docs/channels.md)
- [Inbox for Agents in the Cloud](docs/integrations/agent-inbox.md)
- [Your Phone and Other Devices](docs/devices.md)
- [Backup and Restore](docs/backups.md)
- [Sync between Your Own Devices](docs/sync.md)
- [Crash Recovery and Safe Mode](docs/recovery.md)
- [Import and Export](docs/notes-import-export.md)
- [Removing Solum](docs/removing-solum.md)
- [Native Packaging](docs/daemon-packaging.md)
- [Packaged App Verification](docs/packaged-verification.md)
- [Speed and Its Budgets](docs/performance.md)
- [Security Boundaries](docs/security.md)
- [Incognito](docs/incognito.md)
- [Quick Write](docs/quick-write.md)
- [Roadmap](docs/ROADMAP.md)
- [Release Checklist](docs/release-checklist.md)
- [Contributing](CONTRIBUTING.md)

## License

Solum is proprietary software, not open source.

- **Personal self-build (free):** Where the source is made available by the owner, individuals may build Solum themselves and use their self-built copy free of charge for personal, non-commercial purposes.
- **Official builds and updates:** Prebuilt, signed, packaged, or auto-updating official installers distributed by the owner are not granted free under the source terms and may be offered separately (free or paid).
- **Companies and organizations:** Any use by or on behalf of a company or other organization (including work use by employees or contractors) requires a separate prior written license from the owner, regardless of whether Solum is built from source or installed from an official build. Contact [@hyungchulc](https://github.com/hyungchulc).
- **No unauthorized resale or redistribution:** Selling, reselling, rebranding, repackaging, redistributing (including unchanged copies, modified copies/builds, or paid/free bundles), or hosting Solum as a service without prior written permission is prohibited.
- **GitHub and third-party rights:** The repository is public on GitHub; GitHub Terms of Service platform rights (such as viewing and forking on GitHub) apply only on GitHub, and included third-party component licenses remain respected.

See [LICENSE](LICENSE) for the full terms.
