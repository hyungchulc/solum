import { captureInterruptions, captureWindow, linesAround, type LinesPlace, type TimelinePlace } from "@solum/core";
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
export function timelineWindow({ db }: SolumContext, input: Input): ReturnType<typeof captureWindow> {
  const place = windowPlace(input), part = captureWindow(db, place);
  // Only the desktop Timeline gets these intervals. They stay out of the agent view.
  const from = "after" in place ? place.after.at : part.older ? part.frames[0]?.at ?? Infinity : 0;
  const until = "before" in place ? place.before.at : part.newer ? part.frames.at(-1)?.at ?? -Infinity : Date.now();
  const gaps = captureInterruptions(db).filter(gap => (gap.until ?? Infinity) >= from && gap.from <= until);
  if (gaps.length) part.pauses = [...part.pauses ?? [], ...gaps].sort((a, b) => a.from - b.from);
  return part;
}

/** Around a moment, or before or after a line that is known. */
export function linesPlace(input: Input): LinesPlace {
  const at = time(input, "at"), until = time(input, "until"), from = time(input, "from"), place = until ?? from;
  if (place !== undefined) return { [until === undefined ? "from" : "until"]: { at: place, id: reqString(input, "id") } } as LinesPlace;
  if (at === undefined) throw new InputError("at is required.");
  return { at };
}

/** What was said there. */
export const timelineLines = ({ db }: SolumContext, input: Input): ReturnType<typeof linesAround> => linesAround(db, linesPlace(input));
