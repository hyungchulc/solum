import { dict, type Locale } from "./i18n";
import { OWNER_GITHUB } from "./site.config.mjs";
import { pageUrl, PAGE_PATHS, type PagePath } from "./sitePages";

// A short, factual summary for AI assistants and agents (#176), in the form of https://llmstxt.org.
// It repeats the site's own sentences. A fact is changed in src/i18n, never here.
const describe = (locale: Locale, path: PagePath): [title: string, description: string] => {
  const { about, meta } = dict(locale);
  return {
    "/": [about.title, about.pageNote] as [string, string],
    "/faq/": [meta.faqTitle, meta.faqDescription] as [string, string],
    "/compare/": [meta.compareTitle, meta.compareDescription] as [string, string],
    "/privacy/": [meta.privacyTitle, meta.privacyDescription] as [string, string],
    "/license/": [meta.licenseTitle, meta.licenseDescription] as [string, string],
  }[path];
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
