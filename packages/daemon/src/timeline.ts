import { captureWindow, linesAround, type LinesPlace, type TimelinePlace } from "@solum/core";
import type { SolumContext } from "./app.js";
import { InputError, optDate, optString, reqString, type Input } from "./validate.js";

const time = (input: Input, key: string) => {
  const date = optDate(input, key);
  return date === undefined ? undefined : Date.parse(date);
};

/** A moment, or before or after a capture that is known. The newest when nothing is said. */
export function windowPlace(input: Input): TimelinePlace {
  const around = time(input, "around"), before = time(input, "before"), after = time(input, "after"), id = optString(input, "id") ?? "";
  return before !== undefined ? { before: { at: before, id } } : after !== undefined ? { after: { at: after, id } } : around !== undefined ? { around } : {};
}

/** The captures there. */
export const timelineWindow = ({ db }: SolumContext, input: Input): ReturnType<typeof captureWindow> => captureWindow(db, windowPlace(input));

/** Around a moment, or before or after a line that is known. */
export function linesPlace(input: Input): LinesPlace {
  const at = time(input, "at"), until = time(input, "until"), from = time(input, "from"), place = until ?? from;
  if (place !== undefined) return { [until === undefined ? "from" : "until"]: { at: place, id: reqString(input, "id") } } as LinesPlace;
  if (at === undefined) throw new InputError("at is required.");
  return { at };
}

/** What was said there. */
export const timelineLines = ({ db }: SolumContext, input: Input): ReturnType<typeof linesAround> => linesAround(db, linesPlace(input));
