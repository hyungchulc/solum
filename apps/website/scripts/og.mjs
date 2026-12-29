// Renders public/og-en.png and public/og-ko.png (1200x630) with headless Chromium
// so Open Graph previews use the site's own fonts and warm editorial palette.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const chrome = ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) => {
  try { execFileSync(p, ["--version"], { stdio: "ignore" }); return true; } catch { return false; }
});
if (!chrome) throw new Error("No Chromium binary found");

const dir = mkdtempSync(join(tmpdir(), "solum-og-"));
const inter = resolve("public/fonts/InterVariable.woff2");
const pretendard = resolve("fonts-src/PretendardVariable.woff2");

const trees = [
  [760, 215, 118, 42],
  [905, 195, 148, 52],
  [1048, 222, 108, 38],
  [825, 375, 134, 48],
  [985, 385, 122, 44],
  [745, 515, 102, 36],
  [915, 525, 118, 42],
  [1065, 512, 98, 34],
];

function pine(x, b, h, w) {
  return `M ${x} ${b - h} L ${x + w * 0.62} ${b - h * 0.56} L ${x + w * 0.34} ${b - h * 0.56} L ${x + w * 0.86} ${b - h * 0.24} L ${x + w * 0.46} ${b - h * 0.24} L ${x + w} ${b} L ${x - w} ${b} L ${x - w * 0.46} ${b - h * 0.24} L ${x - w * 0.86} ${b - h * 0.24} L ${x - w * 0.34} ${b - h * 0.56} L ${x - w * 0.62} ${b - h * 0.56} Z`;
}

const copy = {
  en: {
    k: "A computer that remembers for you",
    a: "Never explain yourself",
    b: "from scratch again.",
    p: "macOS · Windows · Linux · iOS · Android",
  },
  ko: {
    k: "나 대신 기억해 주는 컴퓨터",
    a: "매번 처음부터",
    b: "설명하지 않아도 돼요",
    p: "macOS · Windows · Linux · iOS · Android",
  },
};

for (const [lang, c] of Object.entries(copy)) {
  const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><style>
@font-face{font-family:Inter;src:url('file://${inter}') format('woff2');font-weight:100 900}
@font-face{font-family:Pretendard;src:url('file://${pretendard}') format('woff2');font-weight:100 900}
html,body{margin:0;width:1200px;height:630px;background:#faf9f6;color:#1a1918;font-family:Inter,Pretendard,sans-serif;overflow:hidden}
.k{position:absolute;left:80px;top:82px;font-size:22px;color:rgba(26,25,24,.64);display:flex;align-items:center;gap:12px}
.k i{width:9px;height:9px;border-radius:50%;background:#3f6b4a;display:inline-block}
h1{position:absolute;left:80px;top:154px;margin:0;font-size:${lang === "ko" ? 64 : 74}px;line-height:1.08;letter-spacing:-.04em;font-weight:650;width:620px;word-break:keep-all}
h1 span{display:block}h1 .b{color:rgba(26,25,24,.56)}
.platforms{position:absolute;left:80px;bottom:118px;font-size:19px;color:rgba(26,25,24,.56);letter-spacing:-.01em}
.brand{position:absolute;left:80px;bottom:56px;display:flex;align-items:center;gap:12px;font-size:28px;font-weight:640;letter-spacing:-.02em}
svg.art{position:absolute;inset:0}
</style></head><body>
<svg class="art" width="1200" height="630" viewBox="0 0 1200 630">
${[218, 388, 528].map((y) => `<path d="M680 ${y} H1130" stroke="#1a1918" stroke-opacity=".18" stroke-width="1.5"/>`).join("")}
${trees.map(([x, b, h, w], i) => `<path d="${pine(x, b, h, w)}" fill="#3f6b4a" fill-opacity="${0.14 + i * 0.025}" stroke="#1a1918" stroke-width="2" stroke-linejoin="round"/><path d="M${x} ${b} v10" stroke="#1a1918" stroke-width="2.2" stroke-linecap="round"/>`).join("")}
</svg>
<div class="k"><i></i>${c.k}</div>
<h1><span>${c.a}</span><span class="b">${c.b}</span></h1>
<div class="platforms">${c.p}</div>
<div class="brand"><svg width="30" height="30" viewBox="0 0 32 32" fill="none"><path d="M16 2 29 9.5 16 17 3 9.5 16 2Z" fill="#1a1918"/><path d="m3 16 13 7.5L29 16M3 22.5 16 30l13-7.5" stroke="#1a1918" stroke-width="3" stroke-linejoin="round"/></svg>Solum</div>
</body></html>`;
  const file = join(dir, `${lang}.html`);
  writeFileSync(file, html);
  const out = resolve(`public/og-${lang}.png`);
  execFileSync(chrome, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--allow-file-access-from-files", "--window-size=1200,630", `--screenshot=${out}`, `file://${file}`], { stdio: "ignore" });
  console.log("wrote", out);
}
