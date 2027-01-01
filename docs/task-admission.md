# Durable Task admission (first slice of #219)

`TaskAdmissions` is a core-only store for recording a direct request that intends work. It creates a visible One DB Task and a canonical admission row atomically. **Admitted does not mean executable, running, or approved to send.** There is no Home route, automatic classifier, worker claim, scheduler integration, provider request, reservation, or remote inbox dispatch in this slice.

## Contract

A future trusted Home boundary supplies the actual direct-user request and caller-owned policy snapshot, never an authority object accepted from model output or a raw request body. Admission checks the current workspace generation/path key within the transaction, exact known per-recipient model/destination identities and approved input-reference digests, local-only scope, bounded worker graph/concurrency/deadlines, and aggregate/per-role token and cost budgets. The main model and worker models are independent; several different providers may be admitted in the same plan, or workers may share a model. Budget values are integer caps: zero means zero. This validates a plan, not reservations or actual usage guarantees.

The direct request's text is stored once as the Task body; the ledger stores a submission ID, canonical admission digest, original policy revision, model plan and linked Task ID. A repeated identical submission returns the original row across connections and restart; another request or workspace generation cannot reuse the same ID. A supplied conversation ID must exist in the same workspace. Plan inputs are exact references with digests, not automatically gathered chat history, notes, attachments, or model output. Unknown future worker-result payloads will need a separate approved scope/receipt contract; this slice does not authorize their automatic redistribution. Worker instructions in the plan are a proposed scoped payload, not permission to use a tool, run code, communicate or authorize extra recipients.

## Lifecycle

- `admitted`: immutable plan and visible Task. Future execution must claim and reserve atomically from a fresh queue snapshot, recheck current policy and actual destination immediately before every call, and record pending-before-launch/receipt. Nothing in this store grants execution authority.
- `held`: stale policy, changed Task body/title/type/status (while the run has not begun and is not over), copied/restored workspace, or uncertain receipt. No method can return it to admitted. A fresh separately authorized request must use a new ID. A generic Task properties edit cannot replace the plan. Policy is checked again on an identical replay; narrowed grants or changed revision hold the existing plan, not replace it. A future dispatcher must also check current policy without requiring a replay.
- `cancelled`: terminal, preserving an uncertainty marker if present. The Task projection can be archived, but editing or restoring it does not resume work. Deleting/trashing the Task cancels its admission and clears plan payload, retaining only the minimal admission identity/digest/state tombstone to prevent replay. A restored Task gets no plan back. Copy/restore generation mismatch holds old admissions on store read/admit; the later dispatcher must settle this condition before considering any claim.

