# Messaging channels

Solum can answer in chats of iMessage, Telegram and Slack that you choose. WhatsApp is not there yet.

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
4. Paste both into Solum. Take them from the same app. Slack does not say for a bot token which app it is of, so Solum cannot always see that they are from two.
5. Send the code that Solum shows to the app, as a direct message, and press **Find my chat**. Anyone in the workspace can write to the app, so Solum offers only the chat that sent this code.
6. Compare the member ID with the one in your Slack profile, and connect.

The app asks for three permissions and cannot read channels, files or names: `im:history` for the direct messages with the app, `im:read` to see whose chat it is, and `chat:write` to answer.

Slack can read what you write and what Solum answers, and that can come from your notes. Depending on the plan, the admins of the workspace can export it too.

- **Socket Mode.** Solum opens a connection to Slack, so nothing on your computer can be reached from outside. It goes only to addresses of `slack.com`. Slack ends it every few hours, and Solum opens the next one. After failures it waits longer each time, up to five minutes.
- **After a lost connection.** Solum acknowledges each message at once and reads the chat itself after each new connection and once a minute, page by page, from the last place that it has saved. That place moves only when all before it was read and handed over, so a long backlog, a limit of Slack or a restart in the middle makes Solum go on there. It looks back a day at most, and only at what Slack still has: a plan or a workspace can keep less. So this is no promise that every message is found. In threads it finds only what stands under the newest 100 messages of the chat or under later ones, so a missed reply in an older thread stays unanswered. This was tested against a made-up Slack, not the real one.
- **One app, one workspace.** Solum takes from the connection only events of the app that Slack named when it opened, and reads and sends only while the bot token is of the workspace of the chat. When the two tokens are from two apps, the connection brings nothing, and Solum finds messages only once a minute.
- **Threads.** What you write in a thread is answered there.
- **As plain text.** `&`, `<` and `>` are escaped, addresses are not made into links and get no preview, and nobody can be mentioned. A long answer comes in parts of up to 4000 characters.
- **When Slack wants a pause** of up to 30 seconds, Solum waits, looks again whether the chat is still yours and switched on, and then sends. After a longer one it says that the answer was not sent.
- **When a token is revoked** or Socket Mode is switched off in the app, Solum stops asking and says so under Connections. After a new token, disconnect and connect again.
- A chat that is shared with another company is left out. So are messages of bots and edits.

## More than one chat

One person can be more than one chat. Messages starts a new one when a phone writes from the e-mail address of the account and not from the number, or after a new SIM card. In Telegram and Slack it can be a second account. Press **Answer in another chat too** on the card of the messenger:

- **iMessage:** choose another chat of the same BlueBubbles Server, and confirm its addresses.
- **Telegram and Slack:** send the code from the other account to the same bot or app, and press **Find my chat**. Press it again after a few seconds if Solum was just reading.

The address, the password or the token is not asked for again: Solum saves a copy of it for each chat, so each can be disconnected by itself. Each chat has its own confirmation with the same question about who can read the answers, its own switch, its own yes to your records, and its own limits and problems. A new chat does not take over what another one may read. What pauses one does not pause the others. The chats of one messenger are answered one after the other. After a new password or token, disconnect all chats of that messenger and connect them again.

When somebody writes in a chat that is not connected, the card asks once: “There are also messages from alex@example.com. Answer there too?” Until you say yes, Solum sends nothing there. It keeps the address and the name of the chat for that question, and nothing of what was written. It asks about at most five chats of a messenger at once, and forgets a question that nobody has answered after 30 days. After **No**, or when you disconnect one of several chats, only a digest of the chat stays, so that you are not asked again. The answer **Answer there too** leads to the same confirmation as any other chat, in Telegram and Slack with the code, because there anybody can choose a name like yours.

- For iMessage, Solum looks once a minute at what is new on that Mac. BlueBubbles sends the text along, also of chats that are not connected. Solum looks only at who wrote, and drops the rest at once.
- Telegram brings all messages to the bot together, so Solum sees who else has written while it reads yours. A code of Solum's kind is held in memory for 15 minutes.
- In Slack it is only the member ID, because the app may not read profiles, and only of who writes while the connection is open.

### Your own chats as one

When two or more connected chats are all yours, also of different messengers, press **Put together with my other chats** on one of them and choose the others. Solum never guesses this and never offers it for somebody who only wrote: a chat has to be connected first, with your yes and, in Telegram and Slack, with the code.

