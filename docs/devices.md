# Your phone and other devices

The way in for your own devices ([#158](https://github.com/hyungchulc/solum/issues/158)). A paired device can write a quick note, see what is due today and in the next two weeks, check a task of today off, send photos, spoken notes and files, ask in the Home chat, and read and change the records that you choose for it. A first [app for iPhone and Android](../apps/mobile/README.md) uses all of these rights, each only when you give it. It is in no store yet. A program of your own can use all of it.

There are two ways in, and a device that is paired can use both: a private https address, in practice with Tailscale, and [the network at home](#in-the-network-at-home) without it.

**Not tried** with a real phone or a real Tailscale. It is tested with made-up devices over real HTTP and real TLS on one computer.

## Pairing

Everything is in **Connections → Your phone and other devices**. It is off until you turn it on.

1. **Let devices in.** Solum then listens on another port of this computer, 47824 unless you choose another one, for programs on this computer only.
2. **Either switch on [In my home network, without Tailscale](#in-the-network-at-home)**, and go on with step 4. **Or lead a private https address there**, one that only your own devices reach. With Tailscale: `tailscale serve --bg --https=9443 http://127.0.0.1:47824`. The port 9443 is on purpose: Tailscale Funnel, which is public, can use only 443, 8443 and 10000. Solum starts nothing of this itself, and does not check who can reach the address.
3. **Give Solum the address**, such as `https://my-mac.tail1234.ts.net:9443`.
4. **Pair a device** shows a code, as a QR code for the camera of the device and as text. It is good once and for 5 minutes. A new one ends the one before. Within a few seconds after it is used, over or replaced, both are gone from the screen.
5. The device shows a **number of six digits**. Solum shows the name of the device, the same number, and what it wants to do with a switch for each. Switch off what it should not do. Say yes only when the numbers are the same. A device waits for 5 minutes.

A device stays paired until you press **End**, there or under Security in the list of what is allowed. That counts at once, also for a request that is on its way.

To take the address away again: `tailscale serve --https=9443 off`. Solum cannot do that for you, and the address stays when Solum is closed or removed.

## In the network at home

**In my home network, without Tailscale** is a switch of its own, off until you turn it on, and off again after a restore and when you close the door. Solum then takes the same requests with the same rights also from the network that this computer is in. Nobody opens a terminal, and nobody else is in between.

**What it means:** everybody in this network can reach the door, and nobody comes in without your yes. A guest in your Wi-Fi can knock, and gets no more than "This needs a good token." Do not lead a port of your router to the door: with some routers the whole internet can then knock in the same way. From outside, use an address such as from Tailscale Serve.

1. Solum shows the network, such as `192.168.1.0/24` with the router `192.168.1.1`. Your yes is for this one.
2. It then listens with TLS on the private address of this computer in this network, on the same port as the door. Not on a public address, not on the one of a VPN or Tailscale, not in the network of a container, and with no other port of Solum. The page shows where, such as `192.168.1.23:47824`.
3. **Pair a device** makes a code as before. It says how the device knows this computer, so it goes to no other one.

**In another network it is closed** until you say yes there too. So a laptop in a café opens nothing. A notice says it, once for each network. Switching it off ends the yes for all of them. The key stays, so your devices know the computer again when you switch it on again.

**How Solum knows a network:** by its numbers, its router, and the number of the router's network card. Many homes have the same `192.168.1.1`, and the card tells them apart. How far that goes:

- It is no proof. Whoever knows the card of your router can build a network that looks the same. Then they can knock there, no more.
- The system knows the card only after something has gone through the router, mostly within moments. While it is not known, the page says that the network could be taken for another one with the same numbers. As soon as it is known, your yes is for this router only. After a sleep, a restart or a new address, the door waits until it is known.
- A new router is a new network, and so is another range of numbers. Then you say yes once more.
- Solum looks at its addresses every 5 seconds, and at the router every minute. When you change from one Wi-Fi to another that has the same numbers and gives you the same address, up to a minute passes. After a sleep everybody is cut off, and nobody comes in before Solum has looked.
- The name of the Wi-Fi is not used, because macOS gives it only with the permission for the location.

**What does not work:** a network without a router, IPv6, several networks behind each other at home, and Wi-Fi where devices may not see each other, as in many hotels and guest networks. The device can then only say that it cannot reach the computer, and keep what it has to send.

**What the system asks:**

| System | What happens when Solum listens there |
| --- | --- |
| macOS | No question about the local network: [Apple](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy) asks for that only when a program sends into it, and to listen and to answer is not that. So the app has no text for it (`NSLocalNetworkUsageDescription`). The firewall of macOS is off unless you have switched it on. Then it can ask whether `node` may take connections, because solumd runs in the Node.js inside Solum. [Signed apps](https://support.apple.com/guide/mac-help/change-firewall-preferences-on-mac-mh11783/mac) can be let through without a question. "Block all incoming connections" wins over everything |
| Windows | The firewall [asks the first time](https://learn.microsoft.com/windows/security/operating-system-security/network-security/windows-firewall/rules) and can say `node` or "Node.js". Allow it for private networks. After a no, or without the rights of an administrator, Windows makes a rule that blocks, and does not ask again until that rule is deleted |
| Linux | Nothing asks. Where a firewall such as `ufw` or `firewalld` runs, the port has to be opened there, for example `sudo ufw allow from 192.168.1.0/24 to any port 47824 proto tcp` |

**Not tried** on a real Mac, on Windows, with a real router or a real phone. On Linux it was tried once between two network namespaces with a router of their own: the pairing, a note, a new address, and another router with the same numbers.

## What a device can do

| Right | Request | What it gives or takes |
| --- | --- | --- |
| `note` | `POST /v1/note` | Saves a note as the quick note of the app does, with `#tags`. It gets the property `device` |
| `today` | `GET /v1/today` | Titles, times and ids of open tasks and events that are due today or overdue. No text of them, no captures, no notes |
| `ahead` | `GET /v1/ahead` | Titles, times and ids of the tasks and events of the next two weeks, today included, and whether each is done. No text, no place, no people, and not from which calendar |
| `done` | `POST /v1/done` | Checks a task off that is due today or overdue, or takes that back. Nothing else of it changes |
| `files` | `POST /v1/files` and below it | Saves photos, [spoken notes](#a-spoken-note) and files, each in a note. It can read none of them back, only how far one of its own is |
| `chat` | `/v1/chat` and below it | Asks in the Home chat, reads it, stops an answer, and answers what Solum asks there. See [below](#the-chat) |
| `records` | `GET /v1/records` and below it | Lists, finds and reads records of the kinds and tags that you choose for this device. Nothing until you choose. See [below](#records) |
| `change` | `POST /v1/records/<id>` | Changes the title, text, status, priority, due day and tags of a record that it may read and that is written by hand. See [below](#changing-a-record) |

A device asks for everything that it can use, and gets exactly what you left on. Nothing else has a route on this port: no memory, settings, passwords, permissions, backups, sync, and no other devices.

**One more right later.** What you switched off, or what only a newer app can do, a device can ask for again. It stays the same device, with its token. Solum shows which device it is, what it may do already and what is new, and only your yes there counts. The question waits for 5 minutes, and there is one at a time for each device. After a no, or when nobody has answered, Solum does not ask you about that right again for an hour. You can still switch it on yourself: in the list, each device has a switch for everything that it has asked for.

**Taking one right away** is the same switch. It counts at once, also for a request that is on its way, and the others stay. **Security** shows each right with the day since when, and in its record which one was given later or taken away.

**A task that is checked off** is done as if you had clicked it in Solum. In a list of a [connected calendar account](calendar.md) that Solum may write to, it is done there too at the next sync. The history of the task has the name of the device and **Undo**.

## Protocol

Every request goes to the address with its own `Host`, without `Origin` and without cookies. Bodies and answers are JSON. A new connection for each request.

**The code** is this text: `solum://pair?v=1&address=<https address>&secret=<once>`. The QR code holds the same, as bytes in UTF-8. The app draws it itself (`apps/desktop/src/qrCode.ts`), so the code goes to no site and into no file. On a phone with the Solum app, its camera offers to open the code there. The app then asks before it sends anything, because any page can have such a link.

**The network at home** is in the code too when it is open: `&home=192.168.1.23:47824&key=<SHA-256>`, and `home` can be there more than once. `v` is what an app must understand at least:

| Code | What it means |
| --- | --- |
| `v=1` with `address` | As ever. An app that does not know `home` and `key` leaves them out and uses the address |
| `v=2` without `address` | Only the network at home. An app that knows only `v=1` has to say that it is too old |

The Solum app for phones knows only `address` so far. It leaves out the rest of a `v=1`, and does not take a `v=2`: it says that this is not a code of Solum.

A device that was paired before hears the same from `GET /v1/device`, as `"reach": {"address": "https://…", "home": ["192.168.1.23:47824"], "key": "…"}`. It is there only while the switch is on. `address` is missing when there is none, and `home` is empty while the computer is in a network without a yes. So a device that comes by one way learns the other. It is one pairing, and the token is good on both.

**How a device knows the computer at home:** by its public key, before it sends anything.

1. Connect with TLS 1.3 to the numbers in `home`. There is no name to send (SNI).
2. Take the certificate that comes. Do not look at who signed it, its names or its dates: Solum makes it itself, all of them are the same everywhere, and it is another one after each start.
3. Take the public key out of it (SubjectPublicKeyInfo, in DER), make its SHA-256, and write it in Base64url without `=`. For the P-256 key here, iOS gives only the 65 bytes of the point, and `3059301306072a8648ce3d020106082a8648ce3d030107034200` in hex has to go before them.
4. **Is it exactly `key`? Only then send the request**, with `Host` as in `home`. Otherwise close the connection, send nothing, and try the next way. Never ask the person whether to go on: it is another computer. A resumed TLS session is the same one as before and needs no new look.

`key` stays the same over restarts and new addresses. It changes only after a restore, or when the key was lost. Then the device has to be paired anew, with a code from the screen of the computer.

**Which way first:** the one at home, with a short wait of 2 or 3 seconds, and then `address`. What cannot be sent waits. All `key`s for notes, files and questions count for both ways, so nothing is there twice.

**When the address has changed:** the computer announces nothing in the network. The device tries, in this order: the addresses that it knows; `address`, whose answer has the new ones; then the other addresses of its own network, on this one port. It goes on only where the key is right, so asking the wrong one costs a connection and says nothing. In a usual home that is at most 253 addresses, tried a few at a time, once and not again and again. In a network larger than a `/24` it does not look, and the person can type the address that the page shows, or scan a new code. iOS asks once whether the app may use the local network. The app says before that what it is for.

```
POST /v1/pair    {"secret": "…", "name": "My phone", "may": ["note", "today", "done"]}
              -> {"state": "waiting", "id": "…", "token": "solum_device_…", "check": "012345", "until": "…"}
GET  /v1/device  Authorization: Bearer <token>
              -> {"state": "waiting"}   ask again every few seconds
              -> {"state": "allowed", "name": "My phone", "may": ["note", "today"], "reach": {…}, "knows": ["note", "today", "done", "ahead", "files", "chat", "records", "change"]}
POST /v1/rights  {"may": ["done"]}
              -> {"state": "allowed", …, "may": ["note", "today"], "asks": ["done"], "until": "…"}
POST /v1/note    {"text": "Buy milk #home", "key": "<one for each note>"}
              -> {"saved": "<id of the note>"}
GET  /v1/today?timeZone=America/New_York
              -> {"day": "2030-01-02", "timeZone": "America/New_York", "items": [{"id", "type", "title", "dueAt", "startAt", "overdue", "lastRead", "tell"}], "more": false}
               // "lastRead" is only there while its calendar or task list cannot be read: since then it can have changed there
GET  /v1/ahead?timeZone=America/New_York   If-None-Match: <the ETag of the last answer>
              -> 304, or {"day": "2030-01-02", "timeZone": "America/New_York", "until": "2030-01-15T23:00:00.000Z", "more": false,
                  "items": [{"id", "type", "title", "allDay", "dueAt", "startAt", "endAt", "timeZone", "done", "lastRead", "tell"}]}
POST /v1/done    {"id": "<from the list of today>", "done": true, "key": "<one for each change>"}
              -> {"id": "…", "state": "done"}
POST /v1/files   {"key": "<one for each file>", "name": "IMG_1.jpg", "size": 10000000, "text": "The harbor #trip", "note": "<one for each note>", "spoken": false}
              -> {"id": "…", "state": "open", "at": 0, "size": 10000000, "until": "…"}
PUT  /v1/files/<id>?at=0     the bytes of the file from there on, as many as fit
              -> {"id": "…", "state": "open", "at": 10000000, …}
GET  /v1/files/<id>
              -> the same: "at" is how much is there
POST /v1/files/<id>/done     {"size": 10000000, "sha256": "<of the whole file>"}
              -> {"id": "…", "state": "saved", "at": 10000000, "size": 10000000, "saved": "<id of the note>"}
DELETE /v1/files/<id>        when the person does not want to send it any more
GET  /v1/records?q=<words>&kind=<kind>&after=<next>&limit=<1 to 100>
              -> {"kinds": ["task", "note"], "tags": null, "total": 812, "next": "…",
                  "items": [{"id", "kind", "title", "status", "priority", "dueAt", "startAt", "endAt", "tags", "updatedAt"}]}
GET  /v1/records/<id>
              -> the same of one, and {"body", "whole", "createdAt", "version", "links": [{"id", "kind", "title", "how"}], "files": [{"name", "type", "size"}], "canChange": ["title", …]}
POST /v1/records/<id>        {"version": "<from the answer before>", "change": {"title": "…"}, "key": "<one for each change>"}
              -> {"state": "changed", "record": {…}}
GET  /v1/chat?after=<at>&since=<number>
              -> {"at": "…", "conversation": "<id>", "who": {"id": "claude", "name": "Claude Code", "available": true}, "questions": {"left": 49, "most": 50},
                  "now": {"id", "state", "text", "answer", "who", "at", "from", "doing"}, "beside": [{…as now}],
                  "next": [{"id", "state", "text", "at", "from", "reason"}], "asks": [{"id", "kind", "title", "turn", "question"}], "more": false,
                  "turns": [{"number", "text", "answer", "who", "at", "state", "from", "files", "sources"}]}
GET  /v1/chat?before=<number>       the turns before that one
POST /v1/chat    {"text": "What is due this week?", "key": "<one for each question>", "to": "<who.id, as it was shown>", "timeZone": "America/New_York"}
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

- The day and what is overdue go by the clock of the phone when `timeZone` in the request names its IANA zone, such as `America/New_York`: `day` and `timeZone` of the answer are that zone's, and the next two weeks begin on its day. Without `timeZone` they go by the clock of the computer, as before. A zone that Solum does not know is refused with 400. The app on the phone sends its own zone with both lists.
- **The next two weeks:** `items` has everything from the start of `day` on that begins before `until`, sorted by its beginning, with what goes on from before. After `until` nothing is said, so a phone that has only this list must not say "nothing" there. Usually `until` is the end of the 14th day. With more than 500 items the list ends earlier, `more` is true, and `until` says where.
  - `allDay` says that the times are days, `YYYY-MM-DD`: the same day wherever the phone is, and `endAt` is the last one. Otherwise they are moments in UTC, or with their offset. Show them in the zone of the phone. `timeZone` of an item is the one that its calendar has for it, when it has one.
  - A task has `dueAt`, or only `startAt`. An event has `startAt`, and `endAt` when it lasts. Every time of an event that repeats is an item of its own, with its own `id`.
  - What is overdue from before today is not in it, only in the list of today. What is done is in it, with `done`. What is in the archive or the trash is not.
  - Send the `ETag` of the last answer along as `If-None-Match`. When nothing is different, the answer is 304 without a body. It is another one each day.
  - The computer reads connected calendars about every 15 minutes, and this request does not make it read them.
- **Reminders:** `tell` says when the phone is to tell the person about this one by itself, so that it needs nobody in between. In both lists it is there only when it is still to come. It goes by the times and the calendars that the user has chosen for reminders on the computer, also when the computer itself tells nothing. For a whole day it is a time on the clock, `YYYY-MM-DDTHH:MM`, wherever the phone is then. Plan anew with each list and take back what is not in it. What was done or moved on the computer still rings as long as the phone has not asked, so say when you knew it.
- **Photos and files:** start one, send its bytes, finish it. The part of a file goes as it is, not as JSON.
  - **After a break,** ask with `GET` where to go on (`at`), and send the rest from there. What has come stays, also over a restart of the computer. A new part ends an older one that still hangs. A part can take 10 minutes and has to go on within 30 seconds, so nothing has to be cut into small pieces.
  - **A queue:** make the `key` when the person sends it, and start with exactly the same again until the state is `saved`. It is saved once. `sha256` is the one of the file as it was sent, also when the place was taken out.
  - **The note:** `text` is what to write with it, as in `POST /v1/note`. Without it, the note has the name of the file. Files with the same `note` and the same `text` are in one note, also one that was sent with `POST /v1/note` before, where `note` is its `key`. Without `note`, each file has a note of its own. When the user has deleted that note in the meantime, a file that comes later gets one of its own.
  - **Limits:** 100 MB for a file, 1 GB for one device in 24 hours, 5 files at a time that are not finished. An upload that is not finished after a day is gone, and so is all that a device has not finished when you press **End**, take the right away or restore a backup. 512 MB of the disk always stay free, and a file needs twice its size until it is saved.
  - **The place** of a photo is taken out, unless `"keepPlace": true` says that the person wants to keep it. See [below](#photos-without-their-place).

  - **A spoken note** is a file with `"spoken": true`. See [below](#a-spoken-note).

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

## Records

A device with the right `records` still reads nothing. Under **What … may read** you switch on each kind by itself: tasks, events, notes, projects, artifacts, meetings and screen captures. With **Only with certain tags** it sees only what has at least one of the tags that you write there, and nothing while there is none. Both count at once, also for a request that is on its way.

**Never without a choice of their own:** a capture of the screen, a meeting, and what came from a mail or a message. **Also what came from mail and messages** opens no kind by itself, it only no longer leaves these out of the kinds that are on. In the same way, a task that was made out of a meeting needs both **Tasks** and **Meetings**. Solum goes by what it knows about where a record came from. What you have copied out of a mail by hand is a note like any other, and so is what an agent has written.

- **The list** has what was changed last first, 50 at a time and 100 at most, without any text. `next` leads to the page after it, and is missing at the end. A record that is changed while somebody scrolls comes to the top and may be missing further down, so put it in place by its `id`. `total` is only in the first page and only without words. A title is cut after 300 characters.
- **To find something,** send words as `q`, 200 characters at most. All of them have to be in the title, the text or the tags. The order stays the one of the time, because an order by how well something fits would tell of records that are not shown.
- **One record** has its text up to 200,000 characters. `links` has what it is part of (`part_of`), what is part of it (`has`) and what its text links to (`text`), 200 at most. Of its files there are only the names, and no way to get them.
- **`kinds` and `tags`** of the list say what you have chosen, so that the app can explain an empty list.

**What a device may not see is as if it were not there.** By its id, the answer is the same 404 with `gone` as for an id that nobody has, or for something in the trash. A search does not find it, no number counts it, and `links` leaves it out. A link in a text to such a record is `[…]`, without its words and its id, and one to a record that does not exist any more is the same. `whole` is then false. Words that are only in such a link find nothing. Only a title that somebody has typed into the text by hand stays, because it is a part of that text.

What a phone keeps of this to read without a connection is up to its app: the system of the phone has to encrypt it, and it has to go with the pairing. Solum cannot take back what a device has read.

### Changing a record

This needs `change` and `records`, and the record has to be one that the device may read. `canChange` says what it can change. Only tasks, events, notes and projects can be changed, and none that came from a meeting, a mail or a capture. The kind, the times of an event, links, files and everything else stay as they are.

- **`version`** stands for all that the device sees of the record. When anything of it is different by now, nothing is written. The answer is 409 with `changed`, and has the present one in `record`. Show both, let the person choose, and send the choice with the new `version`.
- **`key`:** make one for each change and send the same request again until there is an answer. It counts once, also when you have undone it since. The answer has the record as it is now.
- **Tags that decide what a device may see** cannot be added or removed by any device. These are all the tags that you have chosen for any of your devices. So no device can widen what it or another one may see, or lose a record by mistake. Change such a tag on the computer.
- A text that is not `whole` cannot be changed, because the rest would be lost. A request can have about 130 kB, so neither can a text that is longer than that.
- `dueAt` is a day (`YYYY-MM-DD`) or a moment, and `null` takes it away. Of a task that repeats, only this one is changed.
- It is the same change as one in the app. The history of the record has the name of the device and **Undo**. In a [connected account](calendar.md) that Solum may write to, it is done there too at the next sync.

| `why` | Status | What to do |
| --- | --- | --- |
| `gone` | 404 | There is no such record for this device |
| `changed` | 409 | It is another one by now. Show both |
| `read_only` | 409 | This record can only be changed on the computer |
| `not_whole` | 409 | The device does not have all of the text |
| `tag` | 409 | A tag of `tags` decides what a device may see |
| `not_now` | 409 | Try again later. Why is not said. This is all while Solum is incognito |

## A spoken note

It goes the way of every file, with `"spoken": true` at the start. Solum takes M4A, MP4 and 3GP with sound only, WebM, WAV, MP3, Ogg, FLAC, AAC, AMR and CAF. The sound stays with the note as its file. A place and words of programs in an M4A, MP4 or WebM are taken out, so `keepPlace` is not possible here. A film is refused with `place`.

At first the note says "(There is no text of “memo.m4a” yet.)", in your language. Where the computer can write the text, it takes the place of that line, and the first sentence becomes the title when nothing was written with the note. **That is only so in the Mac app today,** with the recognition of macOS on the Mac itself, which also writes down recordings. It needs the permission of macOS for that, and Solum does not ask for it here. The language is the one that is set for captions, or else the one of Solum. The sound can have 30 minutes. macOS does not know every kind of sound, such as WebM.

Everywhere else, and when something of it does not work, the line stays. **Nothing goes to a cloud or a model.** When Solum is closed in the middle, or is incognito, the sound is kept and no text is written later by itself.

**Not tried** on a real Mac: there, `/usr/bin/afconvert` turns the sound into the one that the recognition takes. It is tested with stand-ins for both, and with short sounds from real encoders.

## The chat

There is one Home chat. What a phone asks is in it on the computer, with "Asked on" and the name of the device, and what is asked on the computer is on the phone. A question from a phone is answered at once, also while the computer is still at something long. It waits only when as much is being answered as the computer can do at one time, and it knows what was said before. Which model answers, and how long it thinks, is what is chosen in Home at that moment.

- **Two requests.** `POST /v1/chat` gives a number at once. The answer is written on the computer, whether the phone is there or not. So the app can be closed, or the phone can move to another network.
- **The phone's clock.** `timeZone` in `POST /v1/chat` is the IANA zone of the phone, such as `America/New_York`. "Now", "today" and "tomorrow" in the question are read on that clock, at the moment the question was written, and a question that waits keeps that moment and zone. When the phone is in another zone than the computer, the model is told both clocks and names both in the answer ("15:00 in New York (21:00 at home)"). Without `timeZone` the computer's clock is used as before. A zone that Solum does not know is refused with 400, and nothing is asked. The app on the phone sends its own zone with each question. A place that the question names wins for its time: "15:00 Berlin time" is read on the clock of `Europe/Berlin`, not the phone's. A place whose time zone Solum does not know, or that could mean more than one time zone, is not guessed: the time is read on the phone's clock and the answer says by which clock it went.
- **Sent twice, asked once.** Make the `key` when the question is written, and send exactly the same again until there is an answer. Another text under the same key is another question.
- **Who answers** is in `who`. Show it before the first message, and send its `id` as `to`. When somebody else would answer by then, nothing is asked, and `why` is `who`. With Quota, `may` has the names of those who can be asked. Each answer has its own `who`.
- **Something new.** With `after`, the request waits until something is different, for 20 seconds at most and for 1 second at least. Send the `at` of the last answer. Then ask again with the new one. A device has one such request at a time; the next one ends it. Without `after` the answer comes at once. `since` is the number of the last turn that the phone has, and leaves out all before it. When `conversation` is another one, what the phone has is gone here.
- **While it is written,** `answer` has what is there, always from its beginning. `doing` says what goes on before the next word: `web`, `tool`, `reading` or `thinking`.
- **Several at once.** `now` is the newest question that has no answer yet. `beside` has the earlier ones that still go on, each with its own state, and each can be stopped by itself. When one of them is done, it is the newest of the `turns`.
- **`busy`** in place of `now` means that something is being answered that stays on this computer.

| `state` | What is true of a question |
| --- | --- |
| `waiting` | It has not gone out yet |
| `held` | It did not go out by itself, and `reason` says why, such as that Solum was closed or that the message before it got no answer. The user can send it on the computer. Or take it back here and ask anew |
| `running` | It is being answered |
| `asks` | The answer waits for something in `asks` |
| `stopping`, `stopped`, `interrupted` | Somebody stops it, has stopped it, or something else has. `answer` has what was there |
| `done` | The answer is complete |
| `gone` | It is not there any more: taken back, cleared with the chat, or put together with another one that waits again |

**Work.** A message that asks for work starts a Task, as in the app, and nothing is asked about it. Its answer comes into the chat.

**What Solum asks.** `asks` has what waits for the user, each with the `question` that it is for, or the `turn` when that is answered already: a tool of theirs (`tool`), where the computer is (`place`), and a Task that could not start with its message and could now (`task`). `GET /v1/chat/asks/<id>` has all that the computer shows of it: the exact call, or who does which part of the Task. Show all of it. `shown` stands for exactly that, and a yes needs it. The phone can allow it **once** or say no. The first answer counts, wherever it comes from. After it the question is gone on the other side within two seconds, and a second answer gets 409.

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
| Sound in M4A, and in MP4 and WebM when it is a [spoken note](#a-spoken-note) | Words of programs, titles and everything unknown are written over where they are. The sound stays the same |
| Films (MP4, MOV, WebM, AVI), raw photos (DNG, CR2, CR3, NEF, ARW, ORF, RW2, RAF), TIFF, JPEG XL and JPEG 2000 | Not taken without `keepPlace`, because they can have a place that Solum cannot take out safely. A film is refused at its beginning |
| A photo that is not built as its format says | Not taken without `keepPlace` either |
| Everything else, such as PDF, GIF, ZIP or text | Saved as it is. What somebody has written into such a file stays in it |

This is tested on the bytes of small photos from real encoders for JPEG, PNG, WebP and AVIF, and on a HEIC that the test makes itself. **Not tried** with photos of a real phone.

A file is known by its content and not by its name. A picture that is called `run.exe` is saved as `run.exe.jpg`, and a web page is only a text. Solum opens, unpacks and runs none of them. As everywhere in Solum, a picture of more than 15 MB is kept but not shown in the app, and a HEIC is shown only on a Mac.

## How the computer is found again

Decided for now: **no announcement in the network.** The code and every `GET /v1/device` say the present addresses, and a device that has only an old one looks for the key in its own network.

The other way is mDNS (Bonjour): the computer announces a service with a random id, and a paired device knows it. It would find the computer in large networks too, and at once. Why not now:

- On macOS a program that announces something [needs the permission for the local network](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy), and one that only listens does not. So it would bring a question of the system, and a no to it.
- It tells everybody in the network that this computer has a Solum, without being asked. An id that stays the same makes the computer known again in every network, and one that changes in a way that only a paired device can follow is more to build and to get wrong.
- Node has nothing for it. It would be an own mDNS responder beside the one of the system, or a different program of each system.
- The device has to check the key all the same.

When it comes, it needs a random id that says nothing by itself, such as an HMAC over the hour with a secret of the pairing, only in networks with a yes, and no name of a person or computer.

## How it is kept

- The code, the devices that wait and the questions about more rights are only in the memory of solumd. A restart, closing the door and another address or port end them.
- A code and a token have 256 random bits each. One DB has only the SHA-256 of a token. Neither is in a log, a backup or an export.
- Of each device, One DB also has since when it has each right, what else it has asked for, which kinds and tags of records it may read, and hashes of its last 1,000 requests to check something off or change a record.
- The private key for the network at home is where Solum keeps passwords (`credentials-devices`: the keychain, the keyring, the Credential Manager, or a file for this account only). One DB has its name there, and of each network with a yes a mark that says nothing without the salt beside it. Neither is in an export, and a restore removes both from One DB.
- A file that is on its way is in the folder `incoming` of the workspace, and in no backup. When it is finished it is an attachment of its note in `uploads`, like a file that you add in the app, with all that goes for those. Of the last 1,000 files of a device, One DB has a hash of what was said at the start, the size, the time and the id of the note, but not the name or the text once more.
- What a device has read is noted nowhere, only that it has used its right.
- Of what devices have asked in the chat, One DB has the id of the message, the device with its name then, the time, a hash of the request, and which turn it became. The name stays with the turn after **End**. The words are only where every message of Home is.
- An export has the list of devices without their hashes, and which messages came from one of them. A [restore](backups.md) brings back no device and closes the door.
- At most 10 devices, and 5 that wait.

## What it does not protect against

- Somebody who has your unlocked phone can do what the phone may. With `chat`, that is to read the Home chat, to ask for whatever your records and memory hold, to have work done, and to say yes to a tool. With `records`, that is to read all that you have chosen for it. End it on the computer.
- Whoever sees the code within its time can ask first. They show another number, and your own device gets a 401. That is what the number is for.
- Taking the place out is about what is written in the file. What can be seen in the picture, or stands in its name or in the note, still says where it was.
- A public address leads strangers to this port. They get nothing without a token, but they can try, and slow down other strangers. Solum cannot see whether an address is public.
- **In the network at home,** somebody there can see that something listens on this port, when a device talks to it, how much, and from which address. They can hold many connections and so keep devices out for as long as they do it. What they cannot do is read or change something, or come in: there is TLS 1.3, and a token has 256 random bits.
- Tailscale sees which of your devices talk to each other, not what they say.
