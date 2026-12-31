/** What an answer is made of, as far as a small screen needs it. */
export type Block = { kind: "text" | "head" | "code"; text: string } | { kind: "item"; text: string; mark: string; deep: number };
export interface Piece { text: string; bold?: boolean; code?: boolean; link?: string }

/** The Markdown of an answer in blocks. What it does not know stays as it was written. An answer that is still being written can end anywhere. */
export function blocksOf(answer: string): Block[] {
  const blocks: Block[] = [];
  let code: string[] | undefined, lines: string[] = [];
  const end = () => { if (lines.length) blocks.push({ kind: "text", text: lines.join("\n") }); lines = []; };
  for (const line of answer.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      if (code) { blocks.push({ kind: "code", text: code.join("\n") }); code = undefined; } else { end(); code = []; }
      continue;
    }
    if (code) { code.push(line); continue; }
    const head = /^#{1,6}\s+(.+?)\s*#*$/.exec(line), item = /^(\s*)(?:([-*+])|(\d{1,9})[.)])\s+(.*)$/.exec(line);
    if (!line.trim()) end();
    else if (head) { end(); blocks.push({ kind: "head", text: head[1]! }); }
    else if (item) { end(); blocks.push({ kind: "item", mark: item[2] ? "•" : `${item[3]}.`, deep: Math.min(3, Math.floor(item[1]!.length / 2)), text: item[4]! }); }
    else lines.push(line);
  }
  if (code) blocks.push({ kind: "code", text: code.join("\n") });
  end();
  return blocks;
}

/** The parts of a line. Only an address of the web can be pressed. */
export function piecesOf(text: string): Piece[] {
  const pieces: Piece[] = [], known = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;
  let at = 0;
  for (const found of text.matchAll(known)) {
    if (found.index > at) pieces.push({ text: text.slice(at, found.index) });
    const [all, code, bold, name, link] = found;
    pieces.push(code ? { text: code, code: true } : bold ? { text: bold, bold: true } : { text: name!, link });
    at = found.index + all.length;
  }
  if (at < text.length) pieces.push({ text: text.slice(at) });
  return pieces;
}
