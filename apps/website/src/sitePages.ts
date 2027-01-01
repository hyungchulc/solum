import { localePath, locales, type Locale } from "./i18n";
import { SITE_URL } from "./site.config.mjs";

// Every page that should be found, without the locale. The sitemap and llms.txt read this list,
// and scripts/check-build.mjs fails when a built page is missing from the sitemap.
export const PAGE_PATHS = [
  "/",
  "/faq/",
  "/compare/",
  "/privacy/",
  "/license/",
  "/docs/",
  "/docs/install/",
  "/docs/connect-cli/",
  "/docs/memory/",
  "/docs/backups/",
  "/docs/updates/",
  "/docs/privacy/",
  "/docs/collect/",
  "/changelog/",
] as const;
export type PagePath = (typeof PAGE_PATHS)[number];

// The guides under /docs/, in the order the sidebar and the pager show them.
export const DOC_PAGES = ["install", "connect-cli", "memory", "backups", "updates", "privacy", "collect"] as const;
export type DocPage = (typeof DOC_PAGES)[number];
export const docPath = (page: DocPage): PagePath => `/docs/${page}/` as PagePath;

export const pageUrl = (locale: Locale, path: PagePath = "/") => new URL(localePath(locale, path), SITE_URL).href;

export function sitemapXml(): string {
  const urls = PAGE_PATHS.flatMap((path) => {
    const alts = [...locales.map((l) => [l, pageUrl(l, path)]), ["x-default", pageUrl("en", path)]]
      .map(([lang, href]) => `<xhtml:link rel="alternate" hreflang="${lang}" href="${href}"/>`)
      .join("");
    return locales.map((l) => `  <url><loc>${pageUrl(l, path)}</loc>${alts}</url>`);
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls.join("\n")}\n</urlset>\n`;
}
