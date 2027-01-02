# Durable Task admission (first slice of #219)

`TaskAdmissions` is a core-only store for recording a direct request that intends work. It creates a visible One DB Task and a canonical admission row atomically. **Admitted does not mean executable, running, or approved to send.** There is no Home route, automatic classifier, worker claim, scheduler integration, provider request, or remote inbox dispatch in this slice.

## Contract

A future trusted Home boundary supplies the actual direct-user request and caller-owned policy snapshot, never an authority object accepted from model output or a raw request body. Admission checks the current workspace generation/path key within the transaction, exact known per-recipient model/destination identities and approved input-reference digests, local-only scope, and bounded worker graph/concurrency/deadlines. A plan has no budget of tokens or cost; one from an older version may carry what each worker could use, and is still read. The main model and worker models are independent; several different providers may be admitted in the same plan, or workers may share a model.

The direct request's text is stored once as the Task body; the ledger stores a submission ID, canonical admission digest, original policy revision, model plan and linked Task ID. A repeated identical submission returns the original row across connections and restart; another request or workspace generation cannot reuse the same ID. A supplied conversation ID must exist in the same workspace. Plan inputs are exact references with digests, not automatically gathered chat history, notes, attachments, or model output. Unknown future worker-result payloads will need a separate approved scope/receipt contract; this slice does not authorize their automatic redistribution. Worker instructions in the plan are a proposed scoped payload, not permission to use a tool, run code, communicate or authorize extra recipients.

## Lifecycle

- `admitted`: immutable plan and visible Task. Future execution must claim atomically from a fresh queue snapshot, recheck current policy and actual destination immediately before every call, and record pending-before-launch/receipt. Nothing in this store grants execution authority.
- `held`: stale policy, changed Task body/title/type/status (while the run has not begun and is not over), or copied/restored workspace. Only the user's **Run again** returns a run that has begun to admitted. Everything else needs a fresh separately authorized request with a new ID. A generic Task properties edit cannot replace the plan. Policy is checked again on an identical replay; narrowed grants or changed revision hold the existing plan, not replace it. A future dispatcher must also check current policy without requiring a replay.
- `cancelled`: terminal. What the user stops is cancelled and nothing else: no worker of it can have done anything outside, because a worker only returns text. The Task projection can be archived, but editing or restoring it does not resume work. Deleting/trashing the Task cancels its admission and clears plan payload, retaining only the minimal admission identity/digest/state tombstone to prevent replay. A restored Task gets no plan back. Copy/restore generation mismatch holds old admissions on store read/admit; the later dispatcher must settle this condition before considering any claim.

