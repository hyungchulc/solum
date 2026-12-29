# Website (draft)

The website of Solum (#174): start page, download, privacy and data, license, companies, documentation and changelog, in English and Korean. **It is a draft in this repository. Nothing is hosted, and no workflow publishes it.** Every page says so, has `noindex`, and `robots.txt` asks all crawlers to stay away, until `"live"` in `config.json` is `true`.

## Build and look

```bash
node site/build.mjs            # into site/dist, or: node site/build.mjs <new folder>
node site/serve.mjs            # builds and shows it at http://127.0.0.1:4174
node --test site/*.test.mjs
```

Plain Node, no dependency, not a part of the pnpm workspace. The result is static HTML and one style sheet: no script, no cookie, no tracker, nothing from another server. A Content-Security-Policy in each page holds it to that.

| File | What it is |
| --- | --- |
| `config.json` | What the owner decides. Empty now, see below |
| `content/en.mjs`, `content/ko.mjs` | All texts. Both have the same shape |
| `render.mjs`, `style.css` | The pages, once for all languages, and their look |
| `telemetry.json` | The public list of what Solum collects. Empty, because Solum collects nothing |
| `releases.json` | The changelog |
| `assets/` | Screenshots and the pictures for shared links |

The license text comes from `LICENSE`, the font and the icon from `apps/desktop`, at build time.

**Every sentence has to be true of the app on `main`.** What is not there yet is called planned or being built. Some tests compare the pages with the code and with `docs/security.md`, and name the part to read again when the app has changed.

## Before launch: what the owner decides

- [ ] **Domain** → `baseUrl`, such as `https://example.com/`. A folder works too. With it come canonical links, `sitemap.xml` and the pictures for shared links.
- [ ] **Host**: any static host, see below.
- [ ] **Downloads** (#173) → `version` and `downloads`. Without a file, the page says that there is no public version yet, and there is no button.
- [ ] **Form for companies** (#172) → `inquiryUrl`. Without it there is no form, and the page names @hyungchulc on GitHub. What the address has to do is below.
- [ ] **Contact address** → `contactEmail`, if there is to be one. Use one made for this, not a private one.
- [ ] **Wording about the models that people already pay for.** The pages say that Solum runs Claude Code and the Codex CLI with the user's own account. Ask Anthropic and OpenAI whether an app may do that and advertise it before this is public. The texts are `home.lead`, `home.models`, `home.faq`, `download.needs`, the table in `privacy`, and `docs/models`.
- [ ] **Telemetry** (#170). When Solum sends something, `telemetry.json` has to name each field, and the texts "no telemetry" in `home.facts`, `privacy` and `llms.txt` (`build.mjs`) have to change with it. A test fails as soon as `docs/security.md` no longer says that there is none.
- [ ] **Crawlers of AI companies** (#176) → `blockedCrawlers`, by the names that they publish. All are allowed when the list is empty.
- [ ] **Legal pages.** The privacy page describes how the app works. It is no privacy policy, and nobody with legal training has read it. Whether one, an imprint or a notice for the form is needed depends on where the owner lives and offers Solum.
- [ ] Read all texts again against the version that ships, above all "Where Solum stands", "Systems" and "Updates".
- [ ] New screenshots of the version that ships.
- [ ] `"live": true`, last.

A filled `config.json` looks like this. Every value here is made up:

```json
{
  "live": true,
  "baseUrl": "https://solum.example/",
  "version": "1.0.0",
  "downloads": [
    { "system": "macos-arm64", "url": "https://files.solum.example/1.0.0/Solum.dmg", "bytes": 48200000, "sha256": "64 digits from shasum -a 256" }
  ],
  "inquiryUrl": "https://forms.solum.example/inquiries",
  "contactEmail": "",
  "blockedCrawlers": []
}
```

`system` is one of `macos-arm64`, `macos-x64`, `windows-x64`, `windows-arm64`, `linux-x64` and `linux-arm64`. The build stops at a value that it does not understand. A field of `telemetry.json` has a `name`, an `example` and a `why` in `en` and `ko`. A release has a `version`, a `date` (`2027-01-31`) and `notes`, each in `en` and `ko`, newest first.

### What the address of the form has to do

It gets an ordinary form post with `language` (`en` or `ko`), `company`, `name`, `email`, `team` (`1-10`, `11-50`, `51-250`, `251+`), `message` and `website`. Then it answers with `303` to `/companies/thanks/`, or `/ko/companies/thanks/` for Korean.

- `website` is a trap: people do not see it. Drop a post that has something in it, and answer as usual.
- Check every value and its length again, and limit how often one sender can post. The limits in the page are only a help.
- Do not keep internet addresses longer than the limit needs, and add no tracking service against spam.
- Decide how long inquiries are kept and what they are used for, and say so beside the form (`companies.form.note`). The draft says only what is sent and where to.

## Publish on a static host

1. Fill in `config.json`, run the tests, and look at the pages with `serve.mjs`.
2. `node site/build.mjs`, and upload what is in `site/dist`. Everything needed is in there.
3. Set on the host, if it can: `404.html` for missing pages (and `ko/404.html` below `/ko/`), HTTPS only, and the header `Content-Security-Policy: frame-ancestors 'none'`, which a page cannot say by itself. Files in `assets` have no version in their names, so let browsers keep them for a day at most.
4. Switch off statistics and scripts that the host adds by itself. The privacy page says that there are none.
5. Open the site and check: no request to another host, the language switch, a wrong address, a download without being signed in anywhere, and the form.

Do not publish the repository or its folder: only `site/dist`.

## New screenshots

They show the real app with the made-up workspace of `shots/story.mjs`. Never use a workspace of a real person.

1. `pnpm build`, then `node site/shots/seed.mjs <new folder> en light`. Do the same for `ko` and `dark`.
2. Start `packages/daemon/dist/server.js` with `SOLUM_WORKSPACE_DIR=<new folder>/workspace`, a `SOLUM_PORT` of its own, `HOME` set to an empty folder, and `PATH` set to `<new folder>/bin`, where two programs that do nothing stand for Claude and Codex. Open the app from there at twice the pixels.
3. Take `chat` (1320 px wide), `board` (1320 px, without the sidebar), `memory` and `meetings` (960 px, without the sidebar) and `sent` (the list alone). Save them as `assets/shots/<name>-<en|ko>-<light|dark>.webp` with the pixel sizes in `render.mjs`, below 100 KB each. The current ones were taken in WebKit on Linux, with the shortcuts shown as on a Mac.

## Fonts

Inter comes along (48 KB, under the SIL Open Font License, which is in `assets/OFL-Inter.txt`). Pretendard, the Korean font of the app, has 2 MB, so the site uses it only where it is installed, and otherwise the Korean font of the system.
