# Cloud-agent connection status (#18)

Public documentation rechecked 2026-12-29. This records documented routes, not a live-account test. No provider login, token, request, tunnel, or real task was used.

| Service | Established public capability | Solum route | Remaining verification |
|---|---|---|---|
| Pickle | Scheduled tasks; user-managed vault | Explicit per-agent scoped HTTPS inbox token and setup instructions | Exact secret-to-shell and scheduled precondition behavior with a real eligible account; not a provider task API. |
| Meta Muse | User-created Custom Connector, authorized by the user | Explicit per-agent scoped inbox, via HTTPS or MCP if supported by the account | Custom connector transport/auth and scheduled check-in with a real eligible account; not a provider task API. |
| Custom | A user-owned client capable of HTTPS or MCP | Same scoped inbox and explicit registration | User supplies and configures its own client/tunnel. Tested only with made-up agents over real HTTP and MCP. |
| ChatGPT Dots | Owner-authenticated email task handoff | No automatic Solum handoff: manual email in the owning account | A separately approved mail transport, verified owner sender and reply correlation; no documented direct Dot API/CLI found. See [Dots evaluation](chatgpt-dots.md). |
| Grok Bot | No verified specific public account/task integration found | No direct Grok Bot adapter; generic MCP/SSH support does not connect a Grok account | Official product-specific identity, capabilities and authentication; no Grok Build cloud call. |

Sources: [Pickle scheduled tasks](https://www.pickle.com/help/tasks/scheduled), [Pickle privacy](https://pickle.com/how-your-pickle-protects-your-privacy), [Meta custom connectors](https://www.meta.com/help/superintelligence/1687253048996149/), [OpenAI Dots email](https://help.openai.com/en/articles/20001732-set-up-and-use-your-dots-email), [OpenAI Dots guidance](https://developers.openai.com/training/dots).

Registering an inbox creates a token, not a cloud connection. The catalog distinguishes registration, active token, open local inbox, recent authenticated check-in (15 minutes), older observation, and unavailable provider route. An authenticated check-in does not prove the named provider's identity, an open session, or external tunnel reachability. Renewing a token clears the previous token's check-in evidence. The card of each agent also separates a task that was taken from one that was answered, with the time of the last success ([agent-inbox.md](agent-inbox.md#an-agent-of-your-own)); what an agent says about itself is shown as its own words and counts for none of this. The inbox continues to require direct approval to open, register a token or enqueue a task, and limits the accepted token to that agent's own tasks. There is no automatic provider routing or external message merely from selecting a service. The packaged daemon does not expose its full native API to agents.
