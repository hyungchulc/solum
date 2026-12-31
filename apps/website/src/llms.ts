import { dict, type Locale } from "./i18n";
import { OWNER_GITHUB } from "./site.config.mjs";
import { DOC_PAGES, docPath, pageUrl, PAGE_PATHS, type PagePath } from "./sitePages";

// A short, factual summary for AI assistants and agents (#176), in the form of https://llmstxt.org.
// It repeats the site's own sentences. A fact is changed in src/i18n, never here.
const describe = (locale: Locale, path: PagePath): [title: string, description: string] => {
  const t = dict(locale);
  if (path === "/docs/") return [t.docs.indexTitle, t.docs.indexDescription];
  if (path === "/changelog/") return [t.changelog.title, t.changelog.description];
  if (path.startsWith("/docs/")) {
    const page = DOC_PAGES.find((p) => docPath(p) === path);
    if (page) {
      const guide = t.docs.pages[page];
      return [guide.title, guide.description];
    }
  }
  const pages: Record<string, [string, string]> = {
    "/": [t.about.title, t.about.pageNote],
    "/faq/": [t.meta.faqTitle, t.meta.faqDescription],
    "/compare/": [t.meta.compareTitle, t.meta.compareDescription],
    "/privacy/": [t.meta.privacyTitle, t.meta.privacyDescription],
    "/license/": [t.meta.licenseTitle, t.meta.licenseDescription],
  };
  return pages[path]!;
};
const links = (locale: Locale) =>
  PAGE_PATHS.map((path) => {
    const [title, description] = describe(locale, path);
    return `- [${title}](${pageUrl(locale, path)}): ${description}`;
  }).join("\n");

export function llmsTxt(): string {
  const { about, faq } = dict("en");
  return `# Solum

> ${about.definition}

${about.status}

${about.license} Company licenses: ${OWNER_GITHUB}

${faq.items.map(({ q, a }) => `### ${q}\n\n${a.join("\n\n")}`).join("\n\n")}

## Pages

${links("en")}

## Pages in Korean

${links("ko")}
`;
}
