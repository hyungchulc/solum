// Assignment rules for the site's A/B tests. Pure functions, unit tested.
//
// Stickiness: the first visit draws a variant by weight and stores only
// "<experiment>.<variant>" in a first-party, HttpOnly cookie. Later visits read
// it back, so the choice is deterministic for that browser. No visitor id, no
// IP and no third-party script are involved.

import {
  AB_COOKIE,
  AB_QUERY_PARAM,
  controlId,
  variantIds,
  type AbExperiment,
  type AbLocale,
  type SlotValue,
} from "./ab.config";

export interface Assignment {
  variant: string;
  /** True when the visitor had no valid assignment yet and got a new one. */
  fresh: boolean;
  /** True when ?v= forced the variant for a preview. Previews are not counted. */
  preview: boolean;
  /** True when the response should store the assignment cookie. */
  setCookie: boolean;
}

export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return null;
}

export function storedVariant(cookieHeader: string | null, exp: AbExperiment): string | null {
  const raw = readCookie(cookieHeader, AB_COOKIE);
  if (!raw) return null;
  const dot = raw.indexOf(".");
  if (dot < 0 || raw.slice(0, dot) !== exp.id) return null;
  const variant = raw.slice(dot + 1);
  return variantIds(exp).includes(variant) ? variant : null;
}

export function cookieValue(exp: AbExperiment, variant: string): string {
  return `${exp.id}.${variant}`;
}

/** Picks a variant by weight. `random` returns a number in [0, 1). */
export function drawVariant(exp: AbExperiment, random: () => number = Math.random): string {
  const total = exp.variants.reduce((sum, v) => sum + Math.max(0, v.weight), 0);
  if (total <= 0) return controlId(exp);
  let r = random() * total;
  for (const v of exp.variants) {
    r -= Math.max(0, v.weight);
    if (r < 0) return v.id;
  }
  return exp.variants[exp.variants.length - 1].id;
}

export function overrideVariant(url: URL, exp: AbExperiment): string | null {
  const raw = url.searchParams.get(AB_QUERY_PARAM);
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  return variantIds(exp).includes(v) ? v : null;
}

const BOT_RE =
  /bot|crawl|spider|slurp|preview|facebookexternalhit|embedly|quora link|pinterest|vkshare|whatsapp|telegram|skypeuripreview|developers\.google|lighthouse|headlesschrome|chrome-lighthouse|bingpreview|mediapartners|feedfetcher|curl|wget|python-requests|go-http-client|axios|node-fetch/i;

export function isCrawler(userAgent: string | null): boolean {
  if (!userAgent) return true;
  return BOT_RE.test(userAgent);
}

export function assign(
  exp: AbExperiment,
  input: { url: URL; cookie: string | null; userAgent: string | null },
  random: () => number = Math.random,
): Assignment {
  const control = controlId(exp);
  if (!exp.enabled || isCrawler(input.userAgent)) {
    return { variant: control, fresh: false, preview: false, setCookie: false };
  }
  const override = overrideVariant(input.url, exp);
  if (override) return { variant: override, fresh: false, preview: true, setCookie: false };
  const stored = storedVariant(input.cookie, exp);
  if (stored) return { variant: stored, fresh: false, preview: false, setCookie: false };
  return { variant: drawVariant(exp, random), fresh: true, preview: false, setCookie: true };
}

/** Attributes the middleware puts on <html> so the page and forms know what was shown. */
export function pageAttributes(exp: AbExperiment, assignment: Assignment): Record<string, string> {
  return {
    "data-ab": `${exp.id}.${assignment.variant}`,
    "data-ab-preview": assignment.preview ? "1" : "0",
  };
}

export function variantCopy(exp: AbExperiment, variant: string, locale: AbLocale): Record<string, SlotValue> {
  return exp.variants.find((v) => v.id === variant)?.copy[locale] ?? {};
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** HTML for a slot value, matching the phrase markup the hero lead uses. */
export function slotHtml(value: SlotValue): string {
  if (typeof value === "string") {
    return value
      .split("\n")
      .map((line) => `<span class="lead-line">${escapeHtml(line)}</span>`)
      .join("");
  }
  return value.map((phrase) => `<span class="nb">${escapeHtml(phrase)}</span>`).join(" ");
}

export const EXPOSURE_UPSERT = `INSERT INTO ab_exposures (experiment, variant, locale, day, count)
  VALUES (?1, ?2, ?3, ?4, 1)
  ON CONFLICT(experiment, variant, locale, day) DO UPDATE SET count = count + 1`;

export function statsSql(exp: AbExperiment): string {
  const ids = variantIds(exp)
    .map((id) => `('${id.replace(/'/g, "''")}')`)
    .join(", ");
  const experiment = exp.id.replace(/'/g, "''");
  return `WITH variants(variant) AS (VALUES ${ids}),
exposures AS (
  SELECT variant, SUM(count) AS exposures FROM ab_exposures WHERE experiment = '${experiment}' GROUP BY variant
),
signups AS (
  SELECT ab_variant AS variant, COUNT(*) AS signups FROM waitlist
  WHERE ab_experiment = '${experiment}' AND ab_variant IS NOT NULL GROUP BY ab_variant
)
SELECT variants.variant AS variant,
  COALESCE(exposures.exposures, 0) AS exposures,
  COALESCE(signups.signups, 0) AS signups,
  CASE WHEN COALESCE(exposures.exposures, 0) = 0 THEN NULL
       ELSE ROUND(100.0 * COALESCE(signups.signups, 0) / exposures.exposures, 2) END AS conversion_pct
FROM variants
LEFT JOIN exposures ON exposures.variant = variants.variant
LEFT JOIN signups ON signups.variant = variants.variant
ORDER BY variants.variant`;
}
