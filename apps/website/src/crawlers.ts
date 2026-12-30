import { SITE_URL } from "./site.config.mjs";

// The one list of AI crawlers and whether each may read the site. Set `allow` to false to turn one away.
// What each is for comes from its company's own pages, see docs/research/geo.md.
// "user" fetches a page because a person asked; OpenAI, Perplexity, Meta and Amazon say
// that such a fetch may ignore robots.txt.
export interface Crawler {
  agent: string;
  by: string;
  use: "search" | "user" | "training";
  allow: boolean;
}
export const CRAWLERS: Crawler[] = [
  { agent: "OAI-SearchBot", by: "OpenAI", use: "search", allow: true },
  { agent: "ChatGPT-User", by: "OpenAI", use: "user", allow: true },
  { agent: "GPTBot", by: "OpenAI", use: "training", allow: true },
  { agent: "Claude-SearchBot", by: "Anthropic", use: "search", allow: true },
  { agent: "Claude-User", by: "Anthropic", use: "user", allow: true },
  { agent: "ClaudeBot", by: "Anthropic", use: "training", allow: true },
  { agent: "Google-Extended", by: "Google", use: "training", allow: true },
  { agent: "PerplexityBot", by: "Perplexity", use: "search", allow: true },
  { agent: "Perplexity-User", by: "Perplexity", use: "user", allow: true },
  { agent: "Applebot-Extended", by: "Apple", use: "training", allow: true },
  { agent: "meta-webindexer", by: "Meta", use: "search", allow: true },
  { agent: "meta-externalfetcher", by: "Meta", use: "user", allow: true },
  { agent: "meta-externalagent", by: "Meta", use: "training", allow: true },
  { agent: "Amzn-SearchBot", by: "Amazon", use: "search", allow: true },
  { agent: "Amzn-User", by: "Amazon", use: "user", allow: true },
  { agent: "Amazonbot", by: "Amazon", use: "training", allow: true },
  { agent: "MistralAI-Index", by: "Mistral", use: "search", allow: true },
  { agent: "MistralAI-User", by: "Mistral", use: "user", allow: true },
  { agent: "MistralAI-Training", by: "Mistral", use: "training", allow: true },
  { agent: "DuckAssistBot", by: "DuckDuckGo", use: "search", allow: true },
  { agent: "CCBot", by: "Common Crawl", use: "training", allow: true },
];

/** Everyone may read the pages. Only a crawler that is turned away needs a group of its own. */
export function robotsTxt(crawlers: Crawler[] = CRAWLERS): string {
  const refused = crawlers.filter((c) => !c.allow).map((c) => `User-agent: ${c.agent}\n`);
  return [
    "User-agent: *\nAllow: /\nDisallow: /api/\n",
    ...(refused.length ? [`${refused.join("")}Disallow: /\n`] : []),
    `Sitemap: ${SITE_URL}/sitemap.xml\n`,
  ].join("\n");
}
