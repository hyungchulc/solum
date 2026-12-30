# A backend for installs, crashes, licenses and inquiries

Research for [#172](https://github.com/hyungchulc/solum/issues/172), checked against the code at `7648feb8`. Every link was opened on 2026-12-29, see [Sources](#sources-and-their-age). Prices are in US dollars without tax unless it says otherwise.

A statement with a link or a file is a fact from there. **(I)** marks an inference or a design choice of this page, **(G)** a guess, **(L)** needs a lawyer. Nothing here is legal advice. No account was made, and nothing here sends or stores anything.

## Recommendation

**Stay on Cloudflare, where the website already is. Add one small Worker with its own D1 database in the EU, and keep crash reports in that database.** A second Worker, behind a sign-in, is the dashboard for the owner.

| Question | Answer |
| --- | --- |
| Region | D1 with `--jurisdiction eu`. This is chosen when the database is made and [can not be added later](https://developers.cloudflare.com/d1/configuration/data-location/) |
| Cost | $0 for a test. **$5 a month** from the first public release, and still $5 at 100,000 installs, see [Price](#price) |
| GDPR and PIPA | Opt-in, one public list of fields, short retention, deletion on request, EU storage. See [Region and law](#region-and-law) |
| Second choice | **Supabase Pro** in Frankfurt or Stockholm, about $25 a month |
| Add Sentry (EU) | When crashes of native code matter and cannot be read, see [Crash grouping](#crash-grouping) |
| Not recommended | PostHog, and a server of our own |

**When to change to Supabase (I):** several people need the dashboard with different rights, companies get accounts of their own, or the database nears the [10 GB limit of D1](https://developers.cloudflare.com/d1/platform/limits/).

**Do first, before the website goes live:** `apps/website/README.md` creates its database without a jurisdiction. It holds e-mail addresses, and its region can not be changed later. Add `--jurisdiction eu` to that step. The README says that nothing is deployed yet. If that has changed, make a new database and move the rows.

## What exists today

| Part | State | Where |
| --- | --- | --- |
| Website | Cloudflare Pages with Functions and D1. Waitlist, inquiries, limits for each visitor, daily A/B counts | `apps/website/functions`, `apps/website/migrations` |
| Inquiry form | Built: allow-listed fields, 16 KB limit, hidden trap field, Turnstile, 3 in 10 minutes. The page's own part is in [#395](https://github.com/hyungchulc/solum/pull/395) | `functions/api/contact.ts`, `_lib/forms.ts` |
| Reading the data | Only by command line | `apps/website/README.md` |
| Update feed | Signed with Ed25519 and verified in the core. Nothing fetches it yet | `docs/updates.md` |
| Telemetry | **Nothing is sent.** Setup asks once and stores a preference. `telemetryCollectionAuthorized` stays off, and a later policy must ask again | `docs/security.md`, `settings.ts` in the core |
| Problem report | A text that the user reads and copies. Solum never sends it | `packages/core/src/problemReport.ts` |

The owner [decided on opt-in](https://github.com/hyungchulc/solum/issues/170) on 2026-12-29: two equal choices with the exact payload, nothing chosen beforehand, nothing sent before an answer. The titles of #170 and #172 still say opt-out.

## What is held, and what never is

The public page "What Solum collects" does not exist yet. This table is the proposal for it, from the fields in #170. **The app, the endpoint and the tables take these and refuse all others.**

| Field | When | Why |
| --- | --- | --- |
| Install ID, random | Usage | Count an install once |
| Solum version, channel | Usage, crash | What to support and fix |
| OS and its version, arm64 or x64 | Usage, crash | Same |
| App language, region of the OS settings (`ko-KR`) | Usage | Which languages matter |
| First and last day | Usage | Installs and active installs. The server sets the day |
| Error type and stack, without the message | Crash | Fix it |
| Report number, random | Crash | *New.* Lets somebody delete one report |
| Version of this list | Both | *New.* Shows which text the person agreed to |

**The message of an error is left out on purpose (I).** `ENOENT: no such file, open '/Users/kim/divorce.md'` shows why. A stack can hold paths too, so the app keeps only the file names of Solum itself.

**A crash report carries no install ID (I).** #172 lists one. Without it, reports can not be lined up into a history of one person, and somebody who shares no usage data can still send one report. The app sends the same crash at most once a day, so one broken computer does not look like many.

**Never:** names, e-mail addresses, account names, content of any kind, file names of the user, the computer's name, prompts, answers, IP addresses, a country taken from the IP address.

**Business data is separate.** Company, contact, e-mail, message and license terms come from a form or a contract, not from the app. They belong on the website's privacy page and into a separate database.

## The options

| | Cloudflare Worker + D1 | Supabase | Own server, Postgres | PostHog | Sentry |
| --- | --- | --- | --- | --- | --- |
| Holds | All of it | All of it | All of it | Usage and crashes, no licenses | Crashes only |
| Region | [EU](https://developers.cloudflare.com/d1/configuration/data-location/), no Korea | [17 regions](https://supabase.com/docs/guides/platform/regions), with Seoul, Frankfurt and Stockholm | Where it is rented | [Frankfurt](https://posthog.com/blog/posthog-cloud-eu) or US | [Frankfurt](https://docs.sentry.io/organization/data-storage-location/) or US. Fixed after the choice. The owner's own account stays in the US |
| IP address | The Worker sees it. We decide | Same | Same | Used for the city, then [dropped by default in EU projects](https://posthog.com/blog/posthog-cloud-eu) | Not checked |
| Crash groups | We write them | We write them | We write them | Yes | Best |
| Dashboard | We write it | Table editor at once, views by us | We write it | Ready | Ready |
| Sign-in for the owner | [Access, free up to 50 people](https://www.cloudflare.com/plans/sase-zero-trust.md) | Built in | We run it | Built in | Built in |
| Leaving | [SQL dump](https://developers.cloudflare.com/d1/best-practices/import-export-data/), opens in any SQLite | Postgres dump | It is ours | Events only | Little worth taking |
| Work | Low: same tools as the website | Low, but a second provider | High: updates, disk, certificates, attacks, nights | Low | Low |
| Fits the promise | Yes | Yes | Yes | Weak: it wants events and people, we want five fields | With care: its kit collects much by default (I) |

Cells without a link are (I). Self-hosted Sentry needs [4 cores and 16 GB of memory plus 16 GB of swap](https://develop.sentry.dev/self-hosted/). That is out of proportion for one person.

**Against Cloudflare, honestly:**

- The dashboard has to be written. Supabase shows tables from the first minute.
- Pages has [no rate limiting, no cron and no stored logs](https://developers.cloudflare.com/workers/static-assets/migration-guides/migrate-from-pages/index.md). That is why this needs a Worker of its own and not three more Functions.
- `eu` fixes where the database runs and stores. The Worker itself [runs anywhere](https://developers.cloudflare.com/d1/configuration/data-location/), so a report passes through other countries on its way.
- One provider then holds website, domain, downloads and data. The way out is the weekly export, see [Backup and export](#backup-and-export).

## Price

One active install sends one report a day, together with the update check. We assume that every install is active every day, which is the upper end.

| For each install and day (I) | Count | Why |
| --- | --- | --- |
| Requests | 1 | One report |
| Rows written | 2 | The install, and the index on its last day |
| Rows read | about 10 | 2 to update it, 8 for the nightly counts |
| Crash reports | 0.01 of 8 KB (G) | 5 rows for each, too few to matter |

| | 100 | 10,000 | 100,000 | Free, each day | Paid, each month |
| --- | --- | --- | --- | --- | --- |
| Requests a day | 100 | 10,000 | 100,000 | [100,000](https://developers.cloudflare.com/workers/platform/pricing/index.md) | 10 million |
| Requests a month | 3,000 | 300,000 | 3 million | | |
| Rows written a day | 200 | 20,000 | 200,000 | [100,000](https://developers.cloudflare.com/d1/platform/pricing/index.md) | 50 million |
| Rows read a day | 1,000 | 100,000 | 1 million | 5 million | 25 billion |
| Installs, at 250 bytes | 25 KB | 2.5 MB | 25 MB | 500 MB for a database | 5 GB |
| Crashes, 90 days, no cap | 0.7 MB | 72 MB | 720 MB | | |

At 100,000 installs that is 3 million requests, 6 million rows written and 30 million read a month. All of it is inside the $5 plan. The Free plan would end near 50,000 installs, at the rows written.

| Each month | 100 | 10,000 | 100,000 | How |
| --- | --- | --- | --- | --- |
| **Cloudflare** | $0 or $5 | $5 | **$5** | [$5 minimum](https://developers.cloudflare.com/workers/platform/pricing/index.md), nothing above it |
| Supabase | $25 | $25 | $27 | [Pro $25](https://supabase.com/pricing) with 2 million calls, then [$2 a million](https://supabase.com/docs/guides/platform/billing-on-supabase). Free stops [after a week without activity](https://supabase.com/pricing) and has no backups |
| Own server | €7 | €7 | €7 | [CX23 €5.99](https://www.hetzner.com/cloud/cost-optimized/) and backups from €1.10. Without VAT and without the hours. All types were sold out when read |
| PostHog | $0 | $0 | $84 | [1 million events free](https://posthog.com/pricing.md), then $50 for the second and $34 for the third. $0 with one report a week |
| Sentry | $0 | $0 | $29 | [5,000 errors and one user free](https://sentry.io/pricing/). 30,000 need Team, $26 if paid by the year |
| Cloudflare and Sentry | $0 or $5 | $5 | $34 | The combination to grow into |

**Why pay $5 before the numbers need it.** On the Free plan, D1 queries [fail for the whole account](https://developers.cloudflare.com/changelog/post/2026-09-01-d1-free-tier-limit-enforcement/) after the daily limit. Somebody who floods the report address would then switch off the waitlist and the inquiry form too. The paid plan also gives [30 days of Time Travel instead of 7](https://developers.cloudflare.com/d1/platform/limits/).

**Downloads** cost little: R2 has [no charge for traffic](https://developers.cloudflare.com/r2/pricing/index.md), 10 GB free, then $0.0185 for each GB a month from January 2027. Where the files live is for [#173](https://github.com/hyungchulc/solum/issues/173).

## Region and law

Not legal advice. Both columns assume a single maker, in Korea today. [#170](https://github.com/hyungchulc/solum/issues/170) says that the owner moves to Sweden.

| | GDPR (EU) | PIPA (Korea) |
| --- | --- | --- |
| Does it apply? | From Korea: if Solum is offered to people in the EU, [free or not](https://www.edpb.europa.eu/sites/default/files/files/file1/edpb_guidelines_3_2018_territorial_scope_after_public_consultation_en_1.pdf), or follows their behavior (L). From Sweden: yes, by [Article 3(1)](https://gdpr-info.eu/art-3-gdpr/) (I) | Yes, for a maker in Korea. After the move, probably still for users there (L) |
| Is a random ID personal data? | Treat it as yes. [Recital 26](https://gdpr-info.eu/recitals/no-26/) counts data that can be linked to a person again. "Anonymous" is the wrong word for it (I) | Treat it as yes. [Article 2](https://elaw.klri.re.kr/kor_service/lawViewMultiContent.do?hseq=62389) counts what is easily combined with other information (L) |
| Consent | Needed to read an ID from the device, [personal data or not](https://edpb.europa.eu/system/files/2024-10/edpb_guidelines_202302_technical_scope_art_53_eprivacydirective_v2_en_0.pdf). It must be [provable, and as easy to take back](https://gdpr-info.eu/art-7-gdpr/) as to give | Consent for collecting. Storing abroad needs its own ground, see below |
| What to tell | Who, why, who receives it, where, [how long, which rights](https://gdpr-info.eu/art-13-gdpr/) | A [published policy](https://www.law.go.kr/LSW/lsInfoR.do?efYd=20260911&lsiSeq=283839) (Article 30) with purpose, period, deletion, rights and a contact |
| Contract with the provider | [Article 28](https://gdpr-info.eu/art-28-gdpr/). Cloudflare's [addendum](https://www.cloudflare.com/cloudflare-customer-dpa/) has it, version 6.4 | The same contract. Name the provider in the policy (I) |
| Deleting | [When consent is taken back](https://gdpr-info.eu/art-17-gdpr/) | Same in effect (L) |
| A leak | Authority [within 72 hours](https://gdpr-info.eu/art-33-gdpr/), unless a risk is unlikely | People [within 72 hours](https://www.easylaw.go.kr/CSA/template/hwp/csm/1257/3-2-3-11/parsed/content.view.html). The authority too from 1,000 people, or after a break-in. Since September 2026 also for a [possible leak](https://law.asia/south-korea-pipa-amendments-2026/) |
| Special to one person | From Korea, a [representative in the EU](https://gdpr-info.eu/art-27-gdpr/). One provider lists [€71 a month](https://prighter.com/ja/pricing) for small firms. Not needed once established in Sweden (I). A small firm still [keeps records](https://gdpr-info.eu/art-30-gdpr/), as this is not occasional | No relief for small makers was found |

**Moving the data between countries**

- **EU user to a maker in Korea.** Data that a person sends directly [is not a transfer](https://edpb.europa.eu/system/files/2023-02/edpb_guidelines_05-2021_interplay_between_the_application_of_art3-chapter_v_of_the_gdpr_v2_en_0.pdf). Korea is also recognized as adequate, [confirmed in July 2026](https://commission.europa.eu/news-and-media/news/commission-finds-republic-korea-continues-provide-adequate-level-protection-personal-data-2026-07-23_en).
- **Maker to Cloudflare, a US company.** This is one. The addendum covers it with the EU's standard clauses and the Data Privacy Framework.
- **Korean user to a database in the EU.** [Article 28-8](https://pipc.go.kr/np/default/page.do?mCode=D060040010) forbids storing abroad without a ground. Since [September 2025](https://www.bkl.co.kr/en/law/insight/newsletter/6256) Korea recognizes the EU and three neighbors as equal, so storing there needs no separate consent. Going on from there to the US needs both laws. No source was found on a US company that stores in the EU (L).
- **So say it in the question anyway (I):** the text that asks for consent names Cloudflare, Inc., the EU, what goes there, how long it stays, and that "no" has no disadvantage. It costs four lines and does not depend on the open point.

The recognition of the EU makes the EU the better region than Korea or the US: it is simple for both laws. That Supabase has Seoul is no advantage, because an EU user's data would then need more explaining, not less (I).

The EU is working on [easier rules for a maker's own counting](https://www.whitecase.com/sites/default/files/2026-12/EU%20Digital%20Omnibus.pdf). They are not law, and mid-2027 is a hope. Do not build on them.

**The website has the same duties today.** Its privacy page names the fields, but not how long they are kept, in which country they are stored, or an address other than GitHub. The waitlist has no end date.

### IP addresses

Every web request brings one, also a plain update check. The rule: **seen for a moment, never written.**

- Cloudflare receives it as the provider. The public page says so.
- The Worker uses it for the limit only. The website keeps a salted hash of it in D1. A hash like that is still personal data (I), and it is cleaned up only when other requests come in. The new Worker uses the [rate limit of Cloudflare](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/index.md) instead, which needs no table.
- Logs of new Workers are [on by default](https://developers.cloudflare.com/workers/observability/logs/workers-logs/) and can hold the address in the request headers for up to 7 days. Set `invocation_logs = false`, and never log a request.

## Crash grouping

The server makes a fingerprint: a hash of the error type and the first five frames of Solum's own code, by file and function. Line numbers stay out, or every release would make new groups. Sentry [starts from the stack as well](https://docs.sentry.io/concepts/data-management/event-grouping/).

| Crash in | Readable without Sentry? |
| --- | --- |
| Daemon (Node) | Yes |
| Window (React) | After looking it up in the source map of that release, on the owner's computer. Keep the maps for each release |
| Shell (Rust) | A panic gives its place in the code. A hard crash does not |
| Capture and speech helpers (Swift) | Only addresses. They need the symbols of that build and a tool on a Mac |

The first two are most of the code, so our own groups are enough to start (I). **Add Sentry's EU region** when hard crashes of Rust or Swift are a real share, or when sorting groups takes more than an hour a week. The app would still send to our endpoint, and the endpoint would pass on the same listed fields. So the promise does not change, only one more receiver has to be named, and people asked again (L).

## Schema

Two databases, so that a mistake in the public endpoint can never read a name. Days are text like `2026-12-29`, never a time.

**`solum-reports`** (new, EU):

```sql
CREATE TABLE installs (
  id_hash TEXT PRIMARY KEY,         -- SHA-256 of the install ID. The ID itself is not kept
  first_day TEXT NOT NULL, last_day TEXT NOT NULL,
  version TEXT NOT NULL, channel TEXT NOT NULL,
  os TEXT NOT NULL, os_version TEXT NOT NULL, arch TEXT NOT NULL,
  language TEXT NOT NULL, region TEXT, list_version INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX installs_last_day ON installs (last_day);

CREATE TABLE install_counts (       -- one property at a time, never combined
  day TEXT NOT NULL, property TEXT NOT NULL, value TEXT NOT NULL,
  fresh INTEGER NOT NULL, active_day INTEGER NOT NULL, active_month INTEGER NOT NULL, PRIMARY KEY (day, property, value)
) WITHOUT ROWID;

CREATE TABLE crash_groups (
  fingerprint TEXT PRIMARY KEY, error_type TEXT NOT NULL, stack TEXT NOT NULL,
  first_day TEXT NOT NULL, last_day TEXT NOT NULL, count INTEGER NOT NULL,
  first_version TEXT NOT NULL, last_version TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new', issue TEXT
) WITHOUT ROWID;

CREATE TABLE crash_reports (
  number_hash TEXT PRIMARY KEY, fingerprint TEXT NOT NULL REFERENCES crash_groups (fingerprint),
  day TEXT NOT NULL, version TEXT NOT NULL, channel TEXT NOT NULL,
  os TEXT NOT NULL, os_version TEXT NOT NULL, arch TEXT NOT NULL,
  stack TEXT NOT NULL, list_version INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX crash_reports_group ON crash_reports (fingerprint, day);

CREATE TABLE versions (
  version TEXT NOT NULL, platform TEXT NOT NULL, channel TEXT NOT NULL,
  released TEXT NOT NULL, url TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL, PRIMARY KEY (version, platform)
) WITHOUT ROWID;

CREATE TABLE downloads (
  day TEXT NOT NULL, version TEXT NOT NULL, platform TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (day, version, platform)
) WITHOUT ROWID;
```

**`solum-website`** (exists, holds people): `waitlist`, `inquiries` and `rate_limits` stay. New:

```sql
CREATE TABLE companies (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, contact_name TEXT, contact_email TEXT,
  country TEXT, status TEXT NOT NULL, notes TEXT, created_at TEXT NOT NULL
);
CREATE TABLE license_keys (
  key_id TEXT PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies (id),
  kind TEXT NOT NULL, seats INTEGER, issued TEXT NOT NULL, valid_until TEXT NOT NULL, withdrawn TEXT
);
```

| Table | Kept for (I) | Then |
| --- | --- | --- |
| `installs` | 180 days after the last report | Deleted. Only the counts stay |
| `install_counts` | No end | After 180 days, a value with fewer than 5 installs is added to "other" |
| `crash_reports` | 90 days, at most 50 for each group | Deleted |
| `crash_groups` | 12 months after the last crash | Deleted |
| `versions`, `downloads` | No end, about nobody | |
| `waitlist` | 6 months after the launch mail, or on request | Deleted |
| `inquiries` | 24 months after the last contact, or on request | Deleted, or it becomes a company |
| `companies`, `license_keys` | The contract, and what tax law asks after it (L) | Deleted |
| `rate_limits` | 1 day | Deleted by a daily job |

A nightly job counts and deletes, with a test for every row of this table. The dashboard shows when it last ran, or a broken job would keep data in silence.

Not taken from #172: "last check-in" and "server version" of a license, because [no check-in](#license-keys) is suggested, and a hash of the key, because a signed key does not need one.

## The ways in

| Address | Takes | Limits |
| --- | --- | --- |
| `POST /v1/usage` | The usage fields | 1 KB, 20 a minute for each address |
| `POST /v1/crash` | The crash fields | 32 KB, 50 frames, 5 a minute for each address |
| `POST /v1/forget` | An install ID or report numbers, both random with 128 bits and so not to be guessed | 4 KB. Always the same answer |
| `GET /download/<version>/<platform>` | Nothing | Only what is in `versions` |
| `POST /api/contact` | Exists on the website | As today |

- **Checks:** JSON only. An unknown field refuses the whole report, so a mistake in the app shows at once and stores nothing. Each value is from a fixed list or a strict pattern, and the version must be a released one. No CORS header, so a web page can not send from its visitors' browsers.
- **The server sets the day.** The answer is `204` with nothing in it, and the app does nothing with it.
- **A failed send is dropped,** except a crash, which waits for the next day. A dead backend never slows Solum down.
- **With usage data off,** the update check fetches a plain file with no ID. Files on Pages are [free and unlimited](https://developers.cloudflare.com/pages/functions/pricing/).

**What a stranger could do.** The address is public, and no secret inside an app stays one. Turnstile needs a browser page, so it does not help here (I).

| Attack | Limit | What is left |
| --- | --- | --- |
| Invent installs | Limit for each address. An install counts only when it reports on a second day. A daily ceiling for new ones, ten times the usual, then new ones are refused and the dashboard warns. The ceiling has its own counter in `install_counts` | Many addresses and patience still raise the count. The numbers are for decisions, not for proof. Compare them with the downloads |
| Invent crashes | The same, and at most 100 new groups a day | Noise |
| Put code or orders into a stack | Shown as plain text only, with a strict content policy. A person or an agent who reads it treats it as data | None known |
| Run up the bill | A flood of 1,000 requests a second is 86 million a day, about $26 at [$0.30 a million](https://developers.cloudflare.com/workers/platform/pricing/index.md). Set a [spending limit for Workers](https://developers.cloudflare.com/billing/manage/spend-management/) | The limit is not exact, does not cover D1, and stops every Worker of the account, which includes the forms (I) |
| Read data | Nothing public reads. Names are in the other database | A bug in the dashboard |

The rate limit is [approximate and counts in each Cloudflare location](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/index.md). Many people can share one address, so Cloudflare advises against limits by address. So these are loose, and stop only a simple script.

**Downloads are counted by our own address,** which adds one for the day and sends the file. `docs/updates.md` wants no redirect to another host, so the Worker reads the file from R2 itself. With a public releases repository on GitHub, GitHub's own counter does the job and `downloads` is not needed.

**The dashboard** is a separate Worker on its own name, behind [Cloudflare Access](https://developers.cloudflare.com/workers/configuration/cloudflare-access/) with the owner's address as the only one. The Worker also [checks the signed token itself](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/), so a mistake in the settings opens nothing. It has no way to show one install, only counts.

## License keys

| | Signed key, works offline | Check-in with the server |
| --- | --- | --- |
| Works without internet | Yes, also in a closed company network | No, or with days of grace |
| Our server is down | Nothing happens | Customers stop, or the check is worthless |
| Tells us about the company | Nothing | When, which version, from which address |
| Taking a key back | At its end date, or with a signed list next to the update feed | At once |
| Copying the key | Possible | Harder |
| Break-in at the backend | No new keys, as the signing key is not there | Depends |

**Suggestion: signed keys, no check-in.** The core already verifies Ed25519 for updates (`updateCheck.ts`), and the same envelope works with the format name `solum-license`. The payload has key ID, company, kind, seats, issue date and end date. Use a **different** signing key from the one for updates.

The owner signs on their own computer with a small script. The private key never reaches Cloudflare, GitHub or CI. Keys last one year. An ended key shows a notice and never locks anybody out of their own data. Copying is answered by the contract, not by technology.

A check-in is worth another look only if a customer asks for a count of seats, and then with its own line on the public list.

## Backup and export

- **Mistakes:** `wrangler d1 time-travel restore` goes back up to 30 days on the paid plan. It is in the same account, so it does not help when the account is lost.
- **Losing the account:** once a week, `wrangler d1 export` of `solum-website` to the owner's disk, encrypted. An export [blocks other requests](https://developers.cloudflare.com/d1/best-practices/import-export-data/) while it runs, which is short at this size.
- **From `solum-reports`, export only the tables without single installs or reports:** counts, groups, versions, downloads. Otherwise deleted rows would live on in old files. Losing `installs` costs one day, as every install reports again.
- **Say it openly:** a deleted row can still be brought back from Time Travel for up to 30 days. After any restore, run the nightly job before the endpoint opens again, and repeat the deletions asked for since.
- **Try it:** load an export into plain `sqlite3` once before the release, and once a year. That is also the way out: the dump runs in any SQLite, and with small changes in Postgres (I).

## Steps

Each is one small pull request. Until step 8 is merged, the app sends nothing.

| # | Step | Done when |
| --- | --- | --- |
| 1 | Website: jurisdiction in the README. Privacy page: where, how long, a contact. Daily deletion of old limits | The page and the code say the same |
| 2 | "What Solum collects" as one file in the core. The page, the app and the server read it ([#170](https://github.com/hyungchulc/solum/issues/170)) | A test fails for a field that is not on it |
| 3 | Worker with the first migration and `/v1/usage`, tested locally | Unknown field, wrong value, too large and too often are refused, and store nothing |
| 4 | Nightly counts and deletion | Every row of the retention table has a test with a moved clock |
| 5 | `/v1/crash` with fingerprints, and `/v1/forget` | Same crash in two versions is one group. A forgotten ID is gone |
| 6 | App: writes crashes locally and shows them | A stack from a made-up home folder holds no name |
| 7 | App: "Privacy & data" with last and next payload | It works with sending still built out |
| 8 | App: the question, asked again, and sending | No answer or "no" means no request, also after a restore or an update |
| 9 | `versions` and downloads, after the choice in [#173](https://github.com/hyungchulc/solum/issues/173) | A release fills the table |
| 10 | Dashboard, read only: installs, versions, systems, crash groups, inquiries | Without a valid token every address answers 403 |
| 11 | Dashboard, changes: status of groups and inquiries, companies | Changes ask first |
| 12 | Script that signs license keys, and the check in the core ([#159](https://github.com/hyungchulc/solum/issues/159)) | Changed, ended and foreign keys are refused, offline |
| 13 | Backup script and restore guide | One restore was done |

Account, domain, plan, secrets and deploying are the owner's steps. They come once, before 8.

## Decisions for the owner

| # | Decision | Suggestion |
| --- | --- | --- |
| 1 | Cloudflare with D1 in the EU, or Supabase? | Cloudflare |
| 2 | $5 a month from the first public release? | Yes, with a spending limit of $20 |
| 3 | Keep an install ID, or count without one? Without one, the app would only say "first time today, this month", and nothing about a person would be stored. Installs would be counted less exactly, and nothing could be deleted later, because nothing is there | Keep it, as #170 says. Go without it if "we store nothing about you" is worth more than exact numbers |
| 4 | Country from the region in the OS settings, or from the IP address? | OS settings. The payload that the user sees is then all there is |
| 5 | Crash reports without an install ID, with their own switch? | Yes to both |
| 6 | Turning it off: delete what was sent as well? That takes one last request | Offer both: "turn off" and "turn off and delete what was sent" |
| 7 | 180 days for installs, 90 for crash reports? | Yes |
| 8 | License keys that work offline, no check-in? | Yes, for one year each |
| 9 | Is the first public release before or after the move to Sweden? Before it, an EU representative may be needed | Ask a lawyer about this and the other points marked (L) |
| 10 | A contact address for privacy questions? GitHub needs an account | An address at the domain |

## Sources and their age

The fetch tool gave stored copies and read them for us, so single words can differ from the page. Most copies were from 2026-12-26 to 12-29. Older: EDPB on scope (11-14), the Korean law text (11-19), the Commission's news (12-03), EDPB on transfers (12-19), EDPB on devices (12-21). Read prices again on the day of signing up.

**Could not be read or found**

- The GDPR on EUR-Lex came without its text. Its articles are from gdpr-info.eu, which is not official.
- The English PIPA stopped before Article 28-8. That article is from the Korean authority's page and the Korean law text in force since 2026-09-11.
- One provider of EU representatives shows no price. The other's cheapest row, "Growth" at €35 a month, looks inconsistent with "Small" at €71.
- Whether `eu` for D1 costs extra or needs a plan, and which plan has how many firewall rules for limits.
- Whether Cloudflare's addendum counts for a self-serve account without a click. Check in the dashboard and keep a copy.

**Guesses:** one crash report for each 100 installs and day, 8 KB for one report, 250 bytes for an install, 8 passes for the nightly counts. The $5 holds even if all of them are five times too low, except that the crash reports then need the cap of 50 for each group.

**Not checked:** other providers (Fly, Neon, Turso, Aptabase, GlitchTip), Swedish law on devices, tax rules for keeping contracts, and laws outside the EU and Korea.
