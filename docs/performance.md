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

## Changed together with this baseline

A search for two common words in the large workspace took 159 ms (p95 185 ms) before and 59 ms (p95 77 ms) after, on the same machine and with the same results. It used to read every record with one of the words, only to put those with the same score in order. Now it reads those that score well enough to be shown.

## Not measured

- Anything in the window: drawing, typing, switching views, the overlay, scrolling and moving through the timeline by hand.
- A Mac, WKWebView and the packaged app.
- The first word of a model, a provider's network, and memory search.
- Processor and memory use, and what several background jobs at once do to all this.
