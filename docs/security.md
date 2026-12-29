# Security boundaries

What Solum protects, how, and what it does not protect against. Checked against the code for #21.

## Who can do what

| Caller | How Solum knows | What it may do |
| --- | --- | --- |
| The user, in the app | REST calls under `/api` | Everything. Deleting, approving memory, and adding or changing a plugin are written to the audit log. |
| An agent | `/mcp` over HTTP, or the stdio program | Read memory and records, add records, propose memory, run a Solum job now, change appearance. Everything else is denied and written to the audit log. With the strict setting of the execution gate, only reading and proposing memory are left. |
| An agent in the cloud | The inbox for agents, a port of its own with a token for each agent | Take the tasks that the user left for it, say how it goes and answer. Nothing else of Solum is on that port. See [below](#the-inbox-for-agents-in-the-cloud). |
| A website | The browser sends its `Origin`, or `Sec-Fetch-Site` where it knows it | Nothing, with the limit for old browsers below. |
| Text in mail, pages, captures and files | Its provenance tag | Nothing. It is data, and the execution gate refuses it whatever it says. |

The user can switch off MCP over HTTP, or all of MCP, which also shuts out the agents of the inbox. It counts from the next request, also for an agent that is connected.

Text from elsewhere that reads like orders to an AI, in English, Korean or Japanese, gets a mark on memory proposals and in the record form. That is a hint for the user. What is allowed never depends on it, and text without a mark can hold orders too.

An agent cannot claim more: what it says about its own provenance is ignored, and its calls always count as `agent_service`.

## The local server

- It listens on `127.0.0.1` only. So does the second port for the inbox, which is closed until the user opens it.
- A request needs a local `Host`, so a website cannot reach it through a domain name that points to this computer.
- A request with an `Origin` must come from the Solum app or from a page with the same address as the request. A page on another port of this computer is refused like any other website.
- Pictures, links and `no-cors` requests of a website have no `Origin`. The website cannot read the answer. solumd refuses them when the browser says in `Sec-Fetch-Site` that they come from another site. A browser without that header (Safari before 16.4) can still send them, so a plain GET must not start anything.
- Requests that start programs, such as asking a command-line tool whether it is signed in, or a connected Agent Memory Forest for its pages, therefore need the header `X-Solum-Request: 1`. A browser asks solumd before it sends such a header for another website, and is refused. A script of the user can send it. The header is no password: programs on this computer are trusted, see below.
- The app sends `X-Solum-Workspace` with every request: which workspace it shows, from `workspaceKey` of `GET /api/bootstrap`. When solumd has another one open by now, or a backup was restored in this one, it answers 409 and does nothing. So a form that was open meanwhile never changes the wrong workspace. A restart alone keeps the key. A script can leave the header out, and then means whatever is open.
- The development server passes requests on with their `Host` unchanged (`changeOrigin: false`), so its own page counts as the same address.

## The inbox for agents in the cloud

Contract, limits and setup: [agent-inbox.md](integrations/agent-inbox.md).

- It is a server of its own on a second port (47823), with the five requests of the inbox and an MCP endpoint that has only these. The user leads a tunnel there. Solum starts none. So the app, `/api` and the MCP server with memory and records cannot be reached through it, whatever the tunnel lets through.
- It takes any `Host`, because a tunnel sends its own. What counts is the token. No token, a wrong or a revoked one gets the same answer on every path. Requests with an `Origin` or `Sec-Fetch-Site` are refused, and there is no CORS and no cookie.
- A token has 256 random bits, is shown once, and only its SHA-256 is kept, in One DB. It is not in the keychain, because Solum never needs it again. Whether a token is good is looked at when a request begins and again when all of it is there, so a revoke or closing the inbox also counts for one that is on its way.
- Bodies, headers, time and connections have limits. After 30 requests without a good token in a minute the next ones get 429, and when all connections are taken, one of a stranger is closed first. Neither holds up a good token. An attacker who floods the tunnel itself can still keep an agent out.
- What an agent sends is `agent_service`: text for the user. It becomes no record, no memory and no part of a request to a model, and it starts nothing. An agent cannot leave a task, not even for itself.
- A task is written into the list of what was sent before it is given out. When that fails, it is not given out.
- A restore closes the inbox, takes every token away and cancels the open tasks of the backup.
- Whoever runs the tunnel may read what goes through: Cloudflare can, Tailscale says that it cannot. The agent and its maker read the tasks in any case.

## Files

This is about file modes on macOS and Linux. Access lists are not checked, and Windows has no such modes.

- A new workspace, and the default one in `~/.solum`, get mode 700. If that fails for the default one, Solum does not start. A folder that the user chose keeps its mode.
- The database gets mode 600 at every start, an older one too. Some drives, such as an external one without file modes, do not take it. Solum then still opens the database, because the user chose that place, but says so at the start and as `databaseRights: "shared"` in `GET /api/security`.
- Uploads and memory pages get mode 600 when Solum writes them. Pages that were already in a connected folder keep theirs until then.
- Memory paths cannot leave the memory folder, by `..` or by a symbolic link.
- The database is not encrypted. Anyone who can read the user's files, or a backup of them that is not encrypted, can read it. Encryption is open in #16.

## Captured text

- Text and window titles that come in as a capture (an import from Reprise or the native capture writer) go through `removeSecrets` (`packages/core/src/security/scrubSecrets.ts`) in memory, before anything is stored, indexed, put into memory or given to a model. What it finds becomes `[redacted]`. A captured address with a secret in it is dropped, because the link would no longer work. The excluded apps and words are checked before that, on the text as it came.
- It finds:
  - tokens that say what they are: OpenAI and Anthropic (`sk-`), GitHub, GitLab, npm, Slack, AWS key ids, Google, Stripe, Hugging Face, Shopify, DigitalOcean, SendGrid, JWT, and webhooks of Slack and Discord;
  - PEM private keys, also with lines that OCR has broken or slightly misread, and when only the beginning or the end is on the screen;
  - `Bearer` and `Basic` headers, a password in an address, and `?token=`-like values;
  - what stands behind a label with a colon or an equals sign, in English, Korean, Japanese and Chinese: `password: …`, `비밀번호: …`, `パスワード：…`, `DB_PASSWORD=…`, `"client_secret": "…"`. After a password label nearly everything counts. After `token`, `secret` or `api key` only what looks made by a program does.
  - A token that a narrow window has broken into lines is followed over them. An end of fewer than 8 characters can stay.
- It is a net and no proof. It does not find a password without a label or in a sentence ("the password is …"), one on the line below its label unless it has letters and digits, one with spaces that OCR has put into it, card numbers, session cookies, or anything in a picture. The pictures that an import brings show what the screen showed. An excluded app is still the main protection. It can also take out something harmless after such a label.
- UUIDs, commits and checksums, pictures in base64, phone numbers and ordinary text stay, unless they stand behind such a label.
- `properties.secretsRemoved` of a capture says how many were taken out, and so does the report of an import. Which ones, of what kind and where is written nowhere, also not in the audit log. The id of a capture is not made from a text with a secret in it, because it could be used to try passwords on.
- `privacy.scrubCaptures` (on) is the switch. It is read again for each capture. What is stored already is not looked through when it changes. Another import of the same Reprise library brings the captures that it finds again to the state of the switch, in both directions, with their pages in memory. Captures that the user has edited, those from a JSONL file, the history of records, the trash and backups stay as they are.
- Records, notes and chats that the user writes and meetings with their transcripts, also those from Reprise, are not changed.
- A sample or a decrypted library that is being imported lies in the workspace as it came, with mode 600, until the import ends. After a crash, solumd removes it at its next start.
- `privacy.skipSecureFields` (on) leaves out a capture whole unless the native side says that no password field was active, before anything is acquired and again before it is stored. Only a number of how often that happened is kept (`capture.skippedSecureFields`), without a time, an app or a title. Core does not look for password fields itself, and nothing native calls it in this build. What the native side has to send is in [native capture](native-capture-ingest.md). An app that draws its own field and does not tell the system is not noticed, and a terminal with "Secure Keyboard Entry" switched on counts as a password field all the time.

## Deleted and changed records

- A deleted record goes to the trash with its text, history and files. They stay in the workspace until the user deletes them for good, or until the days in the settings have passed. An old capture in the trash also goes with the nightly cleanup of captures.
- The history of a record keeps what each field was before a change, so text that the user has removed from a record is still in the database. It goes when the record is deleted for good.
- Deleting for good removes the rows and the files. It is not a secure erase: SQLite can keep old pages in the database and its `-wal` file until it reuses them, and backups and disk snapshots keep what they had.

## Backups

- A backup has the text of the whole workspace. It is encrypted only when the user has set a passphrase for that. It gets the modes 700 and 600, where the drive has them. Passwords of messengers and secrets of MCP servers are not in it.
- A restore takes only files that its manifest lists, inside the folders of a workspace. Their checksums find damage. They do not prove who made a backup, so restore only your own.
- With a passphrase, every file is encrypted in the age v1 format, with the cryptography of Node (X25519, HKDF-SHA-256, ChaCha20-Poly1305, and scrypt with 2^18 rounds for the passphrase). Everything is encrypted to one X25519 key, and that key to the passphrase, because an age file for a passphrase may have no other recipient. The folder shows the date, sizes and number of files, and a random id of the workspace, and nothing else.
- The passphrase is in the form while it is typed, in the one request that sends it, and in memory while it is used. It is in no database, backup, log, error or answer. The workspace has the public key, and the secret one only encrypted with the passphrase. Whoever has a backup can try passphrases on that, so its strength is all that protects it.
- Encryption protects against reading. It does not prove who made a backup: whoever has the public key, which is in the workspace, can make one that opens. Somebody who can write to the folder can delete backups or put an older one back.
- Nothing readable is ever written to the folder of an encrypted backup. The database is copied into the workspace first, with mode 600, and a prepared restore waits there without encryption, like the workspace itself. What a crash leaves of either goes at the next start.
- A restored backup cannot send a message, use an MCP server, let in an agent through the inbox or start a plugin by itself. See [backups](backups.md).

## Models

- Claude and Codex run as commands in an empty folder, with the account that is signed in there. Claude runs without tools. Codex has no single switch for that, so every tool that Solum knows of is switched off, and a new one still meets its read-only sandbox. Solum never reads their credentials.
- What they receive is the message, the user's rules, and the notes and records that match. "On this device" keeps all of it on the computer.
- A prompt that the user has put into the nightly run goes out alone, with a short instruction from Solum: no rules, notes, records, files or tools. It goes only to the model that the user picked, and not at all once the month's budget is used up, unless that model runs on this computer. The prompt is part of the steps and of each run that had it, and the answer is kept with that run. Both are in backups. A restore leaves such a step off when the settings of the backup would let it reach another model or spend more than this workspace allowed. See [backups](backups.md).
- Notes are marked as data in every call. A model can still be misled by them, so nothing that it answers is carried out, except as the next two lines say.
- A search of the web is a request of its own, which has only what the user wrote or what was just said in a meeting. What it finds goes as data into a request that has the notes and no tools.
- Tools of MCP servers are chosen by a request that has only what the user wrote in this chat, the tools and what they answered. The user sees and allows each call, unless they allowed that tool to go ahead and nothing from another server has come in before. Whether a tool changes nothing is the word of its server.
- In a meeting, anybody in the room can say something that looks like a wish of the user. There the request gets only the lines that may be sent, and only tools whose server says that they change nothing. It needs a switch that ends with the listening and with the model. What a tool or the web has answered, and what a model wants to give to a tool, goes no further when it has words that the user excludes. The user sees it, and that it was kept back. When the user excludes other words meanwhile, what goes out is looked at again right before each tool and each model, and nothing more is sent when they are in it.
- The yes to "Use my tools", in the chat and in a meeting, is for the tools that are on at that moment, which the app names. solumd takes a request only with the mark of exactly these, so it ends when one is switched on or off or says something else, also from another window and also when everything looks the same again.

## The list of what was sent

- Every request to a model, every call of a tool of an MCP server, and every task that an agent takes from the inbox gets an entry in One DB right before it goes out. When the entry cannot be written, nothing is sent. So one that Solum did not live to see answered is there too, as "running".
- Only an answer shows that a request got there. After a failure or a stop, the list says that this is not known. When it is certain that nobody got it, because the program did not start or nobody took the connection, the entry stays as "Not sent".
- An entry has the time, the purpose, the model or tool and why that model was asked, where it went, the kinds of content with counts and names (titles of pages and records, names of files, addresses of web pages), the size, the tokens, the words of web searches where the model reports them, and the versions of the rules.
- The text itself is kept only while `privacy.keepSentText` is on, for the requests from then on. It is then a second copy, which stays when the original is deleted. Switching it off removes the texts, and changing `privacy.sentRetentionDays` (30, 0 for no limit) removes older entries at once. Backups keep what they had.
- "Left this computer" is what Solum can know: Claude and Codex send to their providers, an Ollama model can be local, on another computer or on Ollama's servers, and a program on this computer that offers tools can send on what it gets. Solum does not see what such a program adds or does.
- Not in it: answers that go back through a connected messenger, the texts for the search by meaning, which only go to an Ollama model on this computer, and requests without content of the user, such as asking a server for its tools.
- Solum sends the list nowhere. Agents that are connected through MCP have no tool for it, but a program that can read the user's files can read it.

## Agent Memory Forest

- Solum changes a forest only through the `forest` command. Before it is set up there, the user sees what would be written, and only exactly that is written.
- Chats go there only as the user has answered, from that answer on. A new answer lets in no older message that the one before kept out, and leaving, or choosing another folder, wins over a setup that is still on its way. A message that was kept to models on this computer never goes, because the agents that read the forest may use others.
- For the hand-over, a file with the words as they were said is in the workspace for a moment, with mode 600. Solum takes away what a crash has left of it when it starts, and when the user leaves the forest. It is in no backup that Solum makes. The forest masks what looks like a secret when it takes them. What it has stays there when a chat is deleted in Solum.
- The yes is for one forest: the folder without links, and the record that `forest setup` keeps there of the answers. When either is another one, nothing goes there and Solum does not read it as its agent, until the user sets it up again. Solum looks right before it starts `forest`, not while that runs.

## Tools of MCP servers

- A server that is a program runs with all the rights of the user, so only the user can add one, in the app. On Windows, what the program itself has started can go on after it is stopped. It starts without a shell, and gets the usual variables and its own secrets, not the others that solumd was started with.
- What the user allowed is bound to what the server said about the tool. When it says something else, the tool is off. How a look at the server went is kept apart from that: a look allows nothing, and one that fails takes nothing back.
- What the user allows at the moment when a call is sent decides about it, not what was allowed when the message was. When a tool or its server was switched off after a yes, that yes does not count any more, also when it is on again.
- Secrets of MCP servers and messenger passwords are kept in the user's default keychain by the app on macOS (usually the login keychain; Solum asks macOS once with `security default-keychain -d user` and passes that keychain explicitly to every command, without changing the default keychain or the search list): generic-password items with service `com.solum.credentials` and an account made of a hash of the physical workspace folder and the folder name plus the secret's name, so a symbolic link to the same folder is the same workspace. Values are written through `security -i` on stdin so they are not in process arguments. A small index in the workspace (`.solum-keychain/<folder>/<account>.json`, one file for each item) records only the item names this workspace wrote, when, and which explicit keychain path each went to, never a secret value; an item that is older than an hour and no longer used is removed from the index and its recorded keychain at startup, so a crash between the keychain write and the database write is cleaned up without listing or reading any other keychain item. One file for each item means the daemon and the stdio program writing different names at the same time cannot overwrite each other's entry. Each item stays bound to its recorded keychain if the user later changes the default keychain. On a Linux desktop they are items of the Secret Service (GNOME Keyring, KWallet, KeePassXC, through `secret-tool` from libsecret) with the same service `com.solum.credentials` and the same account name, when the session has a bus, `secret-tool` is on PATH and the service answers a lookup at startup. The value is written on stdin as `v1:` + the value (printable ASCII) or `v2:` + base64, never in process arguments, and read back after each save. A delete is confirmed with `secret-tool search --all` for that exact service and account, because `clear` succeeds while skipping items of a locked keyring and `lookup` reports a locked item just like an absent one (the search lists matching items whether locked or not, without reading any other item). If the search finds the item still there or cannot be made, the delete fails and the index entry is kept; a quiet `lookup` is trusted as "absent" only when that search finds no item. The same kind of small index lives in `.solum-keyring/<folder>/<account>.json` (one file for each item, only the item names this workspace wrote, when and a per-save generation number, never a value), and an item older than an hour that is no longer used is removed from the index and its keyring at startup. A change of one item takes a per-item lock beside the index (`.lock-<account>`, an open SQLite write transaction of its own, like the scheduler's job lock, which the operating system releases however the process ends) so a delete and a save from another Solum process cannot interleave; a wait over five seconds fails the operation without touching the lock or the journal. The index folders must be real folders owned by this user that nobody else can write to, and the lock file must be a regular private file of this user (one link, no symlink) carrying the Solum lock marker; the lock database is built in a private new file and published with `link()`, never written through the shared pathname. The lock is keyed by the physical index folder (so a symlinked workspace shares it), and the lock path plus both index folders are rechecked by dev/ino around each journal and keyring step; a moved or replaced lock path or folder fails closed instead of starting a second lock. A delete or tidy also removes the index entry only if it still has the very generation it read, so a newer save's entry is never forgotten. A Linux system with no session bus, no `secret-tool`, or a Secret Service that does not answer is headless and keeps the private files as before — except for a workspace and folder that already used the keyring (its `.solum-keyring` index exists): they stay on the keyring and fail with an error instead of reading or writing a plaintext file when the service does not answer at a later start, just as a save or read fails with an error when the service was there at startup and fails later. `secret-tool store` reads its value from stdin into an 8192-byte buffer, so a value whose encoded form would be cut short is refused before the index or the keyring is touched: up to 8188 bytes of printable ASCII, or 6141 bytes of UTF-8 stored as base64. In tests (NODE_ENV=test / VITEST), on Windows and on other systems they have a file of their own with mode 600; `SOLUM_CREDENTIALS=file` keeps files on macOS and Linux too. A password saved as a file before moves to the keychain or keyring on its first read. They are not in the database or in a backup, and go only over https or to this computer.
- A server can repeat its secret, so Solum takes it out of everything that the server says before it is saved, shown, logged or given to a model. A tool that has it in its name or input is left out. A secret needs at least 6 characters, because a shorter one could not be found. One that the server writes in another way is not found either.
- What a tool gets can also go over plain http to another computer, because a tunnel or a VPN may protect that. The app warns about it.

