/** A value of a config file. A number or a date of TOML stays as it is written, because only its text can be compared. */
export type Plain = null | boolean | number | string | Plain[] | { [key: string]: Plain };
export type Table = { [key: string]: Plain };

export const isTable = (value: unknown): value is Table => typeof value === "object" && value !== null && !Array.isArray(value);
/** Never what an object has from its prototype, such as for a server that is called "constructor". */
export const own = (table: unknown, key: string): Plain | undefined => (isTable(table) && Object.hasOwn(table, key) ? table[key] : undefined);
export const emptyTable = (): Table => Object.create(null) as Table;

/** The same text for the same content, in whatever order a program has written it. */
export function canonical(value: Plain | undefined): string {
  if (value === undefined) return "";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isTable(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}

/** A file, or a part of it, that Solum cannot read with certainty. So it changes nothing there. */
export class Unreadable extends Error {
  constructor(readonly line: number) {
    super(`Line ${line} cannot be read.`);
  }
}

export const lineAt = (text: string, at: number) => {
  let line = 1;
  for (let next = text.indexOf("\n"); next >= 0 && next < at; next = text.indexOf("\n", next + 1)) line++;
  return line;
};

/** What is put in or taken out, and where. Everything else stays byte for byte. */
export interface Edited { text: string; line: number; piece: string }

export const newlineOf = (text: string) => (/\r?\n/.exec(text)?.[0] ?? "\n");
