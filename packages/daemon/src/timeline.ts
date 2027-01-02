import { captureInterruptions, captureOverview, captureWindow, linesAround, type LinesPlace, type TimelinePlace } from "@solum/core";
import type { SolumContext } from "./app.js";
import { InputError, optCount, optDate, optString, reqString, type Input } from "./validate.js";

const time = (input: Input, key: string) => {
  const date = optDate(input, key);
  return date === undefined ? undefined : Date.parse(date);
};

/** A moment, or before or after a capture that is known. The newest when nothing is said. */
export function windowPlace(input: Input): TimelinePlace {
  const around = time(input, "around"), before = time(input, "before"), after = time(input, "after"), id = optString(input, "id") ?? "";
  return before !== undefined ? { before: { at: before, id } } : after !== undefined ? { after: { at: after, id } } : around !== undefined ? { around } : {};
}

/** With the reasons that Solum knows for a silence. Only the desktop Timeline gets these intervals. They stay out of the agent view. */
function withReasons<T extends Pick<ReturnType<typeof captureWindow>, "pauses">>({ db }: SolumContext, part: T, from: number, until: number): T {
  const gaps = captureInterruptions(db).filter(gap => (gap.until ?? Infinity) >= from && gap.from <= until);
  return gaps.length ? { ...part, pauses: [...part.pauses ?? [], ...gaps].sort((a, b) => a.from - b.from) } : part;
}

/** The captures there. */
export function timelineWindow(ctx: SolumContext, input: Input): ReturnType<typeof captureWindow> {
  const place = windowPlace(input), part = captureWindow(ctx.db, place);
  return withReasons(ctx, part, "after" in place ? place.after.at : part.older ? part.frames[0]?.at ?? Infinity : 0,
    "before" in place ? place.before.at : part.newer ? part.frames.at(-1)?.at ?? -Infinity : Date.now());
}

/** What the rail shows `span` milliseconds to either side of a moment, or of now. */
export function timelineOverview(ctx: SolumContext, input: Input): ReturnType<typeof captureOverview> {
  const part = captureOverview(ctx.db, time(input, "around") ?? Date.now(), optCount(input, "span") ?? 0);
  return withReasons(ctx, part, part.older ? part.captures[0]!.at : 0, part.newer ? part.captures.at(-1)!.at : Date.now());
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
