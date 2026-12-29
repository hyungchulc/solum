/**
 * What Solum itself says to the user from core and solumd. The code writes it in English, and so it is stored and sent to
 * agents. The app shows it in the user's language: an error by the key that comes with it, and the other texts by looking
 * them up in the one list for a field that only Solum writes. `{name}` stands for what the code puts in.
 */

/** Why a model was asked: `routing.reason`, and `reason` in the usage log. */
export const PICK_TEXTS = [
  "Chosen by you.",
  "Your choice for messages that stay on this computer.",
  "Your choice for {task}.",
  "First available in your list for {task}.",
  "The others in your list come first for this kind of task.",
] as const;

/** What a scheduled run did: each line of `summary` when it went well. The later lines of a daily brief are titles of pages. */
export const RUN_TEXTS = [
  "Offline retrieval benchmark",
  "Removed {count} captures older than {days} days.",
  "Kept {count} that are bookmarked or in use.",
  "Stopped, because you chose to keep them all.",
  "{count} of their files could not be removed yet.",
  "Removed the sound of {count} meetings older than {days} days.",
  "Kept the sound of {count} that are bookmarked or have no transcript.",
  "Removed {count} records from the trash.",
  "Skipped. The connected memory is maintained outside Solum.",
  "{pages} memory pages and {proposals} pending proposals.",
  "No daily notes to compact.",
  "Saved {name} with {records} records and {memory} memory files.",
  "Removed {count} older backups.",
  "Damaged and kept: {count} older backups. Check them in Settings.",
  "The highlights are up to date.",
  "Compacted {notes} daily notes into {facts} highlights for owner review.",
  "{grounded}/{count} answers cited stored evidence. Rejected {rejected} untrusted sources.",
  "Top 1 {top1}%, top 3 {top3}%, hit at 5 {hit5}% across {count} queries.",
] as const;

/** Why the execution gate allowed or denied something. */
export const GATE_TEXTS = [
  "Requested directly by the user.",
  "Denied: approved_plan requires a non-empty approvalId.",
  "Denied: approval covers action \"{approved}\", not \"{action}\".",
  "Denied: approval is bound to a different target.",
  "Approved plan {approval} matches this action and target.",
  "Denied: \"{provenance}\" content is untrusted data and cannot authorize \"{action}\".",
] as const;

/** The first line of an answer of Solum Local. The lines after it are the user's notes. */
export const LOCAL_TEXTS = [
  "Created “{title}” with live One DB queries.",
  "From your workspace",
  "I couldn’t find supporting notes for that question. One DB has {total} records, including {tasks} tasks, {projects} projects and {events} events. Try a project name or a tag.",
  "Tools were used, but no answer could be written. What they did is listed here.",
] as const;

/** Titles in a dashboard with `drawnBySolum`. */
export const DASHBOARD_TEXTS = [
  "Workspace overview",
  "#{tag} overview",
  "Tasks",
  "Overdue tasks",
  "Completed tasks",
  "Tasks by status",
  "Projects",
  "Events",
] as const;

/** About a model (`note`), a sign-in, an agent service (`description` and `configHint`) and the capture. */
export const NOTE_TEXTS = [
  "Picks for each message and says why. It may ask {models}.",
  "None of the models Auto may ask is available.",
  "Offline workspace search and live dashboards.",
  "Command unavailable on PATH.",
  "Runs through the {command} command, with the account signed in there. It receives your message and matching notes.",
  "Installed, but Solum does not ask it yet: a message that names a file with @ makes it read that file, and no documented switch prevents that.",
  "Installed, but Solum does not ask it yet: it has no documented switch that turns off all of its tools, your rules and your hooks.",
  "Installed, but Solum does not ask it yet: no documented way was found to run it locked down, without your plugins and hooks.",
  "Free through OpenCode 2, without an account. It receives your message and matching notes. OpenCode says that the provider keeps nothing of them and does not train on them.",
  "Free through OpenCode 2, without an account. It receives your message and matching notes. OpenCode says that they are kept for 30 days and not used for training.",
  "Free through OpenCode 2, without an account. It receives your message and matching notes. OpenCode says that they may be used to improve the model.",
  "Installed but not running. Open Ollama to use its models.",
  "Running, but no model is downloaded yet.",
  "Runs on this computer.",
  "Runs on Ollama's servers, not on this computer.",
  "Runs on {host}, not on this computer.",
  "The {command} command was not found on PATH.",
  "{name} is signed in.",
  "{name} is not signed in. Run \"{command}\" in a terminal and sign in there.",
  "{name} did not say whether an account is signed in. An older version may not be able to.",
  "Connect to Solum over MCP. An optional Tailscale SSH bridge supports a remote VM.",
  "Connect an external agent through MCP or an HTTP webhook.",
  "Provide the endpoint URL and authentication settings.",
  "Native capture is not available in this build. Preferences are kept, but nothing is recorded.",
  "Capture is not planned for platform \"{platform}\".",
] as const;

