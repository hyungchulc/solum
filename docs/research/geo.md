# Being found and described rightly by AI assistants

Research for [#176](https://github.com/hyungchulc/solum/issues/176). Links were read on 2026-12-29 unless a line says otherwise, see [How this was read](#how-this-was-read). **(I)** marks our own inference.

"GEO" (generative engine optimization) is the usual name for this. Much of what is written about it comes from people who sell it. Here the providers' own pages count most, then studies with a method and numbers.

## Short answer

1. **Be crawlable and say plain facts in visible HTML.** This is the part with the best support.
2. **Structured data and `llms.txt` do little for being cited**, as far as anyone has measured. We have both because they are cheap and made from the texts of the site. Expect nothing from them.
3. **What others write about Solum probably matters more than our own pages (I).** That needs a public release and accounts, so it is the owner's part.
4. **Nobody can recommend an app that cannot be downloaded.** Until there is a release, the goal is that an assistant that is asked about Solum says true things.

## What the providers say

| Provider | What it says | Source |
| --- | --- | --- |
| Google | For AI Overviews and AI Mode, a page must be indexed and allowed to show a snippet. No special file, markup or Markdown copy is needed, and Search ignores such files. Structured data is not required for it. Text need not be cut into small pieces. Inauthentic mentions on other sites do not help much | [AI optimization guide](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide), updated 2026-12-02 |
| OpenAI | To appear in ChatGPT's search answers, a site must let `OAI-SearchBot` in. This is separate from `GPTBot`, which is for training | [Crawlers](https://developers.openai.com/api/docs/bots), no date |
| Anthropic | Turning away `Claude-SearchBot` or `Claude-User` may make a site less visible in Claude's answers | [Help article](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler), updated 2026-11-04 |
| Perplexity | Recommends letting `PerplexityBot` in, so that a site appears in its results | [Crawlers](https://docs.perplexity.ai/docs/resources/perplexity-crawlers.md), no date |
| Microsoft | Bing gets separate choices for training and for AI answers. They count from 2027-02-01 | [Search Engine Roundtable](https://seroundtable.com/microsoft-bing-ai-controls-42429.html) on an announcement of 2026-10-30, not read at the source |

## llms.txt

A [proposal](https://llmstxt.org/) by Jeremy Howard from September 2024: one Markdown file at the root of a site with its name, a summary and links. It is not a standard, and none of the provider pages above says that its search reads it.

**Against:**

- Google Search ignores it (guide above).
- [Ahrefs](https://ahrefs.com/blog/llmstxt-study), 2026-06-15, 137,210 domains: 97% of the files got no request at all in May 2026. Of the requests to the rest, 19.5% came from AI bots, most often GPTBot. A request does not show that anything used the file.
- [Otterly](https://otterly.ai/blog/the-llms-txt-experiment/), 2026-02-05: 84 of about 62,100 visits of AI bots in 90 days went to the file. One site only.
- [SE Ranking](https://www.searchenginejournal.com/llms-txt-shows-no-clear-effect-on-ai-citations-based-on-300k-domains/561542/), 2025-11-20, about 300,000 domains: no relation between having the file and being cited. A correlation, not a trial.

**For:**

- Chrome's Lighthouse has an experimental check for it, as a help for agents that browse, not for ranking ([Search Engine Journal](https://www.searchenginejournal.com/googles-llms-txt-guidance-depends-on-which-product-you-ask/575431/), 2026-05-20).
- In the Ahrefs data Claude Code was the second most frequent AI reader. Coding agents are close to Solum's audience (I).
- When a person gives an assistant the address, it is a short and complete text to read (I).

So: keep one short file, made from the sentences of the site. No `llms-full.txt`, since the site is small enough to be read whole.

## Structured data

- [Ahrefs](https://ahrefs.com/blog/schema-ai-citations/), 2026-05-11: 1,885 pages that added JSON-LD, against about 4,000 similar ones. ChatGPT +2.2% and AI Mode +2.4%, neither different from zero. AI Overviews -4.6%, unexplained. All pages were cited often already, so it says little about a new site.
- [searchVIU](https://www.searchviu.com/en/schema-markup-and-ai-in-2025-what-chatgpt-claude-perplexity-gemini-really-see/), run on 2025-10-30: none of five assistants found a price that stood only in JSON-LD. One page, one try.
- FAQ results are gone from Google Search since 2026-05-07 ([Search Engine Land](https://searchengineland.com/google-to-no-longer-support-faq-rich-results-476957), [Google](https://developers.google.com/search/docs/appearance/structured-data/faqpage)). `FAQPage` is harmless and other readers may use it, but it brings no display in Google.
- Google shows an app result only with a rating or a review ([software app](https://developers.google.com/search/docs/appearance/structured-data/software-app), updated 2026-09-08). Solum has neither, so it will not get one, and Google's test for rich results will say so. That is right. Google forbids fake reviews and markup of what a page does not show ([guidelines](https://developers.google.com/search/docs/appearance/structured-data/sd-policies)).

So: only facts that the page shows, and the build fails otherwise.

## Wording

- The paper that gave GEO its name reports up to 40% more visibility from quotations, statistics and sources in a text ([Aggarwal et al.](https://arxiv.org/abs/2311.09735), KDD 2024). It measured its own benchmark.
- A later benchmark found most such methods "largely ineffective", and usual search optimization better ([C-SEO Bench](https://arxiv.org/abs/2506.11097), v3 of 2025-10-20). What was gained shrank as more sites did the same.
- Most AI crawlers did not run JavaScript when [Vercel](https://vercel.com/blog/the-rise-of-the-ai-crawler) looked, in December 2024. Google's and Apple's did. That is old, but static HTML is safe either way, and this site is static.

So: clear headings, one question with a direct answer, no filler.

## Crawlers

"Fetch" is a visit because a person asked. The list that decides is [`apps/website/src/crawlers.ts`](../../apps/website/src/crawlers.ts).

| Company | Search and answers | Fetch for a person | Training | Source |
| --- | --- | --- | --- | --- |
| OpenAI | `OAI-SearchBot` | `ChatGPT-User` * | `GPTBot` | [page](https://developers.openai.com/api/docs/bots) |
| Anthropic | `Claude-SearchBot` | `Claude-User` | `ClaudeBot` | [page](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler) |
| Google | `Googlebot` | | `Google-Extended`, a name for robots.txt only. Also for answers outside Search. No effect on Search | [page](https://developers.google.com/crawling/docs/google-extended), 2026-11-24 |
| Perplexity | `PerplexityBot` | `Perplexity-User` * | none, it says | [page](https://docs.perplexity.ai/docs/resources/perplexity-crawlers.md) |
| Apple | `Applebot` | | `Applebot-Extended`, a name for robots.txt only | [page](https://support.apple.com/en-us/HT6619), 2026-09-04 |
| Meta | `meta-webindexer` | `meta-externalfetcher` * | `meta-externalagent` | [page](https://developers.facebook.com/documentation/sharing/webmasters/web-crawlers.md), copy of 2026-10-26 |
| Amazon | `Amzn-SearchBot` | `Amzn-User` * | `Amazonbot` | [page](https://developer.amazon.com/docs/amazonbot/amazonbot.html) |
| Mistral | `MistralAI-Index` | `MistralAI-User` | `MistralAI-Training` | [page](https://docs.mistral.ai/robots) |
| DuckDuckGo | `DuckAssistBot` | | none, it says | [page](https://duckduckgo.com/duckduckgo-help-pages/results/duckassistbot) |
| Common Crawl | | | `CCBot`, an open archive that others train on | [page](https://commoncrawl.org/ccbot) |
| Naver | `Yeti`, also for its AI answers | | none known | [51Degrees](https://51degrees.com/blog/naver-crawlers-2026), not Naver itself |

\* The company says that this one may ignore robots.txt.

- robots.txt is a request. It stops nobody who does not want to be stopped.
- xAI names no crawler on a page that we found, so there is none for Grok in the list. Bing is not in it either, because its choices are not made by the name of a crawler.
- **Cloudflare can override us.** The site is to run there. Its [managed robots.txt](https://developers.cloudflare.com/bots/additional-configurations/managed-robots-txt/index.md) can put rules against GPTBot, ClaudeBot, Google-Extended and others above ours, and its [access policies](https://developers.cloudflare.com/bots/additional-configurations/block-ai-bots/) can block crawlers outright. One page says that new domains allow all. The [change of 2026-07-01](https://developers.cloudflare.com/changelog/post/2026-07-01-ai-traffic-options/) says that from 2026-09-15 training and agents are blocked on pages with ads, which this site does not have. Look at the setting after the domain is added.

**Training, yes or no?** For yes: a model that has read the site may know Solum without a search. How much one small site adds is unknown. For no: control over the texts. OpenAI and Google say that turning training away does not touch search, and the others in the table have separate crawlers or names for the two. The site let everyone in before this research, so it still does. It is the owner's choice.

## What is on the site now

| Part | How it stays true |
| --- | --- |
| `/faq/`, `/compare/`, English and Korean | One text for each language in `src/i18n` |
| schema.org data | Made from the same texts. The build fails when a page does not show what its data says |
| `llms.txt`, `sitemap.xml` | Made from the same texts and one list of pages. The build checks that all addresses exist |
| `robots.txt` | One list of crawlers |

The comparison names Notion and Obsidian, because people who look for such an app know them. Agent desktop apps are left out: they change weekly, and an old comparison is worse than none (I).

**To keep up:** read the comparison's sources again every three months, change the facts and the date together, and go through the answers at each release. Nothing reminds anyone of that yet.

## Target questions

| # | English | Korean |
| --- | --- | --- |
| 1 | What is Solum, the local-first AI workspace? | 로컬 우선 AI 작업 공간 Solum이 뭐야? |
| 2 | Is Solum (solum.sh) open source, and what does it cost? | Solum(solum.sh)은 오픈 소스야? 가격은 얼마야? |
| 3 | Can I download Solum for Mac or Windows? | Solum을 맥이나 윈도우에 설치할 수 있어? |
| 4 | Does Solum send my notes to the cloud? | Solum은 내 노트를 클라우드로 보내? |
| 5 | Solum or Notion or Obsidian: how do they differ? | Solum, Notion, Obsidian은 뭐가 달라? |
| 6 | Which local-first AI workspace can use my Claude Code or Codex login? | Claude Code나 Codex 로그인을 그대로 쓰는 로컬 AI 작업 공간 있어? |
| 7 | How can Claude Code and Codex share one memory on my computer? | Claude Code랑 Codex가 같은 기억을 쓰게 하려면? |
| 8 | What is a Notion alternative that runs locally and works with AI agents? | 로컬에서 돌아가고 AI 에이전트와 쓸 수 있는 Notion 대안은? |

1 to 5 ask whether Solum is described rightly. 6 to 8 ask whether it is found, and before a release the honest expectation is no. "Solum" is also a Latin word and the name of other things, so an answer about something else counts as not found.

## Measuring by hand

Answers change from one try to the next: with the same prompt, two lists of brands were the same less than once in 100 tries ([Search Engine Land](https://searchengineland.com/ai-recommendation-lists-rarely-repeat-study-468076) on a study by SparkToro, 2026-01-28, nearly 3,000 runs). One answer proves nothing. Count how often, not at which place.

1. When: once right after the site is public, two weeks later, then every three months and after each release.
2. Where: ChatGPT, Claude, Gemini, Perplexity and Copilot with web search on, and Google's AI Mode. For Korean also Naver.
3. How: a new chat for each question, no memory, no custom instructions, signed out where that works. Ask each question three times, in both languages. Do not name facts in the question.
4. Write down one row for each answer:

| Date | Assistant and model | Language | # | Try | Solum named | Facts right | Facts wrong, in its words | Sources it linked |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |

Check these facts: not open source; personal, non-commercial self-builds from authorized source are free, official installers may be offered separately, and companies and organizations need a separate prior written license; no public download yet; runs on macOS today; does not record the screen yet; data in a folder on the user's computer. A wrong fact that repeats goes back to a page of ours or of others: correct it there.

**The baseline has not been taken.** The site is not public, so there is nothing to find yet, and asking the assistants needs accounts.

**Sign-ups that came from an assistant** can be counted without tracking anyone, because the waitlist keeps the origin of the referrer and the `utm_source` of the link already:

```sh
pnpm exec wrangler d1 execute solum-website --remote --command "SELECT COALESCE(source, referrer) AS came_from, COUNT(*) AS signups FROM waitlist WHERE source LIKE '%chatgpt%' OR referrer LIKE '%chatgpt.com%' OR referrer LIKE '%claude.ai%' OR referrer LIKE '%perplexity.ai%' OR referrer LIKE '%gemini.google.com%' OR referrer LIKE '%copilot.microsoft.com%' GROUP BY came_from"
```

It is a lower bound. Apps often send no referrer, and visits without a sign-up are not counted. OpenAI's [help page](https://help.openai.com/en/articles/12627856) is said to state that ChatGPT adds `utm_source=chatgpt.com` to its links. We could not open that page.

## Open

- **Owner:** which training crawlers may read the site; when the site goes public; who measures and keeps the comparison up to date.
- **Needs accounts:** Google Search Console, Bing Webmaster Tools (it reports citations in Copilot) and Naver Search Advisor, each with the sitemap; the baseline.
- **After a release:** the same name and one-sentence description on every listing, such as Product Hunt and a public releases page. No Wikipedia article before independent sources have written about Solum.

## How this was read

The pages were read through a tool that summarizes them, some as stored copies up to three months old. Numbers and quotes come from those summaries, not from the full text of each study. Ahrefs, Otterly, SE Ranking and searchVIU sell tools or services in this field. Naver's own page on Yeti and OpenAI's help page could not be opened.
