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
    "Solum forgets this chat and the password. Messages that were sent stay where they are."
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
    "When the MCP server is off, no agent gets anything from Solum from its next request on. When only HTTP is off, agents that start the MCP program of Solum themselves still can. The capture switches record nothing in this version."
  ]
}
