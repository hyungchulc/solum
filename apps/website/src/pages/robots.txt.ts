import type { APIRoute } from "astro";
import { robotsTxt } from "../crawlers";

// Which crawlers may read the site is set in src/crawlers.ts.
export const GET: APIRoute = () => new Response(robotsTxt(), { headers: { "content-type": "text/plain; charset=utf-8" } });
