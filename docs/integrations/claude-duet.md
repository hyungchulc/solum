# Claude Duet handoff evaluation (#53)

Evaluated: 2026-12-29 (KST) from public documentation only. No Claude Duet account, browser session, or subscription was used, and no adapter code is included.

**Decision: defer the adapter.** As of this evaluation, Anthropic documents Claude Duet as an app that the user messages directly (web, iPhone, Android, Mac). It does **not** document an official CLI, API, inbound address, or other programmatic route for handing a task to an existing Claude Duet, so there is nothing a cross-platform Solum CLI could call without violating Solum's CLI-first rule.

This evaluation closes #53: no qualifying route exists today. Any future adapter stays tracked under #18, with the re-evaluation triggers listed below.

## What Claude Duet is, per Anthropic's documentation

- "An app where you message Claude the way you'd message a person"; available on **Pro, Max, Ultra, and Team** plans in 153 supported countries (Enterprise can request private beta). Access depends on the country the paid plan is billed in: paid plans billed in the **UK, Switzerland or the EEA** are currently waitlisted. It uses the same plan usage limits as the rest of Claude.
- Runs on the user's Claude account (memory, skills and connectors carry over) and works on its own computer in the cloud; it can also use its own browser for sites without a connector.
- Connects apps the user has enabled in Claude — Gmail, Google Calendar, Google Drive, Slack, QuickBooks, HubSpot, DocuSign, Calendly, plus partner services (Stripe, Link, Shop Pay).
- Works with the user's projects, Claude Code sessions and Cowork tasks; asks before messaging a session/task/project unless the user allowed it.
- Shows what it is about to do and waits for approval before important actions such as sending an email or making a payment; supports "Allow once" and standing rules ("Rules and instructions").
- Limitations include: it does **not** make phone calls or send text messages to other people; with approval it can send email from connected accounts; it cannot see files on the computer except attached/dropped files (and folders the Mac app is allowed to read); some actions (trading, moving money between accounts, accessing someone else's account) are always off-limits.

## Surfaces checked

| Surface | What the documentation says | Qualifies for Solum CLI handoff? |
|---|---|---|
| Claude Duet app / web (`claude.ai/duet`) | Type or record a message in the app; the main thread, channels and Tasks tab manage work. | No — manual user handoff only; not a programmatic route. |
| Managed Agents CLI — `ant beta:sessions connect`, `ant beta:sessions:events send/stream` | Attaches a terminal to an existing **Claude Managed Agents** session (`sesn_…`) to follow, message or allow tool calls; requires the `ant` CLI ≥ 1.32.0 and a Managed Agents workspace session id. | No — this is a different product (Managed Agents); nothing documents Duet task ids or that Duet tasks are Managed Agents sessions. |
| Compliance API — session transcripts (`/v1/compliance/…/sessions`) | Read-only transcripts of Claude app/agent sessions for **Claude Enterprise** organizations (admin API keys get 403). The **remote session endpoints return Claude Duet sessions in beta with `product_surface=claude_duet`**; their transcripts omit some content (Claude's side of voice calls, memory, internal tools and many tool inputs/results, and some moved-session turns). | No — read-only and Enterprise-only eDiscovery/DLP surface; it exposes transcripts, not task submission. |
| Connectors / MCP tools | Duet uses the connectors the user enabled in Claude settings; a connector is set up by the user in Claude, not by an external program pushing work into Duet. | Not for task submission. It is a possible future **inbound** direction (Duet calling a tool), which would need a public HTTPS endpoint (Solum's daemon binds `127.0.0.1` only) and is not documented for custom MCP servers in Duet. |
| Email | For Duet the documentation describes sending email **from** connected accounts with approval, not an inbound per-Duet address for tasks. (ChatGPT Dots document an inbound address — see `chatgpt-dots.md`.) | No documented inbound route. |
| Community gateways (e.g. `duet2api`/`Duetomation`, `claude-duet-hermes`) | Unofficial projects that drive Duet through browser automation or custom MCP connectors and require a signed-in browser profile / manual kickoff; one explicitly notes "Duet executes tasks only after a manual kickoff in Claude." | No — unofficial, requires a signed-in browser session/credentials, and conflicts with Solum's CLI-first boundary (no custom OAuth, no token harvesting, no reused credentials). |

## What is supported today

- **Manual handoff:** the user opens Claude Duet (web or app) and asks it directly; Solum can at most produce the text the user pastes there.
- Solum does not add an OAuth flow or store Claude credentials for this; the CLI-first boundary in `docs/decisions.md` still applies.

## When to re-evaluate

Re-open this evaluation when Anthropic documents any of:

1. a Duet task CLI, API, webhook or inbound email address; or
2. Duet tasks being addressable as Managed Agents sessions (and a documented way to create/obtain a Duet session id).

At that point check and record:

- authentication (official API key vs. user OAuth), plan eligibility (Pro/Max/Ultra/Team/Enterprise) and country availability;
- whether it works from a cross-platform Solum CLI **without** a signed-in browser session and **without** a Claude subscription OAuth flow;
- how to retrieve task status, progress and results (and whether attachments are supported);
- whether the route is read-only or can also submit/mutate tasks.

If no documented route qualifies, keep the adapter deferred and leave #18 focused on MCP-based external agent services that Solum can reach today.

## Sources (accessed 2026-12-29 KST)

- Claude Duet product page — <https://claude.com/product/claude-duet>
- Get started with Claude Duet (Claude Help Center; updated this week) — <https://support.claude.com/en/articles/17631495-get-started-with-claude-duet>
- Connect to a Managed Agents session from your terminal — <https://platform.claude.com/docs/en/cli-sdks-libraries/cli/sessions-connect>
- Retrieve session transcripts (Compliance API) — <https://platform.claude.com/docs/en/manage-claude/compliance-sessions>
- Use connectors to extend Claude's capabilities — <https://support.claude.com/en/articles/11176164-use-connectors-to-extend-claude-s-capabilities>
