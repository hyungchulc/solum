import type { SettingsSection } from './api'
import type { Page } from './App'
import type { MessageKey } from './i18n'

// What Help says, and nothing else says it: one topic for each view and each tab of Settings, which the type checker asks for.
// It has to be true of the app as it is. So a change of a view or a setting changes its topic here, in all three languages.

const basics = {
  models: { title: 'Connect a model', text: [
    'Solum Local has offline tools but no language model. Connect a model to chat.',
    'For Claude, Codex, Grok or Gemini, install its command and sign in to it in a terminal. Then open Settings, Models, and press “Check sign-in”. Solum uses that sign-in and never reads its password or key. Models in Ollama show up by themselves while Ollama runs.',
    'OpenCode has free models that need no account. Settings says whether what you send may be used to improve it; Auto asks it only after you press “Let Auto ask it”. Do not send private things to one that may learn from it.',
    'Pick a model and how long it thinks below the message for one chat, or what holds for all of them in Settings, Models.',
  ] },
  data: { title: 'What leaves this computer', text: [
    'Solum keeps your records, chats, memory and recordings on this computer. It has no server of its own.',
    'When you ask Claude, Codex, Grok, Gemini or OpenCode, it gets your message, rules, and matching notes and records. With the preset “Only on this computer”, Auto asks no model elsewhere.',
    'These send something too: looking it up on the web, extensions, tools of MCP servers, a Memory Forest, iMessage, Telegram and Slack, agents that read Solum or take tasks, and speech recognition that this computer cannot do itself.',
    '“What leaves your computer” in Usage lists what went to a model, a tool, a messenger or an agent.',
    'Solum sends no problem reports. You make one, read it, and save or copy it.',
  ] },
  incognito: { title: 'Incognito', text: [
    'Switch it on in Settings, Privacy & Security, or in the command palette, for all of Solum. Home is then a chat that is only in the memory of solumd, and the shared conversation waits until you leave.',
    'While all of Solum is incognito, it captures and records nothing, and jobs, messengers and agents wait. What you save yourself is kept.',
    'For each request to a model, Solum still notes the time, the model, the tokens and the cost, and never what it was about. The provider of the model gets what you ask, as always.',
  ] },
} as const satisfies Record<string, { title: MessageKey; text: readonly MessageKey[] }>

const views = {
  Home: 'Write a message and send it. Home and Timeline share one conversation and draft. Another model changes the next answer without starting a new one. The assistant uses available read tools and shows its sources. With Location on under Connections, it may ask where you are for a question that needs it, only after your yes. Ask for a dashboard, and it appears in the inspector, which also shows live activity: what each model or agent is doing and whether it runs, waits, is done or failed. Projects in progress are listed together. Hold the microphone button and speak, and the words come into the message. The button beside it starts a voice conversation: a pause sends.',
  'One DB': 'Tasks, events, notes, projects and captures are records in one place. Look at them as a table, a board, a gallery, a calendar or a dashboard, and save a view with its filters. A task can repeat: when it is done, the next one is there. “Made by” in the filters shows what a calendar, a plugin or an agent has added. Deleted records go to the trash, and a record can go back to an earlier version. “Import or export” brings in notes of Obsidian, a workspace of Notion or Markdown, and later only what has changed there.',
  Memory: 'Memory shows the currently selected system. Browse its actual layers or folders, open and edit pages, follow their links, and review pending proposals. In Settings, Memory, connect folders, add plugins or switch the active system.',
  Meetings: 'Record a meeting from the microphone. The sound stays on this computer. In the Mac app, Settings can have Solum notice calls and record the others too. After it ends, Solum writes down what was said and sums it up here, if this Mac can and you allow it. You can also paste a transcript or choose a file. Then rename speakers, play the sound from a line and ask for a summary. A time in the summary goes to where it was said. Tick what is dealt with, or make tasks of the to-dos.',
  Scheduler: 'Jobs run by themselves at their time, while the background program of Solum runs. Switch a job off, change its schedule or run it now, and see how the last runs went. The answer eval also asks the questions again that you saved from rated answers. When a job fails, the bell at the top says so. The nightly job shows its steps and what each of them does, and you can put them in another order. There you can also let Claude or Codex keep your Memory Forest. You can also make jobs of your own there, or ask for one in Home.',
  Rules: 'Rules are standing instructions that a model gets with every message. Write them for every model, for one model or for a kind of message. Every save is kept, so you can go back. “What a model gets” shows the exact text.',
  Connections: 'See which models are installed. Let Solum answer in chats of iMessage, Telegram or Slack. Calendars of other programs are read into One DB, and their events and task lists go both ways if allowed. On a Mac, copy notes from Apple Notes, look for mail in Apple Mail, and look up people in Apple Contacts. Under Extensions, install an MCP server or skill once for all CLIs. Add MCP servers for the chat, sign in where asked, and switch on the tools a model may use. Other agents reach Solum at the MCP address shown here. Leave tasks for Pickle or Muse in the inbox for agents, once you have connected them. App plugins add commands and panels, and are programs, so add only those that you trust.',
  Usage: 'The requests, the tokens and the cost that providers report, by model and day. Some models report no numbers, so the real spend can be higher. The budget and the limits are in Settings, Models. Claude also reports how much of each limit of your subscription is used, and when it resets. With Quota on, it shows whom Quota would ask first now, and why. “What leaves your computer” lists each request to a model or a tool, each answer in a messenger, each task picked up by an agent, and what was in it.',
  Security: '“What you have allowed” lists everything that may act or reach beyond the workspace, since when, and when it was last used. Take back one of it or all at once: it counts immediately. A tool that you always allow still asks when a call does not fit what you have just written. When an agent over MCP wants to change something, it waits here for your yes, and what you do not answer in time is listed here for a day. Under “Memory Forest access” you choose which agent may read which memory pages. Choose apps and notifications that Solum never stores. The audit log shows what the execution gate has allowed and blocked, and why. “Test Gate” checks a request without carrying it out.',
  Dashboard: 'The first screen shows what Solum is doing, what today has, and what waits, and goes on by itself. The button at the bottom left opens the chat of Home beside it: the same conversation and the same draft. Enter sends and goes on in the whole chat. At its end, “Arrange the first screen” lets you move, hide and show its parts, and add a widget. Or ask for one in the chat, such as a widget with the bills of this month: it is shown first, and saved only with your yes. In Settings, General, you can choose another view to open first.',
} as const satisfies Record<Page, MessageKey>

