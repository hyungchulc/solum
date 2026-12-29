# Removing Solum

Settings, Advanced, Prepare to remove Solum. It shows every place on this computer where this Solum has stored something, and makes a plan for the ones that you choose. **Solum deletes nothing.** solumd runs in the workspace that would go, and a wrong path here would take data that nobody can bring back. So you move things to the trash of the system yourself, after you have quit Solum.

1. Take your data with you: [export everything](notes-import-export.md#everything), or make a [backup](backups.md).
2. Press "Look for everything". Only what is really there is listed, with its path and size.
3. Choose, and press "Show the plan". Copy it, because you need it when Solum is closed. When something is in another place by then, there is no plan, and you look again.

## What is listed

| Place | What happens to it |
| --- | --- |
| The workspace (`~/.solum`, or the folder that you chose), by what is in it: records and chats, files, memory, passwords, what a restore has set aside, and files for Solum's own work | Yours to choose. The whole folder only when nothing else is in it. Otherwise the plan names what is Solum's one by one, and what stays |
| Backups of this workspace in the folder that is set now, and ones that were cut off | Yours to choose, when the manifest or the database in them names this workspace. Those of other workspaces, and ones that cannot be read, stay. What was cut off and does not say whose it is, also an export, is listed as "not sure whose" and is in no plan. Encrypted backups name their workspace in `manifest.json`, which is not encrypted, so this needs no passphrase. The app counts them and says, in the plan too, that without the passphrase that was set when one was made nobody can open it |
| The files of this device in the [sync folder](sync.md) | The grouped build keeps prior shared sync files untouched; they are not in an automatic removal plan. |
| What the system keeps for the app under `dev.solum.app` or `solum-desktop`, such as WebKit, Caches and Preferences in the Library of a Mac, `AppData` on Windows, and `~/.local/share`, `~/.cache` and `~/.config` on Linux | Yours to choose, with a command for the trash |
| Temporary folders with a name that Solum gives (`solum-model-`, `solum-memory-check-`, `solum-retrieval-eval-`, `solum-answer-adapter-`), such as ones that a crash has left | They stay. Anybody can name a folder so, and nothing in one proves who made it, so the app only names them as "not sure whose". Temporary storage may eventually be cleared by the system, but Solum cannot promise when |
| Private speech work folders (`.solum-speech-XXXXXX` in this workspace, or older `solum-speech-XXXXXX` in system temp, including `/private/tmp` on macOS) | Normal completion removes only the exact owned copy. A crash can leave plaintext recording audio; Solum lists these folders as uncertain, never auto-deletes them and never includes the whole workspace in a removal plan while one remains. Stop Solum and verify the folder belongs to your interrupted session before removing it manually. |
| `.solum-meta` in a memory folder that you connected: proposals, and what pages were before | Yours to choose. The pages stay |
| Memory folders and plugins that you connected, a Memory Forest in which Solum is an agent, another workspace of Solum in the usual place, and the program itself | They stay, always |
| On a Mac, passwords of messengers and tool servers in the keychain, under `com.solum.credentials` | Disconnecting them in Connections deletes them. The app says how many are there, and in which keychain |
| The settings that the window or the browser keeps, such as the language | The app says how many there are and where |

What you connected wins over everything else here. A place that has a memory folder, plugin, forest, project with a [profile](profiles.md), workspace, keychain or the folder for backups in it, or that is in such a memory, plugin or forest, does not go as a whole, not even a cache of the app. Links, `..` and upper and lower case make no difference, and what could be the same place counts as the same.

The plan has a command only for what holds no work of yours and is Solum's beyond doubt. It moves things to the trash (`mv` on a Mac, `gio trash` on Linux, the recycle bin on Windows), and Solum never runs it.

Beyond that, Solum adds no login item. It changes the configuration of another program only when the user adds or removes an extension there, and those files are listed as the user's own, with its entries in them, which Connections takes out. The shortcut for [quick capture](native-quick-capture.md) in every app is off until you turn it on, and the system has it only while Solum runs. `packages/core/src/removal/places.test.ts` checks the code for this. Another test lets a real solumd work on a computer of its own and compares every file that it made with the list. A change that writes somewhere else has to add that place.

## What Solum cannot know

- Exports, notes and copies that you saved elsewhere, and backups in a folder that was set before.
- The checkpoint folder of an answer adapter run. You chose where it is, so it is never listed as Solum's, whatever its name. One that you put into a folder of Solum's, such as `uploads`, would go with that folder.
- Other programs in which you entered Solum yourself, such as an agent with `http://127.0.0.1:47821/mcp` or `solum-mcp`. Remove it there.
- What programs that Solum starts keep for themselves: Claude, Codex, Ollama, the forest command and tool servers.
- What you allowed Solum in the settings of the system, such as the microphone and notifications.
- Whether a password or token still works. Change or revoke it at the service.
