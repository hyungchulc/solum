// The checks of the built files that need nothing but their text, so that they can be tested without a build.
// `files` maps a path inside dist/ ("faq/index.html") to its text, or to "" for a file that is not text.

const decode = (s) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&nbsp;/g, " ").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const squash = (s) => s.replace(/\s+/g, " ").trim();

/** What a reader sees of a page, on one line. */
export const visibleText = (html) =>
  squash(decode(html.replace(/<head[\s>][\s\S]*?<\/head>/i, " ").replace(/<(script|style|template)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ")));

// Allowed only where the text says that Solum is not open source.
const CLAIM = /open[- ]source|오픈 ?소스/gi;
const DENIAL = /not open source|Is Solum open source\?|오픈 소스가 아(닙니다|니에요)|Solum은 오픈 소스인가요\?/gi;

export function openSourceClaims(text) {
  const denials = [...text.matchAll(DENIAL)].map((m) => [m.index, m.index + m[0].length]);
  return [...text.matchAll(CLAIM)]
    .filter((m) => !denials.some(([from, to]) => m.index >= from && m.index < to))
    .map((m) => squash(text.slice(Math.max(0, m.index - 40), m.index + 40)));
}

// Solum has none of these yet. Take a key out of this list when the thing exists and the page shows it.
const NOT_YET = ["aggregateRating", "review", "softwareVersion", "downloadUrl", "installUrl"];
// Text that a page has to show as well when its structured data says it.
const SHOWN = ["description", "creativeWorkStatus", "text"];
const REQUIRED = {
  Organization: ["name", "url"],
  SoftwareApplication: ["name", "description", "operatingSystem", "offers"],
  FAQPage: ["mainEntity"],
  Question: ["name", "acceptedAnswer"],
  Answer: ["text"],
  BreadcrumbList: ["itemListElement"],
  ListItem: ["position", "name", "item"],
  Offer: ["price", "priceCurrency"],
};

/** Problems of a page's schema.org data. `exists` says whether an address is a page of the site. */
export function jsonLdProblems(html, exists) {
  const problems = [];
  const shown = visibleText(html);
  const visit = (node) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    const type = node["@type"];
    for (const key of REQUIRED[type] ?? []) if (!node[key] || node[key].length === 0) problems.push(`${type} has no ${key}`);
    for (const key of NOT_YET) if (key in node) problems.push(`${type} has ${key}, which Solum does not have yet`);
    for (const key of [...SHOWN, ...(type === "Question" ? ["name"] : [])]) {
      if (typeof node[key] === "string" && !shown.includes(squash(node[key]))) problems.push(`${type} says "${node[key].slice(0, 60)}", which the page does not show`);
    }
    if (type === "BreadcrumbList" && Array.isArray(node.itemListElement)) {
      node.itemListElement.forEach((item, i) => {
        if (item.position !== i + 1) problems.push(`BreadcrumbList position ${item.position} should be ${i + 1}`);
        if (!exists(item.item)) problems.push(`BreadcrumbList names ${item.item}, which does not exist`);
      });
    }
    Object.values(node).forEach(visit);
  };
  for (const [, body] of html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) {
    try {
      const data = JSON.parse(body);
      if (data["@context"] !== "https://schema.org") problems.push("JSON-LD without the schema.org context");
      visit(data);
    } catch (error) {
      problems.push(`JSON-LD does not parse: ${error.message}`);
    }
  }
  return problems;
}

/** Everything that is wrong with the built site, as one line for each problem. */
export function siteProblems(files, siteUrl) {
  const problems = [];
  const fileOf = (path) => decodeURIComponent(path).slice(1) + (path.endsWith("/") ? "index.html" : "");
  const parse = (href) => {
    const url = new URL(href, `${siteUrl}/`);
    return url.origin === new URL(siteUrl).origin ? url : null;
  };
  const exists = (href) => {
    const url = parse(href);
    return !!url && files.has(fileOf(url.pathname));
  };
  const read = (name) => files.get(name) ?? "";
  const pages = [...files.keys()].filter((f) => f.endsWith(".html"));
  const listed = [...read("sitemap.xml").matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
  const addressOf = (file) => `${siteUrl}/${file.replace(/index\.html$/, "")}`;

  for (const file of [...files.keys()].filter((f) => /\.(html|txt|xml)$/.test(f))) {
    for (const around of openSourceClaims(read(file))) problems.push(`${file} calls something open source: ...${around}...`);
  }
  for (const file of pages) {
    const html = read(file);
    const say = (problem) => problems.push(`${file}: ${problem}`);
    if (!/<html lang="(en|ko)"/.test(html)) say("no html lang");
    if (/<script[^>]+src="https?:\/\/(?!challenges\.cloudflare\.com)/.test(html)) say("loads a third-party script");
    jsonLdProblems(html, exists).forEach(say);
    for (const [, raw] of html.matchAll(/\s(?:href|src)="([^"]*)"/g)) {
      const href = decode(raw);
      if (!/^(\/(?!\/)|#|https?:)/.test(href)) continue;
      const url = parse(href.startsWith("#") ? `/${file.replace(/index\.html$/, "")}${href}` : href);
      if (!url) continue;
      const target = fileOf(url.pathname);
      if (!files.has(target)) say(`links to ${href}, which does not exist`);
      else if (url.hash && !read(target).includes(` id="${decodeURIComponent(url.hash.slice(1))}"`)) say(`links to ${href}, which has no such place`);
    }
    if (/<meta name="robots" content="noindex"/.test(html)) continue;
    const h1 = (html.match(/<h1[\s>]/g) ?? []).length;
    if (h1 !== 1) say(`has ${h1} h1 headings instead of one`);
    if (!html.includes(`<link rel="canonical" href="${addressOf(file)}"`)) say("its canonical address is not its own");
    if (!listed.includes(addressOf(file))) say("missing in sitemap.xml");
  }
  for (const loc of listed) if (!exists(loc)) problems.push(`sitemap.xml lists ${loc}, which does not exist`);
  if (new Set(listed).size !== listed.length) problems.push("sitemap.xml lists an address twice");

  if (!read("robots.txt").includes(`\nSitemap: ${siteUrl}/sitemap.xml\n`)) problems.push("robots.txt does not name the sitemap");
  const llms = read("llms.txt");
  if (!/^# .+\n\n> .+\n/.test(llms)) problems.push("llms.txt does not start with a title and a summary");
  for (const [, href] of llms.matchAll(/\]\(([^)]*)\)/g)) if (parse(href) && !exists(href)) problems.push(`llms.txt links to ${href}, which does not exist`);
  return problems;
}