/** Errors. The code makes them with `told`, so each one carries its key and never has to be recognized by its words. */
export const ERROR_TEXTS = [
  // models/routing.ts
  "It is no longer in your list.",
  "It does not run on this computer.",
  "It is not available.",
  "This month's budget of ${limit} is used up.",
  "Your limit for Auto of {limit} tokens a month for it is reached.",
  "Its {window} limit is used up. It resets on {resetsAt}.",
  "Its {window} limit is used up.",
  "Its limit is used up. It resets on {resetsAt}.",
  "Its limit is used up.",
  // the windows of a limit, as models/limits.ts puts them in
  "5-hour",
  "weekly",
  "weekly Opus",
  "weekly Sonnet",
  "This message may only go to a model on this computer. Choose one of those.",
  "No model in your Auto list could answer. {reasons}",
  "Auto has no models to ask. Add some in Settings.",
  // models/providers.ts
  "The {command} command was not found on PATH.",
  "It returned no answer.",
  "It used a tool although it has none here, so its answer was thrown away.",
  "It reported something that Solum does not know, so its answer was thrown away.",
  "It wrote more than Solum can take in, so it was stopped.",
  "It stopped with exit code {code}.",
  "It returned no answer ({status}).",
  "Solum cannot run the model \"{model}\".",
  "{name} did not answer within {seconds} seconds.",
  "{name} was stopped.",
  "{name}: {reason}",
  "{name} could not start: {reason}",
  "Ollama is not running. Open it and try again.",
  "Ollama did not answer within 60 seconds.",
  "Ollama has no model \"{model}\". Download it with: ollama pull {model}",
  "\"{model}\" runs on Ollama's servers, not on this computer.",
  // scheduler
  "Job is already running",
  "Assign an owner before enabling the job",
  "Job is disabled or has an external owner",
  "Invalid schedule: \"{part}\" is not a valid {field}.",
  "Invalid schedule: expected minute, hour, day of month, month and day of week.",
  // settings
  "{setting} must be a time zone such as Asia/Seoul, or empty for this computer's.",
  "{setting} must be a whole number from {min} to {max}.",
  "{setting} must not be empty.",
  "{setting} must be a shortcut with Command, Control or Alt, such as CommandOrControl+Shift+C.",
  "Solum or your other apps already use this shortcut. Choose another one.",
  "This is the shortcut of the timeline. Choose another one.",
  "This is the shortcut of quick capture. Choose another one.",
  "This is the shortcut of recording a meeting. Choose another one.",
  "This is the shortcut of the captions. Choose another one.",
  "Solum Local cannot translate. Choose another model.",
  "Solum Local cannot answer this. Choose another model.",
  "What was said has words that you have excluded, so nothing was sent.",
  "This is the shortcut of the answers in a meeting. Choose another one.",
  // capture
  "The due date must be a day, such as 2026-12-31.",
  // meetings
  "This meeting has no transcript to summarize.",
  "{model} did not answer in a form that Solum can read.",
  "The file of this recording is missing.",
  "This file is not a recording that Solum can play.",
  "Another recording is still running. End it first.",
  "This piece of the recording is not audio that Solum can keep.",
  "A piece of the recording before this one is missing.",
  "A recording can be {hours} hours long.",
  "Stale piece of the recording: other sound is kept at its place.",
  "Stale recording: a part of what was kept is missing on the disk. Nothing was added to it.",
  "Stale recording: it was ended somewhere else. What came until then is kept.",
  "Stale choice: this meeting is being recorded. End the recording first.",
  // db
  "\"{model}\" cannot compare texts.",
  "Stale plan: the captures have changed since you checked. Nothing was removed. Check again.",
  "Stale item: this record is in One DB again, such as after another import. Nothing was restored.",
  "The title must not be empty.",
  "Rules can be at most {count} characters long.",
  "A record cannot be part of itself.",
  "The other record is already part of this one, directly or through others. Remove that link first.",
  "A view needs a name of at most {count} characters.",
  "There is already a view \"{name}\".",
  // memory
  "The connected memory folder cannot be reached: {folder}. Make it available again or connect another one.",
  "This memory is in use. Switch to another one first",
  "This folder is an Agent Memory Forest. Connect it as Memory Forest.",
  "This folder holds other files and no {kind} pages: {folder}",
  "Choose a different destination memory system",
  "This is an Agent Memory Forest. Install agent-memory-forest so that `forest` is on PATH.",
  "A connected Agent Memory Forest is read-only in Solum. Its own agents write to it.",
  "Copying pages out of a connected Agent Memory Forest is not supported yet.",
  "Page changed since proposal",
  "No pending proposal for this id",
  "Stale baseRevision",
  "The plugin folder must be an absolute path.",
  "There is no {file} in {folder}.",
  "{file} is not valid JSON.",
  "The plugin's main file must export a function by default.",
  "{what} gave no answer for {seconds} seconds.",
  // adapters
  "MCP endpoint must be an http or https URL.",
  "MCP endpoint must not contain a user name or password.",
  "Could not reach the server.",
  "The server did not answer within {seconds}s.",
  "The server's answer is too large.",
  "The server refused the MCP request.",
  "The server chose protocol version {version}, which Solum does not support.",
  "The server redirected to another address. Use its final address.",
  "The server answered with HTTP {status}.",
  "The server sent an empty answer.",
  "The server sent no answer to the MCP request.",
  "The server did not answer with JSON-RPC.",
  "The server sent an invalid JSON-RPC message.",
  "The server sent an invalid initialize result.",
  "The server sent an invalid tools/list result.",
  "The server sent an invalid server/discover result.",
  "The server sent an invalid resources/list result.",
  "The server sent an invalid resources/read result.",
  "The server sent an invalid prompts/list result.",
  "The server sent an invalid prompts/get result.",
  "The server does not offer resources.",
  "The server does not offer prompts.",
  "The server does not support protocol version {version}.",
  "The server needs something that Solum cannot give.",
  "Enter the address of BlueBubbles Server, such as http://127.0.0.1:1234.",
  "Use an address on this computer, or one that starts with https.",
  "Enter the address alone, without a password or other parts.",
  "BlueBubbles Server did not answer in time.",
  "BlueBubbles Server cannot be reached. Check that it is running.",
  "BlueBubbles Server refused the password.",
  "BlueBubbles Server answered with error {status}.",
  "This address does not answer like BlueBubbles Server.",
  "This is not the token of a bot. BotFather shows it when you make one.",
  "Send the code that Solum shows to your bot first.",
  "Telegram did not answer in time.",
  "Telegram cannot be reached.",
  "Telegram refused the token of the bot.",
  "Another program reads the messages of this bot. Make a bot for Solum alone.",
  "Telegram asks Solum to wait for a while.",
  "Telegram answered with error {status}.",
  "Too many messages wait for this bot, so Solum cannot see whether the code is there. Make a new bot for Solum.",
  "Solum is still busy with this messenger. Try again in a moment.",
  "A chat is connected already. Disconnect it first.",
  "This chat was changed or switched off meanwhile, so it was not switched on.",
  "Only the first part of an answer was sent. Solum does not send it again.",
  "Solum has answered {count} messages here within {minutes} minutes, so it has paused, in case it answers itself or another program. Switch the chat off and on to go on.",
  "The people in this chat have changed. Look at it again before you connect it.",
  "The people in this chat have changed, so Solum answers nothing there. Connect the chat again if that is right.",
  "The saved password is gone. Connect this chat again.",
  "Something went wrong in Solum. Its log says more.",
  "Solum could not make an answer. Its log says more.",
  "An answer was not sent. {reason}",
  "Solum cannot tell whether its last answer arrived, so it did not send it again.",
  "A message got no answer. {reason}",
  // security
  "Solum saves no password here, because the drive of this workspace lets other accounts read it.",
  "The file with a saved password cannot be read.",
  // backup
  "Choose a folder for backups first.",
  "The folder for backups must be a whole path, from the top of the disk.",
  "The folder for backups is a file. Choose another one.",
  "The folder for backups is not there. If it is on another disk, connect that first.",
  "The folder for backups must be outside the workspace.",
  "The memory kept changing while it was copied. Try again in a moment.",
  "The disk took nothing more of the backup.",
  "This backup is damaged: its manifest cannot be read.",
  "This backup is from a newer version of Solum. Update Solum to use it.",
  "This backup is damaged: its manifest does not make sense.",
  "There is no such backup.",
  "This backup is damaged: its database is not sound.",
  "This backup cannot be opened: {path} is not a file that Solum has encrypted.",
  "The folder for backups cannot be used: {reason}",
  "This backup is damaged: {path} is missing.",
  "This backup is damaged: {path} is not what it was.",
  "This backup was changed: {path} does not belong to it.",
  "This restore has started. Restart Solum to finish it.",
  "Another restore is being prepared or cancelled. Try again in a moment.",
  "This backup, its folder or the workspace has changed since you looked at it. Nothing was prepared. Look at it again.",
  "Another restore waits by now, or none. Nothing was cancelled. Look at it again.",
  "Another program is using this workspace, such as an agent that is connected through solum-mcp. Close it and restart Solum.",
  "Solum cannot read how backups are encrypted, so it makes none. Set the passphrase again.",
  "The encryption of backups has changed since you looked at it. Nothing was done. Look at it again.",
  "The encryption of backups was changed while this one was made, so it was thrown away. Try again.",
  "The copy of the database is not sound, so no backup was made.",
  "A passphrase cannot have line breaks or control characters.",
  "The passphrase needs at least {count} characters. Several words that do not belong together are best.",
  "This backup is encrypted. Enter the passphrase that was set when it was made.",
  "This passphrase does not open this backup. Nothing was changed.",
  // daemon
  "The memories are being connected at the moment. Try again.",
  "Another memory is in use now, or it was connected again. Nothing is shown from it yet.",
  // memory pages
  "This page was changed elsewhere while it was open here. Nothing was saved.",
  "This is not a page of this memory: {path}",
  "This memory is read-only in Solum.",
  "This page is too large to save here.",
  "This memory was connected again meanwhile. Look at it once more, then switch.",
  "The file of this picture is missing.",
  "This picture is too large to show.",
  "This file is not a picture that Solum can show.",
  "This chat was deleted while Solum was answering.",
  "Another model would do this now than the one you allowed it for, so nothing was sent. Check the model and try again.",
  "A quote in the command is not closed.",
  "Give it a name with 80 characters at most.",
  "This server is in the list already.",
  "Give the whole path of the folder.",
  "The forest asks something else first: {question}",
  "Stale preview: the forest would write something else now. Look at it again.",
  "Solum is not an agent of a forest yet.",
  "The forest has not taken every message yet. Solum tries it again with the next one.",
  "Stale choice: something else was chosen meanwhile, so Solum does not use this folder. If a forest was set up there, it stays.",
  "This is not the forest any more in which you have set Solum up, or it was set up there in another way. Nothing goes there until you do that again: {folder}",
  "This has to be a folder, not a link: {folder}",
  "No forest takes chats that you mark.",
  "A secret needs at least {count} characters. A short setting that is no secret can be a part of the command.",
  "Write the program that starts the server.",
  "Write each secret as NAME=value on a line of its own.",
  "A secret goes only to an address with https, or to this computer.",
  "Stale tool: the server says something else about it now. Look at it again.",
  "Only a tool that says it changes nothing can be used without a question.",
  "This server was removed meanwhile.",
  "The saved secret is gone. Remove this server and add it again.",
  "The program was stopped.",
  "The program {command} was not found.",
  "The program has ended with exit code {code}.",
  "A tool can send what it gets anywhere. Switch the tools off, or allow other models.",
  "Solum Local cannot use tools. Choose another model.",
  "No tool is switched on. Choose some under Connections.",
  "No tool that changes nothing is switched on. Choose one under Connections.",
  "The words that you exclude have changed meanwhile, so nothing more was sent. Ask again.",
  "Your tools have changed since you let a model use them here, so nothing was sent. Look at them and allow it again.",
  "Stale question: this call does not wait for an answer any more.",
  "The tool {tool} was switched off or has changed meanwhile, so it was not used.",
  "What the tool {tool} should get has words that you have excluded, so it was not used.",
  "The server says something else about the tool {tool} than when you allowed it, so it was not used. Look at it again under Connections.",
  "This question is no longer open, so nothing was done. Ask again.",
  "Nothing was run. This plugin or its folder has changed since you saw it. Check the folder and try again.",
  "Nothing was sent. The default model of this workspace is now \"{model}\". Check where your records would go and ask again.",
  "Solum cannot use this messenger yet.",
  "This is not a recovery key of Reprise. It starts with R1 and has 11 groups.",
  "The recovery key has a typing mistake. Check each group and try again.",
  "This recovery key does not open this library.",
  "This library of Reprise is damaged, or it is not one.",
  "No library of Reprise was found there.",
  "There is not enough free space to read this library.",
  "Reprise is open, or it was not closed cleanly. Open Reprise, quit it, and try again.",
  "Reprise changed this library meanwhile. Quit Reprise and try again.",
  "Stale request: an import from Reprise is running already.",
  "Stale request: this import has ended, and another one may be running.",
  "A file of Reprise is damaged, or it was encrypted with another key.",
  "There is not enough free space for the rest of the pictures and recordings.",
  "It used something else than a search of the web, so its answer was thrown away.",
  "This model cannot search the web here. Choose Claude or Codex, or switch the search off.",
  "A search of the web leaves this computer. Switch it off, or allow other models.",
  "This is not a picture or a recording that Solum knows.",
  "Solum needs {path} for the import, but something else is there. Move it away and try again.",
  "Solum could not remove the copy without encryption that it made in {path} for this import. It tries again when it starts the next time.",
  "Request body is too large.",
  "Solum has another workspace open now, so nothing was saved there.",
  "Solum has another workspace open now, or a backup was restored in this one. Nothing was done. Refresh to see it.",
  // adapters/agentInbox.ts
  "Give the agent a name of at most {count} characters.",
  "There is an agent with this name already. Choose another name.",
  "These are {count} agents already. Remove one first.",
  "Write the task first.",
  "A task can have at most {count} characters. This one has {length}.",
  "This agent has no token, so it cannot come for a task. Make a new token first.",
  "{count} tasks are open for this agent already. Wait for an answer, or cancel one.",
  "Give the whole address that your tunnel shows. It starts with https://.",
  "Give only the address, without a password, a question mark or a # in it.",
  "An agent in the cloud cannot reach this address. It needs a public name, such as the one that your tunnel shows.",
  "Choose a port from 1024 to 65535 that Solum does not use for something else.",
  "Another program uses port {port}. Choose another one.",
  "The inbox could not be opened: {reason}",
  // transfer
  "This is more than Solum takes at once: {files} files or {size} MB.",
  "This zip file is damaged.",
  "This file is not valid base64: {path}",
  "There is no folder, zip or JSON file at {path}.",
  "This zip file is too large to read. Unpack it, and give the path of its folder.",
  "The file with the chats is damaged. Download the export again.",
  "There are no chats of ChatGPT or Claude in this that Solum can read. Choose the export as you have downloaded it.",
  "These chats, or what is here already, have changed since the preview. Nothing was imported. Look at the new preview first.",
  "This zip file uses something that Solum cannot read, such as a password or more than 4 GB.",
  "This path leads out of its folder or cannot be used everywhere: {path}",
  "Give the whole path, from the top of the drive.",
  "There is no folder or zip file at {path}.",
  "Two of these files have the same name.",
  "These notes, or what is here already, have changed since the preview. Nothing was imported. Look at the new preview first.",
  "There is a page at {path} by now.",
  "There is something at {path} already. Choose a new or an empty folder.",
  "There is no folder at {path}.",
  "Solum has another workspace open now, so nothing was imported or exported.",
  "This is too much for a zip file here. Give a new folder on this computer instead.",
] as const;

