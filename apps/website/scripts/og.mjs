// Renders public/og-en.png and public/og-ko.png (1200x630) with headless Chromium
// so Open Graph previews use the site's own fonts and the bold monochrome hero.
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

const copy = {
  en: {
    k: "Solum gets it",
    lines: ["Save your breath.", "It read the screen."],
    sub: "Reads what is open, remembers across your AIs, drafts at your cursor.",
    p: "macOS · Windows · Linux · iOS · Android",
  },
  ko: {
    k: "눈치 있는 AI, Solum",
    lines: ["설명은 됐어요.", "화면 봤으니까요."],
    sub: "화면 보고, 기억하고, 커서 자리에 바로 써주는 Solum.",
    p: "macOS · Windows · Linux · iOS · Android",
  },
};

for (const [lang, c] of Object.entries(copy)) {
  const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><style>
@font-face{font-family:Inter;src:url('file://${inter}') format('woff2');font-weight:100 900}
@font-face{font-family:Pretendard;src:url('file://${pretendard}') format('woff2');font-weight:100 900}
html,body{margin:0;width:1200px;height:630px;background:#faf9f6;color:#141413;font-family:Inter,Pretendard,sans-serif;overflow:hidden}
.k{position:absolute;left:72px;top:64px;font-size:20px;font-weight:700;letter-spacing:${lang === "ko" ? "0" : ".08em"};text-transform:${lang === "ko" ? "none" : "uppercase"};display:flex;align-items:center;gap:12px}
.k i{width:11px;height:11px;background:#141413;display:inline-block}
h1{position:absolute;left:72px;top:148px;margin:0;font-size:${lang === "ko" ? 92 : 84}px;line-height:${lang === "ko" ? 1.14 : 1.02};letter-spacing:-.05em;font-weight:800;width:1060px;word-break:keep-all;hyphens:manual}
h1 span{display:block}
.sub{position:absolute;left:72px;top:404px;font-size:26px;color:#5c5955;max-width:1020px;line-height:1.4}
.platforms{position:absolute;right:72px;bottom:60px;font-size:18px;color:#5c5955}
.brand{position:absolute;left:72px;bottom:52px;display:flex;align-items:center;gap:12px;font-size:28px;font-weight:700;letter-spacing:-.02em}
</style></head><body class="${lang === "ko" ? "ko" : ""}">
<div class="k"><i></i>${c.k}</div>
<h1>${c.lines.map((l) => `<span>${l}</span>`).join("")}</h1>
<div class="sub">${c.sub}</div>
<div class="platforms">${c.p}</div>
<div class="brand"><svg width="30" height="30" viewBox="0 0 32 32" fill="none"><path d="M16 2 29 9.5 16 17 3 9.5 16 2Z" fill="#141413"/><path d="m3 16 13 7.5L29 16M3 22.5 16 30l13-7.5" stroke="#141413" stroke-width="3" stroke-linejoin="round"/></svg>Solum</div>
</body></html>`;
  const file = join(dir, `${lang}.html`);
  writeFileSync(file, html);
  const out = resolve(`public/og-${lang}.png`);
  execFileSync(chrome, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--allow-file-access-from-files", "--window-size=1200,630", `--screenshot=${out}`, `file://${file}`], { stdio: "ignore" });
  console.log("wrote", out);
}
