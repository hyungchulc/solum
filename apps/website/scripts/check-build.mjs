// Fails the build if the static output is missing files, has broken links or structured data,
// or leaks wording that must not appear on the public site (Solum is not open source).
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { SITE_URL } from "../src/site.config.mjs";
import { siteProblems } from "./check-html.mjs";

const dist = new URL("../dist/", import.meta.url).pathname;
const required = [
  ...["", "faq/", "compare/", "privacy/", "license/", "changelog/", "docs/", "docs/install/", "docs/connect-cli/", "docs/memory/", "docs/backups/", "docs/updates/", "docs/privacy/", "docs/collect/"].flatMap((p) => [
    `${p}index.html`,
    `ko/${p}index.html`,
  ]),
  "404.html",
  "robots.txt",
  "sitemap.xml",
  "llms.txt",
  "og-en.png",
  "og-ko.png",
  "_headers",
];

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const files = new Map(walk(dist).map((p) => [p.slice(dist.length), /\.(html|txt|xml)$/.test(p) ? readFileSync(p, "utf8") : ""]));
const problems = [...required.filter((f) => !files.has(f)).map((f) => `missing ${f}`), ...siteProblems(files, SITE_URL)];

if (problems.length) {
  console.error("check-build failed:\n- " + problems.join("\n- "));
  process.exit(1);
}
console.log("check-build: ok");
