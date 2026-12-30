# The inbox for agents in the cloud

Pickle and Muse are personal agents that run in the cloud. They cannot reach an app on your computer, so Solum offers a place where they look by themselves: you leave a task in **Connections → Inbox for agents in the cloud**, the agent takes it, says how it goes and leaves its answer.

**Not tried with a real account.** The inbox is tested with made-up agents over real HTTP and MCP. The texts for Pickle and Muse follow what their makers and other users have published (sources below). No real Pickle or Muse account and no real tunnel was used.

## Setting it up

1. **Open the inbox.** Solum then listens on a second port of this computer, 47823 unless you choose another one. It is off until you do that, and nobody on the internet gets there yet.
2. **Open a tunnel** to that port yourself. Solum shows the commands and runs none of them. "Look for Tailscale and cloudflared" only asks the installed programs whether they are signed in (`tailscale status --json`, `cloudflared tunnel list`).
   - Tailscale Funnel: `tailscale funnel --bg 47823`. On a Mac, Funnel needs the open source variant of Tailscale. It is a beta.
   - A named Cloudflare tunnel: needs a domain of yours at Cloudflare. Cloudflare can read what goes through.
   - Never lead a tunnel to port 47821, the one of the app.
3. **Give the https address** that the tunnel shows. It goes into the text for the agent. Solum does not check it.
4. **Connect the agent.** Solum shows its token once. Copy the text into the chat of the agent, and put the token into Pickle's secret card or Muse's secure prompt when it asks. The token is not in the text.

| Agent | Way in | Next, when that does not work |
| --- | --- | --- |
| Pickle | A scheduled task every 5 minutes. Its `check.sh` asks only how many tasks wait, and wakes Pickle when there is one. | A shared Google Sheet. **Not in Solum yet.** |
| Muse | A custom connector for the MCP address, with a schedule every 5 minutes | A schedule over HTTPS, then the sheet |
| Another agent | HTTPS or MCP | |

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
| `POST /v1/memory/search` | `{"query", "limit"?, "layer"?}` | `{"hits"}`: Memory Forest pages the agent of the token may read, and only those |
| `POST /v1/memory/read` | `{"path", "lineStart"?, "lineEnd"?}` | `{"path", "content", "totalLines", "revision"}` |
| `POST /v1/memory/timeline` | `{"since"?, "until"?, "subject"?, "limit"?}` | `{"entries"}` within the grant |
| `POST /v1/memory/propose` | `{"path", "layer", "content", "mode"?, "authorModel"?, "session"?, "evidenceRefs"?}` | `{"proposal"}`: a pending proposal; nothing is written until you approve it |
| `POST /mcp` | JSON-RPC | The same five as MCP tools: `inbox_count`, `inbox_claim`, `inbox_progress`, `inbox_reply`, `inbox_result` — and `memory_search`, `memory_read`, `memory_timeline`, `memory_propose_write` |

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
- **Reply:** needs no key, because a claim has only one. The same reply again answers `"replayed": true`, and another one gets 409.

| Status | When |
| --- | --- |
| 400 | The body is no JSON or no UTF-8, or something is missing in it |
| 401 | No token, a wrong one, a revoked one. The same answer for every path |
| 403 | The request comes from a browser (`Origin` or `Sec-Fetch-Site`), you have switched off the MCP server in the settings (which shuts out every agent), or a Memory Forest read or proposal was refused (no grant, switched off, revoked, expired, outside the scope, invalid path, or a read-only grant for a proposal) |
| 404 | With a good token: no such path, claim, task or memory page for this agent |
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
- **A tunnel reaches the inbox and nothing else.** It is a server of its own with only the paths above. The app, `/api` and the MCP server with your records are on the other port. Memory Forest is reachable here only through the three read tools and the propose tool, and only with the Memory Forest permission of that inbox agent (#524): revoked, switched off or expired, the next call is refused. A proposal needs a `propose`-mode grant inside its scope and waits for your own yes in Solum; the inbox has no tool that approves or commits it. The inbox token is the agent's identity there; revoking it or removing the agent revokes that permission too.
- **What an agent writes** is data (`agent_service`). It is shown as text, marked when it reads like orders to an AI, and starts nothing. It goes into no record, no memory and no model by itself.
- **What leaves your computer** is in the list under Usage: each time a task is given out, before it goes. It counts as arrived once the agent uses its claim. What an agent asks with `count` or `result` is not in the list, because that gives out no text of yours.
- **Only you, in the app,** can connect an agent, make a token, leave a task or open the inbox. No tool of Solum's MCP server can. Each of these is in the audit log, without the token and the text.
- **After a restore** the inbox is closed, no token from the backup is good, and tasks that were open in it are cancelled, because they can have been done since.
- Others have found that calls of a Muse connector show no approval card. So the text tells Muse to ask you in the chat before it pays, sends or deletes anything. Solum cannot make sure that an agent does.

Not there yet: the Google Sheet for people who want no public address ([#199](https://github.com/hyungchulc/solum/issues/199)), files along with a task, and a notice in the bell when an answer comes.

## Sources (read 2026-12-29)

- Pickle: <https://github.com/Just-Simple0/nunchi> (`docs/providers/pickle-inbox.md`: vault, `check.sh`, 5 minutes, a round trip with a real account on 2026-12-21), <https://pickle.com/help/connect/save-secret>, <https://pickle.com/help/tasks/scheduled>
- Muse: <https://www.meta.com/help/superintelligence/1687253048996149/>, <https://tokenrip.com/blog/meta-muse-custom-connector>, <https://github.com/alan8983/muse-mcp-bridge> (schedule, calls that arrive twice, no approval card)
- Tunnels: <https://tailscale.com/kb/1223/funnel>, <https://tailscale.com/kb/1311/tailscale-funnel>, <https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/create-local-tunnel/>
- The research behind it: [#18](https://github.com/hyungchulc/solum/issues/18), [#157](https://github.com/hyungchulc/solum/issues/157)
