import type { APIRoute } from "astro";
import { SITE_URL } from "../site.config.mjs";

// All crawlers, including AI assistants' crawlers, may read the public pages.
// Which AI crawlers to allow is still an open question on #176; change here.
export const GET: APIRoute = () =>
  new Response(`User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${SITE_URL}/sitemap.xml\n`, {
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