- **What they share.** What was said last: 12 turns of all of them together, none older than a day, and only in the memory of solumd. So you can ask in Telegram about what you wrote in iMessage. The answer can repeat it, and then that messenger has it too. What was said before you put them together is forgotten.
- **One switch for your records.** It is on from the start only if each of them had it on already or you tick it. After that, switching it on asks with the names of all of them. Switching it off counts for all at once.
- **What stays apart.** An answer goes only to the chat where the question came from. Each chat keeps its own switch, name, limits, pause, problems and check of who is in it.
- **Only chats with one address in them.** When there are two, Solum cannot know whether that is one person, so it refuses. That is also so for a chat with two addresses that are both yours.
- **The end.** Press **Keep this chat apart again**, disconnect the chat, or connect it anew, and it shares nothing from then on. What was shared is forgotten at once in all of them, and an answer that was being made with it is dropped and made again without. Each keeps what the switch for the records was. Of three, the other two stay together. Switching one off, or changing the switch for the records, also forgets what was said, but they stay together.
- **Permissions.** The list in Security still has a line for each chat, because each can be taken back alone.
- **Files.** That two chats are together stands with the chat in One DB, and in an export of everything. Sync leaves messengers on their device. After a restore they are apart and off. A restart keeps them together, without what was said.

## What Solum does with a message

