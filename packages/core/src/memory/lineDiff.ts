/** More lines or words than this are not compared one by one. */
const MOST = 3000, CONTEXT = 2;

/** What has changed, line by line, as `diff -u` shows it, with two lines around it. A line that begins with "@" says where that is. */
export function lineDiff(before: string, after: string): string {
  const lines = (text: string) => (text === "" ? [] : text.replace(/\n$/, "").split("\n")), a = lines(before), b = lines(after);
  let start = 0, end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const left = a.slice(start, a.length - end), right = b.slice(start, b.length - end);
  const all: Change[] = [...a.slice(0, start).map((line): Change => [" ", line]), ...changed(left, right), ...a.slice(a.length - end).map((line): Change => [" ", line])];
  const near = new Set(all.flatMap(([mark], index) => (mark === " " ? [] : Array.from({ length: 2 * CONTEXT + 1 }, (_, at) => index - CONTEXT + at))));
  const out: string[] = [];
  let line = 0, last = -1;
  for (const [index, [mark, text]] of all.entries()) {
    if (mark !== "-") line++;
    if (!near.has(index)) continue;
    if (last !== index - 1 || !out.length) out.push(`@ ${Math.max(1, line)}`);
    last = index;
    out.push(mark + text);
  }
  return out.join("\n");
}

type Change = [mark: " " | "-" | "+", text: string];

/** What has changed within a text, word by word. Where little of it is still there, all of the one and then all of the other. */
export function wordDiff(before: string, after: string): Change[] {
  const words = (text: string) => Array.from(new Intl.Segmenter(undefined, { granularity: "word" }).segment(text), ({ segment }) => segment);
  const weight = (text: string) => text.replace(/\s/g, "").length;
  const out: Change[] = [];
  let was = "", now = "", gap = "", kept = 0;
  const same = (text: string) => { const last = out.at(-1); if (last?.[0] === " ") last[1] += text; else if (text) out.push([" ", text]); };
  const settle = () => {
    if (was.trim()) out.push(["-", was]);
    if (now.trim()) out.push(["+", now]); else if (!was.trim()) same(now);
    was = now = "";
  };
  for (const [mark, word] of changed(words(before), words(after))) {
    // The space between two words that have changed goes with them.
    if (mark === " " && (was || now) && !word.trim()) gap += word;
    else if (mark === " ") { settle(); same(gap + word); gap = ""; kept += weight(word); }
    else { was += gap; now += gap; gap = ""; if (mark === "-") was += word; else now += word; }
  }
  settle(); same(gap);
  return kept * 2 < Math.min(weight(before), weight(after)) ? [["-", before], [" ", "\n"], ["+", after]] : out;
}

function changed(a: string[], b: string[]): Change[] {
  if (a.length > MOST || b.length > MOST) return [...a.map((line): Change => ["-", line]), ...b.map((line): Change => ["+", line])];
  // The longest lines in common from each place to the end.
  const width = b.length + 1, common = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) common[i * width + j] = a[i] === b[j] ? common[(i + 1) * width + j + 1]! + 1 : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!);
  const out: Change[] = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { out.push([" ", a[i]!]); i++; j++; }
    else if (j === b.length || (i < a.length && common[(i + 1) * width + j]! >= common[i * width + j + 1]!)) out.push(["-", a[i++]!]);
    else out.push(["+", b[j++]!]);
  }
  return out;
}
