// Fails the build if the static output is missing pages or leaks wording that
// must not appear on the public site (Solum is not open source).
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const dist = new URL("../dist/", import.meta.url).pathname;
const required = [
  "index.html",
  "ko/index.html",
  "privacy/index.html",
  "ko/privacy/index.html",
  "license/index.html",
  "ko/license/index.html",
  "404.html",
  "robots.txt",
  "sitemap.xml",
  "llms.txt",
  "og-en.png",
  "og-ko.png",
  "_headers",
];
const problems = [];
for (const f of required) if (!existsSync(join(dist, f))) problems.push(`missing ${f}`);

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const banned = [/open[- ]source/i, /오픈 ?소스/];
for (const file of walk(dist).filter((f) => /\.(html|txt|xml)$/.test(f))) {
  const text = readFileSync(file, "utf8");
  for (const re of banned) {
    const m = text.match(re);
    if (!m) continue;
    // Allowed only in the sentence that says Solum is not open source.
    const idx = text.indexOf(m[0]);
    const around = text.slice(Math.max(0, idx - 40), idx + 40);
    const allowed = /(not open source|오픈 소스가 아닙니다|Is Solum open source\?|Solum은 오픈 소스인가요\?)/i.test(around);
    if (!allowed) {
      problems.push(`${file.replace(dist, "")} says "${m[0]}": ...${around}...`);
    }
  }
  if (file.endsWith(".html")) {
    if (!/<html lang="(en|ko)"/.test(text)) problems.push(`${file} has no html lang`);
    if (/<script[^>]+src="https?:\/\/(?!challenges\.cloudflare\.com)/.test(text)) problems.push(`${file} loads a third-party script`);
  }
}
const sitemap = existsSync(join(dist, "sitemap.xml")) ? readFileSync(join(dist, "sitemap.xml"), "utf8") : "";
if ((sitemap.match(/<loc>/g) || []).length !== 6) problems.push("sitemap should list 6 URLs");

if (problems.length) {
  console.error("check-build failed:\n- " + problems.join("\n- "));
  process.exit(1);
}
console.log("check-build: ok");