const settings = {
  general: { title: 'General', text: 'Choose the language, the view that opens first and how notices show up. Solum tells you when your tasks are due and before your events begin, once each, while it is open. To change a shortcut, click it and press the new keys. Shortcuts work while Solum is in front. Under Voice input are the language that you speak, whether letting go also sends, where the speech is recognized, a test of the microphone, and whether answers are read aloud. Quick write puts what you say, or what a model writes for you, into other apps. It is off until you turn it on.' },
  appearance: { title: 'Appearance', text: 'Theme, accent color and density change at once. Whether the sidebar and the inspector are open counts from the next start of Solum. “Reduce motion” leaves animations out.' },
  models: { title: 'Models', text: '“Manual” always asks the default provider. “Auto” picks by kind of message and how hard it is; “Quota” by what is left of your subscriptions and when it resets. A preset fills them in. Under Roles, each kind of work can have its own. Thinking time is a choice of its own. “Check sign-in” asks an installed command whether it is signed in. When the monthly budget is used up, Auto and Quota ask only models on this computer. “When there is no connection” is about chat messages whose model cannot be reached: a model on this computer answers in its place, the message waits and goes out once later, or Solum only tells you. Under “Local models in Ollama”, get another one.' },
  memory: { title: 'Memory', text: 'Choose the memory in use and how its pages are found: by words, by meaning, by layer, or all combined. Finding by meaning needs an embedding model in Ollama on this computer.' },
  connections: { title: 'Connections', text: 'When the MCP server is off, no agent gets anything from Solum from its next request on. When only HTTP is off, agents that start the MCP program of Solum themselves still can. “What adds records by itself” lists what makes records without you, whether it is on, and where to switch it off.' },
  scheduler: { title: 'Scheduler', text: 'Off pauses every job, and you can still run one yourself. The time zone decides when jobs run. With a score mark, the bell tells you when an evaluation ends below it.' },
  privacy: { title: 'Privacy & Security', text: 'With the strict gate, agents over MCP can only read and propose memory. The Mac app records the screen only once you switch it on here. What comes from an excluded app is not stored from then on, and what is stored already stays. Private mode takes the personal data that it recognizes out of what goes to models elsewhere. Keys and passwords that Solum recognizes are taken out of captured text. It cannot recognize everything. Anonymous usage stays off unless you opt in, and this version still sends nothing. Solum sends no diagnostics. “Privacy at a glance” sums up what is here, what can leave and how long it is kept, and you can copy it.' },
  usage: { title: 'Usage', text: 'Choose whether the sidebar shows the small indicator, when the budget warns you and on which day of the month it starts over. The budget itself is in Models.' },
  advanced: { title: 'Advanced', text: 'Choose how long captures, the sound of meetings and the trash are kept. Make, check and restore backups, and remove old captures. “Run setup again” opens the Setup Wizard. “Check setup” looks for problems and changes nothing. Backups can be locked with a passphrase, which nobody can recover for you. Sync brings records and chats to your other devices through a folder, encrypted. You can also export everything, and get a plan for removing Solum. A library from Reprise, the older app, is imported here too. Chats from before Home was one conversation, and those from ChatGPT or Claude, are under “Older chats”.' },
} as const satisfies Record<SettingsSection, { title: MessageKey; text: MessageKey }>

export type HelpTopicId = `basics:${keyof typeof basics}` | `view:${Page}` | `settings:${SettingsSection}`
/** What the Help window can show. */
export type HelpPlace = HelpTopicId | 'shortcuts' | 'report'

export interface HelpTopic { id: HelpTopicId; group: MessageKey; title: MessageKey; text: readonly MessageKey[] }
const topic = (id: string, group: MessageKey, title: MessageKey, text: readonly MessageKey[]) => ({ id: id as HelpTopicId, group, title, text })
export const helpTopics: readonly HelpTopic[] = [
  ...Object.entries(basics).map(([id, { title, text }]) => topic('basics:' + id, 'First steps', title, text)),
  ...Object.entries(views).map(([view, text]) => topic('view:' + view, 'Views', view as Page, [text])),
  ...Object.entries(settings).map(([id, { title, text }]) => topic('settings:' + id, 'Settings', title, [text])),
]
