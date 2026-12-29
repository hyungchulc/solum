import type { APIRoute } from "astro";
import { SITE_URL } from "../site.config.mjs";

const paths = ["/", "/privacy/", "/license/"];

export const GET: APIRoute = () => {
  const urls = paths
    .flatMap((p) => {
      const en = `${SITE_URL}${p}`;
      const ko = `${SITE_URL}/ko${p}`;
      const alts = `<xhtml:link rel="alternate" hreflang="en" href="${en}"/><xhtml:link rel="alternate" hreflang="ko" href="${ko}"/><xhtml:link rel="alternate" hreflang="x-default" href="${en}"/>`;
      return [en, ko].map((loc) => `  <url><loc>${loc}</loc>${alts}</url>`);
    })
    .join("\n");
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls}\n</urlset>\n`;
  return new Response(xml, { headers: { "content-type": "application/xml; charset=utf-8" } });
};
