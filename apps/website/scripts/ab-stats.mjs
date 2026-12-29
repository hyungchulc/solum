#!/usr/bin/env node
// Prints A/B results per variant: exposures, waitlist sign-ups and conversion.
// Admin only in practice: it runs through wrangler, which needs the Cloudflare login.
//
//   node scripts/ab-stats.mjs            local D1 (.wrangler/state)
//   node scripts/ab-stats.mjs --remote   production D1
import { execFileSync } from "node:child_process";

const remote = process.argv.includes("--remote");
const experiment = "hero";
const variants = ["a", "b"];
// Same query as statsSql() in functions/_lib/ab.ts, which the tests cover.
const sql = `WITH variants(variant) AS (VALUES ${variants.map((v) => `('${v}')`).join(", ")}),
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
const args = ["wrangler", "d1", "execute", "solum-website", remote ? "--remote" : "--local", "--json", "--command", sql];
if (!remote) args.push("--persist-to", ".wrangler/state");
const out = execFileSync("pnpm", ["exec", ...args], { encoding: "utf8" });
const parsed = JSON.parse(out);
const rows = (Array.isArray(parsed) ? parsed[0]?.results : parsed?.results) ?? [];

const pad = (v, n) => String(v).padStart(n);
console.log("experiment " + experiment + " (" + (remote ? "remote" : "local") + ")");
console.log("variant  exposures  signups  conversion");
for (const r of rows) {
  const conv = r.conversion_pct === null || r.conversion_pct === undefined ? "-" : Number(r.conversion_pct).toFixed(2) + "%";
  console.log(pad(r.variant, 7) + "  " + pad(r.exposures, 9) + "  " + pad(r.signups, 7) + "  " + pad(conv, 10));
}
