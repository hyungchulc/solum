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
    k: "Your AI forgot you. Again.",
    lines: ["Enough.", "Stop worrying about memory.", "Stop worrying about context."],
    before: ["“Sorry, I don’t have any context on that.”", "“Could you remind me what we were working on?”"],
    afterTag: "With Solum",
    after: "One memory.<br>Every AI starts from it.",
    p: "macOS beta first · Windows · Linux · iOS · Android coming",
  },
  ko: {
    k: "AI가 너를 또 잊었다",
    lines: ["이제 그만.", "메모리 걱정? 컨텍스트 걱정?", "그만."],
    before: ["“죄송하지만 이전 맥락이 없어요.”", "“무엇을 도와드릴까요?”"],
    afterTag: "Solum이 있으면",
    after: "기억은 하나.<br>어떤 AI든 여기서 시작해.",
    p: "macOS 베타 먼저 · Windows · Linux · iOS · Android 준비 중",
  },
};

for (const [lang, c] of Object.entries(copy)) {
  const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><style>
@font-face{font-family:Inter;src:url('file://${inter}') format('woff2');font-weight:100 900}
@font-face{font-family:Pretendard;src:url('file://${pretendard}') format('woff2');font-weight:100 900}
html,body{margin:0;width:1200px;height:630px;background:#faf9f6;color:#141413;font-family:Inter,Pretendard,sans-serif;overflow:hidden}
.k{position:absolute;left:72px;top:64px;font-size:20px;font-weight:700;letter-spacing:${lang === "ko" ? "0" : ".08em"};text-transform:${lang === "ko" ? "none" : "uppercase"};display:flex;align-items:center;gap:12px}
.k i{width:11px;height:11px;background:#141413;display:inline-block}
h1{position:absolute;left:72px;top:118px;margin:0;font-size:${lang === "ko" ? 58 : 62}px;line-height:${lang === "ko" ? 1.14 : 1.0};letter-spacing:-.05em;font-weight:800;width:680px;word-break:keep-all;hyphens:manual}
h1 span{display:block}
.platforms{position:absolute;left:72px;bottom:112px;font-size:18px;color:#5c5955}
.brand{position:absolute;left:72px;bottom:52px;display:flex;align-items:center;gap:12px;font-size:28px;font-weight:700;letter-spacing:-.02em}
.panel{position:absolute;right:56px;top:64px;width:330px;height:502px;display:flex;flex-direction:column;border-radius:6px;overflow:hidden}
.before{background:#141413;color:#c9c5bc;padding:26px 24px;flex:1.1}
.tag{font-size:14px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;margin:0 0 18px;color:#9a968e}
.ko .tag{letter-spacing:0;text-transform:none}
.say{font-size:21px;line-height:1.3;font-weight:560;margin:0 0 16px;text-decoration:line-through;text-decoration-thickness:2px;word-break:keep-all}
.after{background:#e9e6df;color:#141413;padding:26px 24px;flex:1;border-top:0}
.after .tag{color:#5c5955}
.big{font-size:${lang === "ko" ? 32 : 36}px;line-height:1.08;font-weight:800;letter-spacing:-.04em;margin:26px 0 0;word-break:keep-all}
</style></head><body class="${lang === "ko" ? "ko" : ""}">
<div class="k"><i></i>${c.k}</div>
<h1>${c.lines.map((l) => `<span>${l}</span>`).join("")}</h1>
<div class="platforms">${c.p}</div>
<div class="brand"><svg width="30" height="30" viewBox="0 0 32 32" fill="none"><path d="M16 2 29 9.5 16 17 3 9.5 16 2Z" fill="#141413"/><path d="m3 16 13 7.5L29 16M3 22.5 16 30l13-7.5" stroke="#141413" stroke-width="3" stroke-linejoin="round"/></svg>Solum</div>
<div class="panel"><div class="before"><p class="tag">${lang === "ko" ? "Solum 없을 때" : "Without Solum"}</p>${c.before.map((s) => `<p class="say">${s}</p>`).join("")}</div><div class="after"><p class="tag">${c.afterTag}</p><p class="big">${c.after}</p></div></div>
</body></html>`;
  const file = join(dir, `${lang}.html`);
  writeFileSync(file, html);
  const out = resolve(`public/og-${lang}.png`);
  execFileSync(chrome, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--allow-file-access-from-files", "--window-size=1200,630", `--screenshot=${out}`, `file://${file}`], { stdio: "ignore" });
  console.log("wrote", out);
}