The store has no automatic retry, scheduling, external cancellation guarantee or worker result aggregator. A future dispatch layer must reuse `planQueue` (#268), the durable Home policy/verified local destination (#351/#353), exact recipient and action permissions, and the existing per-attempt sent/usage receipt semantics. It must expose run/worker state to Task and the #342 Live Activity projection. No general MCP or generic record-edit route may create execution authority.

## Adapter-injected dispatcher (second slice)

`TaskDispatch` stacks on the admission ledger. It initializes minimal worker-state rows, uses the existing `planQueue` candidate/wait logic, and claims each worker atomically in SQLite. Claims have a per-worker deadline in working time, a lease and an owner ID, see [Time, sleep and a second request](#time-sleep-and-a-second-request). There is no fallback and, with the one exception described there, no automatic retry, even when a worker is held or fails. Capacity is per admitted run, and `taskRoom` (`lanes.ts`) takes off the models that the nightly run has at work, so that both together stay within what the memory of the computer allows. One worker may always run. What a worker used is written down for the Usage page and stops nothing.

A **trusted** adapter receives only the one canonical worker plan, with abort signal and `check(actualDestination)`. The adapter must call this exactly once immediately before the actual request bytes, after positive local verification where required, and obey the result. The gate transaction checks current workspace generation, immutable Task digest, direct-user policy revision, exact current recipient/input authorization, lease and claim ownership; it commits `sending` before a call can go out. The gate is not a sandbox for arbitrary adapters. Real adapters must also validate actual payload digests/data classes, use #351/#353's final Home/local checks and existing SentLog/UsageLog for provider receipts, and independently authorize any external action. No actual provider adapter is wired here.

The injected coordinator starts all independent ready workers up to capacity and refills a freed slot as soon as any finishes. A single worker that is refused or fails does not block unrelated work; a changed whole-admission policy conservatively holds the run. Cancellation persists first, then signals owned in-process attempts; other-process/remote calls may already have started. A hung adapter is bounded by its deadline, gets an abort signal and cannot block unrelated work. A worker without an answer failed (`no_answer`), and one whose owner is gone was interrupted; neither begins again by itself. A late definitive response of a worker that was held only because its time was over finishes that worker, with the late marker kept. In every other case it records its result/usage and receipt timestamp without changing held/cancelled state or the original terminal timestamp. A Task deletion clears plan and worker result payloads even if a late response arrives. Results are opaque untrusted text, not instructions or memory writes. The worker receipt exposes model/destination (while the plan exists), status/reason, sent/lease/terminal/receipt timestamps, reported usage and late marker for later Task/Live Activity projection.

## Trusted provider-default CLI adapter (third slice)

`taskModelAdapter` exercises the existing `runRouted` path with a single explicitly pinned model of a connected program or of Ollama on this computer (`TASK_PROGRAMS`), each without tools. The approved direct request and canonical worker instruction are the only payload; the preview digest binds the exact system, prompt, worker/run identity and model/destination. A trusted caller must grant that exact digest; the adapter rechecks it at the final pre-start callback, and the dispatcher rechecks the admission authority and exact destination. No implicit history, workspace search, tool results, standing rules, other worker results, record/attachment contents, or web/tools are added. Scoped record/attachment/result resolvers are not implemented in this adapter.

The one invocation uses the existing SentLog/UsageLog and passes `once` for durable agent tasks. Claude's runner disables its documented internal retries; Codex has no verified equivalent, and a failure after the request went out is a failure. The adapter preserves a proven `ModelError.unsent` as a held-unsent receipt, not permission to retry. Measured token and cost receipts are independently optional; unknown cost is not reported as zero. There is no automatic fallback. This is still core-only and not wired to Home; reviewed named model/effort integration remains necessary before automatic production fan-out.

### Explicit managed desktop lifecycle (stacked after the CLI adapter)

This is an API boundary, not a finished Tasks screen or a Home delegation policy.
The managed daemon accepts authenticated requests only, with the exact current
`X-Solum-Workspace` and explicit `X-Solum-Request: 1` headers. An unmanaged
local REST caller or the MCP bridge cannot use these endpoints.

- `POST /api/task-runs`: an explicit direct-user-approved plan (the canonical
  admission request); creates the inert Task and admission ledger. No model is
  called. A repeated identical submission gets the same admission.
- `GET /api/task-runs/access` previews the configured worker destinations,
  accounts and maximum worker count. Discovery sends no message and grants
  no permission.
- `GET /api/task-runs/:id`: the current admission, worker status/receipts,
  durable start status, and exact system/prompt/destination/digest preview if
  the plan can still be started. This is local inspection, not permission.
- `POST /api/task-runs/:id/start`: only once and only after the desktop has
  shown every actual worker payload and the user has approved the complete
  exact digest set and destinations. Body: `{payloadDigests: string[]}`. A changed
  workspace, policy revision, edited/deleted Task, recipient or payload
  refuses/holds the attempt. The call waits for worker completion; separate
  GETs can observe progress while it runs. Disconnect cancels the run.
- `POST /api/task-runs/:id/cancel`: empty body, marks the Task cancelled and
  stops owned attempts where possible. It never grants a second attempt.

An authenticated managed desktop is the direct-user trust boundary, not an
attestation that an arbitrary local client showed a consent dialog. The desktop shows exact approval for manual
starts. Only the local Home composer can also carry the user's bounded consent
for new requests, as described below. MCP, inbound agents and automation cannot
supply that consent.

For this initial conservative API, one active run per workspace is admitted
for execution across processes using a SQLite write lock, while up to four
workers can run concurrently within it. Two of them can be of one program, and
further ones of it wait for a place. A worker is a connected program or an
Ollama model on this computer, with the direct request as its only input; the
main model runs only for the last step, see
[One answer from several workers](#one-answer-from-several-workers). Unknown routes,
fallback, retrieved data and attachments are not silently sent elsewhere.

Who does a part is decided in `workerFit.ts` when the plan is made. The model that plans says what kind of work a part is and whether something has to be
looked up; it names a program only when the user's message does. Of everybody in `taskRecipients` who can do the part, the one comes first that has the
most left of its plan a day (`roomOf`), what the user keeps of a plan comes after everybody else, and a program whose places are taken by this very plan after
one that is free.

A Task has no budget of its own, and nothing is set aside for it. Before a start
Solum looks at two things for each worker (`whyFull` in `models/routing.ts`): whether
a limit that the user has set is used up (the monthly budget, or the tokens of a
program for a day or a month), and whether the program has reported that the limit of
its plan is used up. `startBlocker` of the inspection then says which one, in words.
What a worker uses is written down for the Usage page, also when it is much, and stops
nothing. Columns and rows in which older versions kept reservations stay and are not
read. Nothing is replayed by itself after a crash, see
[After a stop of Solum](#after-a-stop-of-solum).

Synthetic tests use isolated fake Claude/Codex executables that must overlap
to succeed, independent SQLite connections, managed HTTP proof, stale target
and revision rejection, cancellation, and limits that are used up. No actual provider, accounts, personal data or native UI was used.

### Typed selected-LLM planner seam (next slice)

The selected LLM, not a keyword matcher, may choose the local `plan_task`
tool when a trusted direct conversation turn has opted into automatic Task
creation. The host constructs a `TaskPlannerScope` from the *current direct
user turn*, canonical conversation/session ID, selected main destination,
allowlisted worker recipient IDs (exact destination mapping), and explicit
worker count and concurrency. It checks current scope again;
no imported message, meeting, inbound agent or tool result may manufacture
that capability. `taskPlannerOffer` lists the choices and typed input.
Model output can choose title, worker roles/instructions, opaque recipient IDs,
dependencies and deadlines only. It cannot choose workspace,
conversation, submission ID, raw direct request, arbitrary model/host,
fallback, additional context refs, dispatch flags or grants. The stable host
turn ID produces one admission identity, so changed replay is rejected.
The current adapter supports only previously reviewed Claude/Codex default
worker routes and refuses local-only mode rather than silently using a remote.

The internal `TaskLifecycle.admitPlanned` handler creates an inert visible
Task in the same canonical conversation. It must never be registered as a
generic MCP/remote tool. A future chat loop can proceed with the local Task
receipt, while displaying the exact worker payload preview in that same
conversation. `startPlanned` is a separate trusted handler: an already
established exact current user payload grant must cover every worker and its
recipient; that same host-owned grant and turn
scope is checked again at each actual pre-send transition. A model-produced
digest or "approved" boolean is not a grant, and no standing "can create
Tasks" preference authorizes an outside send. These are integration seams:
local model dispatch is not there yet.

### Managed Home selected-LLM proposal

The authenticated canonical Home/Timeline direct-turn route now offers
`plan_task` by default for explicit substantial work requests (Models →
Automatically propose Tasks can switch it off). The selected LLM makes one
bounded JSON decision before previous turns, rolling synopsis, workspace
reads, attachments, web or external tool results are present. For ordinary
questions it says `done` and continues the normal pinned chat. This is a
separate small decision on the same selected provider/model route, not a new
conversation or a keyword classifier. Local-only turns and explicit local
Ollama/Solum Local, attachments, previous MCP tool results, unavailable
approved recipient inventory and recovery-only startup do not offer it.

The host supplies the active direct turn ID, exact canonical conversation,
workspace generation, current model policy and available configured worker
recipient choices (default and verified named Claude/Codex routes). The
model cannot provide the user message, grant, worker input references,
arbitrary recipients, dispatch or fallback. A plan outside that scope is
discarded. The actual model decision produces a pending local proposal; only
the trusted canonical conversation host commits the visible Task and its
structured receipt in one SQLite write transaction, checking the live turn
claim, current settings generation, direct message and turn count. Cancelled,
stale, replayed, or failed receipt transactions create neither a Task nor a
chat receipt. The model receives no history or private attached context in
the task planning request; workers receive nothing at all until separately
authorized.

By default, the stored `ToolStep.taskProposal` receipt identifies the Task/run
and says `admitted / not_started`. The managed UI can inspect the current run via
`taskRun(runId)` and render its exact worker payloads, destination and
current status. It must not treat that receipt or the selected LLM's
decision as approval; `startTaskRun` still requires exact reviewed payload
digests, checked again by the dispatcher.
**Confirm** opens the exact texts in place. After reviewing them, choose **Approve and start task** to send.
A changed plan or failed read closes that view.
The proposal and the local fallback answer follow the language of the message. For earlier chats, the desktop recognizes a fixed
proposal or Full access reply only when the matching Solum task receipt also carries that reply. This changes the displayed text
without editing the saved turn. Workers and the model combining their results
are asked to follow any explicit output language, otherwise the language of the original request.

Home asks for the kind of work in each part. The optional `work` field is one of
`quick_lookup`, `analysis`, `summary`, `writing`, `coding` and `complex`. Older proposals
use the role and instruction to estimate the need. Solum validates the original plan
before choosing among its allowed recipients on the same program and login. It checks
the resulting plan against the same scope again before admission. No model, effort or
recipient changes after approval.

A routine extraction favors a light model. Ordinary analysis, summaries, writing and
coding favor standard models. Difficult reasoning can use a top model. Quota alone aims
for standard strength. The two Quota modes order the programs by available headroom
without disclosing usage figures. A named assignment in the request or an applicable
role override takes priority. Otherwise Solum uses the configured tiers and role limits,
the available effort controls and reported quota windows. Familiar model families give
an estimate when a tier is unset. An unfamiliar name alone establishes no strength or
price. A bare command leaves the actual model choice to the program.

A worker can look things up as the chat does: while **Automatic web search** of Home is
on, and when its program has a search of its own (`taskWorkerLooksUp`). It can then
search and open public pages, and nothing else; an answer that came with any other tool
is thrown away. It puts the address of the page behind each statement, and the model
that puts the results together keeps them there. The words of its searches and the
addresses that it opened are in **What leaves your computer**. No worker has files,
records, memory or other tools, and neither has the final answer. A dependency sets the
order without sharing a worker's output.

The planner is told whether workers can search (`offer.web`), so research on several
things becomes work in the background. Without the web it replies `{"needsWeb":true}`,
and Home explains in the language of the request that it needs a current source. The
planner cannot supply a search query or turn on web access.

It also gets the time on the user's clock, that of the phone when the message came from
there. A time that the message names stays in the title and in the instructions, and
`due` becomes the due time of the record (`TaskAdmissionRequest.dueAt`). One that is over
is left out. How long a worker has (30 minutes, 45 on this computer) and how many work
side by side is set by Solum and not by the planner.

Each new plan records a thinking setting for each known route separately. A named model uses the closest supported level to the
configured choice for its task. A bare command or an automatic choice with no difficulty estimate leaves the level to the provider.
Local models without a selector show that the setting is unsupported. A missing catalog or a legacy plan leaves the level unknown.
The setting participates in the payload digest and is pinned at dispatch. It describes the request, not how long the model actually thought.

### Full access for text work in Home

The lock next to the shield in the desktop Home composer offers **Full access**.
It starts off. Review the eligible model and account list and the per-Task
worker count, and confirm.
Only this window remembers that choice. Switch it off or close the window
to stop approving new Tasks. Use the Task's cancel control for a run that
already started.

Each fresh authenticated Home send can carry the reviewed scope digest. The
scope includes the workspace, policy revision, recipient list and worker count. Private, local-only, attached, queued, amended,
retried and paired-device turns cannot use it. The scope stays out of shared
drafts, model prompts and stored queues. When project names or goals were in
the planner's prompt, a separate isolated decision with only the direct
message and the available choices must supply the worker instructions.
The linked project's restrictions still apply. A model cannot grant access.

Only a new admission can begin that way. The host commits the Task, its start
and receipt together before dispatch. Its `authorization` records
`home_full_access`, the scope and request digests, the exact worker and
optional answer payload digests. The receipt says `start: "running"` from then on. Check the live run for actual delivery.
An old proposal or a scope mismatch still needs review. Each worker gets only
the message and its own bounded instructions. Usual limit, destination,
payload and policy checks run before sending. CLI permissions, tools, file
changes, scheduled jobs and third-party actions retain their own controls.

### One answer from several workers

When more than one worker was asked and at least one returned something, a model puts the
results together in one answer. That needs no yes of its own: it belongs to what the user
ordered. `TaskAnswers` (`packages/daemon/src/taskAnswers.ts`) tells it in the chat that
began the Task, in one turn without a message of the user.

- The model that the user talks to is asked first, then each program that has just given
  one of the results (`taskJoiners`). One with nothing left of a limit comes last. When
  nobody answers, all are asked once more 15 seconds later.
- Nobody is asked when the user stopped the Task, when nothing came back, and when the
  settings or a project let no model have the results: only on this computer, safe mode,
  or the programs of a project. Other changes of the settings do not matter here.
- What did not come back is named in a line of Solum below the answer, with what became
  of it. The model is told so, and says only what its answer cannot cover.
- What one worker returned is the answer as it is. There is nothing to put together.
- Only when no model could do it, Solum lists the results itself, in the language of the
  message, with the reason (`answer.why`). **Run again** then asks for that step alone.
  For a Task that the user stopped before anything came back, nothing is written.
- The step has a deadline of its own (5 minutes). Before the request goes out
  `answer_state` is `sending`. A stop of Solum, safe mode and an incognito session hold it
  up; afterwards `TaskAnswers.settle` goes on with it. That can send the same request a
  second time. It only returns text, so that does no harm.
- The turn carries a receipt (`tools[].taskAnswer`) with the workers, their models and
  outcomes from Solum's own ledger. The chat shows it below the answer.
- Results are data. They go as JSON values beside a fixed system text that says so, in a
  request without tools, web, history, records or memory.

`GET /api/task-runs/:id` shows the step before the start as `answer.payload`: destination,
system text and the prompt with two marked places for each worker. `start` takes its digest
beside those of the workers, and does not need it.

When Home reads the record of a Task for a later message, it gets the results of the
workers with it, so a follow-up finds what each of them returned.

A worker that needs one that did not succeed is `held` with `dependency_failed` once
nothing else runs.

### What becomes of the Task that Home made

A Task that Home made out of a request in the chat is the record with `properties.taskAdmissionId` (an admission that
is not `own_task`). Once the answer with its results is in that chat, its record is decided once
(`HomeTaskClosures`, `packages/core/src/scheduler/homeTaskClose.ts`), in the same transaction that writes the answer
turn and `answer_state`:

- **Every worker returned a result:** the record is set to `done` through `ChangeReceipts`. Its history keeps the
  change ("Changed · Your assistant, as you asked in the chat", status before: To do), and **Undo** takes it back.
- **A worker did not return a result (failed, interrupted, did not run):** the record stays open and
  `properties.taskMissing` names each missing part as `role (model): outcome`. A late receipt afterwards does not
  decide again; the person closes the task.
- **Stopped by the person:** as before, the admission is cancelled and the record is archived.
- **The record is already done or archived, or the answer is no longer in the chat (the chat was cleared):** nothing
  is changed.

The decision is kept in `home_task_closures`, one row per run (`done`, `partial` or `left`). So an undo or a task
that the person opens again stays open: Solum does not close it a second time. A task that the user wrote themselves
(`own_task`) is never closed by a run.

The closing changes the record only, never the run, and it waits while the run has not ended yet (the start is
still `running`: a start that a restart cut off is marked as over right after the first try and the next one
decides). A change of the record does not hold a run that is over: the trigger `task_admission_record_changed`
holds an admitted run only while `begun = 0` and its start is not over (the trigger is
written again where its wording is older; a workspace without `task_api_starts` keeps the trigger without that
check). So the Task keeps its admission after closing, and the receipt reads "Task execution finished", while an
edit of the record during a run still holds the run with `record_changed`.

While a turn of Home is being answered, the decision waits for that turn to end (the active turn is the row of
`home_conversation`): that answer may have read the Task record, and a change now would make it refuse its answer as
stale. `TaskAnswers` tries again every 250 ms until no turn of Home is active.

The ones from before the update are decided the same way, once: at the start of solumd (and after an incognito
session) `TaskAnswers.settle` looks for runs whose `answer_state` is `model` or `plain`, whose chat still holds the
turn with the answer (`taskAnswer.runId`), and that have no row in `home_task_closures` yet. A run whose answer
never reached the chat stays open. A run that Solum stopped after its workers had ended is told in the chat after
the restart (see [After a stop of Solum](#after-a-stop-of-solum)) and is decided then: done when every worker had
returned its result, open with what is missing otherwise. A record whose history shows that its status was changed
(the person marked it done by hand and opened it again) is not closed by this later decision: it is left as it is
(`left`).

### The start of a task that the user has

**Prepare task** in a One DB task (`packages/daemon/src/recordStart.ts`) leads from the choice who does it to one of the ways above. It is for
the managed app only, like every route of a Task.

- `GET /api/task-runs/for/:record` says what has come of it: a plan that waits, the last run or the last task of an agent. It asks nobody.
  A pending chat admission for this workspace and record opens the same approval card instead of offering a second plan.
  The admission ledger identifies the run even if a record property changes. A running chat execution also blocks another start.
- `POST /api/task-runs/for/:record/plan` resolves the choice as things are now and starts nothing. "Only on this computer" for Home counts here too.
  - **This computer**: only a model of Ollama on this computer. Claude and Codex run here too, but what they are told leaves it.
  - **Auto**: the user's Claude and Codex, those with room first, then the models of Ollama. When the task may not leave (private mode with
    models on this computer only, no network), only the latter. Auto takes a cloud agent only when it knows that there is quota left.
  - **Cloud agent**: the exact text and the agents that can take it. Not in private mode, because nothing would be taken out of the text.
  - **A person**: nothing. It is a note for the user.
- For a model the plan is an admission as above, with one worker, no main request and no last step. Its input has the kind `record`: the
  title and the text of the task as JSON data beside a fixed instruction. Files, links and other records do not go along. `POST /api/task-runs/:id/start` with the
  digest of the payload is the yes.
- `POST /api/task-runs/for/:record/agent` with the agent and the digest that were shown is the yes for an agent. In the transaction that
  leaves the task in the inbox, everything is worked out again and compared.
- `DELETE /api/task-runs/for/:record/plan` ends a plan that waits. It never stops a run.

A task can have several runs, one after the other (`own_task`), and one plan that waits. A second window gets the same plan, and another
model takes its place. Any change of the title, text, type, status or choice before the start makes it stale, as does a setting that counts.
From the start on (`begun`) the user can go on writing in their task: the worker has what was approved. While a run or an agent is at work, there is no new plan. The status of a task that the user has is never
changed, also not when a run is cancelled.

An agent's task finds its record by `inbox_tasks.post_key` (`record:<record>:<the one before>`), which also makes a double press one task.
When the record goes to the trash, what the agent has not finished is cancelled. What it answers is shown beside the record and never
written into it.

### Live activity and native tray

The existing live board combines its in-process chat/job/inbox entries with a
read-only projection of durable managed Task admissions and worker receipts.
An inert admission is one local waiting-for-approval row, never a running
agent. After an exact start, queued or claimed-before-send workers wait;
only a `sending` worker that this solumd drives is shown as running, with the
canonical approved provider identity. This marker is the last pre-send
transition, not proof of provider delivery. The actual terminal receipt
determines done, failed, cancelled, interrupted or held. What nobody drives
any more is interrupted, also in the inspection endpoint, and never a stale
running row. A finished run cannot still have a live queued
worker. Known terminal finishes remain briefly, then disappear from recent
activity; deleted Task projections never reappear. What waits is counted
apart from actual running workers.

When the Task is linked to an in-progress One DB project, that explicit
relation takes precedence. Otherwise the existing longest matching project
title heuristic applies to the Task title only; worker role words do not
invent a project relationship. Several Task runs can be at work beside each
other; their workers share the places of the computer and of each program
(`taskPlaces`), and one without a place says so. The activity view is bounded
to 128 current/proposal candidates and a separate recent lane; it never
returns raw worker prompts, outputs, credentials or the original user
request. The fixed native tray status route adds only the boolean for a
real currently owned sending worker to its existing agents indicator; it
does not change native Timeline authority, reveal Task content, or call a
waiting task a running agent. No new native tray control is added.

### After a stop of Solum

`task_api_starts.state = 'running'` only says that a Task was started once. What
drives it is the solumd that holds the lock of the workspace
(`packages/daemon/src/daemonOwnership.ts`), and the system releases that lock when
solumd dies. So a managed solumd that has just got the lock knows that every
`running` start it finds has lost its owner. Before the first route of a Task
answers, `TaskLifecycle.settleCutOff` ends all of them in one transaction: each
becomes `finished` with `cut_off = 1`, and what had not come back is
`held` with the reason `interrupted`. An ordinary quit does the same. The app says
**Interrupted** and offers **Run again**.

- Nothing is sent again by itself. `POST /api/task-runs/:id/again` is the press of the
  user. It asks only for what has not come back, with the order that was given at the
  start, under the settings of now. It works for a failed worker too, and never for a
  Task that the user cancelled.
- A program that the dead solumd had started can have gone on alone. Its answer
  reaches nobody. It only writes text, so it has changed nothing either.
- The user hears of it once. After a crash the notice about that stop names the Task,
  see [recovery.md](recovery.md), and the Task has no entry of its own in the bell.
  After an ordinary quit the bell says that Solum stopped while the Task ran.
  Who has seen either is not told again at a later start.
- Nobody else settles a `running` start: not `solum-mcp`, not a second
  `TaskLifecycle` on the same database, and not a look at the Task. As long as the
  start is `running`, they also leave the leases of its workers alone.
- Older versions called these runs `uncertain` and asked for a review. Their rows are
  read as interrupted, or as cancelled when the user had stopped them, and need nothing.

### Time, sleep and a second request

The deadline of a worker is working time. Time in which the computer was asleep does
not count (`packages/core/src/scheduler/workTime.ts`). Node has no clock that is known
to leave sleep out: its steady clock goes on during sleep on a Mac and stands still on
Linux, where only the uptime goes on. So Solum looks at the later of the two every
second while a worker has its part. A gap of 15 seconds or more means that nothing ran,
and is left out. A shorter sleep counts, because nobody can tell it from a busy moment.
A clock that somebody sets changes nothing. The timer of the CLI call is switched off
for workers, because it would count sleep; the dispatcher stops the program.

- `lease_until` is a time by the clock on the wall for whoever comes after a crash. The
  owner moves it on after a sleep and never ends its own worker by it.
- The last step, which puts the results together, has its deadline in working time too.
- A worker that works for longer than its deadline is stopped as before. Stopping a
  program takes up to five seconds, so the run waits up to six for it. A valid answer
  that comes after the deadline counts, as long as the row still belongs to that claim
  and the Task is still admitted, and a worker that waited for it goes on.
- When the request fails after a sleep and the adapter proves that nobody got it (the
  name was not found, the connection was refused, the program did not start), the worker
  is asked once more, ten seconds after the computer woke up (`asked_again`). Never a third time, and never when there was no sleep, when
  the Task was cancelled or has changed, or while Solum is incognito.
- Otherwise the worker failed. `asleep_from` and `asleep_to` are in the receipt, and the
  app says from when to when the computer was asleep and that no answer came after that.

A Mac can be kept from falling asleep by itself while a Task works, as a setting that is
off at first (docs/decisions.md, #748). A closed lid still puts it to sleep.

`packages/daemon/src/devicesAwake.ts` keeps a Mac awake while devices are let in, and
can take a running Task as one more reason.

### Which settings make a waiting Task stale

A change of a setting under `models.`, `privacy.` or `usage.` raises the policy revision,
and a Task that waits for approval has to be proposed again. The settings in
`TASKS_DO_NOT_CARE` (`packages/core/src/scheduler/taskLifecycleSchema.ts`) do not: they are
only about what is shown and warned of, what is captured, how long a log is kept, and how long a
question of an agent waits (`privacy.agentAskWait`). A new setting counts until somebody puts it on
that list.
