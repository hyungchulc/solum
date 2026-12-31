import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { jsonLdProblems, openSourceClaims, siteProblems, visibleText } from "../scripts/check-html.mjs";
import { COMPARE_CHECKED, COMPARE_SOURCES } from "../src/compareSources";
import { CRAWLERS, robotsTxt } from "../src/crawlers";
import { dict, localePath, locales, type Locale } from "../src/i18n";
import { llmsTxt } from "../src/llms";
import { breadcrumb, breadcrumbTrail, faqPage, organization, software } from "../src/schema";
import { SITE_URL } from "../src/site.config.mjs";
import { DOC_PAGES, docPath, PAGE_PATHS, pageUrl, sitemapXml, type PagePath } from "../src/sitePages";

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&#34;").replace(/'/g, "&#39;").replace(/</g, "&lt;");
/** A page as the build writes it: escaped text, a no-break space before the last word, one h1. */
function page(locale: Locale, path: PagePath, title: string, texts: string[], jsonLd: object[]) {
  const tied = (s: string) => escape(s).replace(/\s+(\S+)$/, "&nbsp;$1");
  return `<!doctype html><html lang="${locale}"><head><title>${escape(title)}</title><link rel="canonical" href="${pageUrl(locale, path)}">${jsonLd
    .map((o) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`)
    .join("")}</head><body><main id="main"><h1>${escape(title)}</h1>${texts.map((x) => `<p>${tied(x)}</p>`).join("")}<a href="${localePath(locale, "/faq/")}#what">x</a></main></body></html>`;
}
function site() {
  const files = new Map<string, string>([["robots.txt", robotsTxt()], ["sitemap.xml", sitemapXml()], ["llms.txt", llmsTxt()], ["license.txt", ""]]);
  for (const locale of locales) {
    const t = dict(locale);
    const put = (path: PagePath, title: string, texts: string[], jsonLd: object[]) =>
      files.set(`${localePath(locale, path).slice(1)}index.html`, page(locale, path, title, texts, jsonLd));
    put("/", t.about.title, [t.about.definition, t.about.status, t.about.license], [organization(), software(locale)]);
    put("/compare/", t.meta.compareTitle, [t.compare.lead], [breadcrumb(locale, "/compare/", t.meta.compareTitle)]);
    put("/privacy/", t.meta.privacyTitle, [], [breadcrumb(locale, "/privacy/", t.meta.privacyTitle)]);
    put("/license/", t.meta.licenseTitle, [], [breadcrumb(locale, "/license/", t.meta.licenseTitle)]);
    put("/faq/", t.meta.faqTitle, t.faq.items.flatMap((i) => [i.q, ...i.a]), [faqPage(locale), breadcrumb(locale, "/faq/", t.meta.faqTitle)]);
    put("/docs/", t.docs.indexTitle, [t.docs.indexLead], [breadcrumbTrail(locale, [["/docs/", t.docs.navTitle]])]);
    for (const page of DOC_PAGES) {
      const guidePath = docPath(page);
      const guide = t.docs.pages[page];
      put(guidePath, guide.title, [guide.lead], [breadcrumbTrail(locale, [["/docs/", t.docs.navTitle], [guidePath, guide.title]])]);
    }
    put("/changelog/", t.changelog.title, [t.changelog.lead], [breadcrumb(locale, "/changelog/", t.changelog.title)]);
    const faq = `${localePath(locale, "/faq/").slice(1)}index.html`;
    files.set(faq, files.get(faq)!.replace("<h1>", '<h1 id="what">'));
  }
  return files;
}
const FAQ = "faq/index.html";
const broken = (file: string, change: (text: string) => string) => {
  const files = site();
  files.set(file, change(files.get(file)!));
  return siteProblems(files, SITE_URL);
};

describe("the check of the built site", () => {
  it("accepts the pages, the structured data, the sitemap, robots.txt and llms.txt together", () => {
    expect(siteProblems(site(), SITE_URL)).toEqual([]);
  });

  it("finds an answer in the structured data that the page does not show", () => {
    const said = dict("en").faq.items[1].q;
    expect(broken(FAQ, (s) => s.replace(`<p>${said.replace(/ (\S+)$/, "&nbsp;$1")}</p>`, "<p>Something else</p>")).join()).toContain(said);
  });

  it("finds a rating, a version and a download that do not exist", () => {
    const html = (extra: object) => `<script type="application/ld+json">${JSON.stringify({ ...organization(), ...extra })}</script>`;
    for (const key of ["aggregateRating", "review", "softwareVersion", "downloadUrl"]) {
      expect(jsonLdProblems(html({ [key]: "5" }), () => true)).toEqual([`Organization has ${key}, which Solum does not have yet`]);
    }
  });

  it("finds broken structured data", () => {
    expect(jsonLdProblems('<script type="application/ld+json">{"@type":</script>', () => true)[0]).toContain("does not parse");
    expect(broken(FAQ, (s) => s.replace('"position":2', '"position":3')).join()).toContain("position 3 should be 2");
    expect(broken(FAQ, (s) => s.replace(`"item":"${SITE_URL}/faq/"`, `"item":"${SITE_URL}/questions/"`)).join()).toContain("/questions/, which does not exist");
  });

  it("finds a dead link, a missing place on a page, a second h1 and a foreign canonical address", () => {
    expect(broken(FAQ, (s) => s.replace('href="/faq/#what"', 'href="/help/"'))).toEqual([`${FAQ}: links to /help/, which does not exist`]);
    expect(broken(FAQ, (s) => s.replace('href="/faq/#what"', 'href="#gone"'))).toEqual([`${FAQ}: links to #gone, which has no such place`]);
    expect(broken(FAQ, (s) => s.replace("</main>", "<h1>Again</h1></main>"))).toEqual([`${FAQ}: has 2 h1 headings instead of one`]);
    expect(broken(FAQ, (s) => s.replace(`rel="canonical" href="${SITE_URL}/faq/"`, `rel="canonical" href="${SITE_URL}/"`))).toEqual([`${FAQ}: its canonical address is not its own`]);
  });

  it("holds the sitemap and the pages to each other", () => {
    const files = site();
    files.set("new/index.html", files.get("privacy/index.html")!.replace("/privacy/\">", "/new/\">"));
    files.delete("ko/license/index.html");
    const problems = siteProblems(files, SITE_URL);
    expect(problems).toContain("new/index.html: missing in sitemap.xml");
    expect(problems).toContain(`sitemap.xml lists ${SITE_URL}/ko/license/, which does not exist`);
    expect(problems).toContain(`llms.txt links to ${SITE_URL}/ko/license/, which does not exist`);
  });

  it("finds every claim of being open source, also after a sentence that denies it", () => {
    expect(openSourceClaims("Is Solum open source? No, it is not open source. Solum은 오픈 소스인가요? 오픈 소스가 아니에요.")).toEqual([]);
    expect(openSourceClaims("It is not open source. The open-source workspace.")).toHaveLength(1);
    expect(openSourceClaims("Solum은 오픈소스예요.")).toHaveLength(1);
    expect(broken("llms.txt", (s) => `${s}\nAn open source app.\n`)).toHaveLength(1);
  });

  it("reads a page as a reader does", () => {
    expect(visibleText("<head><title>no</title></head><header>Top</header><p>A&nbsp;&amp;&#39;b&#39;</p><script>no</script>")).toBe("Top A &'b'");
  });
});

