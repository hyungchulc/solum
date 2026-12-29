// Joins the last two words of each text block with a no-break space, so a
// line never ends with a single short word or particle on the next line.
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const dist = new URL("../dist/", import.meta.url).pathname;
function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const SKIP = /^(script|style|textarea|title|svg|code|pre)$/i;

function tie(html) {
  let out = "";
  let i = 0;
  const stack = [];
  while (i < html.length) {
    if (html[i] === "<") {
      const end = html.indexOf(">", i);
      if (end === -1) { out += html.slice(i); break; }
      const tag = html.slice(i, end + 1);
      out += tag;
      const m = tag.match(/^<\/?\s*([a-zA-Z0-9]+)/);
      if (m) {
        const name = m[1].toLowerCase();
        if (tag.startsWith("</")) {
          const idx = stack.lastIndexOf(name);
          if (idx !== -1) stack.splice(idx, 1);
        } else if (!tag.endsWith("/>") && !/^(meta|link|img|br|hr|input|source|path|circle|rect|ellipse)$/.test(name)) {
          stack.push(name);
        }
      }
      i = end + 1;
      continue;
    }
    let end = html.indexOf("<", i);
    if (end === -1) end = html.length;
    let text = html.slice(i, end);
    const hangul = /[가-힣]/.test(text);
    const blocked = stack.some((t) => SKIP.test(t));
    if (!blocked && /\S\s+\S/.test(text) && !stack.includes("h1")) {
      let trimmedEnd = text.replace(/\s+$/, "");
      const tail = text.slice(trimmedEnd.length);
      // Korean: a line should not start with a dependent noun or a short
      // connective ending, so glue those to the word before them too.
      if (hangul) {
        trimmedEnd = trimmedEnd.replace(/(\S)[ \t\n]+(?:(?=수(?:\s|있|$))|(?=(?:것|데|때|줄|거|바)(?:[은는이가을를도만의에로과와]|$)(?=$|[\s,.?!])))/g, "$1&nbsp;");
        trimmedEnd = trimmedEnd.replace(/(iOS,)[ \t\n]+(Android)/g, "$1&nbsp;$2");
        trimmedEnd = trimmedEnd.replace(/(설명하지)[ \t\n]+(않아도)/g, "$1&nbsp;$2");
      }
      if (hangul) {
        // Don't leave a short modifier at the end of a line, or separate a
        // connected predicate from the rest of its phrase.
        const words = trimmedEnd.split(/([ \t\n]+)/);
        const phrases = [
          ["첫", "베타는"],
          ["떠나지", "않고,"],
          ["커서", "자리에서"],
          ["다음에도", "그"],
          ["그", "방식대로"],
          ["컴퓨터", "안에서만"],
          ["하던", "방식까지"],
          ["하던", "일을"],
          ["내", "컴퓨터"],
        ];
        for (let k = 0; k + 2 < words.length; k += 2) {
          if (phrases.some(([a, b]) => words[k] === a && words[k + 2].split("&nbsp;")[0] === b)) words[k + 1] = "&nbsp;";
        }
        trimmedEnd = words.join("");
      }
      if (!hangul) {
        trimmedEnd = trimmedEnd.replace(/without a briefing/g, "without&nbsp;a&nbsp;briefing");
      }
      const idx = trimmedEnd.search(/\s+\S+$/);
      if (idx > 0) {
        const lastWord = trimmedEnd.slice(idx).trim();
        // Only tie when the last word is short enough to look orphaned, or always for Korean.
        text = trimmedEnd.slice(0, idx) + "&nbsp;" + lastWord + tail;
      }
    }
    out += text;
    i = end;
  }
  return out;
}

let n = 0;
for (const file of walk(dist).filter((f) => f.endsWith(".html"))) {
  const before = readFileSync(file, "utf8");
  const after = tie(before);
  if (after !== before) { writeFileSync(file, after); n++; }
}
console.log(`tie-last-words: ${n} pages`);
