// schema.org data for the pages. Every sentence in it is taken from the texts that the page shows
// (scripts/check-html.mjs fails the build when one is not on the page), so the two cannot drift apart.
// There is no rating, review, version or download link here because Solum has none yet.
import { dict, type Locale } from "./i18n";
import { OWNER_GITHUB, SITE_NAME, SITE_URL } from "./site.config.mjs";
import { pageUrl, type PagePath } from "./sitePages";

const CONTEXT = "https://schema.org";
const ORGANIZATION = `${SITE_URL}/#organization`;
const SOFTWARE = `${SITE_URL}/#software`;

export const organization = () => ({
  "@context": CONTEXT,
  "@type": "Organization",
  "@id": ORGANIZATION,
  name: SITE_NAME,
  url: `${SITE_URL}/`,
  logo: `${SITE_URL}/favicon.svg`,
  sameAs: [OWNER_GITHUB],
});

export function software(locale: Locale) {
  const t = dict(locale);
  return {
    "@context": CONTEXT,
    "@type": "SoftwareApplication",
    "@id": SOFTWARE,
    name: SITE_NAME,
    description: t.about.definition,
    creativeWorkStatus: t.about.status,
    url: pageUrl(locale),
    applicationCategory: "ProductivityApplication",
    operatingSystem: "macOS",
    publisher: { "@id": ORGANIZATION },
    inLanguage: ["en", "ko", "ja"],
    image: `${SITE_URL}/og-${locale}.png`,
    license: `${SITE_URL}/license.txt`,
  };
}

export const faqPage = (locale: Locale) => ({
  "@context": CONTEXT,
  "@type": "FAQPage",
  inLanguage: locale,
  about: { "@id": SOFTWARE },
  mainEntity: dict(locale).faq.items.map(({ q, a }) => ({
    "@type": "Question",
    name: q,
    acceptedAnswer: { "@type": "Answer", text: a.join(" ") },
  })),
});

export const breadcrumbTrail = (locale: Locale, trail: [PagePath, string][]) => ({
  "@context": CONTEXT,
  "@type": "BreadcrumbList",
  itemListElement: [
    { "@type": "ListItem", position: 1, name: SITE_NAME, item: pageUrl(locale) },
    ...trail.map(([path, title], i) => ({
      "@type": "ListItem",
      position: i + 2,
      name: title,
      item: pageUrl(locale, path),
    })),
  ],
});

export const breadcrumb = (locale: Locale, path: PagePath, title: string) => breadcrumbTrail(locale, [[path, title]]);
