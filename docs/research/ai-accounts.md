# Several accounts of one AI program

What Solum goes by when it keeps more than one account of Claude Code or of Codex on one computer ([#629](https://github.com/hyungchulc/solum/issues/629)). Read on 2026-12-30. No real account was used: everything about how the programs behave is from their documentation or source, not seen.

## What the makers say

| | Claude Code | Codex |
| --- | --- | --- |
| A folder of its own | `CLAUDE_CONFIG_DIR`. "To stay signed in to multiple accounts at once, such as work and personal accounts, give each account its own configuration directory." [1] | `CODEX_HOME`, "the root for Codex state, including config, auth, logs, sessions". It must exist. [3] No page speaks of several accounts. |
| Where the login is | `.credentials.json` in that folder. On a Mac the keychain, and Claude Code "keys the macOS Keychain entry to that directory too, so a session with a different `CLAUDE_CONFIG_DIR` reads a different entry" [1] | With the store `file`, "`auth.json` under `CODEX_HOME`" [4]. That is the default in the source [5] |
| What is not apart | A sign-in to the Console **without an API key**: "Separate directories don't keep two Claude Console sign-ins without an API key apart" [1] | The documentation does not say how the store `keyring` tells two folders apart. The source makes the name of the entry from the path of the folder [5] |
| What wins over the login | `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, a named profile, and the switches for Bedrock, Vertex and Foundry [1] | `CODEX_API_KEY`, `CODEX_ACCESS_TOKEN` and the variables of a workload identity [3] |
| Who is signed in | `claude auth status` as JSON, with `authMethod`, and with `configDirectory` since 2.1.268 [2] | `codex login status` says only that somebody is. `account/read` of `codex app-server` names the account [6] |

## What follows from that

- An added account gets a new folder, and its program is started with that folder only. Every variable of the same maker is left out, except those for the certificates of a company network.
- **Claude Code** is used with an added account only when `claude auth status` names exactly this folder as `configDirectory`, and `authMethod` is `claude.ai` or `api_key`. An older version, or any other kind of sign-in, is refused with the reason. `ANTHROPIC_CONFIG_DIR` leads into the folder too, so that a profile of the Console on this computer is not picked up.
- **Codex** is told at each start to keep its login as a file (`-c cli_auth_credentials_store="file"`), because only for that the documentation names the folder. The file has the login in plain text, as it has for everybody who has not changed that setting. The folder has the mode 700.
- The login that a program has on this computer anyway is started as before, without any of this.

## What is not certain

- Whether two accounts really stay apart in the keychain of a Mac. The documentation says so since a version that this page does not name. There was a report of the opposite (issue 70697 of Claude Code, as listed by a search on 2026-12-30; its text could not be read).
- Whether `claude auth status` names the e-mail and the organization in every version. The page lists neither. Where they are missing, Solum shows no name, and cannot tell a change of the account.
- Whether a rule of a company (managed settings) can send every folder to one login.
- Whether the terms of a maker allow one person to have two subscriptions and to go on with the second when the first is used up. Solum does that only for somebody who has put both into the order of Auto.
- Other programs. Grok, Gemini (`agy`) and Cursor get no accounts here: nothing was found that promises a login for each folder. For Antigravity its documentation describes one login for the app and the command together.

## Sources

1. Claude Code, [authentication](https://code.claude.com/docs/en/authentication), "Log in with multiple accounts", "Credential management" and "Authentication precedence"
2. Claude Code, [CLI reference](https://code.claude.com/docs/en/cli-reference), `claude auth status`
3. Codex, [environment variables](https://learn.chatgpt.com/docs/config-file/environment-variables), read through a tool that gives quotes
4. Codex, [authentication](https://learn.chatgpt.com/docs/auth), read through a tool that gives quotes
5. Codex, source: [`storage.rs`](https://github.com/openai/codex/blob/main/codex-rs/login/src/auth/storage.rs) (`compute_store_key`) and [`types.rs`](https://github.com/openai/codex/blob/main/codex-rs/config/src/types.rs) (`AuthCredentialsStoreMode`)
6. Codex, [app-server](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md#account-identity), "Account identity"
