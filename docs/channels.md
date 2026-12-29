# Messaging channels

Solum can answer in one chat each of iMessage, Telegram and Slack. WhatsApp is not there yet.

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

## Slack

**Not tried with a real Slack workspace yet.** It was written from Slack's documentation and tested against a made-up Slack on one computer.

1. Open **Connections** in Solum and press **Copy manifest**. On [your apps in Slack](https://api.slack.com/apps), choose **Create New App**, **From a manifest**, and paste it. Some workspaces let only admins do this. Use this app for Solum alone: Slack gives each message to one program only.
2. Under **Basic Information**, **App-Level Tokens**, generate a token with the scope `connections:write`. It starts with `xapp-`.
3. Under **Install App**, install the app in your workspace and copy the **Bot User OAuth Token**. It starts with `xoxb-`.
4. Paste both into Solum. Take them from the same app. Solum checks the bot workspace and the app and authorization information Slack supplies with Socket Mode events, but does not always have proof that both tokens belong to the same app.
5. Send the code that Solum shows to the app, as a direct message, and press **Find my chat**. Anyone in the workspace can write to the app, so Solum offers only the chat that sent this code.
6. Compare the member ID with the one in your Slack profile, and connect.

The app asks for three permissions and cannot read channels, files or names: `im:history` for the direct messages with the app, `im:read` to see whose chat it is, and `chat:write` to answer.

Slack can read what you write and what Solum answers, and that can come from your notes. Depending on the plan, the admins of the workspace can export it too.

- **Socket Mode.** Solum opens a connection to Slack, so nothing on your computer can be reached from outside. It goes only to addresses of `slack.com`. Slack ends it every few hours, and Solum opens the next one. After failures it waits longer each time, up to five minutes.
- **Bounded catch-up.** Solum acknowledges messages at once and checks the chat after reconnecting and once a minute for messages written in the last day. It follows Slack’s pagination and hands over batches, without advancing past unhandled fetched messages. Offline thread discovery covers the recent parent messages examined during that scan, not every older thread. Very large backlogs, too many active threads, or an incomplete response can exceed the safety bounds. Connections then shows `history_incomplete` and Solum keeps its previous read position rather than silently treating the scan as complete. Slack retention, rate limits, or older threads may prevent recovery; delivery is not guaranteed.
- **Threads.** What you write in a thread is answered there.
- **As plain text.** `&`, `<` and `>` are escaped, addresses are not made into links and get no preview, and nobody can be mentioned. A long answer comes in parts of up to 4000 characters.
- **When Slack wants a pause** of up to 30 seconds, Solum waits, looks again whether the chat is still yours and switched on, and then sends. After a longer one it says that the answer was not sent.
- **When a token is revoked** or Socket Mode is switched off in the app, Solum stops asking and says so under Connections. After a new token, disconnect and connect again.
- A chat that is shared with another company is left out. So are messages of bots, edits and messages with files.

## What Solum does with a message

- It reads new messages of that chat every five seconds, and less often, up to a minute apart, while the service cannot be reached. No webhook is needed, and it attempts to find recent messages from while Solum was closed, for up to a day, subject to messenger retention and the limits described above.
- The default model answers. It gets the message and the pages of your memory that fit it, as in the app. Earlier messages of the chat are not sent along.
- A message is untrusted content. It can be answered, and it can start nothing else: no records, no dashboards, no settings, no other chat.
- The answer goes to the one chat that you confirmed. Solum checks right before sending that the same people are in it, and stops when they are not. SMS is not answered, because anyone can fake its sender. Newer versions of macOS can keep iMessage and SMS of one person in one chat, so each message is checked.
- Each answer stands in “What leaves your computer” under Usage, for all messengers. The text is kept there only if you have switched that on.
- If Solum cannot tell whether an answer arrived, it says so under Connections and does not send it again.
- Switch it off, and what is written until you switch it on again is not answered. An answer that a model was still writing is dropped. A request already sent to Slack may have arrived even when the connection is closed; when the reply is not confirmed Solum records it as uncertain and does not send it again. Switching on asks the messenger for its newest message, so it works only while the server can be reached, and everything up to that message is left out. For a message that was sent before that and arrives later, Solum compares the time that the messenger shows with the clock of this computer. If BlueBubbles runs on another computer, keep both clocks right.
- Attachments, reactions and edits are left out.

Solum stores which messages it answered, for 30 days, and none of their text. The password or token is kept in the user's default keychain by the app on macOS (usually the login keychain; see [security](security.md)), in the desktop's Secret Service keyring on Linux when it is available, or in a file of its own under `credentials` in your workspace readable by your account alone in tests, on headless Linux (for a workspace that never used the keyring) and on other systems (`SOLUM_CREDENTIALS=file` keeps the file on macOS and Linux too). No request and no agent can read it back. **Disconnect** removes both.

## For developers

A messenger is one class that implements `ChannelConnector` in `packages/core/src/adapters/channels.ts`: list chats, say who is in one, read messages after a place, and send. One that keeps a connection open also has `close`, and lives from one check to the next. `ChannelRuntime` does everything else and is the same for all of them. `blueBubbles.ts`, `telegram.ts` and `slack.ts` are examples. `slack.testServer.ts` is the made-up Slack of the tests.
