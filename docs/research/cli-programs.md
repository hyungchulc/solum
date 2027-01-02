# Programs that answer for a model

Which of Grok, Antigravity, Cursor and OpenCode can Solum ask, and how? A request can hold text that somebody else wrote: a note, a page, a caption. So Solum asks a program only when its documentation or source shows that this text cannot make it read a file, run something or reach a server. "Probably" is not enough, because the program runs with all rights of the user.

Read on 2026-12-29, and checked again on 2027-01-01 for the versions and help that #941 saw on the owner's Mac. The public source was not run for this. "Source" is the public repository at the named commit. What could not be checked is listed under [Not checked](#not-checked).

| | OpenCode 2 (`opencode`) | Grok CLI 1.x (`grok`) | Grok Build 2.x (`cursor-agent`, or `grok` 2.x) | Antigravity CLI (`agy`) | Cursor CLI (`cursor-agent`) |
| --- | --- | --- | --- | --- | --- |
| **Offered** | **Yes, its free models** | **Yes, since #941** when its help declares every required safety property and the sign-in can be read | **Yes, since #941** when its help declares every required safety property and the sign-in can be read | Yes, since #338 | No. A `cursor-agent` that says it is Cursor CLI gets nothing (#941) |
| **One question without a terminal** | `opencode run --standalone --format json --model …` [1] | `grok --prompt-file … --output-format streaming-json --verbatim` [7][25] | `cursor-agent --prompt-file … --output-format streaming-json --verbatim` [7][25] | `agy -p`, or `--input-format stream-json` [11] | `cursor-agent -p` [16] |
| **The message goes in by** | stdin, read in full when there is no message argument [2] | A file. "Headless mode does not read piped stdin into the prompt" [7] | A file [7] | stdin with `stream-json` [11] | Not found in what could be read |
| **Switching tools off** | A `permissions` rule that denies `*` for every action takes every tool out of the request [3]. `policies` deny it again and "hard-deny" servers, skills and plugins [4] | `--tools read_file`, `--disallowed-tools` naming every tool and the MCP helpers `search_tool,use_tool`, and `--deny '*'` [7][25]. A `tool_call` event stops the run and its answer is thrown away | The same switches; the real help of 2.0.31 lists them [25]. A `tool_call` event stops the run and its answer is thrown away | No switch for all. Deny rules per action [12]. Leaving tools out of an agent did not remove them in 1.5.10 [13] | Deny rules for shell, writing and MCP. A headless mode with only file tools is "not available in the CLI today", in an answer in the forum [16] |
| **Leaving the user's setup out** | `OPENCODE_CONFIG_DIR`, `OPENCODE_DISABLE_PROJECT_CONFIG`, `OPENCODE_DISABLE_CLAUDE_CODE` [5] | Own empty `GROK_HOME` for each run, the user's `auth.json` only by `GROK_AUTH_PATH`; all other `GROK_*` and `XAI_*` variables are taken away; `GROK_MEMORY`, `GROK_SESSION_SEARCH`, telemetry and the Cursor, Claude and Codex setup scanners are set to 0 [25] | The same, with its own `GROK_HOME` and login file [25] | `--settings` overrides single settings for one run. No documented switch for rules, hooks and servers, and no other place for the settings [14] | "The CLI doesn't have documented per-run flags for these today", about plugins, skills and hooks [16] |
| **Sign-in** | None for the free models: "the signed-out free tier is `opencode`" [4] | Account at grok.com, or `XAI_API_KEY` [9] | Its own account and plan [25]. A launcher can select a separate login folder | Google account, or `GEMINI_API_KEY` [14] | Account, or `CURSOR_API_KEY` [17] |
| **Status command** | Not needed | `grok models`: its first line says whether an account is signed in, and it ends with 0 also without an account [8][25] | `cursor-agent whoami --format json` has `isAuthenticated` [25] | `agy login --status` ends with 0 when signed in and with 1 when not [14] | `cursor-agent status`, as issue 6 says. Not found in what could be read |
| **Output** | One JSON event per line: `text`, `tool_use`, `step_finish` with tokens and cost, `error` with a type [2] | JSON, with tokens and sometimes cost [7]. `streaming-json` gives `text`, `tool_call`, `usage`, `error` and `end` events [25] | The same as 1.x [7][25] | JSON, with tokens [11] | JSON |
| **Limits** | An error of type `provider.free-limit` and similar, without a time [2] | `_x.ai/billing` over `grok agent stdio`, see below. `grok usage` counts the tokens of a session [10] | `_x.ai/billing` over `cursor-agent agent stdio`, or the advertised plan command `usage --json`, in its own home and login [25] | `agy usage` shows the quota [14] | `cursor-agent usage --json`, as issue 706 says |
| **Sessions** | A database. `OPENCODE_DB=:memory:` keeps it off the disk [5] | On disk "automatically", under its `GROK_HOME`; `GROK_SESSION_SEARCH=0` keeps the search of old ones off [10][25] | The same | A run starts a new one unless told otherwise [11]. No documented way to keep it off the disk [14] | Not found |
| **Thinking level** | `#variant` at the model, different for each. Solum sets none | `--effort` (was `--reasoning-effort`) [25] | `--effort` [25] | `--effort` | Part of the model's name |
| **Training and retention** | See below | Zero retention is "enforced at the team level". Individual customers can have a Privacy Mode, but the page does not say what holds without it [18] | The same | "We use Interactions to evaluate, develop, and improve", unless switched off in its settings [15] | Not found for this program |
| **Terms on use through another program** | Free models "require OpenCode", which is what runs here [6]. The terms forbid what "automatically or programmatically extracts data or Output" [19] | Not found | Not found | "Running the unmodified Antigravity harness through its supported interfaces" is allowed. Using it "as a raw model proxy for an external agent loop" is not [15] | Not found |

