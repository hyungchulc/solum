import type { IcsDateTime } from "./ics.js";
import { knownZone, momentOf, wallAt } from "./recurrence.js";

// What tasks and events share when Solum writes one: the text of a file that the server has, changed line by line.

/** Both sides are compared like this, so that a line end or a space at the end is no change. */
export const clean = (text: string, most: number) => text.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "").slice(0, most).trim();
export const atOf = ({ value, kind }: IcsDateTime) => Date.parse(kind === "date" ? `${value}T00:00:00Z` : `${value.replace(/:60$/, ":59")}Z`);
/** The zone that the time on the wall is of. A time without one is a time of this computer. Undefined for a zone that Solum does not know. */
export const zoneOf = ({ utc, timeZone }: IcsDateTime, here: string) => (utc ? "UTC" : timeZone === undefined ? here : knownZone(timeZone));

/** A time in one form: a day, or a moment to the second. Undefined when it is neither. */
export function deadline(value: string): string | undefined {
  const at = Date.parse(value), text = Number.isNaN(at) ? "" : new Date(Math.floor(at / 1000) * 1000).toISOString();
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return text.startsWith(value) ? value : undefined;
  return /^\d{4}-/.test(text) ? text : undefined;
}

export const escapeText = (text: string) => text.replace(/[\\;,]/g, "\\$&").replace(/\n/g, "\\n");
export const compact = (at: number) => new Date(at).toISOString().replace(/[-:]|\.\d+/g, "");
export const utc = (at: number) => compact(Math.floor(at / 1000) * 1000);

/** No line is longer than 75 bytes (RFC 5545, 3.1), and none ends inside of a letter. */
export function fold(line: string): string {
  let out = "", bytes = 0;
  for (const letter of line) {
    const size = Buffer.byteLength(letter);
    if (bytes + size > 75) { out += "\r\n "; bytes = 1; }
    out += letter;
    bytes += size;
  }
  return out;
}

/**
 * Puts these lines of the task or event into the text and leaves every other one as it was written, such as alarms, zones and what only another
 * program knows. Null takes a property away. What stood beside a changed one, such as its language, was about the old text and goes with it.
 * `more` comes in beside what is there, for a property that there can be several of.
 */
export function edit(text: string, component: "VTODO" | "VEVENT", lines: Record<string, string | null>, more: readonly string[] = []): string {
  const left = new Map(Object.entries(lines)), out: string[] = [], open: string[] = [], others = [...more], add = () => { for (const line of [...left.values(), ...others.splice(0)]) if (line !== null) out.push(fold(line)); left.clear(); };
  // A line that goes on in the next ones stays together with them.
  for (const line of text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n").split(/\n(?![ \t])/)) {
    if (!line.trim()) continue;
    const name = /^[^:;]*/.exec(line.replace(/\n[ \t]/g, ""))![0].trim().toUpperCase(), inside = open.at(-1) === component;
    // Its own properties come before its alarms.
    if (inside && (name === "BEGIN" || name === "END")) add();
    if (name === "BEGIN") open.push(line.slice(line.indexOf(":") + 1).trim().toUpperCase()); else if (name === "END") open.pop();
    else if (inside && Object.hasOwn(lines, name)) {
      const next = left.get(name);
      if (next) out.push(fold(next));
      left.delete(name);
      continue;
    }
    out.push(line.replace(/\n/g, "\r\n"));
  }
  return `${out.join("\r\n")}\r\n`;
}

/** A day or a moment in the form of a time that is there already: in its zone, in UTC, or on the wall of this computer. `wall` counts as if it was UTC, and `line` writes such a one. */
export function writtenLike(as: IcsDateTime | undefined, value: string, here: string): { wall: number; form?: IcsDateTime; line: (name: string, wall: number) => string } {
  const day = !value.includes("T"), at = Date.parse(value);
  let zone = as && as.kind !== "date" ? zoneOf(as, here) ?? "" : "UTC", form = as && as.kind !== "date" ? as : undefined;
  // A zone that is not known, or the hour that comes twice in autumn: only its first one can be written as a time on the wall.
  if (!zone || (!day && momentOf(wallAt(at, zone), zone) !== at)) { zone = "UTC"; form = undefined; }
  return {
    wall: day ? at : wallAt(at, zone), form,
    line: (name, wall) => (day ? `${name};VALUE=DATE:${compact(wall).slice(0, 8)}`
      : !form || form.utc ? `${name}:${compact(wall)}` : `${name}${form.timeZone === undefined ? "" : `;TZID=${/[:;,]/.test(form.timeZone) ? `"${form.timeZone}"` : form.timeZone}`}:${compact(wall).slice(0, -1)}`),
  };
}

/** Where a new one goes. It is known before it is sent, so that one whose answer is lost is found again. */
export const pathFor = (list: string, uid: string) => `${new URL(list).pathname.replace(/\/*$/, "/")}${encodeURIComponent(uid)}.ics`;

/** So much is missing at once that it can be a server that has lost everything, or that shows another account. */
export const tooMany = (missing: number, all: number) => (missing > 2 && missing === all) || (missing > 9 && missing * 2 > all);

/** The server does not take this one. The others can be fine, and it is not sent again before something about it changes. */
export const notTaken = (status = 0) => status >= 400 && status < 500 && ![401, 408, 429].includes(status);

/** The time of a record tells whether it has changed since. So Solum goes on only when a change right after this one has another time. At most a millisecond. */
export function nextMoment(at = Date.now()): void { while (Date.now() === at) { /* It is over at once. */ } }
