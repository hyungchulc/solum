// Sends first-time visitors of the English home page to the Korean home page
// when their browser prefers Korean. A language picked with the switcher is
// remembered in the solum_lang cookie and always wins. Only "/" is redirected,
// so shared links to /privacy/, /license/ or /ko/... open as written.

const COOKIE = "solum_lang";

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

export const onRequest: PagesFunction = async (context) => {
  const { request } = context;
  const url = new URL(request.url);
  if ((request.method === "GET" || request.method === "HEAD") && (url.pathname === "/" || url.pathname === "/index.html")) {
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
    const response = await context.next();
    const copy = new Response(response.body, response);
    copy.headers.append("vary", "Accept-Language, Cookie");
    return copy;
  }
  return context.next();
};
