# Speed: what was measured, and the budgets

`scripts/measure-responsiveness.mjs` measures how long `solumd` takes for what a user waits for most often (#504). It fills a workspace of its own with made-up text, starts the built daemon on it, and removes both again. It never opens a real workspace, and no model and no other server is asked.

```bash
pnpm build
node scripts/measure-responsiveness.mjs                    # both sizes, about a minute and a half
node scripts/measure-responsiveness.mjs --size small       # one size, a few seconds and the 10 seconds it is left alone
node scripts/measure-responsiveness.mjs --rounds 50 --json # more runs, as JSON
node scripts/measure-responsiveness.mjs --check            # exits with 1 when something is over its budget
```

| Size | Notes and tasks | Screen captures | Chats, with 6 messages each |
| --- | --- | --- | --- |
| small | 300 | 1,000 | 30 |
| large | 10,000 | 50,000 | 1,000 |

The text is the same each time. A few of its words are in nearly every record and most are rare, so a search for two common words is about the slowest there is.

## Baseline and budgets

Milliseconds, as p50 / p95 of 30 runs. Measured on 2026-12-30 on a shared virtual Linux machine with 4 cores (Intel Xeon, 2.3 GHz), 16 GB of memory and Node 22.24. It was not a Mac, so compare a Mac only with itself.

| What | Small | Budget | Large | Budget |
| --- | --- | --- | --- | --- |
| start until everything is there | 343 / 416 | 2,500 | 602 / 710 | 4,000 |
| first search, indexes everything | 79.2 | 600 | 6,955 | 40,000 |
| load everything | 15.5 / 22.5 | 150 | 265 / 290 | 1,600 |
| focus, nothing changed | 5.2 / 7.1 | 50 | 5.6 / 9.3 | 100 |
| what is running (every 1.5 s) | 1.4 / 1.7 | 50 | 1.3 / 1.9 | 50 |
| search, two common words | 4.9 / 8.9 | 50 | 54.8 / 71.2 | 400 |
| search, a rare word | 2.3 / 5.4 | 50 | 4.0 / 5.6 | 50 |
| list the records with a rare word | 2.8 / 4.1 | 50 | 74.7 / 125 | 700 |
| save a setting | 3.1 / 4.5 | 50 | 3.3 / 6.4 | 50 |
| write a note | 1.7 / 2.2 | 50 | 1.8 / 6.6 | 50 |
| open the timeline | 2.7 / 9.1 | 50 | 2.4 / 6.3 | 50 |
| go to a time in the timeline | 2.9 / 4.6 | 50 | 2.8 / 3.5 | 50 |
| list the chats | 1.7 / 2.4 | 50 | 5.3 / 5.9 | 50 |
| search the chats | 1.8 / 2.3 | 50 | 12.2 / 23.8 | 150 |
| an answer while everything loads | 2.0 / 6.3 | 100 | 223 / 243 | 1,500 |
| search in the database alone | 4.2 / 6.8 | 50 | 47.2 / 64.4 | 400 |

- **start until everything is there** goes from starting `solumd` to the end of the first answer of `/api/bootstrap`, which holds everything the app needs for its first screen. The files are in the memory of the computer by then, so the first start after switching it on takes longer.
- **first search, indexes everything** happens once, after so many records came in at once. `solumd` answers others in between. A later search indexes only what is new.
- **focus, nothing changed** asks `/api/bootstrap` with the revision that the app has already. The records are not sent again.
- **search** is `POST /api/search`, and **list the records with a rare word** is `GET /api/records?q=`, which reads every text instead of the index and gives back whole records. The app searches with the first one.
- **an answer while everything loads** is how long a small request waits for a big one, because `solumd` does one thing at a time.
- **search in the database alone** is `RecordSearch` for two common words, without the server around it.

A budget is five times the measured p95, rounded up, and at least 50 ms. That is wide on purpose: a slower or busy computer should stay under it, and only a real step back should go over. `--check` also fails when an unchanged workspace sends its records again. It is not part of CI. Run it before and after a change to the database, the search or `/api/bootstrap`, and compare the two tables too, because something can become four times slower within its budget.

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

## Changed together with this baseline

A search for two common words in the large workspace took 159 ms (p95 185 ms) before and 59 ms (p95 77 ms) after, on the same machine and with the same results. It used to read every record with one of the words, only to put those with the same score in order. Now it reads those that score well enough to be shown.

## Not measured

- Anything in the window: drawing, typing, switching views, the overlay, scrolling and moving through the timeline by hand.
- A Mac, WKWebView and the packaged app.
- The first word of a model, a provider's network, and memory search.
- Processor and memory use, and what several background jobs at once do to all this.
