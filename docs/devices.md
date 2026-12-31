# Your phone and other devices

The way in for your own devices ([#158](https://github.com/hyungchulc/solum/issues/158)). A paired device can write a quick note, see what is due today and in the next two weeks, check a task of today off, send photos and files, and ask in the Home chat. **There is no Solum app for phones yet.** This is the part of solumd that such an app needs, and a program of your own can use it now.

**Not tried** with a real phone or a real Tailscale. It is tested with made-up devices over real HTTP on `127.0.0.1`.

## Pairing

Everything is in **Connections → Your phone and other devices**. It is off until you turn it on.

1. **Let devices in.** Solum then listens on another port of this computer, 47824 unless you choose another one, for programs on this computer only.
2. **Lead a private https address there**, one that only your own devices reach. With Tailscale: `tailscale serve --bg --https=9443 http://127.0.0.1:47824`. The port 9443 is on purpose: Tailscale Funnel, which is public, can use only 443, 8443 and 10000. Solum starts nothing of this itself, and does not check who can reach the address.
3. **Give Solum the address**, such as `https://my-mac.tail1234.ts.net:9443`.
4. **Pair a device** shows a code, as a QR code for the camera of the device and as text. It is good once and for 5 minutes. A new one ends the one before. Within a few seconds after it is used, over or replaced, both are gone from the screen.
5. The device shows a **number of six digits**. Solum shows the name of the device, the same number, and what it wants to do with a switch for each. Switch off what it should not do. Say yes only when the numbers are the same. A device waits for 5 minutes.

A device stays paired until you press **End**, there or under Security in the list of what is allowed. That counts at once, also for a request that is on its way.

To take the address away again: `tailscale serve --https=9443 off`. Solum cannot do that for you, and the address stays when Solum is closed or removed.

## What a device can do

| Right | Request | What it gives or takes |
| --- | --- | --- |
| `note` | `POST /v1/note` | Saves a note as the quick note of the app does, with `#tags`. It gets the property `device` |
| `today` | `GET /v1/today` | Titles, times and ids of open tasks and events that are due today or overdue. No text of them, no captures, no notes |
| `ahead` | `GET /v1/ahead` | Titles, times and ids of the tasks and events of the next two weeks, today included, and whether each is done. No text, no place, no people, and not from which calendar |
| `done` | `POST /v1/done` | Checks a task off that is due today or overdue, or takes that back. Nothing else of it changes |
| `files` | `POST /v1/files` and below it | Saves photos and files, each in a note. It can read none of them back, only how far one of its own is |
| `chat` | `/v1/chat` and below it | Asks in the Home chat, reads it, stops an answer, and answers what Solum asks there. See [below](#the-chat) |

A device asks for everything that it can use, and gets exactly what you left on. Nothing else has a route on this port: no search, memory, settings, passwords, permissions, backups, sync, and no other devices.

**One more right later.** What you switched off, or what only a newer app can do, a device can ask for again. It stays the same device, with its token. Solum shows which device it is, what it may do already and what is new, and only your yes there counts. The question waits for 5 minutes, and there is one at a time for each device. After a no, or when nobody has answered, Solum does not ask you about that right again for an hour. You can still switch it on yourself: in the list, each device has a switch for everything that it has asked for.

**Taking one right away** is the same switch. It counts at once, also for a request that is on its way, and the others stay. **Security** shows each right with the day since when, and in its record which one was given later or taken away.

**A task that is checked off** is done as if you had clicked it in Solum. In a list of a [connected calendar account](calendar.md) that Solum may write to, it is done there too at the next sync. The history of the task has the name of the device and **Undo**.

## Protocol

Every request goes to the address with its own `Host`, without `Origin` and without cookies. Bodies and answers are JSON. A new connection for each request.

**The code** is this text: `solum://pair?v=1&address=<https address>&secret=<once>`. The QR code holds the same, as bytes in UTF-8. The app draws it itself (`apps/desktop/src/qrCode.ts`), so the code goes to no site and into no file. Nothing on a phone knows `solum://` yet, so a camera of today only shows the text.

```
POST /v1/pair    {"secret": "…", "name": "My phone", "may": ["note", "today", "done"]}
              -> {"state": "waiting", "id": "…", "token": "solum_device_…", "check": "012345", "until": "…"}
GET  /v1/device  Authorization: Bearer <token>
              -> {"state": "waiting"}   ask again every few seconds
              -> {"state": "allowed", "name": "My phone", "may": ["note", "today"], "knows": ["note", "today", "done", "ahead", "files", "chat"]}
POST /v1/rights  {"may": ["done"]}
              -> {"state": "allowed", …, "may": ["note", "today"], "asks": ["done"], "until": "…"}
POST /v1/note    {"text": "Buy milk #home", "key": "<one for each note>"}
              -> {"saved": "<id of the note>"}
GET  /v1/today -> {"day": "2030-01-02", "timeZone": "Europe/Stockholm", "items": [{"id", "type", "title", "dueAt", "startAt", "overdue", "lastRead"}], "more": false}
               // "lastRead" is only there while its calendar or task list cannot be read: since then it can have changed there
GET  /v1/ahead   If-None-Match: <the ETag of the last answer>
              -> 304, or {"day": "2030-01-02", "timeZone": "Europe/Stockholm", "until": "2030-01-15T23:00:00.000Z", "more": false,
                  "items": [{"id", "type", "title", "allDay", "dueAt", "startAt", "endAt", "timeZone", "done", "lastRead"}]}
POST /v1/done    {"id": "<from the list of today>", "done": true, "key": "<one for each change>"}
              -> {"id": "…", "state": "done"}
POST /v1/files   {"key": "<one for each file>", "name": "IMG_1.jpg", "size": 10000000, "text": "The harbor #trip", "note": "<one for each note>"}
              -> {"id": "…", "state": "open", "at": 0, "size": 10000000, "until": "…"}
PUT  /v1/files/<id>?at=0     the bytes of the file from there on, as many as fit
              -> {"id": "…", "state": "open", "at": 10000000, …}
GET  /v1/files/<id>
              -> the same: "at" is how much is there
POST /v1/files/<id>/done     {"size": 10000000, "sha256": "<of the whole file>"}
              -> {"id": "…", "state": "saved", "at": 10000000, "size": 10000000, "saved": "<id of the note>"}
DELETE /v1/files/<id>        when the person does not want to send it any more
GET  /v1/chat?after=<at>&since=<number>
              -> {"at": "…", "conversation": "<id>", "who": {"id": "claude", "name": "Claude", "available": true}, "questions": {"left": 49, "most": 50},
                  "now": {"id", "state", "text", "answer", "who", "at", "from", "doing"}, "next": [{"id", "state", "text", "at", "from", "reason"}],
                  "asks": [{"id", "kind", "title", "turn"}], "more": false,
                  "turns": [{"number", "text", "answer", "who", "at", "state", "from", "files", "sources"}]}
GET  /v1/chat?before=<number>       the turns before that one
POST /v1/chat    {"text": "What is due this week?", "key": "<one for each question>", "to": "<who.id, as it was shown>"}
              -> {"id": "…", "state": "waiting", …}
GET  /v1/chat/<id>                  how far this question is
DELETE /v1/chat/<id>                stops its answer, or takes it back
GET  /v1/chat/asks/<id>             what Solum asks, as the computer shows it
              -> {"id": "…", "kind": "tool", "title": "Garden: water", …, "shown": "…"}
POST /v1/chat/asks/<id>             {"allow": true, "shown": "<from the answer before>"} or {"allow": false}
              -> {"id": "…", "state": "allowed"}
```

- `check` must be shown to the user. Keep the token where the system keeps passwords. It is given once.
- **A queue for notes:** make the `key` when the note is written, and send the same again until there is an answer. It is saved once. Another text under the same key is another note.
- **Which rights there are:** `knows` has all that this Solum can give. Without `knows` it is an older one, with `note` and `today` only. What is not in it, that Solum is too old for.
- **Asking for more:** the answer is the one of `GET /v1/device`. While `asks` is there, the question waits. After that, `may` says whether there was a yes. Only that changes it: the same request again shows no second question and gives no more time. What you may do already is not asked. Another right is asked for when the question is over.
- **Checking off:** `"done": false` takes it back, and the task is what it was before. Make a `key` for each change, and send the same again until there is an answer. It counts once, also when the user has decided otherwise on the computer since. Every answer with 200 is final, so take the request out of the queue and show what `state` says:

| `state` | What is true now |
| --- | --- |
| `done` | It is done, by this request or already before |
| `open` | It is open. After `"done": true` too, when the user has opened it again since, or has moved it to a later day or taken its day away |
| `archived` | It was put into the archive, and stays there |
| `trash` | It was deleted, and is still in the trash |
| `missing` | There is no task with this id: deleted for good, or a note, an event or nothing at all |

- The day and what is overdue go by the clock of the computer.
- **The next two weeks:** `items` has everything from the start of `day` on that begins before `until`, sorted by its beginning, with what goes on from before. After `until` nothing is said, so a phone that has only this list must not say "nothing" there. Usually `until` is the end of the 14th day. With more than 500 items the list ends earlier, `more` is true, and `until` says where.
  - `allDay` says that the times are days, `YYYY-MM-DD`: the same day wherever the phone is, and `endAt` is the last one. Otherwise they are moments in UTC, or with their offset. Show them in the zone of the phone. `timeZone` of an item is the one that its calendar has for it, when it has one.
  - A task has `dueAt`, or only `startAt`. An event has `startAt`, and `endAt` when it lasts. Every time of an event that repeats is an item of its own, with its own `id`.
  - What is overdue from before today is not in it, only in the list of today. What is done is in it, with `done`. What is in the archive or the trash is not.
  - Send the `ETag` of the last answer along as `If-None-Match`. When nothing is different, the answer is 304 without a body. It is another one each day.
  - The computer reads connected calendars about every 15 minutes, and this request does not make it read them.
- **Photos and files:** start one, send its bytes, finish it. The part of a file goes as it is, not as JSON.
  - **After a break,** ask with `GET` where to go on (`at`), and send the rest from there. What has come stays, also over a restart of the computer. A new part ends an older one that still hangs. A part can take 10 minutes and has to go on within 30 seconds, so nothing has to be cut into small pieces.
  - **A queue:** make the `key` when the person sends it, and start with exactly the same again until the state is `saved`. It is saved once. `sha256` is the one of the file as it was sent, also when the place was taken out.
  - **The note:** `text` is what to write with it, as in `POST /v1/note`. Without it, the note has the name of the file. Files with the same `note` and the same `text` are in one note, also one that was sent with `POST /v1/note` before, where `note` is its `key`. Without `note`, each file has a note of its own. When the user has deleted that note in the meantime, a file that comes later gets one of its own.
  - **Limits:** 100 MB for a file, 1 GB for one device in 24 hours, 5 files at a time that are not finished. An upload that is not finished after a day is gone, and so is all that a device has not finished when you press **End**, take the right away or restore a backup. 512 MB of the disk always stay free, and a file needs twice its size until it is saved.
  - **The place** of a photo is taken out, unless `"keepPlace": true` says that the person wants to keep it. See [below](#photos-without-their-place).

A file that is not taken has a `why` in the answer, so that the phone can say it. The phone keeps the file until it is `saved`:

| `why` | Status | What to do |
| --- | --- | --- |
| `too_large` | 413 | It has more than 100 MB, or more bytes came than `size` said. |
| `day_full` | 429 | The day is used up. `Retry-After` says when there is room for this one. |
| `too_many` | 429 | Finish or delete one of the others first. |
| `no_room` | 507 | The computer has too little free space. What had come of this file is gone there, so that the computer has the room. Start again later. |
| `offset` | 409 | Go on from `at`. |
| `damaged` | 409 | The SHA-256 is another one. `at` is 0: send it again. |
| `place` | 415 | Solum cannot take the place out. Ask the person whether to send it with the place, and then start it with `keepPlace`. |
| `gone` | 404 | There is no such upload, or it is of another device. Start again. |

| Status | Meaning |
| --- | --- |
| 400 | Something in the request is wrong. An unknown right refuses the whole request, does not use up the code, and the answer says in `knows` which ones there are |
| 401 | No good token or code: never paired, refused, out of time, ended, or after a restore |
| 403 | A browser, another address, no yes yet, or a right that this device does not have |
| 404, 405, 413 | No such route, another method, or more than about 130 kB. Only a part of a file can be longer |
| 408 | The request took more than 15 seconds to come. A part of a file has the times above |
| 429 | More than 120 requests of one device in a minute, or more than 30 bad ones of everybody. For `POST /v1/rights` also: the user was asked about it less than an hour ago. `Retry-After` has the seconds |

## The chat

There is one Home chat. What a phone asks is in it on the computer, with "Asked on" and the name of the device, and what is asked on the computer is on the phone. A question from a phone waits with the messages that you send during an answer, goes out in its turn, and knows what was said before. Which model answers, and how long it thinks, is what is chosen in Home at that moment.

- **Two requests.** `POST /v1/chat` gives a number at once. The answer is written on the computer, whether the phone is there or not. So the app can be closed, or the phone can move to another network.
- **Sent twice, asked once.** Make the `key` when the question is written, and send exactly the same again until there is an answer. Another text under the same key is another question.
- **Who answers** is in `who`. Show it before the first message, and send its `id` as `to`. When somebody else would answer by then, nothing is asked, and `why` is `who`. With Auto, `may` has the names of those who can be asked. Each answer has its own `who`.
- **Something new.** With `after`, the request waits until something is different, for 20 seconds at most and for 1 second at least. Send the `at` of the last answer. Then ask again with the new one. A device has one such request at a time; the next one ends it. Without `after` the answer comes at once. `since` is the number of the last turn that the phone has, and leaves out all before it. When `conversation` is another one, what the phone has is gone here.
- **While it is written,** `answer` has what is there, always from its beginning. `doing` says what goes on before the next word: `web`, `tool`, `reading` or `thinking`.
- **`busy`** in place of `now` means that something else is being answered that stays on this computer. A question waits for it.

| `state` | What is true of a question |
| --- | --- |
| `waiting` | It has not gone out yet |
| `held` | It did not go out by itself, and `reason` says why, such as that Solum was closed or that the message before it got no answer. The user can send it on the computer. Or take it back here and ask anew |
| `running` | It is being answered |
| `asks` | The answer waits for something in `asks` |
| `stopping`, `stopped`, `interrupted` | Somebody stops it, has stopped it, or something else has. `answer` has what was there |
| `done` | The answer is complete |
| `gone` | It is not there any more: taken back, cleared with the chat, or put together with another one that waits again |

**What Solum asks.** `asks` has what waits for a yes: a tool of the user (`tool`), where the computer is (`place`) and a Task (`task`). `GET /v1/chat/asks/<id>` has all that the computer shows of it: the exact call, or every text of the Task with who gets it and what it can cost. Show all of it. `shown` stands for exactly that, and a yes needs it. The phone can allow it **once** or say no. The first answer counts, wherever it comes from. After it the question is gone on the other side within two seconds, and a second answer gets 409.

**Only on the computer:** always allow a tool, allow where the computer is (the phone can say no), save a job at set times (`onComputer` is there in its turn), new rights, connections and settings. A command-line program that you let do more than Manual runs in Manual for a question from a phone, because that yes was for messages that you send in the app. So such a question is never put into an answer that was asked for on the computer.

**What goes to the phone** of a turn is only this: the message and the answer, who answered, when, how it ended, the name of the device, the names of attached files, and of each source its label in the answer, its kind and its title. Nothing of what is in a source or a file, no path, no address of a page, no rule, and not what a tool got or said. A test keeps the list as it is. Of a question of Solum, what it is about goes too, because nobody could decide without it.

**What never goes there:** a message that stays on this computer, and its answer. While Solum is incognito, everything here answers "not now". When Home is set to stay on this computer, there is no chat for a phone.

**The end of the right.** After **End**, or when you switch `chat` off, the phone hears nothing more, also not in a request that waits. An answer that is being written then goes on to its end and is in Home, where you can stop it. A question that has not gone out yet is held, and goes only when you send it there.

| `why` | Status | What to do |
| --- | --- | --- |
| `not_now` | 409 | Try again later. Why is not said |
| `stays_here` | 409 | The user has set that Home stays on this computer |
| `who` | 409 | Show who would answer now (`who` in the answer), and ask again |
| `nobody` | 409 | No model can answer. The user has to look on the computer |
| `too_many` | 429 | 5 questions of this device wait. Take one back, or ask later |
| `day_full` | 429 | The questions of 24 hours are used up. `Retry-After` says when one more fits. The user can change the number |
| `answered` | 409 | Somebody has answered it already, or it is over |
| `changed` | 409 | It is another question now. Show it again |
| `computer` | 403 | Only the computer can do that |
| `gone` | 404 | This device has not asked this |
| `conflict` | 409 | Something else in Home stands in the way. The error says what |

**How many.** All devices together can ask 50 questions in 24 hours, until you change that under **Questions a day from your devices**, from 1 to 1,000. How many it were is beside it. A question counts when it is taken, also when it is taken back or gets no answer. A question can have 20,000 characters.

A question that was written without a connection stays on the phone until it can be sent. After some hours the app should ask before it sends it, because it may have lost its sense.

**Not tried** with a real phone, nor with the real programs of the models. It is tested with stand-ins for both over real HTTP.

## Keeping the computer awake

A phone reaches the computer only while that is awake. On a Mac there is **Keep this computer awake while devices are let in**, off until you turn it on. Solum then starts `caffeinate -s`, which is a part of macOS, and the setting says so while it runs. It holds only on power. On battery the Mac falls asleep as always. A closed lid and **Sleep** always win, and the screen goes off as you have set it. It ends when you close the door or Solum. On other systems the setting is not there. **Not tried** on a real Mac.

## Photos without their place

A phone writes into each photo where it was taken, and so do some programs. Solum takes that out before the photo gets into the note. It does not search for the place: of everything that is not the picture, only the color profile and how the picture is turned stay. So the day, the camera and the comments in the file go too. The picture itself stays the same, bit for bit.

| File | What happens |
| --- | --- |
| JPEG | Exif, XMP, IPTC, comments and the notes of programs are left out. What a phone puts behind the picture is left out too, such as a second picture for depth or brightness, or the short film of a moving photo |
| PNG, WebP | The same: Exif, XMP, texts, the time and everything unknown |
| HEIC, AVIF | These have tables that say where in the file everything is. So nothing is moved, and Exif, XMP and what is not the picture are written over with zeros or spaces where they are |
| Films (MP4, MOV, WebM, AVI), sound in M4A, raw photos (DNG, CR2, CR3, NEF, ARW, ORF, RW2, RAF), TIFF, JPEG XL and JPEG 2000 | Not taken without `keepPlace`, because they can have a place that Solum cannot take out safely. A film is refused at its beginning |
| A photo that is not built as its format says | Not taken without `keepPlace` either |
| Everything else, such as PDF, GIF, ZIP or text | Saved as it is. What somebody has written into such a file stays in it |

This is tested on the bytes of small photos from real encoders for JPEG, PNG, WebP and AVIF, and on a HEIC that the test makes itself. **Not tried** with photos of a real phone.

A file is known by its content and not by its name. A picture that is called `run.exe` is saved as `run.exe.jpg`, and a web page is only a text. Solum opens, unpacks and runs none of them. As everywhere in Solum, a picture of more than 15 MB is kept but not shown in the app, and a HEIC is shown only on a Mac.

## How it is kept

- The code, the devices that wait and the questions about more rights are only in the memory of solumd. A restart, closing the door and another address or port end them.
- A code and a token have 256 random bits each. One DB has only the SHA-256 of a token. Neither is in a log, a backup or an export.
- Of each device, One DB also has since when it has each right, what else it has asked for, and hashes of its last 1,000 requests to check something off.
- A file that is on its way is in the folder `incoming` of the workspace, and in no backup. When it is finished it is an attachment of its note in `uploads`, like a file that you add in the app, with all that goes for those. Of the last 1,000 files of a device, One DB has a hash of what was said at the start, the size, the time and the id of the note, but not the name or the text once more.
- Of what devices have asked in the chat, One DB has the id of the message, the device with its name then, the time, a hash of the request, and which turn it became. The name stays with the turn after **End**. The words are only where every message of Home is.
- An export has the list of devices without their hashes, and which messages came from one of them. A [restore](backups.md) brings back no device and closes the door.
- At most 10 devices, and 5 that wait.

## What it does not protect against

- Somebody who has your unlocked phone can do what the phone may. With `chat`, that is to read the Home chat, to ask for whatever your records and memory hold, and to say yes to a tool or a Task. End it on the computer.
- Whoever sees the code within its time can ask first. They show another number, and your own device gets a 401. That is what the number is for.
- Taking the place out is about what is written in the file. What can be seen in the picture, or stands in its name or in the note, still says where it was.
- A public address leads strangers to this port. They get nothing without a token, but they can try, and slow down other strangers. Solum cannot see whether an address is public.
- Tailscale sees which of your devices talk to each other, not what they say.