describe("robots.txt", () => {
  it("lets everyone read the pages but not the endpoints", () => {
    expect(robotsTxt()).toBe(`User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${SITE_URL}/sitemap.xml\n`);
  });

  it("turns away exactly the crawlers that the list says", () => {
    const list = CRAWLERS.map((c) => ({ ...c, allow: c.use !== "training" }));
    const group = robotsTxt(list).split("\n\n")[1].split("\n");
    expect(group.at(-1)).toBe("Disallow: /");
    expect(group.slice(0, -1)).toEqual(CRAWLERS.filter((c) => c.use === "training").map((c) => `User-agent: ${c.agent}`));
  });

  it("names each crawler once", () => {
    expect(new Set(CRAWLERS.map((c) => c.agent.toLowerCase())).size).toBe(CRAWLERS.length);
  });
});

describe("the texts", () => {
  it("have a page for every address, in both languages", () => {
    for (const path of PAGE_PATHS) {
      const name = path === "/" ? "index" : path.slice(1, -1);
      for (const dir of ["", "ko/"]) {
        const flat = existsSync(new URL(`../src/pages/${dir}${name}.astro`, import.meta.url));
        const nested = existsSync(new URL(`../src/pages/${dir}${name}/index.astro`, import.meta.url));
        expect(flat || nested, dir + name).toBe(true);
      }
    }
  });

  it("say the same number of things in both languages", () => {
    const shape = (l: Locale) => {
      const { faq, compare } = dict(l);
      return { faq: faq.items.map((i) => [i.id, i.a.length, i.links.map(([, href]) => href)]), rows: compare.rows.map((r) => r.length), choices: compare.choices.length };
    };
    expect(shape("ko")).toEqual(shape("en"));
    expect(shape("en").rows.every((n) => n === 4)).toBe(true);
  });

  it("start the answers with the same definition that the home page shows", () => {
    for (const l of locales) expect(dict(l).faq.items[0].a[0]).toBe(dict(l).about.definition);
  });

  it("name the day of the check and only the products' own pages as sources", () => {
    const day = new Date(`${COMPARE_CHECKED}T12:00:00Z`);
    expect(dict("en").compare.checked).toContain(day.toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" }));
    expect(dict("ko").compare.checked).toContain(day.toLocaleDateString("ko-KR", { dateStyle: "long", timeZone: "UTC" }));
    for (const s of COMPARE_SOURCES) expect(new URL(s.url).hostname).toBe(s.product === "Notion" ? "www.notion.com" : "obsidian.md");
  });

  it("put every question, the license and the missing download into llms.txt", () => {
    const text = llmsTxt();
    for (const { q, a } of dict("en").faq.items) for (const s of [q, ...a]) expect(text).toContain(s);
    expect(text).toContain("There is no public download");
    expect(text).toContain(dict("en").about.license);
  });
});
