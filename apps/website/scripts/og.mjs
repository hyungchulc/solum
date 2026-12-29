// Renders public/og-en.png and public/og-ko.png (1200x630) with headless Chrome.
// Run: node scripts/og.mjs   (needs google-chrome or chromium on PATH)
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const chrome = process.env.CHROME || "google-chrome";
const fonts = resolve("public/fonts");
const copy = {
  en: { a: "One memory.", b: "Every agent reads from it.", k: "A local-first desktop workspace for macOS" },
  ko: { a: "메모리는 하나.", b: "에이전트는 모두<br>거기서 읽습니다.", k: "macOS용 로컬 우선 데스크톱 작업 공간" },
};
const trees = [
  [760, 250, 150, 62],
  [930, 330, 128, 56],
  [700, 410, 104, 48],
  [960, 490, 86, 42],
  [830, 560, 66, 34],
];
function pine(x, base, h, w) {
  const top = base - h, t1 = top + h * 0.38, t2 = top + h * 0.7;
  return `M${x} ${top} C${x - w * 0.25} ${top + h * 0.18}, ${x - w * 0.55} ${t1 - 4}, ${x - w * 0.62} ${t1} C${x - w * 0.4} ${t1 + 2}, ${x - w * 0.8} ${t2 - 5}, ${x - w * 0.95} ${t2} C${x - w * 0.6} ${t2 + 2}, ${x - w * 1.05} ${base - 4}, ${x - w * 1.1} ${base} C${x - w * 0.4} ${base + 2.5}, ${x + w * 0.45} ${base - 1.5}, ${x + w * 1.08} ${base + 1} C${x + w * 1.0} ${base - 5}, ${x + w * 0.62} ${t2 + 1}, ${x + w * 0.92} ${t2 - 1} C${x + w * 0.75} ${t2 - 6}, ${x + w * 0.42} ${t1 + 1}, ${x + w * 0.6} ${t1 - 1} C${x + w * 0.5} ${t1 - 5}, ${x + w * 0.22} ${top + h * 0.16}, ${x} ${top} Z`;
}
const dir = mkdtempSync(join(tmpdir(), "solum-og-"));
for (const [lang, c] of Object.entries(copy)) {
  const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><style>
@font-face{font-family:Inter;src:url(file://${fonts}/InterVariable.woff2);font-weight:100 900}
@font-face{font-family:Pretendard;src:url(file://${resolve("fonts-src")}/PretendardVariable.woff2);font-weight:45 920}
html,body{margin:0;width:1200px;height:630px;background:#faf9f6;color:#1a1918;font-family:Inter,Pretendard,sans-serif;overflow:hidden}
.k{position:absolute;left:80px;top:84px;font-size:22px;color:rgba(26,25,24,.64);display:flex;align-items:center;gap:12px}
.k i{width:9px;height:9px;border-radius:50%;background:#3f6b4a;display:inline-block}
h1{position:absolute;left:80px;top:150px;margin:0;font-size:${lang === "ko" ? 60 : 82}px;line-height:1.04;letter-spacing:-.045em;font-weight:640;width:600px}
h1 span{display:block}h1 .b{color:rgba(26,25,24,.6)}
.brand{position:absolute;left:80px;bottom:64px;display:flex;align-items:center;gap:12px;font-size:28px;font-weight:620;letter-spacing:-.02em}
svg.art{position:absolute;inset:0}
</style></head><body>
<svg class="art" width="1200" height="630" viewBox="0 0 1200 630">
${trees.map(([x, b]) => `<path d="M660 ${b + 3} H1140" stroke="#1a1918" stroke-opacity=".35" stroke-width="1.5"/>`).join("")}
${trees.map(([x, b, h, w], i) => `<path d="${pine(x, b, h, w)}" fill="#3f6b4a" fill-opacity="${0.16 + i * 0.03}" stroke="#1a1918" stroke-width="2.2" stroke-linejoin="round"/><path d="M${x} ${b} l0.5 12" stroke="#1a1918" stroke-width="2.4" stroke-linecap="round"/>`).join("")}
</svg>
<div class="k"><i></i>${c.k}</div>
<h1><span>${c.a}</span><span class="b">${c.b}</span></h1>
<div class="brand"><svg width="30" height="30" viewBox="0 0 32 32" fill="none"><path d="M16 2 29 9.5 16 17 3 9.5 16 2Z" fill="#1a1918"/><path d="m3 16 13 7.5L29 16M3 22.5 16 30l13-7.5" stroke="#1a1918" stroke-width="3" stroke-linejoin="round"/></svg>Solum</div>
</body></html>`;
  const file = join(dir, `${lang}.html`);
  writeFileSync(file, html);
  const out = resolve(`public/og-${lang}.png`);
  execFileSync(chrome, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--allow-file-access-from-files", "--window-size=1200,630", `--screenshot=${out}`, `file://${file}`], { stdio: "ignore" });
  console.log("wrote", out);
}
