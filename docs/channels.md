# Messaging channels

Solum can answer in one chat each of iMessage and Telegram. Slack and WhatsApp are not there yet.

## iMessage

You need:

- [BlueBubbles Server](https://bluebubbles.app/install) on a Mac that stays on. Its Private API is not needed.
- An Apple account in Messages on that Mac that is not the one you write from. Solum never answers messages from that account, because its own answers come from there too.
- A chat between you and that account.

Then open **Connections** in Solum, enter the address and the password of BlueBubbles Server, and choose the chat. Solum shows every address in it. Confirm only if all of them are yours.

If another assistant answers in the same chat, give Solum a name when you connect it, such as `Solum, 솔룸`. Solum then takes only messages that start with it, and the other assistant has to leave those alone. Without that, both of them answer.

An address on another computer has to start with `https`, because the password travels with every request.

## Telegram

1. In Telegram, write to [BotFather](https://core.telegram.org/bots/features#botfather), make a bot and copy its token. Use this bot for Solum alone: Telegram gives each message to one program only.
2. Open **Connections** in Solum and paste the token.
3. Send the code that Solum shows to your bot, in a private chat, and press **Find my chat**. Anyone can find a bot and write to it under your name, so Solum offers only the chat that sent this code.
4. Check that the account is yours, and connect. Solum answers what you write from then on. What waited for the bot until then is dropped, and nothing is dropped before.

Chats with a bot are not end-to-end encrypted. Telegram can read what you write and what Solum answers, and that can come from your notes.

Groups are left out, because a bot cannot see who reads them. Telegram keeps new messages for a day, so what you write while Solum is closed for longer is lost. An answer that is too long for one message comes in several. Before each of them, Solum checks again that it is still switched on and that the chat is still yours. Addresses in it get no preview, because Telegram would open them for that.

## What Solum does with a message

- It reads new messages of that chat every five seconds, and less often, up to a minute apart, while the service cannot be reached. No webhook is needed, and messages from while Solum was closed are answered when it is back, for up to a day. The same goes for messages from while Solum was [incognito](incognito.md).
- The default model answers. It gets the message and the pages of your memory that fit it, as in the app. Earlier messages of the chat are not sent along.
- A message is untrusted content. It can be answered, and it can start nothing else: no records, no dashboards, no settings, no other chat.
- The answer goes to the one chat that you confirmed. Solum checks right before sending that the same people are in it, and stops when they are not. SMS is not answered, because anyone can fake its sender. Newer versions of macOS can keep iMessage and SMS of one person in one chat, so each message is checked.
- If Solum cannot tell whether an answer arrived, it says so under Connections and does not send it again.
- Switch it off, and what is written until you switch it on again is not answered. An answer that a model was still writing is dropped. Switching on asks the messenger for its newest message, so it works only while the server can be reached, and everything up to that message is left out. For a message that was sent before that and arrives later, Solum compares the time that the messenger shows with the clock of this computer. If BlueBubbles runs on another computer, keep both clocks right.
- Attachments, reactions and edits are left out.

Solum stores which messages it answered, for 30 days, and none of their text. The password or token is kept in the user's default keychain by the app on macOS (usually the login keychain; see [security](security.md)), in the desktop's Secret Service keyring on Linux when it is available, or in a file of its own under `credentials` in your workspace readable by your account alone in tests, on headless Linux (for a workspace that never used the keyring) and on other systems (`SOLUM_CREDENTIALS=file` keeps the file on macOS and Linux too). No request and no agent can read it back. **Disconnect** removes both.

## For developers

A messenger is one class that implements `ChannelConnector` in `packages/core/src/adapters/channels.ts`: list chats, say who is in one, read messages after a place, and send. `ChannelRuntime` does everything else and is the same for all of them. `blueBubbles.ts` and `telegram.ts` are examples.
