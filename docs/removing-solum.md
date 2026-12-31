# Removing Solum

Settings, Advanced, Prepare to remove Solum. It shows every place on this computer where this Solum has stored something, and makes a plan for the ones that you choose. **Solum deletes none of its own data.** solumd runs in the workspace that would go, and a wrong path here would take data that nobody can bring back. So you move things to the trash of the system yourself, after you have quit Solum.

1. Take your data with you: [export everything](notes-import-export.md#everything), or make a [backup](backups.md).
2. Press "Look for everything". Only what is really there is listed, with its path and size.
3. Take out [what Solum has added to other programs](#what-solum-has-added-to-other-programs), as long as Solum is still there.
4. Choose, and press "Show the plan". Copy it, because you need it when Solum is closed. When something is in another place by then, there is no plan, and you look again.

## On Linux

`sudo apt remove solum` (or `sudo dnf remove solum` for the `.rpm`) takes away the program, and an AppImage goes to the trash as the
file that it is. **None of them touches your workspace.** It stays in `~/.solum`, or in the folder that you chose, and a Solum
that you install later finds it there. The packages have no script that could remove it, also not with `apt purge`. So do the steps
above first when you want it gone too.

## What Solum has added to other programs

[Extensions](security.md#extensions-settings-files-of-other-programs) that you installed stand in the settings of Claude Code, Codex, Cursor, Grok, Gemini CLI, Antigravity and OpenCode, and skills in their folders. Solum itself stands as an MCP server in the settings of Claude Code and Codex when you have added it under Connections, Agents on this computer. The first list names each one with its program and its file. "Take all of these out" takes out exactly these, and nothing else:

- The yes is for the list on the screen. When you, another window or another program has changed one of the entries or files since, nothing is taken out, and you see the list as it is now.
- An entry that was changed after Solum wrote it is yours, and stays. So does one in a file that Solum cannot read, that is gone, or that is behind another link than before. For Claude Code, and for Solum itself in Codex, the command of that program makes the change, so without it the entries stay too. Each is listed with the reason.
- An agent whose entry of Solum is taken out is let in no more, also when its program is still running.
- The rest of a file stays as it is, with its comments. Where Solum had to make the list of servers first, an empty one stays. Claude Code writes its file in its own way.
- Each one is a try of its own. When one fails, the app says which and why, and the next press goes on with what is left.
- A copy of each settings file from before is in `config-copies` in the workspace. When you remove the workspace, it goes too.

Solum keeps its own list of extensions, and what the chat of Solum uses. Do this before you remove the workspace, because only the workspace knows which entries are Solum's.

## What is listed

| Place | What happens to it |
| --- | --- |
| The workspace (`~/.solum`, or the folder that you chose), by what is in it: records and chats, files, memory, passwords, what a restore has set aside, and files for Solum's own work | Yours to choose. The whole folder only when nothing else is in it. Otherwise the plan names what is Solum's one by one, and what stays |
| Backups of this workspace in the folder that is set now, and ones that were cut off | Yours to choose, when the manifest or the database in them names this workspace. Those of other workspaces, and ones that cannot be read, stay. What was cut off and does not say whose it is, also an export, is listed as "not sure whose" and is in no plan. Encrypted backups name their workspace in `manifest.json`, which is not encrypted, so this needs no passphrase. The app counts them and says, in the plan too, that without the passphrase that was set when one was made nobody can open it |
| `.Solum-before` beside the app on a Mac: the version from before the last [update](updates.md), and for a moment `.Solum-new`. Downloads of updates are in `updates` in the workspace and go with it | Yours to choose. Without it there is no way back to that version |
| The files of this device in the [sync folder](sync.md) | The grouped build keeps prior shared sync files untouched; they are not in an automatic removal plan. |
| What the system keeps for the app under `dev.solum.app` or `solum-desktop`, such as WebKit, Caches and Preferences in the Library of a Mac, `AppData` on Windows, and `~/.local/share`, `~/.cache` and `~/.config` on Linux | Yours to choose, with a command for the trash |
| `~/.solum-ai-accounts`: the accounts of AI programs that you added, with their logins | Yours to choose. Every workspace of yours uses it. Remove the accounts in Settings under Models first, so that each program signs out; on a Mac, Claude Code keeps its login in the keychain |
| Temporary folders with a name that Solum gives (`solum-model-`, `solum-plugin-`, `solum-memory-check-`, `solum-retrieval-eval-`, `solum-answer-adapter-`), such as ones that a crash has left | They stay. Anybody can name a folder so, and nothing in one proves who made it, so the app only names them as "not sure whose". The system clears its temporary folder by itself after a while |
| Private speech work folders (`.solum-speech-XXXXXX` in this workspace, or older `solum-speech-XXXXXX` in system temp, including `/private/tmp` on macOS) | Each has the sound of one recording that is transcribed, or of one message that you speak or text that you dictate with Quick write, while the Mac recognizes it. The end of a transcription and Stop remove exactly their own copy. What a crash leaves, the next start of solumd removes when a note in `locks` proves that this workspace made the folder and each file in it, and when no program works with it any more. One without such a note (such as of an earlier version), a link, or a folder with anything else in it stays, with the recording's sound readable in it. It is listed as "not sure whose", "Check setup" says that there is one, and the whole workspace is in no removal plan while it remains. Quit Solum and look into the folder before you remove it yourself. |
| `speech-models` in the workspace: the model for whisper.cpp that you had Solum get, also half of one | Goes with the workspace. **Delete** in Settings → Privacy & Security removes it alone. The program whisper.cpp is yours and stays, and Solum's note that you allowed it goes with the workspace |
| `.solum-meta` in a memory folder that you connected: proposals, and what pages were before | Yours to choose. The pages stay |
| Memory folders and plugins that you connected, a Memory Forest in which Solum is an agent, another workspace of Solum in the usual place, and the program itself | They stay, always |
| On a Mac, passwords of messengers and tool servers and your own API keys in the keychain, under `com.solum.credentials` | Disconnecting them in Connections, and removing the keys under Settings → Models, deletes them. The app says how many are there, and in which keychain |
| The settings that the window or the browser keeps, such as the language | The app says how many there are and where |

What you connected wins over everything else here. A place that has a memory folder, plugin, forest, project with a [profile](profiles.md), workspace, keychain or the folder for backups in it, or that is in such a memory, plugin or forest, does not go as a whole, not even a cache of the app. Links, `..` and upper and lower case make no difference, and what could be the same place counts as the same.

The plan has a command only for what holds no work of yours and is Solum's beyond doubt. It moves things to the trash (`mv` on a Mac, `gio trash` on Linux, the recycle bin on Windows), and Solum never runs it.

Beyond that, Solum is a login item only while **Launch at login** is on in Settings → General; turn it off there before you remove the app. On Linux it is one file, `~/.config/autostart/dev.solum.app.desktop` (or in `XDG_CONFIG_HOME`), which the switch takes away. One that is left behind names a program that is gone, and starts nothing. It changes the configuration of another program only when the user adds or removes an extension there, and those files are listed as the user's own, with its entries in them, which go with the button above or one by one in Connections. The shortcuts that work in every app, such as those for [quick capture](native-quick-capture.md), the [captions](native-captions.md) and [Quick write](quick-write.md), are off until you turn them on, and the system has them only while Solum runs. An entry of Solum under Accessibility, Microphone or Speech Recognition in System Settings stays there after the app is gone, until you take it out. `packages/core/src/removal/places.test.ts` checks the code for this. Another test lets a real solumd work on a computer of its own and compares every file that it made with the list. A change that writes somewhere else has to add that place.

When the [inbox for agents](integrations/agent-inbox.md) has an address of a tunnel of your own, take the address out and stop the tunnel before you quit Solum. Otherwise a small program goes on keeping the port of the inbox and refusing everybody there, until the computer is switched off.

## What Solum cannot know

- Exports, notes and copies that you saved elsewhere, and backups in a folder that was set before.
- The checkpoint folder of an answer adapter run. You chose where it is, so it is never listed as Solum's, whatever its name. One that you put into a folder of Solum's, such as `uploads`, would go with that folder.
- Other programs in which you entered Solum yourself, such as an agent with `http://127.0.0.1:47821/mcp` or `solum-mcp`. Remove it there. When one of the seven programs above starts the `solum-mcp` of this workspace, its file is in the list of places.
- An address of Tailscale Serve or another tunnel that you led to a port of Solum, for [your devices](devices.md) or the [inbox for agents](integrations/agent-inbox.md). Take it away there.
- What programs that Solum starts keep for themselves: Claude, Codex, Ollama, the forest command and tool servers.
- What you allowed Solum in the settings of the system, such as the microphone, notifications, the location, and that Solum or node may take connections (in the firewall, for [your devices](devices.md#in-the-network-at-home)). On a Mac, the location is under Privacy & Security, Location Services.
- Whether a password or token still works. Change or revoke it at the service.
