// Exact existing term exceptions: remove entries when translations are corrected.
// Context exceptions are not translation debt (messenger chats, record as a verb, Forest daily record).
// Do not add baseline exceptions for new strings. See docs/i18n.md.
import type { MessageKey } from "./locales/en"

export const termDebt: Record<string, ReadonlyArray<readonly [MessageKey, string]>> = {}

export const termContext: Record<string, readonly MessageKey[]> = {
  "ko:chat": [
    "Looking for chats…",
    "Show chats",
    "No iMessage chats found. Send a message to that account first.",
    "Chat that Solum answers",
    "Connect this chat?",
    "Does another assistant answer in this chat? Then give Solum a name here, and set the other one to leave such messages alone. Otherwise both of them answer.",
    "Solum answers in the chat {name}.",
    "Solum forgets this chat and the password. Messages that were sent stay where they are.",
    "The people in this chat have changed. Look at it again before you connect it.",
    "The people in this chat have changed, so Solum answers nothing there. Connect the chat again if that is right.",
    "The saved password is gone. Connect this chat again.",
    "A chat is connected already. Disconnect it first.",
    "This chat was changed or switched off meanwhile, so it was not switched on.",
    "Solum has answered {count} messages here within {minutes} minutes, so it has paused, in case it answers itself or another program. Switch the chat off and on to go on.",
    "Send this code to your bot in Telegram, so that Solum knows which chat is yours:",
    "Looking for your chat…",
    "Find my chat",
    "The code has not arrived. Send it to your bot in a private chat, then look again.",
    "Send this code to your app in Slack, as a direct message, so that Solum knows which chat is yours:",
    "This Slack app is in another workspace than the chat, so Solum has stopped here. Connect the chat again.",
    "See which models are installed. Let Solum answer in one chat of iMessage, Telegram or Slack. Calendars of other programs are read into One DB. Under Extensions, install an MCP server or a skill once for all CLIs on this computer. Add MCP servers for the chat, sign in to the ones that ask for it, and switch on the tools that a model may use there. Other agents reach Solum at the MCP address that is shown here. Leave tasks for Pickle or Muse in the inbox for agents, once you have connected them. App plugins add commands and panels, and are programs, so add only those that you trust.",
    "See which models are installed. Let Solum answer in one chat of iMessage or Telegram. Add MCP servers, and switch on the tools that a model may use in the chat. Each call asks first, until you choose “Always allow this tool…” for one. Other agents reach Solum at the MCP address that is shown here. Leave tasks for Pickle or Muse in the inbox for agents, once you have connected them.",
    "See which models are installed. Let Solum answer in one chat of iMessage, Telegram or Slack. Under Extensions, install an MCP server or a skill once for all CLIs on this computer. Add MCP servers for the chat, sign in to the ones that ask for it, and switch on the tools that a model may use there. Other agents reach Solum at the MCP address that is shown here. Leave tasks for Pickle or Muse in the inbox for agents, once you have connected them. App plugins add commands and panels, and are programs, so add only those that you trust. A Reprise library is imported here too."
  ],
  // The feature of that name in Muse, where the user makes one.
  "ko:connector": [
    "Muse supports user-created connectors; Solum provides a scoped inbox setup guide, not a verified provider API.",
    "A custom connector to the inbox over MCP",
    "Muse, the personal agent of Meta. A custom connector there reaches the inbox.",
    "Solum forgets {name}, its tasks and all answers. The token stops working at once. The scheduled task or connector in the other app stays there until you delete it."
  ],
  "ja:record": [
    "Test a request without executing it. The audit log records each test.",
    "The keeper writes the daily record and files it, every day and with your model budget. Solum cannot do that yet.",
    "The keeper writes the daily record and files it, every day and with your model budget. You can let Solum do that once it is set up there.",
    "The daily record keeps up",
    "Write the daily record of the forest",
    "File the daily record of the forest",
    "{name} keeps this forest: it writes the daily record and files it.",
    "Nobody keeps this forest: no daily record is written, and nothing is filed.",
  ]
}
