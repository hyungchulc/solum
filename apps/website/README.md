# Solum website

The marketing site for Solum, with a waitlist and a company contact form. It is a static [Astro](https://astro.build) site in English and Korean, hosted on Cloudflare Pages. The two forms are Cloudflare Pages Functions that store submissions in Cloudflare D1 and check a Cloudflare Turnstile token. There are no third-party analytics or trackers.

Part of [#174](https://github.com/hyungchulc/solum/issues/174). The site is deployed on Cloudflare Pages (since December 29, 2026); the domain is solum.sh.

## What is here

| Path | What it is |
| --- | --- |
| `/`, `/ko/` | Landing page: hero with waitlist, memory, agents, workspace, "what leaves your computer", companies with contact form, what Solum is today, waitlist again |
| `/faq/`, `/ko/faq/` | Questions and answers |
| `/compare/`, `/ko/compare/` | Comparison with Notion and Obsidian, with sources and the day they were checked |
| `/privacy/`, `/ko/privacy/` | Privacy and data page |
| `/license/`, `/ko/license/` | License summary |
| `/docs/`, `/ko/docs/` | Docs index: install, connect AI tools, Memory Forest, backup and restore, updates, privacy, what Solum collects |
| `/docs/install/` … `/docs/collect/`, `/ko/docs/…` | Seven guides written from the facts in `README.md` and `docs/` on `main`; `/docs/collect/` also follows `packages/core/src/telemetry/schema.ts`, checked by `test/collect.test.ts` |
| `/changelog/`, `/ko/changelog/` | Development history, dated from the first-parent `git log` of `main` |
| `/robots.txt`, `/sitemap.xml`, `/llms.txt` | For search engines and AI assistants |
| `/og-en.png`, `/og-ko.png` | Open Graph images |
| `functions/api/waitlist.ts` | `POST /api/waitlist` |
| `functions/api/contact.ts` | `POST /api/contact` |
| `functions/_middleware.ts` | Sends `/` to `/ko/` when the browser prefers Korean, unless a language was picked by hand |
| `migrations/0001_init.sql` | D1 tables: `waitlist`, `inquiries`, `rate_limits` |
| `wrangler.toml` | Pages config and the D1 binding, with a placeholder database id |

Still to come from #174: download page (waits for the distribution channel in #173).

## Docs and changelog

The docs guides live in `src/i18n/{en,ko}.ts` under `docs.pages`, one entry per slug in `DOC_PAGES` (`src/sitePages.ts`). Each guide is rendered by `src/components/DocsPage.astro` from `src/pages/docs/<slug>.astro` and `src/pages/ko/docs/<slug>.astro`. They describe only what the repository on `main` does now; when a feature lands or changes, update the guide and its `updated` date.

The changelog lives under `changelog` in the same files and is rendered by `src/components/Changelog.astro`. Entries are taken from `git log --first-parent origin/main --date=short`, grouped by day in KST. It is a development log, not a release announcement: there is no released version yet.

## Search engines and AI assistants

The reasons and sources are in [docs/research/geo.md](../../docs/research/geo.md).

- **Facts about Solum** are written once for each language, in `about`, `faq` and `compare` in `src/i18n`. The schema.org data (`src/schema.ts`) and `llms.txt` (`src/llms.ts`) repeat those sentences. Change them when Solum changes, first of all at the first release.
- **A new page** goes into `PAGE_PATHS` in `src/sitePages.ts`, which the sitemap and `llms.txt` read, and into the required list in `scripts/check-build.mjs`.
- **Crawlers** are in one list, `src/crawlers.ts`. All are let in. Set `allow: false` to turn one away.
- **The comparison** was checked against the pages in `src/compareSources.ts`. After a new check, change the facts, `COMPARE_CHECKED` and the date in `compare.checked` of both languages together.
- **The build fails** (`scripts/check-build.mjs`) on a dead internal link, a page without exactly one h1, a page that is missing in the sitemap or the other way round, structured data that does not parse or says what the page does not show, a rating, review, version or download in it, and any claim that Solum is open source.

## Domain

The domain is set to https://solum.sh. Every absolute URL (canonical, hreflang, Open Graph, sitemap, robots.txt, llms.txt) comes from one constant, `SITE_URL`, in [`src/site.config.mjs`](src/site.config.mjs). It is `https://solum.sh`. If the domain changes, update it there and rebuild. A `SITE_URL` environment variable overrides it for preview builds.

## Local development

Needs Node 22.13 or newer and pnpm 10 or newer. The website is an independent workspace with its own frozen lockfile and the same 24-hour minimum-release-age/build-script approval policy as the desktop. When moving the importer to this workspace, all package/snapshot entries were retained exactly from the original shared lock; this conservatively preserves every pinned version, peer resolution and integrity. Unused entries can be removed later by pnpm during a normal policy-passing lockfile update, not by hand to avoid a policy check. Run everything from `apps/website`.

```sh
cd apps/website
pnpm install --frozen-lockfile
cp .dev.vars.example .dev.vars
pnpm db:migrate:local
PUBLIC_TURNSTILE_SITE_KEY=1x00000000000000000000AA pnpm pages:dev
```

If the lockfile contains a package that is too recent under the supply-chain policy, stop and wait for the cutoff or resolve the dependency with the normal policy. No deployment or build is permitted from a failed install.

Then open http://127.0.0.1:8788. `.dev.vars` holds Cloudflare's public Turnstile **test** keys, which always pass. Never use them in production.

Other commands:

```sh
pnpm build        # static build into dist/, then scripts/check-build.mjs
pnpm typecheck    # astro check + tsc for functions
pnpm test         # vitest
node scripts/og.mjs   # redraw the Open Graph images (needs google-chrome)
```

## Deploy steps for 형철

These steps create accounts and buy a domain, so they are yours to do or approve. The site went on Cloudflare Pages on December 29, 2026; the steps below are kept as the record of how it was set up and how to deploy again.

1. **Cloudflare account.** Sign up or sign in at https://dash.cloudflare.com.
2. **Buy the domain.** In the dashboard open **Domain Registration → Register Domains**, search for the chosen name, and buy it. Cloudflare Registrar sells at cost. Buying the domain in Cloudflare puts its DNS in Cloudflare automatically, which Pages needs for a custom domain.
3. **Log in from the command line.**

   ```sh
   cd apps/website
   pnpm exec wrangler login
   ```

4. **Create the D1 database.**

   ```sh
   pnpm exec wrangler d1 create solum-website
   ```

   Copy the `database_id` it prints into `wrangler.toml`, replacing `00000000-0000-0000-0000-000000000000`, and commit that change. The id is not a secret.

5. **Create the tables.**

   ```sh
   pnpm db:migrate:remote
   ```

6. **Create the Pages project and deploy.**

   ```sh
   pnpm exec wrangler pages project create solum-website --production-branch main
   pnpm build
   pnpm exec wrangler pages deploy dist --project-name solum-website
   ```

   Run these from `apps/website`, so the `functions/` folder and `wrangler.toml` next to `dist/` are picked up. The site is first served at `https://solum-website.pages.dev`.

   If the D1 binding is not attached after the first deploy, add it in **Workers & Pages → solum-website → Settings → Bindings**: D1 database, variable name `DB`, database `solum-website`. Then deploy again.

7. **Turnstile.** In the dashboard open **Turnstile → Add widget**. Name it `solum-website`, add the domain (and `solum-website.pages.dev` if you want to test there), and choose the **Managed** widget mode. You get two keys:
   - **Site key** (public). Build with it:

     ```sh
     PUBLIC_TURNSTILE_SITE_KEY=<site key> SITE_URL=https://<your-domain> pnpm build
     pnpm exec wrangler pages deploy dist --project-name solum-website
     ```

     Without a site key the forms still render, but no token is made and the server refuses the submission.
   - **Secret key**. Store it as a Pages secret:

     ```sh
     pnpm exec wrangler pages secret put TURNSTILE_SECRET --project-name solum-website
     pnpm exec wrangler pages secret put RATE_LIMIT_SALT --project-name solum-website   # any long random string
     ```

     Optionally set the plain variable `TURNSTILE_HOSTNAMES` to the domain, for example `example.com,www.example.com`, so tokens made for another hostname are refused. When it is not set, the hostname in Cloudflare's reply must match the host of the request; a reply without a matching hostname is refused.

   Deploy once more after setting secrets, so the functions pick them up.

8. **Custom domain.** In **Workers & Pages → solum-website → Custom domains**, add the domain and `www` if wanted.

9. **AI crawlers.** In **Security → Settings**, filter by **Bot traffic** and open the policies for AI crawlers and agents. They should say the same as `src/crawlers.ts`, because Cloudflare can block crawlers or put its own rules above our `robots.txt`. Then open `https://<your-domain>/robots.txt` and check that it is ours.

Cloudflare Pages can also build from a Git repository on each push, but this repository is private and the site is small, so deploying with `wrangler pages deploy` from a local build is enough.

## Spam protection

- **Turnstile** token checked on the server with Cloudflare's siteverify. If `TURNSTILE_SECRET` is not set, the endpoints refuse submissions.
- **Honeypot** field `website_url`, hidden from people. If it is filled, the endpoint answers like a success and stores nothing.
- **Rate limit** in D1: 5 waitlist submissions or 3 inquiries per visitor per 10 minutes. The visitor is stored only as a salted hash of the IP address, and old counters are pruned.
- Input length limits, email format check, and request body size limit.

## What is stored

- `waitlist`: email (unique, case-insensitive), created_at, locale, referrer (origin and path only), source (`utm_source`, `ref` or `source` from the link), country (coarse, from Cloudflare).
- `inquiries`: company, contact_name, email, team_size, message, created_at, locale, referrer, source, country, status.

No confirmation email is sent. The page confirms on screen. Sending email would need an email service and a sender address, which is not set up.

## Export the waitlist

From `apps/website`, after `wrangler login`:

```sh
# See every sign-up as a table
pnpm exec wrangler d1 execute solum-website --remote \
  --command "SELECT email, created_at, locale, referrer, source, country FROM waitlist ORDER BY created_at"

# Write a CSV file
pnpm exec wrangler d1 execute solum-website --remote \
  --command "SELECT email, created_at, locale, referrer, source, country FROM waitlist ORDER BY created_at" --json \
  | node scripts/to-csv.mjs > waitlist.csv

# Full SQL dump of the table
pnpm exec wrangler d1 export solum-website --remote --table waitlist --output waitlist.sql
```

Company inquiries are in the `inquiries` table; use the same commands with `--table inquiries` or `FROM inquiries`.

Count sign-ups:

```sh
pnpm exec wrangler d1 execute solum-website --remote --command "SELECT COUNT(*) AS signups FROM waitlist"
```

Keep exported files private. They contain email addresses.

## A/B tests

Experiments live in [`functions/_lib/ab.config.ts`](functions/_lib/ab.config.ts). The hero headline test has control `a` and variant `b`, with Korean and English copy. To test another copy block, add `data-ab="<slot>"` to that element and add the slot under each variant.

How it works:

- On `/` and `/ko/`, `functions/_middleware.ts` assigns a variant by weight on the first visit and stores only `hero.<variant>` in the first-party `solum_ab` cookie (HttpOnly, SameSite=Lax, 180 days). Later visits read it back, so a visitor keeps the same variant. No visitor id, IP or third-party script is used.
- The variant copy is swapped into the HTML on the server, so there is no flicker. Home pages are sent with `Cache-Control: private, no-cache` so one visitor's variant is not reused for another.
- Crawlers and link-preview bots always get the control copy. Title, description, Open Graph tags and the canonical URL are never changed.
- `?v=b` (or `?v=a`) previews a variant. A preview is not stored, not counted as an exposure, and a sign-up made from a preview page is not attributed to any variant (the page marks the preview and the form reports it).
- One exposure is counted per new assignment, aggregated per experiment, variant, locale and day in `ab_exposures`. A waitlist sign-up stores the variant from the visitor's cookie in `waitlist.ab_variant`.
- Apply `migrations/0003_ab_tests.sql` before deploying (`pnpm db:migrate:remote`).

Read results (needs the Cloudflare login, so admin only):

```sh
node scripts/ab-stats.mjs --remote   # production
node scripts/ab-stats.mjs            # local D1
```

It prints exposures, waitlist sign-ups and conversion rate per variant.

## Screenshots and fonts

The product screenshots are the current app screens from `screenshots/current/` in this repository (PR #202), taken from the synthetic sample workspace. English pages show the light appearance and Korean pages the dark one; the appearance toggle swaps them to match. Inter and Pretendard are the same bundled SIL OFL fonts as the app, served from this site. The build writes a smaller Pretendard subset (`scripts/subset-font.mjs`) with the 2,350 common Hangul syllables plus every character on the site, about 490 KB instead of 2 MB.
