# Several accounts of one AI program

What Solum goes by when it keeps more than one account of an AI program on one computer, and why some programs have only one ([#629](https://github.com/hyungchulc/solum/issues/629)). Read on 2026-12-30. No real account was used: everything about how the programs behave is from their documentation or source, not seen.

## What the makers say

| | Claude Code | Codex |
| --- | --- | --- |
| A folder of its own | `CLAUDE_CONFIG_DIR`. "To stay signed in to multiple accounts at once, such as work and personal accounts, give each account its own configuration directory." [1] | `CODEX_HOME`, "the root for Codex state, including config, auth, logs, sessions". It must exist. [3] No page speaks of several accounts. |
| Where the login is | `.credentials.json` in that folder. On a Mac the keychain, and Claude Code "keys the macOS Keychain entry to that directory too, so a session with a different `CLAUDE_CONFIG_DIR` reads a different entry" [1] | With the store `file`, "`auth.json` under `CODEX_HOME`" [4]. That is the default in the source [5] |
| What is not apart | A sign-in to the Console **without an API key**: "Separate directories don't keep two Claude Console sign-ins without an API key apart" [1] | The documentation does not say how the store `keyring` tells two folders apart. The source makes the name of the entry from the path of the folder [5] |
| What wins over the login | `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, a named profile, and the switches for Bedrock, Vertex and Foundry [1] | `CODEX_API_KEY`, `CODEX_ACCESS_TOKEN` and the variables of a workload identity [3] |
| Who is signed in | `claude auth status` as JSON, with `authMethod`, and with `configDirectory` since 2.1.268 [2] | `codex login status` says only that somebody is. `account/read` of `codex app-server` names the account [6] |

| | Grok CLI |
| --- | --- |
| A folder of its own | `GROK_HOME`: "Home for config, auth, sessions, skills, plugins, and logs", by default `~/.grok` [7]. No page speaks of several accounts: "to switch accounts" it says to run `grok login`, which replaces the login [8] |
| Where the login is | `auth.json` in that folder, readable only for the user, also on a Mac [8]. In the source, the path is made from `GROK_HOME`, and no keychain is used [9] |
| What wins over the login | A key for one model in `config.toml` of the same folder [8], and in the source `GROK_AUTH_PATH` (another file) and `GROK_AUTH` (a login in the variable itself) [9]. `XAI_API_KEY` answers where nobody is signed in [8] |
| Sign in and out | `grok login` opens the browser. `grok logout` "takes no flags and clears your cached credentials" [8] |
| Who is signed in | Only that somebody is: `grok models` begins with "You are logged in with …" or "You are not authenticated." [9]. No name, no e-mail |

## Programs with one login

| | What was found | What Solum does |
| --- | --- | --- |
| Antigravity (`agy`) | The command looks into the "operating system's native secure keyring" first, and "signing in on one local surface shares your credentials across your local environment" [10]. A request for a variable that moves its folder is open, without an answer of the maker [11]. Others report one entry in the keychain for the whole computer [12]. There are tools that give each account a `HOME` of its own; no page of the maker describes that, and with one entry in the keychain it would not keep two logins apart on a Mac | One login, and the card says so |
| OpenCode | It can keep several accounts of one provider in itself: "Run `/connect` again to add another account", and `opencode auth switch` changes the active one. They are in its database, which `XDG_DATA_HOME` or `OPENCODE_DB` moves [13] | Solum asks only its free models, with an empty folder for each run and without any login ([how](cli-programs.md#opencode-how-solum-runs-it)). So there is no account to choose. When Solum uses paid models of it one day, a folder for each account is possible |
| Cursor (`cursor-agent`) | On a Mac the login is in the keychain under three fixed names, or with `AGENT_CLI_CREDENTIAL_STORE=file` in `~/.cursor/auth.json`, by an answer in its forum. A question there how to move that file has no answer [14]. About the app, another answer says that it "only supports one signed-in account per installation" [15]. The pages of its documentation lead to those of Grok now, so they could not be read | Solum sends nothing to it. The card says that this is not known |

## What follows from that

- An added account gets a new folder, and its program is started with that folder only. Every variable of the same maker is left out, except those for the certificates of a company network.
- **Claude Code** is used with an added account only when `claude auth status` names exactly this folder as `configDirectory`, and `authMethod` is `claude.ai` or `api_key`. An older version, or any other kind of sign-in, is refused with the reason. `ANTHROPIC_CONFIG_DIR` leads into the folder too, so that a profile of the Console on this computer is not picked up.
- **Codex** is told at each start to keep its login as a file (`-c cli_auth_credentials_store="file"`), because only for that the documentation names the folder. The file has the login in plain text, as it has for everybody who has not changed that setting. The folder has the mode 700.
- **Grok** (Grok CLI 1.x and Grok Build 2.x, each with its own login and folder) gets its own `GROK_HOME` for the account, and no other variable that begins with `GROK_` or `XAI_` from the environment. Because it takes an unknown word for a message to its model, `login`, `logout` and `models` are used only when its own `--help` lists all three. Its status names nobody, so Solum shows only that somebody is signed in, and cannot tell when two accounts are the same one. Since #941 its accounts can answer: each run uses an empty temporary `GROK_HOME`, with the account's own `auth.json` passed only by `GROK_AUTH_PATH` (see [cli-programs.md](cli-programs.md)).
- **Usage.** Each added account of all three is asked for its own usage in its own folder, by the same fixed commands as the login of this computer (see [cli-programs.md](cli-programs.md)). Its number alone ranks it for Quota and keeps its reserve, and a limit of an account ends only by what that account says. Claude Code and Codex name who is signed in before and after, and a number is dropped when that has changed in between; Grok names nobody, so there it cannot be told.
- All of this is one short description for each program, in `packages/core/src/models/accountPrograms.ts`.
- The login that a program has on this computer anyway is started as before, without any of this.

## What is not certain

- Whether two accounts really stay apart in the keychain of a Mac. The documentation says so since a version that this page does not name. There was a report of the opposite (issue 70697 of Claude Code, as listed by a search on 2026-12-30; its text could not be read).
- Whether `claude auth status` names the e-mail and the organization in every version. The page lists neither. Where they are missing, Solum shows no name, and cannot tell a change of the account.
- Whether a rule of a company (managed settings) can send every folder to one login.
- Whether the terms of a maker allow one person to have two subscriptions and to go on with the second when the first is used up. Solum does that only for somebody who has put both into the order of the programs.
- Grok: the source that can be read is of 2026-09-29, and version 2 is newer. Whether version 2 still says the same words in `grok models` is not known. When it does not, Solum shows "Unknown" and does not claim that the sign-in worked.
- Whether `agy` or Cursor can keep two logins in a way that nobody has written down. That was not tried.

## Sources

1. Claude Code, [authentication](https://code.claude.com/docs/en/authentication), "Log in with multiple accounts", "Credential management" and "Authentication precedence"
2. Claude Code, [CLI reference](https://code.claude.com/docs/en/cli-reference), `claude auth status`
3. Codex, [environment variables](https://learn.chatgpt.com/docs/config-file/environment-variables), read through a tool that gives quotes
4. Codex, [authentication](https://learn.chatgpt.com/docs/auth), read through a tool that gives quotes
5. Codex, source: [`storage.rs`](https://github.com/openai/codex/blob/main/codex-rs/login/src/auth/storage.rs) (`compute_store_key`) and [`types.rs`](https://github.com/openai/codex/blob/main/codex-rs/config/src/types.rs) (`AuthCredentialsStoreMode`)
6. Codex, [app-server](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md#account-identity), "Account identity"
7. Grok, [settings reference](https://docs.grok.com/build/settings/reference), where the address at docs.x.ai leads, read through a tool that gives quotes
8. Grok Build, [authentication](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/docs/user-guide/02-authentication.md), and `GROK_HOME` in [configuration](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/docs/user-guide/05-configuration.md)
9. Grok Build, source: [`storage.rs`](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-login/src/storage.rs) (`auth_json_path`), [`manager.rs`](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-login/src/manager.rs) (`GROK_AUTH`), [`models.rs`](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/src/models.rs) and [`cli.rs`](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/src/app/cli.rs)
10. Antigravity, [installation and sign-in](https://antigravity.google/docs/cli/installation), read through a tool that gives quotes
11. Antigravity CLI, [issue 155](https://github.com/google-antigravity/antigravity-cli/issues/155), "Add equivalent to GEMINI_CLI_HOME env variable", open in the copy that was read
12. Not from the maker: [AgentsRoom](https://agentsroom.dev/blog/multiple-accounts-antigravity-cli) on the entry in the keychain, and [agys](https://github.com/quaywin/agys), which changes `HOME`
13. OpenCode, [providers of the command](https://opencode.ai/v2/docs/cli/providers), read through a tool that gives quotes
14. Cursor, [forum: saved login in the keychain](https://forum.cursor.com/t/errsecitemnotfound-couldnt-find-your-saved-login-in-the-macos-keychain/167325), an answer of 2026-08-04 that the reading tool ascribes to its staff
15. Cursor, [forum: switch accounts](https://forum.cursor.com/t/switch-cursor-accounts/164829). Whether the author is of its staff is not on the page