## App plugins

The whole account is in [plugins.md](plugins.md#what-holds-a-plugin-and-what-does-not).

- Only the user can add one, after the app has shown its permissions and its files. The yes is for the SHA-256 of exactly these files, and what runs is a copy that was made from the bytes that were checked. With any change it is off until the next yes.
- It runs in a process of its own with the permission model of Node.js, without `node:sqlite`, with an empty environment, and only while the user wants something from it. solumd checks each of its calls with what the user allows at that moment, and writes records that it makes, refusals and stops to the audit log. Searches are not in the audit log.
- What it wants to show is checked data, which the app draws as text. Nothing of it is HTML or a script, and the window says which plugin it is from.
- **It is not kept from the network, and so not from the REST API of solumd either** (known limit 1). A plugin that is made to do harm can go around its permissions. The app says so before the yes.
- Its commands, settings, storage and the yes are in One DB (`app_plugins`, `app_plugin_storage`) and in backups. After a restore every plugin is off, and needs a new look.

## Extensions: settings files of other programs

- Solum writes into the settings of Claude Code, Codex, Cursor, Grok, Gemini CLI, Antigravity and OpenCode only after the user has seen the command or address, the lines, the files, the names of the secrets and the hosts that are known, and said yes to it. The yes is bound to exactly that and to the files as they were: when one has changed since, nothing is written and the user looks again. "Keep CLIs in sync" only chooses for whom new servers are meant. It never writes by itself, and neither does a restored backup.
- Only an entry that still says exactly what Solum has written counts as Solum's. One that somebody else has made or changed is never replaced without a preview that says so, and never removed. A name that is taken is refused.
- Everything else in a file stays byte for byte. Solum has small readers for JSON with comments and for TOML, changes one place, reads the result again and compares it. A file that it does not understand for certain, one that is no plain file of the user, and a link that leads nowhere are left alone. A link is followed, and the file behind it keeps its mode.
- `~/.claude.json` is changed by `claude mcp add-json` and `claude mcp remove`, not by Solum itself. Claude Code writes that file all the time, with its sign-in and its projects in it, and a file that Solum puts there could take back what a session has just written. Solum looks at the entry before and afterwards. When the old entry is out and the new one cannot be written, Solum puts the old one back. It does not when a secret stands in that one, because other programs can read the words of a command. Then it is only in the copy. For the other files, a change by their program in the instant between the last look and the replacement can still be lost.
- Before each change, a copy of the file goes to `config-copies` in the workspace, with mode 600, and the last ten for each CLI are kept until the workspace is deleted, also after the server was removed. It can hold secrets that the user has written into that file. It is in no backup that Solum makes. Where the drive lets others read it, nothing is changed.
- A value of a secret goes to no CLI, and into no preview, log or database. A CLI gets a reference to a variable in the form that its own documentation names, and the user sets that variable. A CLI without one is not offered. The chat of Solum keeps its copy where it keeps the secrets of MCP servers.
- Something like `$NAME` in a command, an address or a setting is refused, because a CLI would put a secret of the user there. So a server from the registry cannot ask for one that way. Text that looks like a secret is refused too, also a long random part of an address, because some services give everybody an address of their own. That goes by names and known forms, so it can miss one.
- Servers that a CLI has already are read when the user opens Connections. Values that look like secrets are neither shown nor stored, and nothing is taken over without a press.
- A search sends its words to `registry.modelcontextprotocol.io`, and the name of a package goes to `registry.npmjs.org`. Nothing goes there while the user does not search. Anybody can publish in both, and Solum does not check a server. So the name in the registry stands next to the title before the yes, and for a page of GitHub Solum takes only an entry of that account by itself. Where a program is downloaded from is said only when it is certain. A program runs with all the rights of the user, in each CLI too.
- Agents over MCP have no tool for any of this. The requests that write, look something up or start a command need the header `X-Solum-Request: 1`, and what is written goes to the audit log.

## Reports about a problem

- Solum has no telemetry and sends no report. A report is a text that solumd makes when the user asks for it. The app shows it whole, and saves or copies that same text. solumd keeps neither the report nor what the user wrote for it.
- It is made from fixed lines and values of a known form (`packages/daemon/src/problemReport.ts`), and not by taking things out of a log: versions, the kind of system, the messages of `solum doctor`, numbers, switches, choices from fixed lists, and the kinds of jobs that failed. A setting that holds anything else is only "(default)" or "(changed)", so a new setting with text cannot get in by mistake. When a part cannot be read, the report says so without the error.
- solumd writes no log file, so none goes along.
- `POST /api/problem-report` needs the header `X-Solum-Request: 1`, because the setup check asks installed commands whether they are signed in. Agents cannot ask for a report over MCP.
- What the user writes is not looked through. The app says so beside the field.

## Known limits

1. **Programs of the same user are trusted.** The REST API has no password. A program that runs under the user's account can call it, and so can an agent with a shell, including to approve its own memory proposal. MCP refuses that, but it cannot stop an agent from going around MCP. To close this, the app has to start the daemon itself and hand it a secret that no file or process list shows. That belongs with the packaged app (#20). Until then, connect only agents that you would trust with your files.
2. **Memory plugins are code.** They run with the user's rights. Only the user can add one; `POST /api/memory/plugins` requires `X-Solum-Request: 1` before adding or reloading a plugin. The same local request guard applies; it is not authentication for local programs.
3. **The window's content security policy has not been checked in the packaged app yet.** `apps/desktop/src-tauri/tauri.conf.json` sets `app.security.csp`: the bundled page (`'self'`), the daemon on `http://127.0.0.1:*` (requests and recording playback), Tauri IPC (`ipc:`, `http://ipc.localhost`) and `data:` pictures. Scripts come only from the bundle (Tauri adds their hashes), objects, frames, a base URL override and arbitrary form targets are refused, and no remote host is allowed. Styles allow `'unsafe-inline'` because React sets style attributes; the HTML has no inline `<style>` element, so Tauri does not add a nonce to `style-src` that would void that allowance. A separate `devCsp` adds only Vite's hot-reload socket and its inline React refresh script for development. `apps/desktop/src/csp.test.ts` keeps the policy from going back to `null` or gaining a remote origin. The check in the packaged Mac app (#20) is still open. Use the separate instrumented CSP QA and unchanged signed-candidate functional smoke gates in [the release checklist](release-checklist.md); do not enable devtools or change the shipping CSP to inspect the release artifact. A standalone WKWebView with the same policy and frontend bytes is supporting evidence only, not a check of Tauri’s packaged origin, generated CSP or IPC.

## Before the repository becomes public

- [ ] The limits above are decided or closed.
- [ ] Screenshots and examples show made-up data only.
- [ ] The history is checked for secrets and private paths.
- [ ] The owner signs off (#21).
