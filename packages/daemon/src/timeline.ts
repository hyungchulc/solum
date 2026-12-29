import { captureWindow, linesAround, type LinesPlace } from "@solum/core";
import type { SolumContext } from "./app.js";
import { InputError, optDate, optString, reqString, type Input } from "./validate.js";

const time = (input: Input, key: string) => {
  const date = optDate(input, key);
  return date === undefined ? undefined : Date.parse(date);
};

/** Captures around a moment, or the ones before or after one that is known. The newest when nothing is said. */
export function timelineWindow({ db }: SolumContext, input: Input): ReturnType<typeof captureWindow> {
  const around = time(input, "around"), before = time(input, "before"), after = time(input, "after"), id = optString(input, "id") ?? "";
  return captureWindow(db, before !== undefined ? { before: { at: before, id } } : after !== undefined ? { after: { at: after, id } } : around !== undefined ? { around } : {});
}

/** What was said around a moment, or before or after a line that is known. */
export function timelineLines({ db }: SolumContext, input: Input): ReturnType<typeof linesAround> {
  const at = time(input, "at"), until = time(input, "until"), from = time(input, "from"), place = until ?? from;
  if (place !== undefined) return linesAround(db, { [until === undefined ? "from" : "until"]: { at: place, id: reqString(input, "id") } } as LinesPlace);
  if (at === undefined) throw new InputError("at is required.");
  return linesAround(db, { at });
}
