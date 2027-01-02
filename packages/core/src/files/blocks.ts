/** The most that is kept of one file, in letters. No model takes more of it. */
export const MOST_LETTERS = 2_000_000;
/** Stands between two sheets or two files that came together, so that a long one does not take the room of all others. */
export const PART_BREAK = "\f";

interface Table { rows: string[][]; /** What stands in a column for the next rows too, because its cell goes on there. */ down: Map<number, { rows: number; text: string }> }
/** What a cell says for the others that it is one with. Nothing when it is a number, because then somebody would count it again. */
export const again = (text: string) => (/^[(+\-−]?\s*[₩$€£¥]?\s*\d[\d,.]*\s*[%원円]?\)?$/.test(text.trim()) ? "" : text);

/**
 * The text of a document as it is written down: a line for a paragraph, a mark for a heading and for a list, and tables as in
 * Markdown. What a model and a person read then is the same.
 */
export class Blocks {
  /** Where lines go now: into the document, or into the cell that is open. */
  private readonly places: string[][] = [[]];
  private readonly tables: Table[] = [];
  private letters = 0;
  /** Nothing more is taken. */
  get full() { return this.letters > MOST_LETTERS; }

  line(text: string, { heading = 0, mark = "", deep = 0 }: { heading?: number; /** Of a list, such as "-" or "2." */ mark?: string; deep?: number } = {}): void {
    if (this.full) return;
    const said = text.replace(/[ \u00a0]+$/gm, ""), lead = heading ? `${"#".repeat(Math.min(heading, 6))} ` : mark ? "  ".repeat(Math.min(deep, 8)) : "";
    this.letters += said.length;
    this.places.at(-1)!.push(said.trim() ? `${lead}${mark && `${mark} `}${said}` : "");
  }
  table(): void { this.tables.push({ rows: [], down: new Map() }); }
  row(): void { this.tables.at(-1)?.rows.push([]); }
  cell(): void { this.places.push([]); }
  /** `across` and `down` are how many columns and rows it takes. `above`: it only goes on from the row above. `covered`: another one lies over it. `column` is for a file that says where a cell stands. */
  endCell({ across = 1, down = 1, above = false, covered = false, column }: { across?: number; down?: number; above?: boolean; covered?: boolean; column?: number } = {}): void {
    const table = this.tables.at(-1), lines = this.places.length > 1 ? this.places.pop()! : [];
    const row = table?.rows.at(-1);
    if (!table || !row) return;
    if (covered) return this.carry(table, row, row.length + 1);
    this.carry(table, row, column ?? Infinity);
    const text = above ? again(table.rows.at(-2)?.[row.length] ?? "") : lines.filter((line) => line.trim()).join(" / ");
    if (down > 1) for (let i = 0; i < across; i++) table.down.set(row.length + i, { rows: Math.min(down, 10_000), text: i ? "" : again(text) });
    row.push(text, ...Array.from({ length: Math.min(across, 200) - 1 }, () => ""));
  }
  /** Fills in the cells from above, up to the first place that is free or to `to`. */
  private carry(table: Table, row: string[], to: number): void {
    while (row.length < Math.min(to, 1000)) {
      const above = table.down.get(row.length);
      if (!above && to === Infinity) return;
      row.push(above && above.rows > 0 ? above.text : "");
    }
  }
  endRow(): void {
    const table = this.tables.at(-1), row = table?.rows.at(-1);
    if (!table || !row) return;
    this.carry(table, row, Infinity);
    for (const [column, above] of table.down) if (--above.rows <= 0) table.down.delete(column);
  }
  endTable(): void {
    const table = this.tables.pop();
    for (const line of tableLines(table?.rows ?? [])) this.places.at(-1)!.push(line);
  }

  /** What is at its end, such as footnotes. */
  toString(): string {
    // What a broken file has left open.
    while (this.tables.length) this.endTable();
    return this.places.flat().join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }
}
/** Without rows and columns in which nothing is. A table of one cell is only a frame around a text. */
export function tableLines(rows: readonly (readonly string[])[]): string[] {
  const wide = rows.reduce((most, row) => Math.max(most, row.length), 0), used = Array.from({ length: wide }, (_, column) => rows.some((row) => row[column]?.trim()));
  const full = rows.map((row) => used.flatMap((is, column) => (is ? [row[column] ?? ""] : []))).filter((row) => row.some((cell) => cell.trim()));
  if (!full.length) return [];
  if (full.length === 1 && full[0]!.length === 1) return full[0]![0]!.split(" / ");
  const line = (row: readonly string[]) => `| ${row.map((cell) => cell.replace(/\s*\n\s*/g, " / ").replaceAll("|", "\\|")).join(" | ")} |`;
  return ["", line(full[0]!), `|${" --- |".repeat(full[0]!.length)}`, ...full.slice(1).map(line), ""];
}
