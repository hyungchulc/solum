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
    "Solum forgets this chat. Messages that were sent stay where they are.",
    "Answer in another chat too…",
    "Put together with my other chats…",
    "Are you alone in each of these chats?",
    "Choose only chats where nobody but you reads and writes. Solum then remembers them as one: what was said in one can come up in an answer in another, and then that messenger has it too. That is the last 12 answers, for a day at most and only until Solum is closed. What was said before is forgotten.",
    "An answer still goes only to the chat where you asked. Each chat keeps its own switch, limits and pause.",
    "When this is off, no answer in any of them comes from your records.",
    "Keep this chat apart again",
    "May answers with your records go to all of these chats: {names}?",
    "This chat is put together with others, and this is about all of them. Look at them again before you switch it on.",
    "The connected chats have changed. Look at them again before you put them together.",
    "Only chats with one address in them can be put together.",
    "No other chats found. Send a message to that account from there first.",
    "This chat is not on the list any more.",
    "The people in this chat have changed. Look at it again before you connect it.",
    "The people in this chat have changed, so Solum answers nothing there. Connect the chat again if that is right.",
    "The saved password is gone. Connect this chat again.",
    "A chat is connected already. Disconnect it first.",
    "This chat was changed or switched off meanwhile, so it was not switched on.",
    "This chat went back and forth so often that Solum may be answering itself or another program, so it has paused. Write there again after a minute, or switch the chat off and on, to go on.",
    "So that you can go on where you left off, Solum keeps the last 12 answers of the chat in mind, for a day at most and only until it is closed. It saves none of this text.",
    "Messages and answers went back and forth very often there, so it may be talking with another program. It said so in the chat. Whoever writes there again after a minute goes on.",
    "Send this code to your bot in Telegram, so that Solum knows which chat is yours:",
    "Looking for your chat…",
    "Find my chat",
    "The code has not arrived. Send it to your bot in a private chat, then look again.",
    "Send this code to your app in Slack, as a direct message, so that Solum knows which chat is yours:",
    "This Slack app is in another workspace than the chat, so Solum has stopped here. Connect the chat again.",
    "See which models are installed. Let Solum answer in chats of iMessage, Telegram or Slack. Calendars of other programs are read into One DB, and their events and task lists go both ways if allowed. On a Mac, copy notes from Apple Notes, look for mail in Apple Mail, and look up people in Apple Contacts. Under Extensions, install an MCP server or skill once for all CLIs. Add MCP servers for the chat, sign in where asked, and switch on the tools a model may use. Other agents reach Solum at the MCP address shown here. Leave tasks for Pickle or Muse in the inbox for agents, once you have connected them. App plugins add commands and panels, and are programs, so add only those that you trust.",
    "See which models are installed. Let Solum answer in one chat of iMessage or Telegram. Add MCP servers, and switch on the tools that a model may use in the chat. Each call asks first, until you choose “Always allow this tool…” for one. Other agents reach Solum at the MCP address that is shown here. Leave tasks for Pickle or Muse in the inbox for agents, once you have connected them.",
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
    "Another agent keeps this forest: it writes the daily record and files it.",
    "The record of {when} is there, and it is not from Solum. Somebody else seems to keep this forest.",
  ]
}