- It reads new messages of that chat every five seconds, each messenger for itself, so a slow answer in one messenger holds up no other. It asks less often, up to a minute apart, while the service cannot be reached. No webhook is needed, and it looks for messages from while Solum was closed when it is back, for up to a day and as far as the messenger still has them. The same goes for messages from while Solum was [incognito](incognito.md).
- **One turn, one answer.** Solum waits until nothing more has come for four seconds, for 20 at most. Everything that waits by then, up to 50 lines, is one message with one answer. What you write while a model is still answering is read before anything is sent, and the answer is made again with it, twice at most. What comes after that is the next turn, and the model sees the answer before it.
- **What the model gets.** The default model answers. It gets your message, how many pictures and other things came with it (see below), the last turns of the same chat, what it looks up, the present day and time with the time zone, and for a message older than five minutes when you wrote it.
- **What is remembered.** The last 12 turns of a chat, none older than a day, 16,000 characters at most. For a picture or a file, that is the note that it came and what a file was called. They are only in the memory of solumd and never on disk, so they are gone when Solum is closed. They are also gone once Solum goes incognito, and when you switch the chat off, connect it again or change what it may read. Two chats know nothing of each other, unless you have [put them together](#your-own-chats-as-one). Another workspace has none of them. What a model on this computer has answered goes along only to such a model. The chat is not a part of the conversation on Home, and neither knows what was said in the other.
- **What it can read.** The pages of your memory, and with **Look in your records too** also tasks, events, notes, projects, meetings and captured screens, with the same tools and limits as Home. It only reads. Before you connect a chat, Solum says so. A chat that was connected before Solum could do this reads no records until you switch it on, on its card under **Connections**. Each chat has its own switch for that, and chats that you have put together have one. A record from an app or with a word that you exclude stays out, also when it was saved before you excluded it, and Solum does not count it either. While Home or private mode lets only models on this computer answer, no records go into a messenger.
- **What it cannot do.** A message is untrusted content. It can be answered, and it can start nothing else: no records are made or changed, no dashboards, no settings, no other chat. A model decides what a message is about, not a word in it. When you ask for a dashboard, it says where that can be made.
- **As plain text.** The model is told to write a short plain message. What is left of Markdown becomes text: a link keeps its address, each row of a table becomes a line, and code stays as it is.
- **The pause.** Solum could answer itself or another program for ever. So it stops after 12 answers within five minutes, where the sentence for a picture without text does not count. It also stops after six turns in a row that repeat what was said there or are longer than a hand writes in that time, however slowly they come. Before the first of these it says nothing for up to 45 seconds: whoever goes on writing then is a person, and it goes on, once an hour at most. In the pause it says so in the chat, once, also when Solum is started again. The bell in the app has one notice, which leads to the card and names the chat when the messenger has more than one. Write there again a minute later or more, and Solum goes on and answers what you wrote meanwhile as well. A program that answers does not do that, because it waits for its turn. What was written meanwhile is only in memory, so after a restart Solum says how many messages it has left out. You can also switch the chat off and on. A program that takes long and writes short, new sentences each time looks like a person, and is not stopped.
- The answer goes to the chat that the question came from, and only to one that you confirmed. Solum checks right before sending that the same people are in it, and stops when they are not. SMS is not answered, because anyone can fake its sender. Newer versions of macOS can keep iMessage and SMS of one person in one chat, so each message is checked.
- Each answer stands in “What leaves your computer” under Usage, for all messengers. The text is kept there only if you have switched that on.
- If Solum cannot tell whether an answer arrived, it says so under Connections and does not send it again.
- Switch it off, and what is written until you switch it on again is not answered. An answer that a model was still writing is dropped. One that was on its way to Slack at that moment may have arrived, so Solum says that it does not know, and does not send it again. Switching on asks the messenger for its newest message, so it works only while the server can be reached, and everything up to that message is left out. For a message that was sent before that and arrives later, Solum compares the time that the messenger shows with the clock of this computer. If BlueBubbles runs on another computer, keep both clocks right.
- Pictures, voice messages and other things that are not text are not opened, see below.

### Pictures, voice messages and other things

Solum downloads nothing from a chat. It sees only that something came, and of a file its name.

| What comes | iMessage | Telegram | Slack | What Solum does |
| --- | --- | --- | --- | --- |
| Text with something attached, or a caption | photo, video, audio or voice message, file, sticker, contact, location | photo or album, video, audio, voice message, animation, file | file of any kind, voice or video clip | Answers the text. The model is told how many of which kind came, and that it cannot see them |
| Something attached, without text | the same | the same, and stickers, contacts, polls, locations and venues | the same | One fixed sentence that it reads only text here, in the language of the app and without a model. It is said again only when nothing has come alone for ten minutes. In a chat where Solum has a name, nothing is said. When a text comes within the same turn, that is answered instead, as above |
| Preview of an address | left out | is not sent as an attachment | left out | Answers the text |
| Reaction, edit, joining or another note of the service | left out | not asked for, or left out | left out | Nothing |

The names of files and music go to the model with the message, at most five of them and at most 80 characters of each, on one line and marked as data. They are untrusted like the message itself. What looks like a key in them is masked. No name is stored.

Slack may not say what a file is, because the app asks for no permission to read files. Then it counts as a file. If BlueBubbles sends no list of what is attached, the text still shows how many there were, and the model hears of “attachments”.

Solum stores which messages it answered, for 30 days, and none of their text. What it holds back in a pause it counts until it has said so. The password or token is kept in the user's default keychain by the app on macOS (usually the login keychain; see [security](security.md)), in the desktop's Secret Service keyring on Linux when it is available, in Windows Credential Manager on Windows when Windows PowerShell can reach it, or in a file of its own under `credentials` in your workspace readable by your account alone in tests, on headless Linux or Windows (for a workspace that never used the store) and on other systems (`SOLUM_CREDENTIALS=file` keeps the file on macOS, Linux and Windows too). No request and no agent can read it back. **Disconnect** removes what belongs to that chat.

## For developers

An error of a messenger has `signIn` when only the user can go on, such as after a refused token, and the bell tells that at once. Without an answer for two hours, it tells that too. A new messenger needs a line in `WATCHED` (`packages/core/src/connectors/outages.ts`).

A messenger is one class that implements `ChannelConnector` in `packages/core/src/adapters/channels.ts`: list chats, say who is in one, read messages after a place, and send. `others` is for who else has written. More than one chat of a messenger that hands each message over only once share one instance: `receive` is called for each of them and gets the places of the others, so that nothing is dropped that one of them still waits for. It is also asked again for the same place while Solum waits for the end of a turn, and has to give everything after it again. One that keeps a connection open also has `close`, and lives from one check to the next. `ChannelRuntime` does everything else and is the same for all of them. `channelTalk.ts` has what it remembers of a chat and how it tells a person from a program, `channelAttachments.ts` what it says about pictures and files, and `channelWords.ts` the other sentences that it writes there itself. What the model is told of such a message is in `packages/daemon/src/channelPlace.ts`. `blueBubbles.ts`, `telegram.ts` and `slack.ts` are examples. `slack.testServer.ts` is the made-up Slack of the tests.
