/** More lines than this are not compared one by one. */
const MOST = 3000, CONTEXT = 2;

/** What has changed, line by line, as `diff -u` shows it, with two lines around it. A line that begins with "@" says where that is. */
export function lineDiff(before: string, after: string): string {
  const lines = (text: string) => (text === "" ? [] : text.replace(/\n$/, "").split("\n")), a = lines(before), b = lines(after);
  let start = 0, end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const left = a.slice(start, a.length - end), right = b.slice(start, b.length - end);
  const all: [mark: " " | "-" | "+", line: string][] = [...a.slice(0, start).map((line): [" ", string] => [" ", line]), ...changed(left, right), ...a.slice(a.length - end).map((line): [" ", string] => [" ", line])];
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

function changed(a: string[], b: string[]): ["-" | "+" | " ", string][] {
  if (a.length > MOST || b.length > MOST) return [...a.map((line): ["-", string] => ["-", line]), ...b.map((line): ["+", string] => ["+", line])];
  // The longest lines in common from each place to the end.
  const width = b.length + 1, common = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) common[i * width + j] = a[i] === b[j] ? common[(i + 1) * width + j + 1]! + 1 : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!);
  const out: ["-" | "+" | " ", string][] = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { out.push([" ", a[i]!]); i++; j++; }
    else if (j === b.length || (i < a.length && common[(i + 1) * width + j]! >= common[i * width + j + 1]!)) out.push(["-", a[i++]!]);
    else out.push(["+", b[j++]!]);
  }
  return out;
}
