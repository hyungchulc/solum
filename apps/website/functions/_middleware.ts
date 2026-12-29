// Sends first-time visitors of the English home page to the Korean home page
// when their browser prefers Korean. A language picked with the switcher is
// remembered in the solum_lang cookie and always wins. Only "/" is redirected,
// so shared links to /privacy/, /license/ or /ko/... open as written.
//
// A/B tests: on the two home pages the middleware assigns a variant (sticky in
// the first-party solum_ab cookie), swaps the marked copy server-side so there
// is no flicker, and counts one exposure per new assignment. Crawlers always
// get the control copy. See functions/_lib/ab.config.ts.

import { AB_COOKIE, AB_COOKIE_MAX_AGE, HERO_EXPERIMENT, type AbLocale } from "./_lib/ab.config";
import { assign, cookieValue, pageAttributes, slotHtml, variantCopy, EXPOSURE_UPSERT } from "./_lib/ab";

const COOKIE = "solum_lang";

interface MwEnv {
  DB?: D1Database;
}

function cookieLang(header: string | null): "en" | "ko" | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [name, value] = part.trim().split("=");
    if (name === COOKIE && (value === "en" || value === "ko")) return value;
  }
  return null;
}

/** Picks en or ko from Accept-Language by quality, English wins ties and unknown languages. */
export function preferredLang(header: string | null): "en" | "ko" {
  if (!header) return "en";
  let best: { lang: "en" | "ko"; q: number } | null = null;
  for (const part of header.split(",")) {
    const [tagRaw, ...params] = part.trim().split(";");
    const tag = tagRaw.toLowerCase();
    const qParam = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    const q = qParam ? Number(qParam.slice(2)) : 1;
    if (!Number.isFinite(q) || q <= 0) continue;
    let lang: "en" | "ko" | null = null;
    if (tag === "ko" || tag.startsWith("ko-")) lang = "ko";
    else if (tag === "en" || tag.startsWith("en-")) lang = "en";
    if (!lang) continue;
    if (!best || q > best.q) best = { lang, q };
  }
  return best?.lang ?? "en";
}

const HOME_PATHS = new Set(["/", "/index.html", "/ko", "/ko/", "/ko/index.html"]);

class SlotSwap {
  constructor(private html: string) {}
  element(el: Element) {
    el.setInnerContent(this.html, { html: true });
  }
}

class AttrSet {
  constructor(private attrs: Record<string, string>) {}
  element(el: Element) {
    for (const [name, value] of Object.entries(this.attrs)) el.setAttribute(name, value);
  }
}

async function withExperiment(context: EventContext<MwEnv, string, Record<string, unknown>>, locale: AbLocale): Promise<Response> {
  const { request } = context;
  // Only a GET shows a page to the visitor. A HEAD must not draw a variant or
  // store the cookie: that would skip the exposure its later GET should count.
  if (request.method !== "GET") return context.next();
  const url = new URL(request.url);
  const exp = HERO_EXPERIMENT;
  const a = assign(exp, { url, cookie: request.headers.get("cookie"), userAgent: request.headers.get("user-agent") });
  const response = await context.next();
  const type = response.headers.get("content-type") || "";
  if (!type.includes("text/html")) return response;

  const copy = variantCopy(exp, a.variant, locale);
  // data-ab says which variant was shown; data-ab-preview marks a ?v= preview,
  // which the waitlist form reports back so a preview sign-up is not attributed.
  let rewriter = new HTMLRewriter().on("html", new AttrSet(pageAttributes(exp, a)));
  for (const [slot, value] of Object.entries(copy)) {
    rewriter = rewriter.on(`[data-ab="${slot.replace(/"/g, "")}"]`, new SlotSwap(slotHtml(value)));
  }
  const out = rewriter.transform(response);
  const headers = new Headers(out.headers);
  headers.append("vary", "Cookie");
  // The same URL can show different variants, so shared caches must not reuse one visitor's page.
  headers.set("cache-control", "private, no-cache");
  if (a.setCookie) {
    const secure = url.protocol === "https:" ? "; Secure" : "";
    headers.append(
      "set-cookie",
      `${AB_COOKIE}=${cookieValue(exp, a.variant)}; Path=/; Max-Age=${AB_COOKIE_MAX_AGE}; SameSite=Lax; HttpOnly${secure}`,
    );
  }
  if (a.fresh && context.env?.DB) {
    const day = new Date().toISOString().slice(0, 10);
    const write = context.env.DB.prepare(EXPOSURE_UPSERT).bind(exp.id, a.variant, locale, day).run().catch(() => undefined);
    context.waitUntil(write);
  }
  return new Response(out.body, { status: out.status, statusText: out.statusText, headers });
}

export const onRequest: PagesFunction<MwEnv> = async (context) => {
  const { request } = context;
  const url = new URL(request.url);
  const isRead = request.method === "GET" || request.method === "HEAD";
  if (isRead && (url.pathname === "/" || url.pathname === "/index.html")) {
    const chosen = cookieLang(request.headers.get("cookie"));
    const lang = chosen ?? preferredLang(request.headers.get("accept-language"));
    if (lang === "ko") {
      const target = new URL("/ko/", url);
      target.search = url.search;
      return new Response(null, {
        status: 302,
        headers: { location: target.toString(), vary: "Accept-Language, Cookie", "cache-control": "no-store" },
      });
    }
    const response = await withExperiment(context, "en");
    response.headers.append("vary", "Accept-Language");
    return response;
  }
  if (isRead && HOME_PATHS.has(url.pathname)) {
    return withExperiment(context, "ko");
  }
  return context.next();
};
