# Your phone and other devices

The way in for your own devices ([#158](https://github.com/hyungchulc/solum/issues/158)). A paired device can write a quick note, see what is due today and in the next two weeks, and check a task of today off. **There is no Solum app for phones yet.** This is the part of solumd that such an app needs, and a program of your own can use it now.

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

A device asks for everything that it can use, and gets exactly what you left on. Nothing else has a route on this port: no chat, search, memory, settings, passwords, permissions, backups, sync, and no other devices.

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
              -> {"state": "allowed", "name": "My phone", "may": ["note", "today"], "knows": ["note", "today", "done", "ahead"]}
POST /v1/rights  {"may": ["done"]}
              -> {"state": "allowed", …, "may": ["note", "today"], "asks": ["done"], "until": "…"}
POST /v1/note    {"text": "Buy milk #home", "key": "<one for each note>"}
              -> {"saved": "<id of the note>"}
GET  /v1/today -> {"day": "2030-01-02", "timeZone": "Europe/Stockholm", "items": [{"id", "type", "title", "dueAt", "startAt", "overdue"}], "more": false}
GET  /v1/ahead   If-None-Match: <the ETag of the last answer>
              -> 304, or {"day": "2030-01-02", "timeZone": "Europe/Stockholm", "until": "2030-01-15T23:00:00.000Z", "more": false,
                  "items": [{"id", "type", "title", "allDay", "dueAt", "startAt", "endAt", "timeZone", "done"}]}
POST /v1/done    {"id": "<from the list of today>", "done": true, "key": "<one for each change>"}
              -> {"id": "…", "state": "done"}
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

| Status | Meaning |
| --- | --- |
| 400 | Something in the request is wrong. An unknown right refuses the whole request, does not use up the code, and the answer says in `knows` which ones there are |
| 401 | No good token or code: never paired, refused, out of time, ended, or after a restore |
| 403 | A browser, another address, no yes yet, or a right that this device does not have |
| 404, 405, 413 | No such route, another method, or more than about 130 kB |
| 429 | More than 120 requests of one device in a minute, or more than 30 bad ones of everybody. For `POST /v1/rights` also: the user was asked about it less than an hour ago. `Retry-After` has the seconds |

## How it is kept

- The code, the devices that wait and the questions about more rights are only in the memory of solumd. A restart, closing the door and another address or port end them.
- A code and a token have 256 random bits each. One DB has only the SHA-256 of a token. Neither is in a log, a backup or an export.
- Of each device, One DB also has since when it has each right, what else it has asked for, and hashes of its last 1,000 requests to check something off.
- An export has the list of devices without their hashes. A [restore](backups.md) brings back no device and closes the door.
- At most 10 devices, and 5 that wait.

## What it does not protect against

- Somebody who has your unlocked phone can do what the phone may. End it on the computer.
- Whoever sees the code within its time can ask first. They show another number, and your own device gets a 401. That is what the number is for.
- A public address leads strangers to this port. They get nothing without a token, but they can try, and slow down other strangers. Solum cannot see whether an address is public.
- Tailscale sees which of your devices talk to each other, not what they say.
