# Speed: what was measured, and the budgets

`scripts/measure-responsiveness.mjs` measures how long `solumd` takes for what a user waits for most often (#504). It also measures what `solumd` takes of the processor and the memory. It fills a workspace of its own with made-up text, starts the built daemon on it, and removes both again. It never opens a real workspace, and no model and no other server is asked.

```bash
pnpm build
node scripts/measure-responsiveness.mjs                    # both sizes, about four minutes
node scripts/measure-responsiveness.mjs --size small       # one size, about a minute, most of it left alone
node scripts/measure-responsiveness.mjs --rounds 50 --json # more runs, as JSON
node scripts/measure-responsiveness.mjs --check            # exits with 1 when something is over its budget
```

| Size | Notes and tasks | Screen captures | Chats, with 6 messages each | Pages in the memory |
| --- | --- | --- | --- | --- |
| small | 300 | 1,000 | 30 | 200 |
| large | 10,000 | 50,000 | 1,000 | 5,000 |

The text is the same each time. A few of its words are in nearly every record and most are rare, so a search for two common words is about the slowest there is.

## Baseline and budgets

Milliseconds, as p50 / p95 of 30 runs (small) and 10 runs (large). Measured on 2026-12-31 on a shared virtual Linux machine with 4 cores (Intel Xeon, 2.3 GHz), 16 GB of memory and Node 22.24. Other builds and tests ran on it at the same time (a load of 5 for the small one and of 10 for the large one), so an idle computer is faster. It was not a Mac, so compare a Mac only with itself.

| What | Small | Budget | Large | Budget |
| --- | --- | --- | --- | --- |
| start until everything is there | 483 / 586 | 3,000 | 842 / 944 | 5,000 |
| first search, indexes everything | 153 | 800 | 7,038 | 40,000 |
| load everything | 24.0 / 44.8 | 250 | 304 / 358 | 2,000 |
| focus, nothing changed | 8.6 / 23.0 | 150 | 35.8 / 80.7 | 450 |
| what is running (every 1.5 s) | 1.2 / 2.0 | 50 | 3.5 / 4.9 | 50 |
| search, two common words | 5.1 / 8.8 | 50 | 59.9 / 81.8 | 450 |
| search, a rare word | 2.1 / 3.0 | 50 | 5.7 / 33.7 | 200 |
| list the records with a rare word | 2.3 / 3.8 | 50 | 69.9 / 111 | 700 |
| save a setting | 2.5 / 5.0 | 50 | 3.1 / 5.9 | 50 |
| write a note | 1.4 / 3.8 | 50 | 1.5 / 2.7 | 50 |
| open the timeline | 2.1 / 6.8 | 50 | 2.4 / 10.3 | 60 |
| go to a time in the timeline | 2.1 / 3.8 | 50 | 2.5 / 7.0 | 50 |
| list the chats | 1.3 / 2.7 | 50 | 3.9 / 9.4 | 50 |
| search the chats | 1.5 / 1.8 | 50 | 10.9 / 23.6 | 150 |
| an answer while everything loads | 1.3 / 9.1 | 100 | 3.8 / 7.3 | 200 |
| first search in the memory, reads every page | 56.0 | 300 | 1,266 | 7,000 |
| search the memory, two common words | 26.4 / 37.2 | 200 | 197 / 325 | 2,000 |
| search the memory, a rare word | 7.0 / 10.9 | 100 | 137 / 192 | 1,000 |
| list the pages of the memory | 5.4 / 12.6 | 100 | 251 / 1,307 | 7,000 |
| the timeline of the memory | 12.0 / 20.6 | 150 | 91.6 / 217 | 1,500 |
| four jobs at once, until the last ends | 289 | 1,500 | 10,640 | 55,000 |
| an answer while four jobs run | 5.6 / 14.6 | 100 | 2.6 / 63.7 | 350 |
| a search while four jobs run | 4.0 / 8.1 | 50 | 6.8 / 16.3 | 100 |
| search in the database alone | 5.1 / 14.8 | 80 | 53.0 / 67.6 | 400 |

- **start until everything is there** goes from starting `solumd` to the end of the first answer of `/api/bootstrap`, which holds everything the app needs for its first screen. The files are in the memory of the computer by then, so the first start after switching it on takes longer.
- **first search, indexes everything** happens once, after so many records came in at once. `solumd` answers others in between. A later search indexes only what is new.
- **focus, nothing changed** asks `/api/bootstrap` with the revision that the app has already. The records are not sent again.
- **search** is `POST /api/search`, and **list the records with a rare word** is `GET /api/records?q=`, which reads every text instead of the index and gives back whole records. The app searches with the first one.
- **an answer while everything loads** is how long a small request waits for a big one, because `solumd` does one thing at a time.
- **search the memory** is `GET /api/memory/search`, over a connected folder with pages of about 150 words. Solum looks at each file every time, because another program can have changed it, and reads only what has changed. That look is most of the time.
- **list the pages of the memory** is what the Memory page asks for. The first time reads each page, and that is the p95 of the large one.
- **four jobs at once** starts the daily brief, the nightly maintenance, the retrieval eval and the answer eval together. None asks a model here, and the retrieval eval ends at once, because this workspace has no questions for it. **An answer** and **a search while four jobs run** are what somebody waits for meanwhile.
- **search in the database alone** is `RecordSearch` for two common words, without the server around it.

A budget is at least five times the measured p95, and at least 50 ms. That is wide on purpose: a slower or busy computer should stay under it, and only a real step back should go over. `--check` also fails when an unchanged workspace sends its records again. It is not part of CI. Run it before and after a change to the database, the search or `/api/bootstrap`, and compare the two tables too, because something can become four times slower within its budget.

When a new baseline is right, change the table here and `BUDGETS` in the script together. `scripts/measure-responsiveness.test.mjs` compares the two.

## After much came in at once

Measured on 2026-12-31 for the large workspace (60,000 records and 5,000 pages), three runs, on the shared virtual Linux machine with 4 cores (Intel Xeon, 2.3 GHz), 16 GB of memory and Node 22.24, with other builds and tests beside it (a load of 7 to 8).

| What somebody waits for | Before | Now |
| --- | --- | --- |
| the first search after an import of 60,000 records | 6.4 to 7.0 s | 0.2 s, and it says how many records are missing |
| until all of them are in the index | the same 6.4 to 7.0 s | about 5 s in the background, without anybody asking |
| the longest wait of another request meanwhile | 125 to 140 ms | 39 to 49 ms |
| the first list of the 5,000 pages of the memory | 1.7 s (one run) | 0.2 s, first with the names of the files, and with all titles after 1.5 to 2 s |

- **Why the search was slow.** For each 500 records SQLite went through all records of the workspace from the first one, also through those that were done. So twice as many records took four times as long there. Now the list of what waits leads to each record. That halves the work of the index, and the first search after every new note gains from it too.
- **In steps.** `solumd` looks every 5 seconds whether something came in, from any program, and indexes it in steps of about 8 ms, with as long a pause after each (`packages/core/src/db/indexing.ts`). What waits is in the database, so a stop, a crash or a restore in the middle loses nothing. One record is always done as a whole: one with 300,000 Korean letters takes about 50 ms.
- **On a slow disk** it was the copying of SQLite's log into the database that held up everything. A thread does it now while there is much to index. With a disk made slow on purpose (20 ms for each sync and 40 MB a second), the longest hold went from 483 ms to 65 ms, with one over 50 ms instead of 120, and the index was there after 10 s instead of 30 s.
- **A search that somebody looks at** waits 150 ms at most and then answers from what is indexed. Records that have changed since are left out, because the index still has their old words. A search for a model (questions about records, Home, MCP, captions) waits until everything is there, because a model would take a shorter list for all there is.
- **Why the list was slow.** Each page was looked at about eight times, once for every folder above it and once more for its time, and the list waited for the last title. With 8 ms to open each file, the first list comes after 0.2 s and all titles after 12 s.

`first search, indexes everything` in the table above is now this first answer. Its budget is as it was.

## Processor and memory

The same workspaces, the same day and the same machine. The processor is a share of one core, and the memory is what the system has given to `solumd` (RSS).

| What | Small | Budget | Large | Budget |
| --- | --- | --- | --- | --- |
| processor, left alone | 0.0 % | 5 | 0.4 % | 5 |
| processor, with a window open | 0.3 % | 5 | 0.8 % | 5 |
| memory after the start | 141 MB | 300 | 237 MB | 500 |
| memory after all of this | 168 MB | 350 | 306 MB | 700 |

- **left alone** is 25 seconds (21 for the large one) in which nobody asks for anything. The scheduler looks at the clock every 20 seconds and the queue of chats every 5.
- **with a window open** asks what the app asks as long as its window is in sight: what is running and the conversation of Home every 1.5 seconds, and the rest once.
- The budgets are 5% of a core, which is far over what was measured and far under what somebody would hear or feel, and about twice the memory.

## Changed together with a baseline

- **2027-01-02, opening the Timeline and moving in it:** measured in the production build in headless WebKit, old and new in turns on the same busy machine, with 3,600 made-up captures of 4112 by 2580 pixels (HEIC) and a stand-in for the bridge of the app. From its first request to the first picture it took 739 ms (median of 5) before and 467 ms after. It read 11 pictures (5.5 MB) before and one (0.7 MB) after, because the strip of small pictures decoded each of them in full size. A video showed 0.6 to 0.8 s of black before the picture, and none after. A step of the wheel takes 3 to 6 ms of script and layout.
- **2026-12-31, search in the memory:** with 5,000 pages, a search took 291 ms (median of 20) before and 197 ms after, on the same busy machine and with the same results. Pages that were looked at together each looked at their folders, too. Now they share one look at each folder. The list of pages and the timeline of the memory gain from the same.
- **2026-12-30, search in the records:** a search for two common words in the large workspace took 159 ms (p95 185 ms) before and 59 ms (p95 77 ms) after, on the same machine and with the same results. It used to read every record with one of the words, only to put those with the same score in order. Now it reads those that score well enough to be shown.

## Not measured

- Anything in the window but the opening of the Timeline above: drawing, typing, switching views and scrolling.
- A Mac, WKWebView and the packaged app.
- The first word of a model and a provider's network.
- Processor and memory of the window itself, and of jobs that ask a model.
- A search in the memory with an embedding model, in a connected Agent Memory Forest, or on a network drive.
