# Tasks: work that Solum has done

Ask for real work in Home, or press **Do it** in a task of One DB, and Solum has it done. One or several programs work on it in
the background, and what comes of it is in the chat and in the task. This page says how that goes and what holds for it. Why it is
like this is in [decisions.md](decisions.md#work-that-is-given-in-the-chat-2027-01-02).

| Part | Where |
| --- | --- |
| Whether a message asks for work, and the plan | `considerTask` in `packages/daemon/src/homeReadTools.ts`, rules in `homeTaskPlanner.ts`, form in `packages/core/src/scheduler/taskPlanner.ts` |
| Who does which part | `packages/daemon/src/workerFit.ts` |
| What was ordered, and its record | `packages/core/src/scheduler/taskAdmission.ts` |
| The workers | `taskDispatch.ts`, and what each of them gets in `taskModelAdapter.ts` |
| Start, stop, run again, state | `packages/daemon/src/taskLifecycle.ts` |
| The answer in the chat | `packages/daemon/src/taskAnswers.ts`, `packages/core/src/scheduler/taskAnswer.ts` |
| What the record keeps, and when it is done | `packages/core/src/scheduler/homeTaskClose.ts` |
| **Do it** | `packages/daemon/src/recordStart.ts` |
| The card | `apps/desktop/src/components/TaskReceipt.tsx`, `TaskStart.tsx` |

## An order is enough

The message, or the press on **Do it**, is the permission. Nothing is asked after it, and there is nothing to read first. The
workers start in the same moment in which the Task is stored.

That can be so because a worker only returns text. It gets the message of the user and its own part of the work beside a fixed
instruction. It has no files, no other records, no memory, nothing of earlier messages, nothing of another worker, and no tool but
the search of its own program. Nothing outside of Solum can change because of a Task.

What went to whom stays readable: in words behind **Details** in the card, and each request in **What leaves your computer**.

Some Tasks wait for the user with a button **Start**:

- one that a job of the user puts down, because nobody sits in front of it. The bell says so.
- one that cannot start at the moment: safe mode, *Keep Home chats on this computer*, a project that lets nobody of the plan work, a
  limit that is used up, or a project named in the message that could not be found or made. The card says what is in the way, and
  offers **Start** as soon as that is over.
- one that an older version had left waiting for a yes.

Nothing starts by itself later. What is ordered only counts for the moment in which it is ordered.

## From the message to the answer

1. The model of the chat gets the message as always, and can answer it at once. When the message asks for work that several can do
   side by side, or hands work to workers or programs by name, it says `consider_task` instead.
2. The same model is then asked for the plan: title, parts, what kind of work each part is, what depends on what, and a time by which
   the user needs it. That request holds the message and what could be used, and nothing else. What somebody else wrote never leads
   to a plan: the names and goals of the projects of the user are not in it. Which project the message belongs to is asked in a
   request of its own at the same time.
3. Solum picks who does each part.
4. Task, record, receipt and start are stored in one transaction. Then the workers begin. So two answers of a model come one after the
   other before the first worker starts, and no more: what was asked in the chat anyway, and the plan.
5. When all of them are done, the results are put together in one answer in the same chat.

Without the switch **Tasks from Home** (Settings → Models) none of this happens, and the chat answers itself. It also answers itself
when a message has files, came back from a tool, or has to stay on this computer.

The model of the chat writes the plan, so its words are data. It can name parts, kinds of work, dependencies, whether a part needs
the web, a time, and somebody from the list when the message itself names a program. Everything else it says makes the whole plan
void (`taskPlannerDecision`): how long a worker has, how many work side by side, who pays and where results go are set by Solum.

## Who does a part

Every connected program can: Claude, Codex, Antigravity CLI, Grok CLI, Grok Build, OpenCode, and the Ollama models on this computer.
Of all that can do a part, the one with the most left of its plan gets it.

- **Can do it** means: strong enough for the kind of work (`quick_lookup`, `summary`, `writing`, `coding`, `analysis`, `complex`), within
  the strengths that the user has set for that role, and with a search when something has to be looked up.
- **The most left** is what can still be used of the plan for each day until it begins anew (`roomOf`). What the user keeps of a plan
  comes after everybody else who has something left. A program whose places this very plan has taken comes after one that is free.
- Free models and those on this computer take nothing from a plan, but are small. Light work goes to them before the reserve of a plan
  is touched, and harder work only when no plan has anything left.
- A model that the user has set for the role under Models takes the part. So does one that the message names, and then only that one.
- A model that costs the most of a plan, and a name that says nothing about the strength behind it, get a part only when somebody names
  them or has put them in the order of a role.
- **When it returns nothing**, because it is not signed in, has reached a limit, cannot be reached or breaks off, the next best one of
  another program or account takes over, and after that one more (`fallback` of the worker). Who had the part before stays in `tried`, and
  **Details** says so. A part that waits for a program that has nothing left by then moves on in the same way. Nobody takes over from one
  that the message or the press has named, from one whose time is over, or while **Auto-fallback on rate limit** is off under Models.

Models behind an API key are left out, because each call costs money of its own. Apple Intelligence is left out, because its window is
too small. OpenCode models that learn from what they get need the consent that the user has given for them.

Each part has a thinking setting of its own, from the same settings as in the chat. A program without a named model gets none, and a
model that cannot be told how long to think says so.

## Limits

A Task has no budget. How much a search or an analysis needs shows only while it is done, so a number set before would end good work or
none. What a worker uses is written down for Usage and stops nothing.

Before a start Solum looks at two things for each worker (`whyFull` in `models/routing.ts`): whether a limit that the user has set is used
up (the monthly budget, or the tokens of a program for a day or a month), and whether the program has said that the limit of its plan is
used up. If so, the card says which one.

How long a worker has is set by Solum: 30 minutes, and 45 for a model on this computer. Four programs are at work at the same time (two on
a computer with less than 12 GB), two of them of the same program, and one Ollama model. That counts for all Tasks and jobs
together (`lanes.ts`). A chat waits for nobody. Who waits for a place says so.

## Looking things up

A worker looks things up as the chat does: while **Automatic web search** of Home is on, and when its program has a search of its own
(`taskWorkerLooksUp`). It can search and open public pages, and nothing else. An answer that came with any other tool is thrown
away. It puts the address of the page behind each statement, and the model that puts the results together keeps them there. The words of
its searches and the addresses that it opened are in **What leaves your computer**.

When the web is off, the plan says so, and Home explains in the language of the message that it needs a current source.

The plan gets the time on the clock of the user, that of the phone when the message came from there. A time that the message names stays in
the title and in the instructions, and `due` becomes the due time of the record. One that is over is left out.

## The card

Title, one line for each worker with its role, its program and how it stands, and the time. While it works: "Working · 2 of 3 done · 0:24"
and **Cancel**. What a worker returned is behind its line, as formatted text. A task that the user had before has one worker, so all of it is in the
line below the title: "Claude · Working · 0:24". The card writes in the language of the message. In the window of its record it has no title and no box, and
**Do it again** beside **Who does it** takes the place of **Run again**.

| The card says | Because | What can be done |
| --- | --- | --- |
| Not started | see above | **Start** when nothing is in the way, **Cancel** |
| Working | a worker is at work, or waits for a place or for what it builds on | **Cancel** |
| Putting the results together | the last step | **Cancel** |
| Done | every worker has returned a result | |
| Partly done | one has not | **Run again** |
| Failed, Did not run | none has | **Run again** |
| Interrupted | Solum ended while it ran | **Run again** |
| Cancelled | the user stopped it | |

**Cancelled is cancelled.** Nothing is left to check, because a worker only returns text. **Run again** asks only for what has not come back,
with what was ordered and under the settings of now. Who has returned a result keeps it. Every other part goes to the first of those who can
do it and have something left, also when they had it before. Nothing that is over runs again by itself.

## One answer from several workers

As soon as more than one worker was asked and at least one returned something, a model puts the results together. That belongs to what the
user ordered. `TaskAnswers` tells it in the chat that began the Task, in one turn without a message of the user.

- The model that the user talks to is asked first, then each program that has just given one of the results (`taskJoiners`). One with nothing
  left of a limit comes last. When nobody answers, all are asked once more 15 seconds later.
- Nobody is asked when the user stopped the Task, when nothing came back, and when the settings or a project let no model have the results.
- What did not come back is named in a line of Solum below the answer, with what became of it. The model is told so, and says only what its
  answer cannot cover.
- What one worker returned is the answer as it is. There is nothing to put together.
- Only when no model could do it, Solum lists the results itself, in the language of the message, with the reason (`answer.why`). **Run again**
  then asks for that step alone. For a Task that the user stopped before anything came back, nothing is written.
- The step has 5 minutes. Before the request goes out `answer_state` is `sending`. A stop of Solum, safe mode and an incognito session hold it up;
  afterwards `TaskAnswers.settle` goes on with it. That can send the same request a second time. It only returns text, so that does no harm.
- The turn carries a receipt (`tools[].taskAnswer`) with the workers, their programs and what became of them, from what Solum itself has seen.
- Results are data. They go as JSON values beside a fixed instruction that says so, in a request without tools, web, history, records or memory.

When Home reads the record of a Task for a later message, it gets the results of the workers with it, so a follow-up finds what each of them
returned.

## The result stays in the task

Every Task has a record in One DB. What comes of it is kept there, so it is found again without the chat: `HomeTaskClosures` adds it to the notes
once, below what was there, with the heading "Result" and the date, in the language of the order.

- **A Task of the chat** keeps the answer as it stands in the chat, with the line about what is missing. Its record has the message as its text.
- **When no model put the results together**, or the chat has been cleared since, the notes have the whole result of each worker.
- **"Do it" and a Task of a job** keep what their worker returned.

Then the record is done, when nothing is left of it:

| | The notes | The status |
| --- | --- | --- |
| A Task of the chat or of a job, and every worker returned a result | get the result | done |
| A worker did not | get what came | stays open |
| A task that the user had before ("Do it"), and its worker says that nothing is left for the user | get the result | done |
| The same, and something is left, such as a call, or the worker does not say | get the result | stays open, with **Mark as done** |
| Nothing came back | stay as they were | stays open |
| Stopped by the user | stay as they were | archived, when the chat made it. A task that the user had stays open |

The change is in the history of the record, and **Undo** takes back both together. A status that the user has changed since the answer came is theirs.

A Task that has run again has the newest result only: an earlier one that nobody has touched makes room for it, and the history still has it. One in which
somebody has written stays. An earlier result is not sent along when the task is done again (`ownNotes`).

The decision is kept in `home_task_closures`, so a Task that the user opens again stays open. While a turn of Home is being answered, it waits for
that turn, because the answer may have read the record (`TaskAnswers` looks again every 250 ms). A Task from before this was there is decided the same
way, once, at the start of solumd.

## "Do it": a task that the user has

The row **Who does it** in the window of the record says who does the task and starts it. Its list has **Solum chooses**, everybody who could begin now,
best first, and the ways that are kept with the task: only on this computer, cloud agents or a person (`taskRoutingChoice.ts`). Somebody of those who
could begin now is picked for the next start only. The press on **Do it** is the order. What is not saved yet is saved first. Afterwards the button says
**Do it again**, and there is no other one: when Solum chooses, a Task of the chat of which something is missing goes on with that, as with
**Run again** in the chat, and is answered there. Everything else begins anew.

- **Solum chooses** and **Only on this computer** lead to one worker, the same way as above. This computer means an Ollama model. Programs such as Claude
  run here too, but what they are told leaves the computer. When the task may not leave, Solum takes only a model that is here.
- **A cloud agent** gets the text in its inbox. Solum neither sees nor limits what it does with it. In private mode there is no such choice,
  because nothing would be taken out of the text.
- **A person** gets nothing. It is a note for the user.

The worker gets the title and the text of the task as data beside a fixed instruction. Files, links and other records do not go along. From then on the
user can go on writing in the task: the run keeps what was ordered (`plan.order`).

The worker is told to say in a last line of its own when its result is all that the task asks for. Solum takes that line off and sets the task to
done. Asked to compare two bikes it is done, asked to remind somebody of a call it is not.

A task can have several runs, one after the other (`own_task`). While one is at work, or an agent has the task, there is no second one. An agent's task finds
its record by `inbox_tasks.post_key` (`record:<record>:<the one before>`), which also makes a double press one task. When the record goes to the trash, what
the agent has not finished is cancelled.

## Live activity

One row for each Task, with the number of its workers. Who does which part is in the card, which opens from the row. A Task runs until its answer is in the
chat. It waits only while nobody is at work on it, because every place is taken. What nobody drives any more is no row that seems to run. What has ended stays
for ten minutes, and everything from before is under **Earlier**. The tray of the Mac gets only whether something works.

A Task that is part of a project is shown with it. Without such a link, the longest title of a project that the title of the Task names counts.

The app looks at the bell again as soon as something in the background has ended, so the notice comes with the result and not up to a minute later. It says
the same as the card: finished, partly done, not succeeded or cut off. It stays at the top of the page, where it covers no field for writing, for twelve
seconds, and as long as somebody points at it. After that it is behind the bell.

## After a stop of Solum

`task_api_starts.state = 'running'` only says that a Task was started once. What drives it is the solumd that holds the lock of the workspace
(`packages/daemon/src/daemonOwnership.ts`), and the system releases that lock when solumd dies. So a managed solumd that has just got the lock knows that
every `running` start it finds has lost its owner. Before the first route of a Task answers, `TaskLifecycle.settleCutOff` ends all of them in one
transaction: each becomes `finished` with `cut_off = 1`, and what had not come back is `held` with the reason `interrupted`. An ordinary quit does the same.

- Nothing is sent again by itself after a stop of Solum, except the last step (see above).
- A program that the dead solumd had started can have gone on alone. Its answer reaches nobody. It only writes text, so it has changed nothing either.
- The user hears of it once. After a crash the notice about that stop names the Task, see [recovery.md](recovery.md), and the Task has no entry of its own in
  the bell. After an ordinary quit the bell says that Solum stopped while the Task ran.
- Nobody else settles a `running` start: not `solum-mcp`, not a second `TaskLifecycle` on the same database, and not a look at the Task. As long as the start
  is `running`, they also leave the leases of its workers alone.

## Time, sleep and a second request

The time of a worker is working time. Time in which the computer was asleep does not count (`packages/core/src/scheduler/workTime.ts`). Node has no clock that
is known to leave sleep out: its steady clock goes on during sleep on a Mac and stands still on Linux, where only the uptime goes on. So Solum looks at the
later of the two every second while a worker has its part. A gap of 15 seconds or more means that nothing ran, and is left out. A shorter sleep counts, because
nobody can tell it from a busy moment. A clock that somebody sets changes nothing. The timer of the CLI call is switched off for workers, because it would
count sleep; the dispatcher stops the program.

- `lease_until` is a time by the clock on the wall for whoever comes after a crash. The owner moves it on after a sleep and never ends its own worker by it.
- A worker that works for longer than it has is stopped. Stopping a program takes up to five seconds, so the run waits up to six for it. A valid answer that
  comes by then counts, and a worker that waited for it goes on.
- When the request fails after a sleep and the adapter proves that nobody got it (the name was not found, the connection was refused, the program did not
  start), the worker is asked once more, ten seconds after the computer woke up (`asked_again`). Never a third time, and never when there was no sleep, when the
  Task was cancelled, or while Solum is incognito.
- Otherwise the worker failed. `asleep_from` and `asleep_to` are in the receipt, and the card says from when to when the computer was asleep.

A Mac can be kept from falling asleep by itself while a Task works, as a setting that is off at first (docs/decisions.md, #748). A closed lid still puts it to
sleep. `packages/daemon/src/devicesAwake.ts` keeps a Mac awake while devices are let in, and can take a running Task as one more reason.

## Checks right before a request goes out

Whether a run may go on is asked when a worker is claimed and once more right before its request leaves, in a transaction (`TaskAdmissions.withCurrent`): the
Task is there and not cancelled, the workspace is the same, Solum is neither in safe mode nor incognito, *Keep Home chats on this computer* is off for what
would leave, the project lets this program work, and the request goes to exactly the program of the plan. What is private is taken out of the text there, as in
a chat. The adapter writes each request into `SentLog` and what it used into `UsageLog`.

What was already sent comes back also when one of these has changed since. Only a worker that has not begun does not begin.

## Routes

All of them are for the managed app only, with `X-Solum-Workspace` and `X-Solum-Request: 1`. MCP, agents of the inbox and jobs cannot use them.

| | |
| --- | --- |
| `GET /api/task-runs/access` | Which programs could work on a Task, for the switch **Full access** |
| `GET /api/task-runs/:id` | The Task as it stands |
| `POST /api/task-runs/:id/start` | One that waits. 409 when something is in the way |
| `POST /api/task-runs/:id/again` | What has not come back, once more |
| `POST /api/task-runs/:id/cancel` | Stops it |
| `GET /api/task-runs/for/:record` | What has come of a task in One DB |
| `GET /api/task-runs/for/:record/plan` | Who could do it. Starts nothing |
| `POST /api/task-runs/for/:record/start` | **Do it**, with `{ model }` or `{ agent }` for the one that was picked |

A phone that is let in orders a Task like the app, see [devices.md](devices.md).

## Rows of older versions

Every database of an older version opens. Columns and rows stay and are read like this:

- Budgets and reservations in a plan, in `task_dispatch_workers` and in `task_api_starts` are not read any more. The tables of a start and a worker still
  have their columns.
- A run that was `uncertain` is interrupted, or cancelled when the user had stopped it. Nothing has to be reviewed.
- A Task that waited for a yes waits for **Start**, also one that had been held because a setting or its record had changed since.
- `properties.taskMissing`, which once said what was missing, is not shown and goes with the next result. The notes say it now.
- After a restore, and in a copy of the workspace, a Task from before is shown as it ended. It does not start or run again there, because it can
  have gone on since the backup or in the other place.
- A reply in the chat that says that a Task waits for a review stays as it was said. It is only shown in the language of its message.
