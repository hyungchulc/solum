# Adding Solum to an agent on the same computer

How does Solum get into the MCP settings of Claude Code and Codex, and where does the key of each agent stay? Read on 2026-12-31. Neither program was run for it.

## The commands

| | Claude Code | Codex |
| --- | --- | --- |
| Add | `claude mcp add [options] <name> -- <command> [args...]` [1] | `codex mcp add <server-name> --env VAR1=VALUE1 -- <stdio server-command>` [2] |
| For all projects | `--scope user`, "available across all projects on your machine", in `~/.claude.json` [1]. The default is the project alone | `~/.codex/config.toml`, "by default" [2] |
| Remove | `claude mcp remove <name>` [1]. Solum passes the scope too, as for [extensions](../security.md#extensions-settings-files-of-other-programs) | `codex mcp remove <name>`. The documentation leads to `codex mcp --help` for it; the source has one argument, the name [3] |
| A name that is there already | Refused (seen with 2.1.358, noted in `extensions.test.ts`) | The source of `add` has no check before it writes [3], so Solum looks first and takes a free name |
| Time for the start of a server | Not looked up | 10 seconds, `startup_timeout_sec` [2] |

"Everything after `--` is passed to the server untouched" [1].

## Where the key is

Both offer `--env KEY=value` [1][2]. That puts the value into the arguments of the command, where every program of the user can see it in the list of processes, and then into the settings file in plain text. Both can also read a variable of the user (`${VAR}` in Claude Code [1], `env_vars` in Codex [2]), but then the user has to set it in a shell file.

So the command has no key at all. It starts `agents/solum-mcp` in the workspace with the id of the agent, and `solum-mcp` reads the key of that id from `agents/<id>.key`, which only the account of the user can open (mode 600 in a folder with 700). One DB has only the SHA-256 of the key. The id is no secret.

What this gives: each agent is known for sure among those that use Solum as intended, one can be taken back alone, a database or a backup that goes elsewhere lets nobody in, and settings files that the user keeps in a repository hold nothing. What it does not give: a program that runs as the user can start the launcher with the id of another agent, or read the key. It could read the database just as well ([known limits](../security.md#known-limits)).

## Why a launcher

The packaged app has its own Node inside the bundle ([packaging](../daemon-packaging.md)). A command with that path would break when the user moves the app, when macOS runs it from a random place before it was moved to Applications, or when an update lays out its files in another way. A fixed path such as `/Applications/Solum.app/…` has the same faults and is wrong for a build from the sources. The launcher is a shell script of a few lines at a path that never changes, and solumd writes it again at each start with the places of that moment. When nothing is there any more, it says to open Solum once, and ends with 1. There is none for Windows yet.

## Sources

1. https://code.claude.com/docs/en/mcp
2. https://learn.chatgpt.com/docs/extend/mcp
3. https://github.com/openai/codex/blob/main/codex-rs/cli/src/mcp_cmd.rs
