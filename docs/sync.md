# Sync between your own devices

**Built, and switched off in this build.** `DEVICE_SYNC` in `packages/daemon/src/sync.ts` is `false`: the API refuses everything that changes sync, no timer runs, and the settings say that it is not available. [#189](https://github.com/hyungchulc/solum/issues/189) asks for an independent look at the security and a try in the packaged app before it goes on. With the constant at `true`, sync is still off for everybody until they have looked and said yes. What follows describes that.

What was tested: two made-up workspaces, each with a real solumd over HTTP with the credential of the packaged app, and one temporary folder on the same computer. What was not: two real devices, the packaged app, iCloud Drive, Dropbox, Syncthing or a network drive, a workspace of many thousands of records, and a look by somebody else at the security.

Settings, Advanced, Sync between your devices. It is off until you turn it on. Solum has no server and needs no account for it: your devices meet in a folder that something else brings to each of them, such as iCloud Drive, Dropbox, Syncthing or a network drive.

## What is synced

| Synced | Not synced |
| --- | --- |
| Records: title, text, type, status, dates, tags, other details, and where they are from | Attached files and recordings. A record comes without them, and does not say so on the other device |
| Links between records, bookmarks, and what is in the trash | The history of a record. Each device keeps its own, also of what came in |
| Older chats: name, pin, messages, answers, the web pages of an answer, and which tools were used | The conversation on Home with its draft. Each computer has its own |
| | What a tool was asked and what it said, and the lines of records, captures and memory that went along with a question |
| | The model that you picked for a chat, the choice for a forest, and messages that wait to be sent. Files in a message come as names |
| | Messages that you kept on this computer (a private turn), the receipts of a note saved here of a Task planned here or of a job or a widget proposed here, and a chat that has only private messages |
| | Captures of the screen, and samples that you have not changed |
| | Settings, rules, dashboards and widgets, saved views, profiles, memory, the list of extensions, jobs, imports |
| | Passwords, connections, everything that you have allowed, and all logs |

`packages/core/src/sync/contents.ts` has a decision about every table, and about every column of those that are synced. A test fails for a new one that nobody has decided about.

Some of what is chosen stays all the same, as a whole and with a count in the settings: a record or chat with an app or a word that you exclude, and one with what looks like a password or a key. It is asked about again with each sync, so it goes once that is not so any more. This finds the secrets that Solum knows the look of. An earlier version that has gone already stays where it is.

A message that you kept on this computer never leaves it. Only the shared messages of a chat are sent, and the receipts of a note that was saved in a chat (`savedNote`), of a record that was changed from one (`change`), of a Task that was planned in one (`taskProposal`) and of a job that was proposed in one (`jobProposal`) stay out of the tool steps that are sent. Sync never takes such a message away either: a newer version or a deletion from another device changes only what was shared, so a private message stays here, and so does a turn that shows a receipt with Undo. A chat with no shared message stays here as well. When a chat was named after a private first message, that name does not go: the other device names it after the first shared message, until you name the chat yourself.

## Turning it on

1. Choose what may leave this computer: records, older chats or both. Nothing is chosen beforehand. Enter a folder that your sync service or network has.
2. "See what would leave" shows the folder as it really is, how much of each kind would go, and what stays here. Nothing is written for it.
3. Choose a passphrase of at least 12 characters and say yes. Only then Solum makes the folder `solum-sync` there.
4. When the service has brought it to the second device, do the same there with the same folder and passphrase. What may not leave a device does not come to it either.

## What the yes is for

It is for exactly what was shown: this folder and its key, this device, this workspace and these kinds, also for what you add to those kinds later. Solum asks for it again before each step, and right before a file gets its name.

| Then | |
| --- | --- |
| Fewer kinds | No new yes. It counts at once, also in the middle of a sync. What this device had written of the rest leaves its files with the next sync |
| More kinds, another folder | Another look and another yes |
| The same path leads to another place | Nothing is read or written there. It goes on only when the path leads to the first place again |
| The folder is away for a while, or offline | The same yes. What has changed waits |
| A backup was restored, or the workspace was moved or copied | Sync is off, this is a new device, and it needs the passphrase and a new yes |
| Incognito | Sync waits |
| A workspace with a team | No sync at all |

**Nobody can recover the passphrase, and Solum does not keep it.** Without it no other device can join. Devices that have joined go on. A wrong passphrase changes nothing.

The folder must not be the workspace, in it or around it. A workspace that is itself in a folder of a sync service cannot be synced: the service would copy an open database, and the same workspace would open on two computers. Move it first.

Solum syncs when it starts, every two minutes, and when you press "Sync now".

## When both devices have changed something

- A change on one device only takes the place of what the other has. For a record, what was there before stays in its history.
- When both have changed the same record or chat, and neither had seen the change of the other, both versions stay. Each device goes on with its own, and Settings shows the two side by side. You choose the one, the other, or both. "Both" makes a second record or chat. The choice goes to all devices, and counts only for the two versions that you saw.
- A deletion against a change is such a conflict too, in the trash or for good.
- When both have done the same, there is nothing to choose. Times alone are no difference.
- Clocks play no part in this.
- Two devices can link two records so that they would be part of each other. The newest link of such a circle then waits, on every device the same one.

A chat is one thing here. When you go on with the same chat on two devices before they have synced, that is a conflict, and "both" keeps it as two chats. Choosing the other version of a chat replaces the shared messages here, but never a private message of this computer, and never a turn that shows a receipt with Undo: that turn stays in place, and what the other version says after the shared part comes after it.

What comes in is data. It starts no job, no agent and no request, it is not handed on to a Memory Forest, and it is no yes to anything. A record keeps its provenance, so what came from the web is still untrusted. The exclusion rules of this device apply to records that name an app or a website. What they keep out stays out, and the panel says how many there are.

## Deleting for good

A record that is removed from the trash, by you or by the time limit, and a deleted chat, go on every device, unless one has changed them meanwhile. So the shortest time limit for the trash counts for all.

Each device then writes its files anew without it and removes the old ones, when it syncs the next time. In the database the freed space is overwritten, as always. What Solum cannot do:

- A device that does not sync any more leaves its files as they are. Remove them with "Remove its files" on another one.
- Sync services keep deleted files and older versions, often for 30 days or more. Those are encrypted. Empty them there if you need to.
- It says nothing about backups.

## In the folder

```
solum-sync/
  key.age                  the key, locked with the passphrase
  devices/
    <random id>/
      000001.age           what this device has changed, in order
      000002.age
```

- **Each device writes only in its own folder**, and never changes a file that is there. So a sync service never has two versions of one file. A file gets its name only when it is whole.
- Every file is an [age](https://age-encryption.org) file, like an [encrypted backup](backups.md#encrypted-backups), locked to the key in `key.age`. In it, the first line says which sync folder, device and number it is, the next ones have a change each, and the last one is an HMAC with a key that comes from the same secret. A file in another place, from another folder, or made by somebody without the key is not taken.
- The names say nothing about what is inside. Whoever can see the folder can see how many devices there are, when each has written, and how much.
- The key is in the keychain or keyring of each device, or in `credentials-sync/` where there is none, and never in the database, a backup or a log.

A file is taken over as a whole or not at all, and in its order. One that is missing, only in the cloud, cut off, damaged or from a newer Solum holds up what comes after it from that device, and the panel says which one it is. Everything else goes on. A file that has been read already may come again. Files that Solum did not write, such as a "conflicted copy", are counted and left alone.

When there is much more in its folder than needed, a device writes everything that it has to say anew, and each of these files says where that begins. Then the old ones go. It does the same when one of its own files is missing or has another size.

## How versions work

Every record and chat has a stable id and a version: how often each device has changed it, such as `{laptop: 3, desktop: 1}`. A version that is at least as high for every device has seen the other one, and takes its place. When each is higher for some device, neither has seen the other. That is a conflict, unless both say the same.

SQLite triggers note the id of what has changed. So changes by another program on the workspace count too, such as `solum-mcp`. The triggers are there only while sync is on. When you join, everything is compared once with what was known, so changes from the time between count as well.

A number is counted in the database before its file is written. After a crash in between, the number is missing in the folder, and the device writes its files anew.

**A restored or copied workspace is another device.** After a restore, the workspace has a new generation (`workspace.generation`), and in another folder another key. A copy at the same path, as on another computer, is told by the number of its folder on the disk. Sync is then off, and the device gets a new id. When you join again, everything newer in the folder still counts as newer, so nothing old goes over it. Only what the backup had changed and never sent can be a conflict. When all of that is the same on two computers, such as after a clone of the whole disk, the second to sync finds a file with its own id that it did not write, turns itself off and becomes a new device too.

## Turning it off

"Turn off" counts at once: a file that is on its way does not get its name any more. It leaves everything on this device, and its files in the folder. The settings then say how many files that are and how large, and how to remove them. Solum never removes them unasked. "Turn off and remove the files of this device" takes those away as well. The other devices then write what only these files had into their own, so a new device still finds everything. What none of them had read is gone from the folder.

"Remove its files" does this for another device that is lost or no longer used. A lost device still has the key, and there is no way to take it back: to keep it out, turn sync off everywhere and begin in another folder with another passphrase.

## Limits

- A change sends the whole record or chat again, so a long chat makes for much traffic in the sync service.
- That the newest file of a device has not arrived shows only when a later one is there.
- A file that is damaged without a change of its size holds up what comes after it until its device writes anew. "Remove its files" is not possible before that. Turning sync off and on with "remove the files" on that device helps.
- The same notes or chats, imported on two devices, are there twice.
- The list of kinds is only for this device. Another one that has joined can choose more, and what it has read stays there.
- "Remove its files" for a device that had more kinds than are chosen here takes what only that one had of them out of the folder.
- iCloud Drive, Dropbox and the others have not been tried with it yet. The tests use folders in which files arrive late, in any order, cut off and twice.
