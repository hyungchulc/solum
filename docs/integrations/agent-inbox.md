# The inbox for agents in the cloud

Pickle and Muse are personal agents that run in the cloud. They cannot reach an app on your computer, so Solum offers a place where they look by themselves: you leave a task in **Connections → Inbox for agents in the cloud**, the agent takes it, says how it goes and leaves its answer.

There are two ways, and you choose one for each agent: the **inbox**, which needs a public address of this computer, or a [**Google Sheet** of yours](#the-way-through-a-google-sheet), which needs none.

**Not tried with a real account.** The inbox is tested with made-up agents over real HTTP and MCP, and the sheet with a made-up Google that runs the real script. The texts for Pickle and Muse follow what their makers and other users have published (sources below). No real Pickle, Muse or Google account and no real tunnel was used.

## Setting up the inbox

1. **Open the inbox.** Solum then listens on a second port of this computer, 47823 unless you choose another one. It is off until you do that, and nobody on the internet gets there yet.
2. **Open a tunnel** to that port yourself. Solum shows the commands and runs none of them. "Look for Tailscale and cloudflared" only asks the installed programs whether they are signed in (`tailscale status --json`, `cloudflared tunnel list`).
   - Tailscale Funnel: `tailscale funnel --bg 47823`. On a Mac, Funnel needs the open source variant of Tailscale. It is a beta.
   - A named Cloudflare tunnel: needs a domain of yours at Cloudflare. Cloudflare can read what goes through.
   - Never lead a tunnel to port 47821, the one of the app.
3. **Give the https address** that the tunnel shows. It goes into the text for the agent. Solum does not check it.
4. **Connect the agent.** Solum shows its token once. Copy the text into the chat of the agent, and put the token into Pickle's secret card or Muse's secure prompt when it asks. The token is not in the text.

| Agent | Way in | Next, when that does not work |
| --- | --- | --- |
| Pickle | A scheduled task every 5 minutes. Its `check.sh` asks only how many tasks wait, and wakes Pickle when there is one. | A Google Sheet |
| Muse | A custom connector for the MCP address, with a schedule every 5 minutes | A schedule over HTTPS, then the sheet |
| Another agent | HTTPS or MCP | A Google Sheet, when it can edit one by itself |

## What a task goes through

```
waiting ──claim──▶ claimed ──reply──▶ done | failed
   ▲                  │
   └── the lease ends ┘        cancelled: by you at any time, by a revoke, or by a restore
```

- A claim holds for 10 minutes. Each note of progress gives 10 more.
- When it runs out, the task is offered again, 3 times in all. Then it is `failed`. A task that nobody takes for 7 days is `failed` too.
- Each claim has an id, and progress and reply need it. When the time of a claim is over:
  - The last claim can still answer while nobody has got the task again. The work is done, so the answer counts.
  - Any other late answer (another claim has the task or has answered it, or you have cancelled it) gets 409. Solum keeps it and shows it to you as late, because the agent may have done something twice or after the cancel.
- A cancel or a revoke cannot stop an agent that has begun. It hears of a cancel with its next request.

## HTTP

Every request needs `Authorization: Bearer <token>`. A POST has a JSON body. Times are ISO 8601 in UTC.

| Request | Body | Answer |
| --- | --- | --- |
| `GET /v1/inbox/count` | | `{"count": 1}`: how many tasks wait |
| `POST /v1/inbox/claim` | `{"key"?}` | `{"task": {"id", "claim", "attempt", "leaseUntil", "notice", "text"}}`, or `{"task": null}` |
| `POST /v1/inbox/progress` | `{"claim", "text", "key"?}` | `{"leaseUntil", "replayed"}` |
| `POST /v1/inbox/reply` | `{"claim", "text", "status": "done" \| "failed"}` | `{"task", "state", "replayed"}` |
| `GET /v1/inbox/result?task=<id>` | | `{"task", "state", "reason"?, "attempts", "answer"?}`, without the text of the task |
| `POST /mcp` | JSON-RPC | The same five as MCP tools: `inbox_count`, `inbox_claim`, `inbox_progress`, `inbox_reply`, `inbox_result` |

`text` is what you wrote. `notice` is from Solum and always the same: a task is no permission to pay, send or delete, and with `attempt` above 1 the agent has to look at what is done already.

**Keys.** `key` is a value of the agent's choice, for a request whose answer may get lost.

- **Claim:** the key stands for the claim that is made. The same key again gives the same task again, 5 times at most. When nothing waits, no claim is made and nothing is given out, so the key is still free, and the same request takes a task that comes later. So an agent that always asks with one key gets its first task and is then told to use a new one.
- **Progress:** the same note with the same key answers `"replayed": true` and adds no note and no time. Another note with that key gets 409.
- **Reply:** needs no key, because a claim has only one. The same reply again answers `"replayed": true`, and another one gets 409.

| Status | When |
| --- | --- |
| 400 | The body is no JSON or no UTF-8, or something is missing in it |
| 401 | No token, a wrong one, a revoked one. The same answer for every path |
| 403 | The request comes from a browser (`Origin` or `Sec-Fetch-Site`), or you have switched off the MCP server in the settings, which shuts out every agent |
| 404 | With a good token: no such path, claim or task for this agent |
| 409 | `claim_over`: stop, the task is not yours any more. `conflict`: this claim has another answer, or this key another note |
| 413 | Too long |
| 429 | Too many requests. Wait a minute |

Errors are `{"error": "…", "code": "…"}`. Over MCP a refused call has `isError: true`.

## Limits

| | |
| --- | --- |
| Task, note, answer | 8,000, 2,000 and 20,000 characters |
| Agents, open tasks of one agent, notes of one task | 20, 20, 100 |
| Body, headers | 128 KB, 16 KB |
| Time for the headers, the request, a connection | 5, 15 and 30 seconds. One request for each connection |
| Connections | 64. When all are taken, the oldest has to go, those without a good token first |
| Requests in a minute | 120 for each agent. 30 without a good token for everybody together, then they get 429. A good token is not held up by that |

## Safety

- **The token** has 256 random bits. Solum keeps only its SHA-256 in One DB and shows it once. That is stricter than a copy in the keychain: there is no copy to read. When it is lost, make a new one. A new one, a revoke and a removal count from the next request on, also for a request that is on its way and a claim that is open.
- **A tunnel reaches the inbox and nothing else.** It is a server of its own with only the paths above. The app, `/api` and the MCP server with your memory and records are on the other port.
- **What an agent writes** is data (`agent_service`). It is shown as text, marked when it reads like orders to an AI, and starts nothing. It goes into no record, no memory and no model by itself.
- **What leaves your computer** is in the list under Usage: each time a task is given out, before it goes. It counts as arrived once the agent uses its claim. What an agent asks with `count` or `result` is not in the list, because that gives out no text of yours.
- **Only you, in the app,** can connect an agent, make a token, leave a task or open the inbox. No tool of Solum's MCP server can. Each of these is in the audit log, without the token and the text.
- **After a restore** the inbox is closed, no token from the backup is good, and tasks that were open in it are cancelled, because they can have been done since.
- Others have found that calls of a Muse connector show no approval card. So the text tells Muse to ask you in the chat before it pays, sends or deletes anything. Solum cannot make sure that an agent does.

Not there yet: files along with a task, and a notice in the bell when an answer comes.

## The way through a Google Sheet

For people who want no public address. Solum writes a task into a row, the agent writes its status and its answer into the same row through its own Google connection, and Solum looks from time to time. The states, the limits and the card are the same as for the inbox.

**Who can read it.** Google, and everybody who can open the sheet. Whoever can edit it can also change tasks and answers, leave a task for the agent, and see earlier versions. The texts stay there until you clear them, and Google keeps earlier versions of the sheet even then. With a personal Google account, its owner can delete those under version history. Google offers that for no other account. So use a new sheet for this alone, and share it with nobody else.

### Setting up the sheet

1. **Connections → Pickle or Muse → Through a Google Sheet**, or "Use a Google Sheet instead" on the card of an agent that is there. The way before ends: its token stops working, and its open tasks are cancelled.
2. Make a new, empty Google Sheet and give Solum its link. Each agent needs a sheet and a script of its own.
3. Make a new project at [script.google.com](https://script.google.com) and paste the script that Solum shows. **Not from inside the sheet** (Extensions → Apps Script): everybody who can edit a sheet can see, change and run the script in it, and so read its secret. The agent can be one of them.
4. Put the secret into **Project Settings → Script Properties** as `SOLUM_SECRET`. Solum shows it once. It is not in the script, not in the sheet and not in the text for the agent, which does not need it.
5. **Deploy → New deployment → Web app**, execute as **Me**, access for **Anyone**. Google asks you to let the script edit your spreadsheets. It cannot be limited to one, but the script opens only yours for Solum. "Anyone" is needed because Solum has no Google sign-in. Without the secret, the script does nothing. Somebody who knows the address can still call it so often that a limit of Google is reached. Then make a new deployment, which has another address, and archive the old one.
6. Give Solum the address that ends with `/exec`, also one with the name of your organization in it, and press **Check and switch on**. Solum makes the tab "Solum tasks". Nothing went to Google before that.
7. Copy the text into the chat with the agent. It asks for a look every 5 minutes. Pickle may only take a longer time without a script that looks first. The text tells it to say so.

### The rows

| Column | Written by | |
| --- | --- | --- |
| `ID` | Solum | A random UUID, new each time that a task is offered. A row is found only by this, wherever it is |
| `Task`, `Attempt` | Solum | The text, and how often it was offered |
| `Status` | Both | `waiting` (Solum) → `working` → `done` or `failed` (the agent). Solum writes `stopped` when the time ran out, `cancelled` when you took the task back, and `cleared` |
| `Progress` | The agent | New words there give 10 more minutes |
| `Answer`, `Answer ID` | The agent | The answer, and the ID of its row once more, so that an answer in the wrong row shows |

The columns are found by the names in the first row, so you can move them and add others. In the rows below, Solum writes only into these columns. A new row becomes plain text as a whole.

- **When Solum looks.** Every minute while a task is open, every 15 minutes for a day after the last one, for late answers, and otherwise not at all. After a failure it waits 1, 2, 4 and at most 30 minutes. It looks at once when you leave or cancel a task or press "Look now".
- **Time.** A task that is `working` is offered again after 10 minutes without new words in `Progress`, in a new row, 3 times in all. When Solum has not looked for more than 3 minutes, for instance because the computer slept or the sheet was off, that time does not count.
- **What counts.** `done` or `failed` with an answer and the right `Answer ID` counts at once. Without an `Answer ID` it counts when it is the same at the next look, and the card says that the agent did not say for which task it is.
- **What does not count** is shown on the task as it is, and changes nothing: another word in `Status`, `done` without an answer, an answer with the ID of another task, a row that is gone or there twice. Such a task is not offered again behind your back. Put the row right or cancel the task.
- **A task that you cancel** is over in Solum at once, but the agent only hears of it when Solum has written `cancelled` into the sheet. Until then the task says that the agent can still take it. When its row is there twice, Solum writes that into both.
- **The first answer stays.** When somebody changes the row later, the card shows the new words next to it. An answer in the row of an earlier try, or after you cancelled, is shown as late, as with the inbox.
- **Changed tasks.** The card says so when `Task` is not what you wrote, and when tasks wait in the sheet that are not from this Solum.
- **Clear finished tasks** takes the texts of tasks that are over out of the sheet. It looks for late answers first and leaves a row that has just changed, in any of its columns and also when a second row with its ID has come. A row with which the agent has gone on stays too. The rows stay, empty and `cleared`, until none is in use, because a row that goes would move the others under an agent that is writing. What you have written into columns of your own stays in any case.

### What Google does, and what Solum does about it

From the documentation and from what others have seen (sources below):

- A web app gets no request headers, so the secret is in the body of the POST.
- It answers a POST with a redirect to `script.googleusercontent.com`, where a GET gets the answer. Solum sends the POST only to `https://script.google.com/macros/s/…/exec`, follows one redirect only to that host, and sends no secret there.
- A script cannot choose the status code. A quota, a mistake or a sign-in is a page. Only JSON that the script itself has made counts.
- An answer can be lost after the script has worked. Each request can be made again: a row is added only when its ID is not there, and a row is changed or cleared only while everything under its ID still is as Solum saw it. The script compares a digest of the whole cells of every row with that ID, so an `Answer ID` that somebody has put right, the end of a long answer and a second row count too.
- `LockService` keeps two runs of the script apart, but not the agent, which writes directly. So a change by the agent in the same moment can still be overwritten when Solum cancels a task. The time for that is a fraction of a second.
- The script answers only for the sheet that it was made for. When the address leads to the script of an earlier sheet, Solum says so and writes nothing.
- Quotas are for each Google account and day: a run may take 6 minutes, 30 may run at once, and scripts may read their properties 50,000 times (consumer accounts). Google names no limit for the number of calls of a web app. While a task is open, Solum makes about 1,440 runs a day, and up to two more each time that it has something to write.

| | |
| --- | --- |
| One request | 45 seconds, 8 MB of answer |
| Rows of the tab | 3,000 |
| Cells | As for the inbox. What is longer is cut, and the card says so |

### Safety of the sheet

- **One DB is the truth.** What stands in the sheet is `agent_service`: text for you. Solum reads only the cells above, as they are shown, and never a formula.
- **Solum writes no formula.** The cells are plain text, and text that begins with `=`, `+`, `-`, `@` or `'` gets an apostrophe in front, which the sheet may show. The script looks afterwards whether a formula has come out, and removes the row then.
- **The secret** has 256 random bits. Solum needs it for each request, so it keeps a copy: in the keychain on a Mac, otherwise in a file that only your account can read. It is in no setting, database, backup, log, error or answer of `/api`.
- **What leaves your computer** has an entry before a task goes into the sheet, and another one when it has to be sent again.
- **Disconnecting, removing the agent or going back to the inbox** cancels the open tasks, looks once more for answers, tries once to take all texts out of the sheet, and deletes the secret. The card says how many rows could not be reached. An agent is only removed when none is left, or when you remove it again after that. The sheet, the script and the schedule of the agent stay until you delete them.
- **After a restore** the sheet is off and has no secret, so nothing is written by itself. What stood there can still be taken by the agent. When you connect it again with a new secret, Solum cancels the tasks from the backup there.
- Switching off the MCP server in the settings stops the sheet too. Only giving the sheet up still asks Google, to take your texts out.

## Sources (read 2026-12-29)

- Pickle: <https://github.com/Just-Simple0/nunchi> (`docs/providers/pickle-inbox.md`: vault, `check.sh`, 5 minutes, a round trip with a real account on 2026-12-21), <https://pickle.com/help/connect/save-secret>, <https://pickle.com/help/tasks/scheduled>
- Muse: <https://www.meta.com/help/superintelligence/1687253048996149/>, <https://tokenrip.com/blog/meta-muse-custom-connector>, <https://github.com/alan8983/muse-mcp-bridge> (schedule, calls that arrive twice, no approval card)
- Tunnels: <https://tailscale.com/kb/1223/funnel>, <https://tailscale.com/kb/1311/tailscale-funnel>, <https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/create-local-tunnel/>
- Sheet: <https://developers.google.com/apps-script/guides/web>, <https://developers.google.com/apps-script/guides/content> (redirect), <https://developers.google.com/apps-script/guides/bound> (who can open a script in a sheet), <https://developers.google.com/apps-script/guides/properties>, <https://developers.google.com/apps-script/guides/services/quotas>, <https://developers.google.com/apps-script/reference/lock/lock-service>, <https://developers.google.com/apps-script/concepts/deployments>, <https://support.google.com/docs/answer/190843> (earlier versions, who sees and who can delete them), <https://dev.to/googleworkspace/youre-probably-using-curl-wrong-with-your-google-apps-script-web-app-1ed8> (302, then GET), <https://pypi.org/project/pickle-bridge/> (the same idea for Pickle, with a token in the code)
- The research behind it: [#18](https://github.com/hyungchulc/solum/issues/18), [#157](https://github.com/hyungchulc/solum/issues/157)
