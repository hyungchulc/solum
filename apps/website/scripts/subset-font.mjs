// Builds a small Pretendard subset for the pages in dist/.
// The full variable font is ~2 MB because it carries every Hangul syllable.
// The subset keeps Latin, punctuation, Hangul jamo, the 2,350 KS X 1001 syllables
// and every character that appears in the built pages, so new copy is covered on the next build.
import { readFile, writeFile, readdir, stat } from "node:fs/promises";
import { join, extname } from "node:path";
import subsetFont from "subset-font";

const root = new URL("..", import.meta.url).pathname;
const source = join(root, "fonts-src/PretendardVariable.woff2");
const out = join(root, "dist/fonts/PretendardVariable.woff2");

async function walk(dir, exts, acc = []) {
  for (const name of await readdir(dir)) {
    const p = join(dir, name);
    const s = await stat(p);
    if (s.isDirectory()) await walk(p, exts, acc);
    else if (exts.includes(extname(p))) acc.push(p);
  }
  return acc;
}

const chars = new Set();
for (const file of [...(await walk(join(root, "dist"), [".html", ".txt", ".xml", ".js"])), ...(await walk(join(root, "src"), [".ts", ".astro", ".mjs"]))]) {
  for (const ch of await readFile(file, "utf8")) chars.add(ch);
}
// KS X 1001 Hangul syllables, so a visitor's own text (form status, 404 paths) rarely falls back.
for (let hi = 0xb0; hi <= 0xc8; hi++) {
  for (let lo = 0xa1; lo <= 0xfe; lo++) {
    try {
      chars.add(new TextDecoder("euc-kr", { fatal: true }).decode(Uint8Array.of(hi, lo)));
    } catch {}
  }
}
let base = "";
for (const [a, b] of [[0x20, 0x24f], [0x2000, 0x206f], [0x20a0, 0x20cf], [0x2190, 0x21ff], [0x3000, 0x303f], [0x3130, 0x318f], [0xff00, 0xffef]]) {
  for (let c = a; c <= b; c++) base += String.fromCodePoint(c);
}

const full = await readFile(source);
const sub = await subsetFont(full, base + [...chars].join(""), { targetFormat: "woff2" });
await writeFile(out, sub);
console.log(`subset-font: Pretendard ${(full.length / 1024).toFixed(0)} KB -> ${(sub.length / 1024).toFixed(0)} KB`);
