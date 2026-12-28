# ChatGPT Dots handoff evaluation (#54)

Evaluated: 2026-12-29 (KST) from OpenAI's public documentation only. No ChatGPT Dots account or email was used, and no adapter code is included.

**Decision: defer the adapter for now; email is the only documented owner-authorized cross-platform route.** A Dot can be given a task by email when the message is sent **from the email address on the ChatGPT account that owns the Dot**. Solum has no mail channel/credential storage today (that belongs with the channel adapters in #17), and there is no documented direct Dot CLI/API to call with ChatGPT OAuth. The evaluation records what is documented, what still has to be verified on a real Dot, and the re-evaluation triggers.

This tracks under #18 (and overlaps #17 for a messaging/email channel).

## What a Dot is, per OpenAI's documentation

- A personal agent ("dot") with its own cloud computer and browser, reachable in ChatGPT (web, desktop, mobile), by voice call, on Apple Watch, and through connected contact methods: **email**, **Slack**, and **iMessage/RCS** (according to the issue notes; eligible accounts).
- It can use connected computers/apps, delegates to ChatGPT/Codex, keeps context across channels, and has Tasks and memory.
- Auto-review checks consequential actions before they run; the owner can set Custom Rules; the dot can ask the owner before sharing information or contacting people.
- It inherits the permissions of the accounts its owner connected and is limited by workspace app/action settings.

## Documented channels for handing a task to a Dot

| Channel | Setup | Sender / authentication check | Replies & progress | Fit for Solum CLI |
|---|---|---|---|---|
| **Email** (documented) | In the dot's profile: **Customize → Contact info → Set up** next to Email (or ask the dot in chat). Choose a handle (1–30 lowercase letters, digits, hyphens or periods) — a **primary** address only and the handle **cannot be changed** later. Address is `handle@dotmail.com` (personal) or `handle@<workspace-slug>.dotmail.com` (Business). Available on Plus, Pro and Business; on Enterprise email is **off by default during the admin preview**. | Send **from the email address on the ChatGPT account that owns the dot**. OpenAI checks the sender and email authentication; **only the owner** can give tasks by email. The dot does not get access to the rest of the inbox; forwarding a message or attachment is enough to share it. | Reply to the welcome email, email directly, or forward threads/attachments. On Plus/Pro/Business the dot can email other people and read their replies when enabled (workspace settings may limit this); on Enterprise it replies only to the owner by default. | **Viable candidate** for a user-authorized mail handoff with no ChatGPT browser session at send time: send via the user's own mail account (SMTP/mail API) from the owning address, then thread replies by `Message-ID`/`References` in the user's inbox. Requires a mail channel + credential storage (not in Solum today). |
| **Slack** | Connect Slack in the dot's profile; DM the dot or add it to a channel and mention it in a thread. The dot responds to the owner by default; it can ask privately about what it may share in a channel. | Slack access is subject to the owner's permissions and workspace safeguards. | Thread replies; the owner can route updates between ChatGPT and Slack; monitoring must be asked for as a recurring task. | **Unknown** whether a Solum Slack bot can submit tasks to the user's dot; it depends on the dot's Slack connection and workspace permissions. Not documented as an API. |
| **iMessage / RCS** | Eligible accounts (per issue notes). | Account/device based. | Chat. | Not cross-platform CLI (macOS bridge or phone only). |
| ChatGPT app / web / voice / Apple Watch | ChatGPT account. | — | Native. | Manual only. |
| **Direct official API / CLI / ChatGPT OAuth** | — | — | — | **Unknown / not documented.** OpenAI's API reference has no Dot task-submission endpoint; the Compliance API / admin API documents read-only audit and summary surfaces (e.g. dot memories summary) for enterprise admins, not task submission. Community projects such as `dot2api` work by having the Dot connect to a custom MCP connector and claim queued tasks — unofficial and not an official OpenAI interface. |

## Recommended approach (when the owner wants an adapter)

1. **Email handoff first.** It is documented, owner-scoped and cross-platform. A Solum "agent service" for a Dot would:
   - store the user's mail sender configuration (their ChatGPT-account email address, SMTP/IMAP or mail API credentials) — never a ChatGPT password or OAuth token;
   - send the task to the dot's `…@dotmail.com` address from that owning address, with a stable per-task identifier in the subject (e.g. `[solum:<id>]`) and `Message-ID`;
   - read replies in the same mailbox and thread them by `References`/`In-Reply-To` to update the task status; attachments are forwarded files, not shared inbox access.
2. **Verify on a real dot before promising anything.** Still unverified:
   - acceptance of mail sent by a standard SMTP/API client from the owning address (SPF/DKIM/DMARC alignment of the sender domain);
   - reply threading and whether progress messages arrive before completion;
   - attachment and forwarded-thread handling;
   - rate/size limits and what happens on a business/enterprise workspace where email is off;
   - whether "only the owner" is enforced by exact address match (e.g. aliases or plus-addresses of the owning account).
3. **Do not** attempt a ChatGPT OAuth flow or browser automation to reach a Dot. If OpenAI documents a direct Dot interface later, record its task and status capabilities and keep any ChatGPT OAuth optional and tied to documented Dot-specific permissions.

## When to re-evaluate

- OpenAI documents a first-party Dot task CLI/API (or Dot-scoped OAuth permissions) — record auth, plan/region eligibility, task submit/status/result and permission scopes.
- The user enables Dot email and wants Solum to send tasks from their own mailbox; then decide whether this belongs in the email/channel adapter of #17 or in an agent-service connector of #18.

## Sources (accessed 2026-12-29 KST)

- Set up and use your dot's email (OpenAI Help Center) — <https://help.openai.com/en/articles/20001732-set-up-and-use-your-dots-email>
- Message your dot (ChatGPT Learn — channels) — <https://learn.chatgpt.com/docs/dots/channels>
- Connect computers and apps to your dot — <https://learn.chatgpt.com/docs/dots/computers-and-apps>
- Safety and security in dots — <https://learn.chatgpt.com/docs/enterprise/dots-security>
- Introducing dots (OpenAI) — <https://openai.com/index/introducing-dots/>
- Compliance API (ChatGPT Learn) — <https://learn.chatgpt.com/docs/enterprise/compliance-api>
- API reference overview — <https://developers.openai.com/api/reference/overview>