The store has no automatic retry, scheduling, external cancellation guarantee or worker result aggregator. A future dispatch layer must reuse `planQueue` (#268), the durable Home policy/verified local destination (#351/#353), exact recipient and action permissions, and the existing per-attempt sent/usage receipt semantics. It must reserve aggregate capacities/budgets before launching independent workers, hold uncertain delivery, and expose run/worker state to Task and the #342 Live Activity projection. No general MCP or generic record-edit route may create execution authority.

## Adapter-injected dispatcher (second slice)

`TaskDispatch` stacks on the admission ledger. It initializes minimal worker-state rows, uses the existing `planQueue` candidate/wait logic, and claims/reserves each worker atomically in SQLite. The main model budget remains set aside; each worker's full approved cap is reserved even if usage is unknown, so independent attempts cannot overbook the run. Claims have a per-worker deadline in working time, a lease and an owner ID, see [Time, sleep and a second request](#time-sleep-and-a-second-request). There is no fallback and, with the one exception described there, no automatic retry, even when a worker is held or fails. Capacity is per admitted run, and `taskRoom` (`lanes.ts`) takes off the models that the nightly run has at work, so that both together stay within what the memory of the computer allows. One worker may always run. It is not a provider-wide hard quota. A provider can exceed a cap it cannot enforce, so an actual reported overrun is documented and blocks further queued dispatch rather than pretending the cap was guaranteed.

A **trusted** adapter receives only the one canonical worker plan, with abort signal and `check(actualDestination)`. The adapter must call this exactly once immediately before the actual request bytes, after positive local verification where required, and obey the result. The gate transaction checks current workspace generation, immutable Task digest, direct-user policy revision, exact current recipient/input authorization, lease, claim ownership and budget; it commits `sending` before a call can go out. The gate is not a sandbox for arbitrary adapters. Real adapters must also validate actual payload digests/data classes, use #351/#353's final Home/local checks and existing SentLog/UsageLog for provider receipts, and independently authorize any external action. No actual provider adapter is wired here.

The injected coordinator starts all independent ready workers up to capacity and refills a freed slot as soon as any finishes. A single worker's destination refusal/uncertain receipt does not block unrelated work; a changed whole-admission policy conservatively holds the run. Cancellation persists first, then signals owned in-process attempts; other-process/remote calls may already have started. A hung adapter is bounded by its deadline, gets an abort signal and cannot block unrelated work. Expired claims and missing receipts are held uncertain; no automated re-dispatch. A late definitive response of a worker that was held only because its time was over finishes that worker, with the late marker kept. In every other case it records its result/usage and receipt timestamp without changing held/cancelled state or the original terminal timestamp. A Task deletion clears plan and worker result payloads even if a late response arrives. Results are opaque untrusted text, not instructions or memory writes. The worker receipt exposes model/destination (while the plan exists), status/reason, sent/lease/terminal/receipt timestamps, reserved/observed budgets, uncertainty and late marker for later Task/Live Activity projection.

## Trusted provider-default CLI adapter (third slice)

`taskModelAdapter` exercises the existing `runRouted` path with a single explicitly pinned **provider-default CLI route** (Codex or Claude only in this slice), not a model-version guarantee. The approved direct request and canonical worker instruction are the only payload; the preview digest binds the exact system, prompt, worker/run identity, model/destination and worker budget. A trusted caller must grant that exact digest and accept non-enforceable CLI budget limits; the adapter rechecks both at the final pre-start callback, and the dispatcher rechecks the admission authority and exact destination. No implicit history, workspace search, tool results, standing rules, other worker results, record/attachment contents, or web/tools are added. Scoped record/attachment/result resolvers, positively verified local Ollama (#353), Grok/other CLI routes and independent named model/effort choice (#303) are not implemented in this adapter.

The one invocation uses the existing SentLog/UsageLog and passes `once` for durable agent tasks. Claude's runner disables its documented internal retries; Codex has no verified equivalent and an ambiguous failure stays uncertain. The adapter preserves a proven `ModelError.unsent` as a held-unsent receipt, not permission to retry. Measured token and cost receipts are independently optional; unknown cost is not reported as zero. An external CLI budget cannot be guaranteed: nonzero approved caps and explicit soft-bound acceptance are required, and a measured overrun blocks further workers. There is no automatic fallback. This is still core-only and not wired to Home; shared workspace/provider-wide reservation and reviewed named model/effort integration remain necessary before automatic production fan-out.

### Explicit managed desktop lifecycle (stacked after the CLI adapter)

This is an API boundary, not a finished Tasks screen or a Home delegation policy.
The managed daemon accepts authenticated requests only, with the exact current
`X-Solum-Workspace` and explicit `X-Solum-Request: 1` headers. An unmanaged
local REST caller or the MCP bridge cannot use these endpoints.

- `POST /api/task-runs`: an explicit direct-user-approved plan (the canonical
  admission request); creates the inert Task and admission ledger. No model is
  called. A repeated identical submission gets the same admission.
- `GET /api/task-runs/access` previews the configured worker destinations,
  accounts, maximum worker count and estimated limits. Discovery sends no
  message and grants no permission.
- `GET /api/task-runs/:id`: the current admission, worker status/receipts,
  durable start status, and exact system/prompt/destination/digest preview if
  the plan can still be started. This is local inspection, not permission.
- `POST /api/task-runs/:id/start`: only once and only after the desktop has
  shown every actual worker payload and the user has approved the complete
  exact digest set, destinations, and accepted soft cost/token bounds.
  Body: `{payloadDigests: string[], acceptsSoftBudget: true}`. A changed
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
workers (at most two per supported provider) can run concurrently within it.
Only existing provider-default Claude/Codex CLI worker destinations with direct
request inputs are supported; the main model runs only for the last step, see
[One answer from several workers](#one-answer-from-several-workers). Local-only/unknown routes,
fallback, retrieved data and attachments are not silently sent elsewhere.

The configured monthly cost budget must be positive and sufficient. Each
Task start charges its full reserved cost for the period, plus the existing
recorded spend, and configured provider token limits are checked against
reserved and recorded usage. This intentionally overcounts some known use
rather than freeing an uncertain reservation. The provider contracts enforce
neither a hard dollar/token ceiling nor an exact underlying model version;
unknown charges and independent Home/scheduler/CLI calls outside this
coordinator mean these are conservative Task-admission bounds, not a universal
provider/account quota. A crash or an uncertain outcome is never replayed, and
what it reserved is never released: it counts against the budgets of every later
Task. It does not hold those up otherwise, see
[After a stop of Solum](#after-a-stop-of-solum).

Synthetic tests use isolated fake Claude/Codex executables that must overlap
to succeed, independent SQLite connections, managed HTTP proof, stale target
and revision rejection, cancellation, and cumulative cost/token reservation
checks. No actual provider, accounts, personal data or native UI was used.

### Typed selected-LLM planner seam (next slice)

The selected LLM, not a keyword matcher, may choose the local `plan_task`
tool when a trusted direct conversation turn has opted into automatic Task
creation. The host constructs a `TaskPlannerScope` from the *current direct
user turn*, canonical conversation/session ID, selected main destination,
allowlisted worker recipient IDs (exact destination mapping), and explicit
worker count, concurrency, token/cost bounds. It checks current scope again;
no imported message, meeting, inbound agent or tool result may manufacture
that capability. `taskPlannerOffer` lists the choices and typed input.
Model output can choose title, worker roles/instructions, opaque recipient IDs,
dependencies, deadlines and smaller budgets only. It cannot choose workspace,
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
established exact current user payload grant must cover every worker, the
recipient and soft-budget acceptance; that same host-owned grant and turn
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
`taskRun(runId)` and render its exact worker payloads, destination, budget
and current status. It must not treat that receipt or the selected LLM's
decision as approval; `startTaskRun` still requires exact reviewed payload
digests and explicit soft-budget acceptance, checked again by the dispatcher.
**Confirm** opens the exact texts in place. After reviewing them and accepting the estimates, choose **Approve and start task** to send.
A changed plan or failed read clears that acceptance. The approval covers the last step too, when there is one.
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

Workers and the final answer have no web search, files or other tools. A dependency
sets the order without sharing a worker's output. When the isolated planner replies
`{"needsWeb":true}`, only the ordinary Home read flow can request an enabled search.
Without a search, Home explains in the language of the request that it needs a current
source. The planner cannot supply a search query or turn on web access.

Each new plan records a thinking setting for each known route separately. A named model uses the closest supported level to the
configured choice for its task. A bare command or an automatic choice with no difficulty estimate leaves the level to the provider.
Local models without a selector show that the setting is unsupported. A missing catalog or a legacy plan leaves the level unknown.
The setting participates in the payload digest and is pinned at dispatch. It describes the request, not how long the model actually thought.

### Full access for text work in Home

The lock next to the shield in the desktop Home composer offers **Full access**.
It starts off. Review the eligible model and account list, the per-Task worker
count and the soft token and cost limits, accept the estimates, and confirm.
Only this window remembers that choice. Switch it off or close the window
to stop approving new Tasks. Use the Task's cancel control for a run that
already started.

Each fresh authenticated Home send can carry the reviewed scope digest and
soft-budget acceptance. The scope includes the workspace, policy revision,
recipient list and bounds. Private, local-only, attached, queued, amended,
retried and paired-device turns cannot use it. The scope stays out of shared
drafts, model prompts and stored queues. When project names or goals were in
the planner's prompt, a separate isolated decision with only the direct
message and the available choices must supply the worker instructions.
The linked project's restrictions still apply. A model cannot grant access.

Only a new admission can reserve a start. The host commits the Task, reservation
and receipt together before dispatch. Its `authorization` records
`home_full_access`, the scope and request digests, the exact worker and
optional answer payload digests, and acceptance of soft budgets. The receipt
says `start: "running"` at reservation. Check the live run for actual delivery.
An old proposal or a scope mismatch still needs review. Each worker gets only
the message and its own bounded instructions. Usual budget, destination,
payload and policy checks run before sending. CLI permissions, tools, file
changes, scheduled jobs and third-party actions retain their own controls.

### One answer from several workers

A plan of two or more workers has a last step, `plan.answer`: the main model, which is
the one that the user talks to, puts what the workers returned together. The host adds
it, not the model that plans. It has a budget (24,000 tokens, USD 0.075) and a deadline
(5 minutes) of its own. The budget counts in the plan and is reserved with the workers.

`GET /api/task-runs/:id` shows it as `answer.payload`: destination, system text, budget,
digest, and the prompt with two marked places for each worker, its outcome and its
result, with the most characters that can go in. `start` takes the digest of that step
beside those of the workers. All workers are still needed. Without the digest of the last
step the workers run and the main model is asked nothing. The same holds for a plan from
before this step.

When the workers are done, `TaskAnswers` (`packages/daemon/src/taskAnswers.ts`) tells it
in the chat that began the Task, in one turn without a message of the user:

- The request goes out only when, at that moment, the digest is the approved one, the Task
  and the policy revision are unchanged, nothing is local-only, Solum is not incognito, no
  worker used more than was reserved, at least one worker returned a result, and the chat
  is still there. The mark `sending` is written in the same transaction as these checks,
  right before the send.
- `sending` is never taken back. A second window, a crash or a restart finds it and asks
  nobody. After a restart or an incognito session Solum tells what it knows.
- Whenever no model answers, Solum writes the answer itself, in the language of the app:
  each worker with its model, its outcome and the start of its result as a quotation, and
  why nobody put them together. `answer.why` holds the reason. For a Task that the user
  stopped before anything came back, nothing is written.
- The turn carries a receipt (`tools[].taskAnswer`) with the workers, their models and
  outcomes from Solum's own ledger. The chat shows it below the answer, because the text
  of the answer is only the word of a model.
- Results are data. They go as JSON values beside a fixed system text that says so, in a
  request without tools, web, history, records or memory.

When Home reads the record of a Task for a later message, it gets the results of the
workers with it, so a follow-up finds what each of them returned.

A worker that needs one that did not succeed is `held` with `dependency_failed` once
nothing else runs. When it is certain that the one before it was never sent, the run is
`finished` and not `uncertain`, so nobody has to review it.

Not there: workers of other providers, or on this computer in a plan of the chat, a worker that gets the result
of another one, a yes for more than one Task, and a request that is made up for after a
restart. The tests use stand-in programs and no real account.

### What becomes of the Task that Home made

A Task that Home made out of a request in the chat is the record with `properties.taskAdmissionId` (an admission that
is not `own_task`). Once the answer with its results is in that chat, its record is decided once
(`HomeTaskClosures`, `packages/core/src/scheduler/homeTaskClose.ts`), in the same transaction that writes the answer
turn and `answer_state`:

- **Every worker returned a result:** the record is set to `done` through `ChangeReceipts`. Its history keeps the
  change ("Changed · Your assistant, as you asked in the chat", status before: To do), and **Undo** takes it back.
- **A worker did not return a result (failed, unclear, cancelled, did not run):** the record stays open and
  `properties.taskMissing` names each missing part as `role (model): outcome`. A late receipt afterwards does not
  decide again; the person closes the task.
- **Stopped by the person:** as before, the admission is cancelled and the record is archived.
- **The record is already done or archived, or the answer is no longer in the chat (the chat was cleared):** nothing
  is changed.

The decision is kept in `home_task_closures`, one row per run (`done`, `partial` or `left`). So an undo or a task
that the person opens again stays open: Solum does not close it a second time. A task that the user wrote themselves
(`own_task`) is never closed by a run.

The closing changes the record only, never the run, and it waits while the run has not ended yet (the start is
still `running`: a start that a restart cut off is marked `uncertain` right after the first try and the next one
decides). A change of the record does not hold a run that is over: the trigger `task_admission_record_changed`
holds an admitted run only while `begun = 0` and its start has not finished or become `uncertain` (the trigger is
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
  The admission ledger identifies the run even if a record property changes. A running or unresolved chat execution also blocks another start.
- `POST /api/task-runs/for/:record/plan` resolves the choice as things are now and starts nothing. "Only on this computer" for Home counts here too.
  - **This computer**: only a model of Ollama on this computer. Claude and Codex run here too, but what they are told leaves it.
  - **Auto**: the user's Claude and Codex, those with room first, then the models of Ollama. When the task may not leave (private mode with
    models on this computer only, no network), only the latter. Auto takes a cloud agent only when it knows that there is quota left.
  - **Cloud agent**: the exact text and the agents that can take it. Not in private mode, because nothing would be taken out of the text.
  - **A person**: nothing. It is a note for the user.
- For a model the plan is an admission as above, with one worker, no main request and no last step. Its input has the kind `record`: the
  title and the text of the task as JSON data beside a fixed instruction. Files, links and other records do not go along. It has 8,000
  tokens, and USD 0.025 or nothing for a model on this computer, which also uses up no limit. `POST /api/task-runs/:id/start` with the
  digest of the payload is the yes.
- `POST /api/task-runs/for/:record/agent` with the agent and the digest that were shown is the yes for an agent. In the transaction that
  leaves the task in the inbox, everything is worked out again and compared.
- `DELETE /api/task-runs/for/:record/plan` ends a plan that waits. It never stops a run.

A task can have several runs, one after the other (`own_task`), and one plan that waits. A second window gets the same plan, and another
model takes its place. Any change of the title, text, type, status or choice before the start makes it stale, as does a setting that counts.
From the start on (`begun`) the user can go on writing in their task: the worker has what was approved. While a run or an agent is at work,
or its end is unclear and not looked at, there is no new plan. The status of a task that the user has is never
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
determines done, failed, cancelled, held or uncertain. Unowned starts after
restart and expired/uncertain attempts require review and never replay; the
inspection endpoint also presents unowned claims as held/uncertain rather
than stale running rows. A finished run cannot still have a live queued
worker. Known terminal finishes remain briefly, then disappear from recent
activity; deleted Task projections never reappear. Waiting/uncertain counts
are distinct from actual running workers.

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
waiting/uncertain task a running agent. No new native tray control is added.

### Explicit acknowledgement of a terminal uncertain Task

A lost/unknown worker receipt never becomes a new attempt. A durable terminal
`uncertain` start stays on the list of unclear Tasks until the user explicitly
acknowledges that its workers may already have received the request (and may still
have external effects). It holds up only itself and the workers that need one of
its own: another Task starts without waiting for the acknowledgement, and only a
Task that is running makes it wait. This acknowledgement is **not** a successful result, proof
of non-delivery, cancellation of an external action, a re-run, a new provider
grant, or a release of any reserved token/cost budget.

The authenticated managed workspace API exposes `GET /api/task-runs/reconciliation`
for a bounded list of unresolved starts (`blockers`, including Task tombstones), and
`GET /api/task-runs/:id` includes its `reconciliation` preview. A preview contains
minimal worker receipt state, possible-send/uncertain markers, recorded times,
reservations and a SHA-256 digest of the exact durable start/admission/worker
receipt and token reservation snapshot. Worker input and result text are not
returned by the blocker list. The UI must show the exact run and possible delivery,
explicitly ask whether the user accepts this uncertainty, then send
`POST /api/task-runs/:id/reconcile` with exactly `receiptDigest` and
`acknowledgesPossibleDelivery:true`. Stale evidence (including a late receipt),
wrong workspace, malformed receipt or missing explicit managed user request is
refused; refresh and review again. An idempotent repeat of an already accepted
exact digest does not change the acknowledgement timestamp.

Only an actual durable terminal `uncertain` row with no live claimed/sending
worker and known current-workspace evidence can be acknowledged. Missing or
inconsistent token/cost reservation evidence is refused, rather than permitting a
future budget check to undercount potentially sent work. A `running`
row observed by a process that does not drive it is ownership-unverified:
it may be live in another process, so this API does not acknowledge it or
manufacture a terminal outcome. Only the start of solumd does, with the evidence
described below. An old workspace generation is likewise
not silently cleared. Its blocker is shown only as a count, without exposing
another workspace's Task identities. The existing per-run inspection settles expired leases; the blocker list
itself is read-only.

The acknowledgement records time and digest in the original start row under
one database write lock, leaves its state `uncertain`, preserves all worker
receipts and budget reservations, and holds the admission permanently (or keeps
it cancelled). It only leaves the list. Every other start still requires its own reviewed exact payloads,
current policy and aggregate/per-provider/monthly budget checks. The acknowledged
Task cannot be started again. The existing task receipt UI requires a separate
explicit reconciliation control before this API is a usable product workflow;
there is no automatic acknowledgement or model/MCP permission. The app offers it
in Live activity, in the receipt in the chat, and in the record of the Task under
**Workers, results and review**, where a notice leads.

### After a stop of Solum

`task_api_starts.state = 'running'` only says that a Task was started once. What
drives it is the solumd that holds the lock of the workspace
(`packages/daemon/src/daemonOwnership.ts`), and the system releases that lock when
solumd dies. So a managed solumd that has just got the lock knows that every
`running` start it finds has lost its owner. Before the first route of a Task
answers, `TaskLifecycle.settleCutOff` makes all of them `uncertain` in one
transaction, with the time of that and `cut_off = 1`. An ordinary quit cancels its
Tasks and sets the same mark where the outcome is unclear.

- Nothing is sent again, and no reservation is released.
- A program that the dead solumd had started can have gone on alone. Its worker row
  keeps its lease, and the Task can be reviewed once the last lease is over. The
  preview says until when (`waitUntil`). Its answer reaches nobody.
- The user hears of it once. After a crash the notice about that stop names the Task,
  see [recovery.md](recovery.md), and the Task has no entry of its own in the bell.
  After an ordinary quit the bell says that Solum stopped and that the Task may have
  done a part of its work. Who has seen either is not told again at a later start.
- Nobody else settles a `running` start: not `solum-mcp`, not a second
  `TaskLifecycle` on the same database, and not a look at the Task. As long as the
  start is `running`, they also leave the leases of its workers alone.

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
  is asked once more, ten seconds after the computer woke up, with the reservation that
  it had (`asked_again`). Never a third time, and never when there was no sleep, when
  the Task was cancelled or has changed, or while Solum is incognito.
- When the request may have arrived, it stays unclear. `asleep_from` and `asleep_to` are
  in the receipt, and the app says from when to when the computer was asleep, that no
  answer came after that, and that Solum does not ask again by itself.

A Mac can be kept from falling asleep by itself while a Task works, as a setting that is
off at first (docs/decisions.md, #748). A closed lid still puts it to sleep.

`packages/daemon/src/devicesAwake.ts` keeps a Mac awake while devices are let in, and
can take a running Task as one more reason.

Not there: a button that starts one part again.

### Which settings make a waiting Task stale

A change of a setting under `models.`, `privacy.` or `usage.` raises the policy revision,
and a Task that waits for approval has to be proposed again. The settings in
`TASKS_DO_NOT_CARE` (`packages/core/src/scheduler/taskLifecycleSchema.ts`) do not: they are
only about what is shown and warned of, what is captured, how long a log is kept, and how long a
question of an agent waits (`privacy.agentAskWait`). A new setting counts until somebody puts it on
that list.