## OpenCode: how Solum runs it

```
opencode run --model opencode/<model> --standalone --format json --title Solum --agent solum   < instructions and message
```

- `--standalone` starts a private server for this one run. Without it the run would use the server in the background, which has the user's setup. Version 1 does not know this flag and is strict about unknown ones, so it stops before it reads anything (source of 1.19.6, the last one).
- The configuration is a file in the folder of the run, which only the user can open and which is removed afterwards. It denies every action for the only agent that is used, and allows only the provider `opencode`. In the source, a tool whose action is denied for everything is not given to the model at all. This holds where no administrator has set anything, see below.
- Nothing of a request is in that file, because OpenCode fills in `{file:…}` and `{env:…}` there. In the message these are only text, and so is `@path`: `run` attaches files only for `--file`.
- `--title` matters. Without a title, OpenCode asks a second, small model of the same provider for one and sends it the message. That model can have other terms. The agent for titles is switched off as well.
- Every `OPENCODE_` variable of the user is taken away, so an API key, an address of a server or an own configuration there does nothing. Only what OpenCode needs to start is passed on (`PATH`, system and language variables). `HOME`, `APPDATA`, `LOCALAPPDATA`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME` and `XDG_CACHE_HOME` point into the folder of the run, so home, logs, state and cache go with it. No API key, token, proxy or SSH agent of the user is passed.
- `TMPDIR` points there too. Variables that start with `OTEL_` are taken away, because OpenCode would send its logs and traces to the address in them.
- When the output shows that a tool ran or may have run in spite of all this, Solum throws the answer away and says so. It does the same with every event that it does not know. Only a call that OpenCode refused because there is no such tool does no harm.
- A run that is stopped gets five seconds to end in good order, because OpenCode gives its private server three. Then it is killed. However a run ends, what is left of its process group is killed too, and its folder is removed. A helper with a group or session of its own is out of reach. On Windows the run is ended at once with every helper that is found through it, so one whose own starter has ended before is out of reach there. Such a helper can go on after the answer and after the folder of the run is removed. When Solum itself crashes, the run ends with its answer, and the next request to any program removes the folder. The private server ends when the run does, because it holds its input open.
- A provider that asks for a longer break makes OpenCode wait up to 15 minutes, and without a network it tries again for up to an hour. Solum stops waiting after five minutes.

What cannot be switched off: configuration of an administrator (`/etc/opencode`, managed preferences) ranks above every other. So it can start an MCP server in spite of Solum's configuration, and may also allow what that denies: Solum's denials hold only as far as nothing ranks above them. Solum does not look for such a configuration, so on a computer that somebody manages it promises no isolation. OpenCode also loads its list of models from its own servers.

## What they say while they write

Read on 2026-12-30 for #718, again without running any of them.

| Program | How it reports the pieces | Read in |
| --- | --- | --- |
| Claude | `--include-partial-messages` with `stream-json` and `--verbose`: `stream_event` with the events of its API, `text_delta` and `content_block_start` (also of `thinking` and `tool_use`). A text before a tool belongs to an earlier message | [Headless mode](https://code.claude.com/docs/en/headless.md), [streaming](https://code.claude.com/docs/en/agent-sdk/streaming-output.md) |
| Codex | Whole items: `item.started` and `item.completed`. Pieces of a text are not named | [Non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode.md)* |
| Antigravity | `step_update` with `step_type`, `state` and `text_delta`. The last one of a step has only the rest | [11]* |
| Ollama | One JSON object a line, `message.content` and `message.thinking`, until `done` is true. `stream` is on by default | [Chat](https://docs.ollama.com/api/chat.md)* |
| OpenCode | `text` and `reasoning` for each part. How often a part is reported while it is written was not read again | [2] |

A message that comes in while Claude uses a tool reaches it after that tool. Without a tool it "starts a new turn for it" ([messages to a running agent](https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode.md)). Antigravity asks to wait for the `result` before the next message [11]. For the others nothing of the kind was found.

## What a program says when it reached nobody

A message goes out again by itself only when it is proven that nobody got it. This was read for that on 2026-12-31, and no program was run.

| Program | What its documentation says | Proof? |
| --- | --- | --- |
| Claude | `system/init` "is the first event in the stream" unless something of the start comes before it, so it says nothing about a request. Before each further try it writes `system/api_retry`. An error that ends the run comes as the `result` with `is_error: true`, and Claude Code also makes up an assistant message of it, with `error`. "Connection refused" and "Can't reach the API server" stand for a connection that "failed or never completed" ([headless mode](https://code.claude.com/docs/en/headless.md), [errors](https://code.claude.com/docs/en/errors.md), [types](https://code.claude.com/docs/en/agent-sdk/typescript.md)) | Yes, with one try (`CLAUDE_CODE_MAX_RETRIES=0`), one of these two refusals, and nothing beside the start line and that message |
| Codex | A request is tried again up to 4 times and a broken stream up to 5 times, unless it is set otherwise for a provider ([source](https://github.com/openai/codex/blob/main/codex-rs/model-provider-info/src/lib.rs)). Its last error does not say what became of the tries before | No |
| Antigravity | The stream starts with one `init` and ends with one `result`, whose `error` is a text. Nothing about tries or a missing network [11]* | No |
| Gemini CLI | `init` first, and `error` for "non-fatal warnings and system errors". Nothing about tries ([headless mode](https://geminicli.com/docs/cli/headless.md)*). Solum does not ask this program | No |
| Grok CLI and Grok Build | One `error` with a text, and exit code 1 for a missing sign-in, the network and anything else. Its `init` waits for the first output [7]. Solum sends it no message again after such a failure | No |

**Not seen yet on a real Mac:** the exact lines of Claude Code without a network. The documentation shows no such run. When there is one line more than Solum knows, the message is not sent again and Solum says that it may have arrived, so a mistake here costs a press and not a second message. To look: switch Wi-Fi off and run `CLAUDE_CODE_MAX_RETRIES=0 claude -p "hi" --output-format stream-json --verbose --tools "" --setting-sources ""`. Expected are `system/init`, perhaps one `assistant` with `error`, and `result` with "Can't reach the API server" or "Connection refused". The `type`, `subtype` and `error` of each other line, and the code in the parentheses of the result, are what is needed to correct it.

## The free models of OpenCode

In OpenCode's own words [6]: "All our models are hosted in the US and EU. Our providers follow a zero-retention policy and do not use your data for model training, with the following exceptions".

| Model | What OpenCode says | In Solum |
| --- | --- | --- |
| DeepSeek V4.1 Flash, Hy4.1 Flash | "Its provider follows a zero-retention policy and does not use your data for model training" | Offered |
| MiMo V2.6 Flash | Not among the exceptions. "The team is using this time to collect feedback" | Offered |
| Muse Ember 1.1 | "Not used for model training. Data is retained for 30 days." Only in certain regions | Offered, says 30 days |
| Big Pickle | "During its free period, collected data may be used to improve the model" | Offered, **may learn** |
| Tidepool Alpha, Iceman | "During its free period, collected data is retained and used to improve the model" | Offered, **may learn** |
| Flint 1.1 | "During its free period, collected data may be used to improve the model. Data is retained for 30 days" | Offered, **may learn** |
| Nemotron 3.5 Lightning and Super VL | "Trial use only — do not submit personal or confidential data" | Not offered: Solum sends notes |
| Jev 1.13 | Answers with decisions, not with text | Not offered |

All of them are free "for a limited time". The list is fixed in `packages/core/src/models/openCode.ts`, so a new model is not offered before somebody has read its terms, and one that is gone says "Model unavailable" when it is asked. The page on the web said the same on 2026-12-29 [6]. The terms of a model on the list can change too. Read the page again before each release.

A model that **may learn** is never asked without a yes to the terms as they are now, for that exact model. Picking one asks first: Cancel keeps the old choice, Use once lets one request go out and keeps nothing, and “Don’t ask again for this model” keeps the yes for those terms (its version is `OPENCODE_TERMS_VERSION` in `openCodeTerms.ts`) and is asked again when the version changes. A yes can be taken back under Settings → Models. Where Solum chooses, it passes the model over without a yes; a direct pick, a scheduled job or a messenger is not sent to it either.

## What was read about the others

**Grok CLI and Grok Build.** Since #941 both answer. Grok CLI 1.x is installed as `grok` and answers `grok 1.0.122 (…) [stable]`; Grok Build 2.x answers `grok 2.0.31 (…, public 1.0.122) [unified]`, and its installer may put it at `cursor-agent` too [25]. Their real help lists 12 of the 13 switches that #323 looked for: `--no-auto-update` is gone from the list, but both still take it, and `GROK_DISABLE_AUTOUPDATER=1` does the same. So compatibility is checked by property, not by one word: prompt file, output format, verbatim, tools off, no plan, one turn, permission mode, no update, no memory, no subagents, no web search, read-only sandbox, session search off, telemetry off, no foreign setup, and a sign-in status command [25]. The environment variables cover update, memory, subagents, sandbox, session search, telemetry and the scanners of Cursor, Claude and Codex setup even where a help has no switch. A missing property is named in plain words: "This version of Grok CLI cannot switch its tools off. Update it, then check again." Each chat, model list and check of the computer’s login gets an empty folder and an empty `GROK_HOME` of its own, with the user's login file only read by the program through `GROK_AUTH_PATH`. A tool call in the output stops the run and discards the answer. A sandboxed start that loses a race against another run gets one more try [25]. When #132 read the public source, it warned that `@path` in a message attaches files in headless mode too [8]. The public source is of 2026-09-29, before 2.x; the real 1.x and 2.x were not read again here, so the proof of no tool is the switch list, the environment and the output check above.
**Antigravity.** It is asked through `agy` since #338, as Gemini, with the `--settings` that denies every tool and the other switches in `providers.ts`. When #132 read it, its reference had no switch for all tools, no other folder for the settings, and none that leaves out rules, hooks and skills [14]. Deny rules exist for each action [12], and `--settings` could give them for one run without touching the user's file. But the rules and hooks of the user and their servers would still be loaded, nothing says that such rules cover every tool, and two reports without an answer say that an agent's list of forbidden tools is ignored and that hooks and rules have gaps [13]. The terms are a question of their own: they forbid use "as a raw model proxy", which is close to what Solum would do [15]. #338 is the decision that asks it all the same; what was read here is kept as it was. Tried on a Mac with `agy` on 2027-01-02: the user's own rules are loaded, and one that asks to look something up before every answer makes it try its tools one after the other. Each is refused, and it thinks again after each, so a one-word question took 34 seconds. The message now begins with the sentence that no tool works in this run, and the same question took 17, of which 6 to 7 are the start of the program.

**Grok login folders and models.** A simple shell launcher can set `GROK_HOME` to a folder under the home directory and forward the same command name and arguments to its `bin` directory. Running that launcher would put the original settings back into a chat. Solum recognizes the two instructions, checks both files for changes, and starts the target directly with the original command name. After Setup it reads only `grok-` names from the declared `models` table for that login. Other providers in the Build catalogue and the `default` alias are excluded. An explicit status check replaces the cached catalogue.

**Usage.** Issue 706 tried the commands on a Mac; read on 2026-12-30: the documentation of Antigravity has `agy usage --json` without its fields, and somebody of Google [says in its forum](https://discuss.ai.google.dev/t/policy-clarification-using-agy-p-usage-output-format-json-for-a-personal-local-dashboard-google-ai-pro/203369) that polling it from other apps is not supported for consumer plans. That of Claude Code describes `/usage` and says that after a failed request it can show numbers of the last 60 minutes. The `get_usage` request is in no documentation; [another project](https://github.com/get-bb/bb/issues/8306) describes the same request and its `model_scoped` weeks. `_x.ai/billing` is in no documentation of Grok either; [the notes of CodexBar](https://github.com/steipete/CodexBar/blob/main/docs/grok.md) have `config.creditUsagePercent` and `config.currentPeriod.end`, and call a period without the percentage unknown where issue 706 found it to be zero. So Solum shows 0% there only beside a period that runs and without credit that was paid ahead. On 2027-01-01 Grok CLI 1.0.122 returned billing data only with an explicit empty parameters object. Grok Build 2.0.31 reported the extension unavailable and returned its monthly plan through `usage --json`. Solum checks both the command list and the usage help before requesting that report. It never passes a session ID.

**Cursor.** Somebody asked in its forum for a locked-down headless mode. The answers of October 2026 say that there is none, and that no documented flag switches plugins, skills and hooks off for one run [16]. They read as if they came from its staff, but the page does not say so. The documentation of the program can no longer be read: its pages now lead to those of Grok Build, and the installer of Grok Build 2 can create a `cursor-agent` command of its own [20], so the name alone no longer says which program it is. How Solum tells them apart is in the next section.

## Which program it is

The name of a command does not say whose program it is, and the same program can be there twice. So Solum asks each one that it finds for its `--version`, in a folder that is removed afterwards, for at most four seconds, and with the switches that Claude Code and Grok have against looking for an update. It does this when **Settings → Models** or **Setup health** is opened or checked, before a chosen program gets its first message, and for `cursor-agent` also in setup and in **Connections → Extensions**. It does not measure whether a program uses the network for that.

One line that fits a form below says which program it is. Everything else is called unknown.

| Program | What it says | Where that is from |
| --- | --- | --- |
| Claude Code | `2.1.197 (Claude Code)` | `cliCapabilityProbe.ts` (#525) |
| Codex | `codex-cli 0.163.0` | The same |
| OpenCode | `opencode v2.2.6`, and version 1 only a number | The same |
| Antigravity | Only a number, such as `1.5.29`. So a bare number counts only where the command is `agy` or `opencode` | The same |
| Grok CLI 1.x | `grok 1.0.122 (…) [stable]` | Seen on the owner's Mac in #941 [25] |
| Grok Build 2.x | `grok 2.0.31 (…, public 1.0.122) [unified]`, also as `cursor-agent` | Seen on the owner's Mac in #941 [25]. The 2.x form was first assumed from an article by a user [21] |
| Cursor CLI | A day and a sign, such as `2026.10.21-…` | Still **assumed**. Titles of reports by users speak of versions that are dates [23]; the whole line was not seen |

- A `cursor-agent` can become Grok Build later too: its own update can move it there, by the notes that a user has collected [22]. The answer is kept only as long as the file is the same.
- `cursor-agent` is sent a message only when it says it is Grok Build 2.x and its help passes the compatibility check. When it says it is Cursor CLI it gets nothing, as before. For tool servers and skills, it counts as Cursor only when it says so. The folder `~/.cursor` counts as well, because Cursor itself uses it. When the command is Grok Build then, the preview says that the file is Cursor's and that nobody has checked whether Grok Build reads it.
- A program that says it is another one than its command means gets nothing. An unknown one is treated as before, because it can be a script of the user. For one that nobody has chosen, only an answer that is known already counts, so that no message waits for it.
- The first one on the `PATH` is used, or the one that the user has chosen in **Settings → Models**. The choice is kept in the workspace, for this computer only: neither an export nor a restore takes it along. When the chosen one is gone, Solum says so and takes no other one. It never changes or removes any of them.

## Not checked

- What an old Cursor CLI `cursor-agent` says to `--version`; only its date-like form is assumed. Grok CLI 1.x and Grok Build 2.x were seen in #941.
- Whether Grok Build reads `~/.cursor/mcp.json`.

- Whether any of this is true of a program that is installed. Everything about how OpenCode behaves is read from its source, not seen.
- Whether the terms of OpenCode allow this use. The free models "require OpenCode", and Solum runs the real program. But the terms also forbid what "automatically or programmatically extracts data or Output" [19], and nothing found says whether a program that asks OpenCode for its user is meant. That is a question for the owner, or for OpenCode.
- Whether the public source of Grok Build is that of version 2. It is two months older than the first 2.x in the changelog.
- What Cursor's own documentation said about `cursor-agent`, because it is gone. What is said here comes from its forum.
- Whether the two reports about Antigravity are still open. The copies that could be read are of 2026-11-29 and 2026-12-17, that of the forum of Cursor in [16] is of 2026-10-16.

## Sources

All read on 2026-12-29. Pages marked with * were read through a tool that gives a summary and quotes, not the page itself. OpenCode is commit [`7496c04`](https://github.com/anomalyco/opencode/tree/7496c04bae0d8e149d79a039e303d25e59eda54a) (2026-12-28, version 2.6.7, MIT licence). Grok Build is commit [`2bdd1d6`](https://github.com/xai-org/grok-build/tree/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8) (2026-09-29, Apache 2.0).

1. OpenCode, CLI commands: [`cli/commands.mdx`](https://github.com/anomalyco/opencode/blob/7496c04bae0d8e149d79a039e303d25e59eda54a/services/site/src/docs/content/cli/commands.mdx)
2. OpenCode, source of `run`: [`run.ts`](https://github.com/anomalyco/opencode/blob/7496c04bae0d8e149d79a039e303d25e59eda54a/packages/cli/src/run/run.ts), [`noninteractive.ts`](https://github.com/anomalyco/opencode/blob/7496c04bae0d8e149d79a039e303d25e59eda54a/packages/cli/src/run/noninteractive.ts), and the types of errors in [`to-session-error.ts`](https://github.com/anomalyco/opencode/blob/7496c04bae0d8e149d79a039e303d25e59eda54a/packages/core/src/session/to-session-error.ts)
3. OpenCode, [permissions](https://github.com/anomalyco/opencode/blob/7496c04bae0d8e149d79a039e303d25e59eda54a/services/site/src/docs/content/permissions.mdx), and where denied tools are left out: [`tool.ts`, line 639](https://github.com/anomalyco/opencode/blob/7496c04bae0d8e149d79a039e303d25e59eda54a/packages/core/src/tool.ts#L639)
4. OpenCode, [policies](https://github.com/anomalyco/opencode/blob/7496c04bae0d8e149d79a039e303d25e59eda54a/services/site/src/docs/content/policies.mdx). Those for servers, skills and plugins need 2.2.3, and the one for web search 2.2.6. Before that, the empty configuration and the rule in [3] do the work.
5. OpenCode, [instructions](https://github.com/anomalyco/opencode/blob/7496c04bae0d8e149d79a039e303d25e59eda54a/services/site/src/docs/content/instructions.mdx), [paths](https://github.com/anomalyco/opencode/blob/7496c04bae0d8e149d79a039e303d25e59eda54a/services/site/src/docs/content/cli/index.mdx), and `OPENCODE_CONFIG_DIR` in [`server-process.ts`](https://github.com/anomalyco/opencode/blob/7496c04bae0d8e149d79a039e303d25e59eda54a/packages/cli/src/server-process.ts)
6. OpenCode, [Console models](https://github.com/anomalyco/opencode/blob/7496c04bae0d8e149d79a039e303d25e59eda54a/services/site/src/docs/content/console/models.mdx), "Free models" and "Privacy", and [the page on the web](https://opencode.ai/v2/docs/console/models/)*
7. Grok Build, [headless mode](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/docs/user-guide/14-headless-mode.md)
8. Grok Build, [getting started](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/docs/user-guide/01-getting-started.md), and in the source [`prompt_parser.rs`](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/session/prompt_parser.rs) and [`models.rs`](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/src/models.rs)
9. Grok Build, [authentication](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/docs/user-guide/02-authentication.md) and [sandbox](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/docs/user-guide/18-sandbox.md)
10. Grok Build, [sessions](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/docs/user-guide/17-sessions.md)
11. Antigravity, [headless mode](https://antigravity.google/docs/cli/headless.md)*
12. Antigravity, [permissions](https://antigravity.google/docs/permissions.md)*
13. Antigravity, [issue 1615](https://github.com/google-antigravity/antigravity-cli/issues/1615)* (2026-11-17) and [issue 2550](https://github.com/google-antigravity/antigravity-cli/issues/2550)* (2026-12-14, hooks and rules), by users and without an answer of the makers
14. Antigravity, [CLI reference](https://antigravity.google/docs/cli/reference)*
15. Antigravity, [terms](https://antigravity.google/terms/)*, sections 5 and 6, no date on the page
16. Cursor, [forum: a locked-down headless mode](https://forum.cursor.com/t/cursor-cli-a-locked-down-headless-mode-file-tools-only-no-hooks-mcp-plugins-enforced-tool-allowlist/173496)* (2026-10-01 to 2026-10-15). The page does not mark who is staff.
17. Cursor, [forum: secure integration](https://forum.cursor.com/t/technical-support-secure-cursor-agent-cli-integration-api-limits-authentication/177579)* (2026-11-07 to 2026-11-10), answers by users
18. Grok Build, [privacy and data governance](https://docs.grok.com/build/agents-window/enterprise/privacy-and-data-governance)*
19. OpenCode, [terms of service](https://github.com/anomalyco/opencode/blob/7496c04bae0d8e149d79a039e303d25e59eda54a/services/site/src/lib/legal/terms-of-service.ts), effective 2026-11-25
20. Grok Build, [changelog](https://grok.com/product/build/changelog)* (2.0.5 of 2026-11-30, 2.0.9 of 2026-12-03, 2.0.30 of 2026-12-28) and [CLI reference](https://docs.grok.com/build/cli/reference)*
21. [An article about the new command on Windows](https://dev.to/its-tahir/cursor-is-now-grok-build-i-tested-the-new-cli-on-windows-and-your-missing-chats-are-still-on-disk-5cl2)*, by a user, read on 2026-12-30
22. [Notes about Grok Build 2.0](https://github.com/pugport/pugport/issues/136)*, in the project of a user, read on 2026-12-30
23. [Issue 5693 of bb](https://github.com/get-bb/bb/issues/5693), by a user. Only its title was read, on 2026-12-30: "installed version shows unknown for date-style CLI version".
24. [Issue 60242 of Orca](https://github.com/stablyai/orca/issues/60242), by a user. Only its title was read, on 2026-12-30: "Your Cursor CLI on this computer is 2.0.13. Chats need 2026.10.21 or newer."
25. Solum issue [#941](https://github.com/hyungchulc/solum/issues/941), by the owner on a Mac, 2027-01-01: `grok 1.0.122 (…) [stable]`, `cursor-agent` answering `grok 2.0.31 (…, public 1.0.122) [unified]`, their help lists, `whoami --format json` and `models`, and the switches, environment variables and retry tried in another long-running agent setup.