export const SOLUM_TEXTS = [...PICK_TEXTS, ...RUN_TEXTS, ...GATE_TEXTS, ...LOCAL_TEXTS, ...DASHBOARD_TEXTS, ...NOTE_TEXTS, ...ERROR_TEXTS] as const;

/** One of the errors, before it is put into words. What is put in is shown as it is, unless it is such a text itself. */
export interface SolumText {
  key: typeof ERROR_TEXTS[number];
  params?: { [name: string]: string | number | SolumText | SolumText[] };
}

/** A param with this name is a moment, as ISO. Whoever shows it says it in the time of this computer. */
export const MOMENT = "resetsAt";
const moment = (iso: string) => Number.isNaN(Date.parse(iso)) ? iso : new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function inEnglish({ key, params = {} }: SolumText): string {
  const put = (value: string | number | SolumText | SolumText[]): string =>
    Array.isArray(value) ? value.map(inEnglish).join("\n") : typeof value === "object" ? inEnglish(value) : String(value);
  return key.replace(/\{(\w+)\}/g, (hole, name: string) => !Object.hasOwn(params, name) ? hole : name === MOMENT ? moment(String(params[name])) : put(params[name]!));
}

const texts = new WeakMap<Error, SolumText>();

export function withText<E extends Error>(error: E, text: SolumText): E {
  texts.set(error, text);
  return error;
}

/** An error whose message is one of the texts, in English. */
export const told = <E extends Error, R extends unknown[]>(
  Kind: new (message: string, ...rest: R) => E, key: SolumText["key"], params?: SolumText["params"], ...rest: R
): E => {
  const text = { key, ...(params && { params }) };
  return withText(new Kind(inEnglish(text), ...rest), text);
};

/** Missing for an error in anyone else's words, such as those of a model's command or a plugin. */
export const textOf = (error: unknown): SolumText | undefined => error instanceof Error ? texts.get(error) : undefined;

/** An error as a part of another one. */
export const reasonOf = (error: Error): string | SolumText => texts.get(error) ?? error.message;
