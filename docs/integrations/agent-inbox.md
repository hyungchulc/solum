# The inbox for agents in the cloud

Pickle and Muse are personal agents that run in the cloud. They cannot reach an app on your computer, so Solum offers a place where they look by themselves: you leave a task in **Connections → Inbox for agents in the cloud**, the agent takes it, says how it goes and leaves its answer.

**Not tried with a real account.** The inbox is tested with made-up agents over real HTTP and MCP, and the public address with a made-up `tailscale` program and a made-up https server. The texts for Pickle and Muse follow what their makers and other users have published (sources below). No real Pickle, Muse, Tailscale or Cloudflare account was used, no real tunnel was opened, and the real public name servers were not asked.

## How a task goes over and comes back

Directly, between the agent and Solum on your computer. Nothing lies in a shared document or on a server of Solum in between.

1. You write a task in the card of the agent. It waits in One DB on your computer.
2. About every 5 minutes the agent asks the public address of the inbox whether there is something. So a task can wait that long, and it waits while your computer is off or asleep.
3. The agent takes the task with its token, says how it goes, and sends its answer to the same address.
4. Solum shows the answer in the same card.

## What you do once

1. **Open the inbox.** Solum then listens on a second port of this computer, 47823 unless you choose another one. It is off until you do that, and nobody on the internet gets there yet. The app, your notes and your chats are not on it. What you have allowed an agent is: pages of the memory, or a connection such as Gmail. What you were shown then is the port and the address; Solum takes agents only at exactly that port and address in this workspace. From then on it opens again whenever Solum starts, until you close it. After a restore you open it again with the button.
2. **Give it an address.** Pickle and Muse run in the cloud, so the inbox needs a public https address. "Get an address with Tailscale" does that with [Tailscale Funnel](#the-public-address). You need Tailscale on this computer and an account there.
3. **Connect the agent.** Solum shows its token once. Copy the text into the chat of the agent, and put the token into Pickle's secret card or Muse's secure prompt when it asks. The token is not in the text.

| Agent | Way in | Another way for the same agent |
| --- | --- | --- |
| Pickle | A scheduled task every 5 minutes. Its `check.sh` asks only how many tasks wait, and wakes Pickle when there is one. | |
| Muse | A custom connector for the MCP address, with a schedule every 5 minutes | A schedule that asks over HTTPS |
| Another agent | HTTPS or MCP | |

### An agent of your own

**Connect another agent** gives any agent that can use HTTPS or MCP a place of its own, with a name and a token (#487). It comes to the inbox like Pickle and Muse, with the same tasks and the same rules. Solum never calls it: there is no field for an address of the agent, and an address in its name or in what it says about itself is only text.

The card of each agent, also of Pickle and Muse, says how far it has got. That comes only from what the agent has done with the token it has now:

| Known so far | What it takes | What to do next |
| --- | --- | --- |
| Only the token is made | | Set the agent up with the text |
| It came in | One request with its token | Send the test task |
| It took a task | A claim | Look at the task |
| It took a task and sent an answer | An answer that says `done` and counted. The time is that of the last one | |

- A new token begins again at the top. Deleting a task takes nothing away.
- When it has come before, but not for more than 15 minutes, the card says so, and where to look.
- None of these says that the agent is connected at this moment, or who is behind the token.
- A token ends when you make a new one, revoke it, remove the agent or restore a backup, and by itself when you have given it an end, see below. Tasks that a revoke has cancelled stay cancelled, and one that the agent had already is not given out again by itself.

**Send the test task** leaves an ordinary task with a fixed text that you see beside the button: the agent is to answer with one word and do nothing else. It goes only when you press, stands in the list under Usage like any other, and only one is open at a time. When an answer comes, both ways work.

**What it says about itself.** An agent can send `hello`: a sentence on what it is, and a list of what it can do. That is optional, and agents from before it was there go on as they are. The card shows it as the words of the agent. Nobody checks it, it opens nothing, and it is gone with the token.

**An end for the token.** When you make a token, you choose how long it is good: without an end (as before), 30 days, 90 days or a year. The card shows the day, and warns from a week before. After that the agent gets nothing and is told so with an answer of its own (401 with `"code": "token_expired"`); a stranger or an older token still hears only that a good token is needed. Open tasks stay. One press on **Make a new token** makes one that is good for as long as the last one, and you put it into the agent again. Tokens from before this choice have no end.

**Icon.** A press on the icon in the card changes it: one of Solum's own, or a picture. Solum makes the picture 64 × 64 on this computer and keeps only that. It is never loaded from an address, and no agent gets it.

**Files as results.** With its answer, an agent can hand in up to 5 files: pictures (PNG, JPEG, GIF, WebP, HEIC), sounds (WAV, MP3, Ogg, FLAC, M4A), PDF, ZIP with Office files, and text in UTF-8. Each has at most 1 MB and all together 2 MB. This is the whole request, with a small table as `table.csv`:

```sh
curl -sS "$ADDRESS/v1/inbox/reply" -H "Authorization: Bearer $SOLUM_INBOX_TOKEN" -H "Content-Type: application/json" \
  -d '{"claim": "<claim of the task>", "status": "done", "text": "The table is in the file.",
       "files": [{"name": "table.csv", "contentBase64": "ZGF5LGNvc3QKTW9uLDEyCg=="}]}'
```

Over MCP it is the argument `files` of `inbox_reply`.

- Solum tells what a file is from its content and not from its name. Programs and everything else that it does not know are refused, and then nothing of the answer is taken, so the agent can send it again without that file.
- A name loses folders and hidden characters. A text whose ending could start or draw something, such as `.sh`, `.command`, `.html` or `.svg`, gets `.txt` behind it, and a file whose ending does not fit its content gets the right one.
- The files stay in the database of Solum with the task. Nothing opens, shows or searches them, they are in no folder, and no model gets them.
- **Save into One DB** makes a record with the file attached, marked as made by this agent. Only that press does it, and only within Solum. From then on it is an attachment like any other, so look before you open it: Solum has not checked it for anything harmful.
- Deleting the task or removing the agent deletes them. What you have saved stays. They are in backups, and in "Export everything" as data in `inbox-files`, not as files. Sync does not send them.

**Your own note.** In the card you can write down what you want to give this agent. It stands beside the field for a new task. It is only for you: no agent gets it, and Solum does not compare tasks with it.

## The public address

The button first only looks (`tailscale status --json`, `tailscale funnel status --json`), also in the Mac app of Tailscale, whose command is not on the `PATH`. Then Solum shows the address and asks. After your yes it runs `tailscale funnel --https=<port> <local port>` as a program of its own, never with `--bg`. That local port belongs to a small guard program of Solum, which passes requests on to the inbox port while solumd runs.

- **The first time**, Tailscale wants your approval on a page of its own. Solum shows the link, but only one that begins with `https://login.tailscale.com/`, and stops the waiting program. Allow Funnel there and go on in Solum.
- **What else you serve with Tailscale stays as it is.** Funnel has three public ports: 443, 8443 and 10000. Solum takes the first one where nothing is, looks again right before it does so, and opens nothing when all are taken. With 8443 or 10000 the port is part of the address. When that would be another address than the one you said yes to, Solum asks again.
- **It is there only while Solum runs.** Tailscale ends an address that was opened like this when the program ends, and keeps nothing of it in its settings ([their words](https://tailscale.com/blog/reintroducing-serve-funnel)). When solumd stops or is killed, or `tailscale` ends by itself, the guard program at once lets nobody in (401). It waits until `tailscale` has really ended, and keeps its local port and refuses everybody there until Tailscale no longer says that a public address leads to it. So another program cannot take that port when solumd ends, however it ends. That holds for as long as the guard itself runs, see "What Solum cannot keep" below. When Solum starts again, it opens the inbox and the same address again, and only that one, unless you have closed the inbox or switched the address off. When Tailscale is not ready yet at that moment, it tries again as below. If this computer has another name in Tailscale by then, or something else has the public port, Solum asks you again.
- **When Tailscale closes it** while the inbox is open, such as for an update, Solum tries again by itself, first after 15 seconds and then less and less often, up to every 5 minutes.
- **Closing the inbox** shuts out every agent at once, then ends the address. Solum gives the port back only when Tailscale says that nothing public leads there any more. Until then it keeps the port and refuses everybody there (401), and the card says so. The same holds for the old port when you choose another one, and for a revoke in the list of what you have allowed.
- **One that you opened yourself** is never taken over. Solum shows it, and the command to switch it off, and opens nothing of its own while that public port is in use. It never switches it off. While it still leads to the inbox, closing the inbox keeps the port, as above, also after Solum has ended normally. Switch off such an address yourself, or give it under **Another way** as your own tunnel: only then is the port kept when Solum is killed, too.
- **What Solum cannot rule out:** you, or another program, can change what Tailscale serves at the very moment when Solum has looked. Tailscale has no way to do both in one step. Solum takes a port only where it has just seen nothing, looks again afterwards whether the address leads to the inbox and nowhere else, and never changes or removes an entry of somebody else.
- **On a Mac** it depends on which Tailscale is installed whether Funnel can lead to a port. By Tailscale's docs the open source one (`brew install tailscale`) can. Their pages do not say the same everywhere about the apps, so Solum promises nothing there. It shows what Tailscale answers.
- **A restore from a backup** opens nothing.

**Another way.** The card also has the commands for a terminal: Tailscale Funnel in the background, and a named Cloudflare tunnel. That one needs a domain of yours at Cloudflare, and Cloudflare can read what goes through. Never lead a tunnel to port 47821, the one of the app. Solum does not close such a tunnel. While an address of such a tunnel is given, closing the inbox or moving its port keeps the port and refuses everybody there (401) until you remove the address, because Solum cannot see whether a tunnel it did not open still leads there. So that this holds when Solum ends, is killed or crashes, a small program of Solum has the same listening socket from the moment when the address is given. So the port does not become free when only solumd ends. For an address of Tailscale it goes when Tailscale says twice in a row that nothing public leads to the port. No `tailscale` program, no answer and an unclear one count as no. For another service nobody but you knows, so it stays until the computer is switched off or you say in Solum that the address is gone. When Solum starts again, that program goes on listening and hands each request to Solum. The port has no other owner in between, for as long as that program runs. Each of the two shows first that it is the right one, without sending the secret for that.

**What Solum cannot keep.** These small programs cover an end of solumd: that you quit it, that it is killed, that it crashes. They do not cover their own end. The port is free, and any program on this computer can take it and get what agents send there, their tokens included:

- when the small program itself is killed. While solumd runs, it takes the port back as soon as it hears of that, which takes some milliseconds. Another program can be faster. When solumd is not running, nobody takes it back.
- after a restart or a crash of the computer, until Solum runs. A tunnel that starts with the computer, such as `tailscale funnel --bg` or a service of `cloudflared`, is there before that.

When another program has the port, the card says so. **Then switch off the tunnel at once**, where you have opened it, and give every agent a new token. Solum cannot switch off an address that it has not opened. Its warning changes nothing about where the address leads. And stop a tunnel of your own whenever you do not use it.

### Does it reach this computer?

Solum tries it only when you press the button. It does not try it by itself after you have made the address public, nor when the inbox or the address is opened again. It asks two public name servers, 1.1.1.1 (Cloudflare) and 8.8.8.8 (Google), for the name, connects to the public address that they give, and sends `GET /v1/inbox/count` with a value made for this one request. The inbox knows that value and notes that it came. The answer is the same 401 that a stranger gets.

The name servers of this computer are not used, because on a computer with Tailscale they can give the address inside your tailnet. That one works without any public address.

| Result | What it means |
| --- | --- |
| Yes | The request came in here |
| Something else | Something answers, but the request did not arrive in this inbox |
| Not public yet | The name is not known in public, or only with a private address. That can take up to 10 minutes after opening |
| No answer | Nothing answers there |
| No secure connection | The certificate is missing or not good for the name |
| Name servers | They could not be asked |

It says how it was at that time. It cannot say whether Pickle or Muse themselves get through. "Last check-in" in the card of the agent does.

### A way for Muse without a public address

Meta has a [Muse Gadget SDK](https://github.com/meta/muse-gadget-sdk) (Apache-2.0). A program with it keeps a connection of its own to Muse, and `musegadget send-user-msg --session-id … --wait` could hand over a task at once. Solum does not use it: it has to be paired over Bluetooth with the phone app, its token is for personal, non-commercial use, there is no official version for the Mac, and as it is, it lets Muse run commands on the computer.

## What a task goes through

```
waiting ──claim──▶ claimed ──reply──▶ done | failed
   ▲                │   ▲
   │         no word│   │progress       cancelled: by you at any time, by a revoke, or by a restore
   │                ▼   │
   └── only you ── silent ──reply──▶ done | failed
```

- A claim holds for 10 minutes. Each note of progress gives 10 more.
- When it runs out, the task is `silent`. The agent can have stopped, or can be slow and still at work, and Solum cannot tell which. So the task is **not** offered again by itself, because it would then be done twice:
  - Solum shows you that there was no word, and since when. It also counts under live activity as something to look at.
  - The next progress or answer of that agent counts as before, however late it is.
  - **Give it out again** is yours to press. Look first at what is done already. If the agent is heard of before the next run takes the task, it keeps it.
- A task that nobody takes for 7 days is `failed`, and so is one with no word for 7 days. An answer after that still counts.
- Each claim has an id, and progress and reply need it. After you have given a task out again:
  - The claim before can still answer while nobody has got the task again. The work is done, so the answer counts.
  - Any other late answer (another claim has the task or has answered it, or you have cancelled it) gets 409. Solum keeps it and shows it to you as late, because the agent may have done something twice or after the cancel.
- A cancel or a revoke cannot stop an agent that has begun. It hears of a cancel with its next request.

## HTTP

Every request needs `Authorization: Bearer <token>`. A POST has a JSON body. Times are ISO 8601 in UTC.

| Request | Body | Answer |
| --- | --- | --- |
| `GET /v1/inbox/count` | | `{"count": 1}`: how many tasks wait |
| `POST /v1/inbox/claim` | `{"key"?}` | `{"task": {"id", "claim", "attempt", "leaseUntil", "notice", "text"}}`, or `{"task": null}` |
| `POST /v1/inbox/progress` | `{"claim", "text", "key"?}` | `{"leaseUntil", "replayed"}` |
| `POST /v1/inbox/reply` | `{"claim", "text", "status": "done" \| "failed", "files"?}`, `files` is a list of `{"name", "contentBase64"}` | `{"task", "state", "replayed"}` |
| `GET /v1/inbox/result?task=<id>` | | `{"task", "state", "reason"?, "attempts", "answer"?}`, without the text of the task |
| `POST /v1/inbox/hello` | `{"about", "can"?}`, `can` is a list of short texts | `{"noted": true}`. Optional, see [An agent of your own](#an-agent-of-your-own). The next one takes its place |
| `POST /v1/memory/search` | `{"query", "limit"?, "layer"?}` | `{"hits"}`: Memory Forest pages the agent of the token may read, and only those. A connected Agent Memory Forest cannot be searched with some folders only: that is refused with words that say so |
| `POST /v1/memory/read` | `{"path", "lineStart"?, "lineEnd"?}` | `{"path", "content", "totalLines", "revision"}` |
| `POST /v1/memory/timeline` | `{"since"?, "until"?, "subject"?, "limit"?, "keep"?}` | `{"entries", "note"?}` within the grant, in the order of time. With a limit the newest ones, or the oldest with `"keep": "oldest"`, and a note that there are others |
| `POST /v1/memory/propose` | `{"path", "layer", "content", "mode"?, "authorModel"?, "session"?, "evidenceRefs"?}` | `{"proposal"}`: a pending proposal; nothing is written until you approve it |
| `GET /v1/connections`, `POST /v1/connections/request`, `POST /v1/connections/call` | [Connections](../connectors.md) | The connections that you have allowed the agent of the token, such as reading Gmail. `request` asks you for one, and `call` uses one that you have allowed. Never a token of a connection |
| `POST /mcp` | JSON-RPC | The same as MCP tools: `inbox_count`, `inbox_claim`, `inbox_progress`, `inbox_reply`, `inbox_result`, `inbox_hello`, with `memory_search`, `memory_read`, `memory_timeline`, `memory_propose_write`, and `connections_list`, `connections_request`, `connections_call` |

What the user excludes by a word is left out of memory pages, hits and what a connected service answers: `keptBack` and the line “(kept back by the user)” say that something is missing, not what, and a search does not even say that ([rules](../security.md#what-the-user-excludes)).

The memory tools are the Memory Forest permission of #524: closed until you allow Memory Forest access for that inbox agent
(the agent asks once, and the request appears in `GET /api/forest-grants`), with the same `all` / `folders` / `tags`
scope as an agent over MCP. The agent is the inbox agent the token belongs to; an `agent` or `agentId` argument or a
`clientInfo` in a request changes nothing. A proposal also needs the grant in `propose` mode (a `read-only` grant is
refused at once) and a page inside its scope as the change would leave it (for `tags`, the front matter of the page
after the change). It stays pending in Memory Forest and in `GET /api/forest-proposals` until you approve or reject it
in Solum. No tool here approves, commits or rolls back a proposal, and the app's own routes are not on this port.
The audit entry of a proposal names the agent, the proposal id, the outcome and the scope only — never the page, its
content or the token.

`text` is what you wrote. `notice` is from Solum and always the same: a task is no permission to pay, send or delete, and with `attempt` above 1 the agent has to look at what is done already.

**Keys.** `key` is a value of the agent's choice, for a request whose answer may get lost.

- **Claim:** the key stands for the claim that is made. The same key again gives the same task again, 5 times at most. When nothing waits, no claim is made and nothing is given out, so the key is still free, and the same request takes a task that comes later. So an agent that always asks with one key gets its first task and is then told to use a new one.
- **Progress:** the same note with the same key answers `"replayed": true` and adds no note and no time. Another note with that key gets 409.
- **Reply:** needs no key, because a claim has only one. The same reply again, with the same files, answers `"replayed": true`, and another one gets 409.

| Status | When |
| --- | --- |
| 400 | The body is no JSON or no UTF-8, or something is missing in it |
| 401 | No token, a wrong one, a revoked one. The same answer for every path. For a token that has come to its end, `"code": "token_expired"` as well |
| 403 | The request comes from a browser (`Origin` or `Sec-Fetch-Site`), you have switched off the MCP server in the settings (which shuts out every agent), or a Memory Forest read or proposal was refused (no grant, switched off, revoked, expired, outside the scope, invalid path, or a read-only grant for a proposal) |
| 404 | With a good token: no such path, claim, task or memory page for this agent |
| 409 | `claim_over`: stop, the task is not yours any more. `conflict`: this claim has another answer, or this key another note |
| 413 | Too long |
| 429 | Too many requests. Wait a minute |
| 503 | The inbox is closed right now, or has just been closed, moved or changed |

Errors are `{"error": "…", "code": "…"}`. Over MCP a refused call has `isError: true`.

## Limits

| | |
| --- | --- |
| Task, note, answer | 8,000, 2,000 and 20,000 characters |
| Hello: `about`, entries of `can`, each entry | 300 characters, 12, 80 characters |
| Files of one answer | 5, each 1 MB, together 2 MB |
| Agents, open tasks of one agent, notes of one task | 20, 20, 100 |
| Body, headers | 128 KB, and about 2.9 MB for an answer and over MCP; 16 KB |
| Time for the headers, the request, a connection | 5, 15 and 30 seconds. One request for each connection |
| Connections | 64. When all are taken, the oldest has to go, those without a good token first |
| Requests in a minute | 120 for each agent. 30 without a good token for everybody together, then they get 429. A good token is not held up by that |

## Safety

- **The token** has 256 random bits. Solum keeps only its SHA-256 in One DB and shows it once. That is stricter than a copy in the keychain: there is no copy to read. When it is lost, make a new one. A new one, a revoke and a removal count from the next request on, also for a request that is on its way and a claim that is open.
- **A tunnel reaches the inbox and what you have allowed that agent, nothing else.** It is a server of its own with only the paths above. The app, `/api` and the MCP server with your records are on the other port. Memory Forest is reachable here only through the three read tools and the propose tool, and only with the Memory Forest permission of that inbox agent (#524): revoked, switched off or expired, the next call is refused. A proposal needs a `propose`-mode grant inside its scope and waits for your own yes in Solum; the inbox has no tool that approves or commits it. The inbox token is the agent's identity there; revoking it or removing the agent revokes that permission too. A connection such as Gmail needs your yes to that agent as well.
- **What an agent writes** is data (`agent_service`). It is shown as text, marked when it reads like orders to an AI, and starts nothing. It goes into no record, no memory and no model by itself.
- **What leaves your computer** is in the list under Usage: each time a task is given out, before it goes. It counts as arrived once the agent uses its claim. What an agent asks with `count` or `result` is not in the list, because that gives out no text of yours.
- **Only you, in the app,** can connect an agent, make a token, leave a task or open the inbox. No tool of Solum's MCP server can. Each of these is in the audit log, without the token and the text.
- **Only what you have opened is open.** It takes a press in the app of this exact workspace, after Setup, that names the exact port and address that were shown. That yes is bound to the workspace generation, the port and the address, and is checked at the start of a request and again after its body. It is also written down, so that a start of Solum opens exactly that again and nothing else. Closing the inbox takes it away first, and so does each change until it has worked. After a restore, in a copy of the workspace, or when another program has the port, nothing opens before a new press, and a listener that an address may still lead to answers everybody with 401. Closing the inbox, switching its address off and revoking a token always work.
- **Trying the address is its own press.** The check asks the public name servers and connects to the address only when you press its button. Making the address public does not start it.
- **After a restore** the inbox is closed, nothing opens by itself, no token from the backup is good, and tasks that were open in it are cancelled, because they can have been done since.
- Others have found that calls of a Muse connector show no approval card. So the text tells Muse to ask you in the chat before it pays, sends or deletes anything. Solum cannot make sure that an agent does.

Not there yet: files that you give along with a task, and a notice in the bell when an answer comes.

## Sources (read 2026-12-29)

- Pickle: <https://github.com/Just-Simple0/nunchi> (`docs/providers/pickle-inbox.md`: vault, `check.sh`, 5 minutes, a round trip with a real account on 2026-12-21), <https://pickle.com/help/connect/save-secret>, <https://pickle.com/help/tasks/scheduled>
- Muse: <https://www.meta.com/help/superintelligence/1687253048996149/>, <https://tokenrip.com/blog/meta-muse-custom-connector>, <https://github.com/alan8983/muse-mcp-bridge> (schedule, calls that arrive twice, no approval card)
- Tailscale: <https://tailscale.com/docs/features/tailscale-funnel>, <https://tailscale.com/docs/reference/tailscale-cli/funnel>, <https://tailscale.com/docs/reference/tailscale-cli> (ports, approval, `--bg`, where the command of the Mac app is)
- Cloudflare: <https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/create-local-tunnel/>
- Muse Gadget SDK: <https://github.com/meta/muse-gadget-sdk>
- The research behind it: [#18](https://github.com/hyungchulc/solum/issues/18), [#157](https://github.com/hyungchulc/solum/issues/157)
