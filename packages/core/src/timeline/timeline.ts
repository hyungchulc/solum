/** What the app and solumd both know about the timeline. The app imports this file, so nothing here may need Node. */

export interface TimelineFrame {
  id: string;
  /** Milliseconds since 1970. */
  at: number;
  app: string;
  bundleId?: string;
  title: string;
  /** The start of what was read on the screen. The record has all of it. */
  text: string;
  bookmarked: boolean;
  /** The attachment with the picture of the screen, when it was kept. */
  picture?: string;
}

/** Something that was said, from a transcript. */
export interface TimelineLine {
  id: string;
  at: number;
  app: string;
  text: string;
}

/** One line. Many can have the same time, so it takes both to tell where one is. */
export type LinePlace = Pick<TimelineLine, "at" | "id">;

/** What was said around a moment. `earlier` and `later` are the nearest lines that are not in here. */
export interface TimelineLines {
  lines: TimelineLine[];
  earlier?: LinePlace;
  later?: LinePlace;
}

/** A known gap. Without a reason it is the existing disk-space pause. */
export interface SpacePause {
  reason?: "permission" | "paused" | "incognito";
  from: number;
  /** Missing while it goes on. */
  until?: number;
}

/** A part of the history, oldest first. */
export interface TimelineWindow {
  frames: TimelineFrame[];
  /** Whether there is more before and after it. */
  older: boolean;
  newer: boolean;
  /** From its first frame until its last one, or until now. Missing when there was none. */
  pauses?: SpacePause[];
}

/** The frame that is nearest to a moment, or -1. The earlier one of two. */
export function nearestFrame(frames: readonly Pick<TimelineFrame, "at">[], time: number): number {
  let low = 0, high = frames.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (frames[middle]!.at < time) low = middle + 1;
    else high = middle;
  }
  if (low === 0) return frames.length ? 0 : -1;
  return low < frames.length && frames[low]!.at - time < time - frames[low - 1]!.at ? low : low - 1;
}

/** The first frame of the day that begins at this moment, or the nearest one when nothing was captured on it. */
export function frameOfDay(frames: readonly Pick<TimelineFrame, "at">[], start: number, end: number): { index: number; found: boolean } {
  const index = frames.findIndex(({ at }) => at >= start);
  return index >= 0 && frames[index]!.at < end ? { index, found: true } : { index: nearestFrame(frames, start), found: false };
}

export interface StripSizes {
  /** From one frame to the next. */
  step: number;
  /** How much further the next one is when nothing was captured for `gapMs`. */
  gap: number;
  gapMs: number;
  /** Between two frames, each of these is a gap too, however short it was. */
  pauses?: readonly SpacePause[];
}

export type StripItem = { kind: "frame"; index: number; x: number } | { kind: "gap"; after: number; x: number; ms: number; /** Why, when Solum knows it. */ pause?: SpacePause };

/** The pause after a frame. After the last one, that is what is going on now. */
const pauseAfter = (frames: readonly Pick<TimelineFrame, "at">[], index: number, { pauses }: StripSizes) =>
  pauses?.find(({ from, until = Infinity }) => until > frames[index]!.at && from < (frames[index + 1]?.at ?? Infinity));
const isGap = (frames: readonly Pick<TimelineFrame, "at">[], index: number, sizes: StripSizes) =>
  frames[index + 1]!.at - frames[index]!.at > sizes.gapMs || pauseAfter(frames, index, sizes) !== undefined;
const between = (frames: readonly Pick<TimelineFrame, "at">[], index: number, sizes: StripSizes) => sizes.step + (isGap(frames, index, sizes) ? sizes.gap : 0);

/**
 * What is on the screen of a strip with `index` in its middle, moved by `shift`. It looks at nothing else, so it costs the same for
 * a day and for a year, and frames that are added at either end move nothing. `x` is the distance of a middle from the middle.
 */
export function stripAround(frames: readonly Pick<TimelineFrame, "at">[], index: number, shift: number, half: number, sizes: StripSizes): StripItem[] {
  if (!frames[index]) return [];
  const items: StripItem[] = [{ kind: "frame", index, x: 0 - shift }], reach = half + sizes.step;
  const gapAt = (after: number, x: number) => {
    const pause = pauseAfter(frames, after, sizes);
    if (isGap(frames, after, sizes)) items.push({ kind: "gap", after, x, ms: frames[after + 1]!.at - frames[after]!.at, ...(pause && { pause }) });
  };
  for (let i = index, x = -shift; i + 1 < frames.length && x < reach; i++) {
    const next = x + between(frames, i, sizes);
    gapAt(i, (x + next) / 2);
    items.push({ kind: "frame", index: i + 1, x: x = next });
  }
  for (let i = index, x = -shift; i > 0 && x > -reach; i--) {
    const next = x - between(frames, i - 1, sizes);
    gapAt(i - 1, (x + next) / 2);
    items.push({ kind: "frame", index: i - 1, x: x = next });
  }
  return items;
}

/** Moves the strip by so many pixels. The frame that is nearest to the middle is the new one, and `shift` is what is left. */
export function moveStrip(frames: readonly Pick<TimelineFrame, "at">[], index: number, shift: number, sizes: StripSizes): { index: number; shift: number } {
  while (index + 1 < frames.length) {
    const way = between(frames, index, sizes);
    if (shift <= way / 2) break;
    shift -= way;
    index++;
  }
  while (index > 0) {
    const way = between(frames, index - 1, sizes);
    if (shift >= -way / 2) break;
    shift += way;
    index--;
  }
  // At either end there is nothing further to pull in.
  if (index + 1 >= frames.length) shift = Math.min(shift, 0);
  if (index === 0) shift = Math.max(shift, 0);
  return { index, shift };
}

const known: [RegExp, string, string][] = [
  [/safari/i, "S", "#356781"], [/chrome/i, "C", "#557346"], [/\barc\b|thebrowser/i, "A", "#795883"], [/visual studio code|vs ?code/i, "VS", "#376c91"],
  [/cursor/i, "Cu", "#535b66"], [/slack/i, "S", "#805670"], [/zoom/i, "Z", "#426da0"], [/figma/i, "F", "#9a5143"], [/terminal|iterm|warp/i, "›_", "#526a59"],
  [/notes|notion|obsidian/i, "N", "#806d36"], [/finder/i, "F", "#426f87"], [/\bmail\b|outlook/i, "M", "#456e88"], [/teams|\bmeet\b/i, "M", "#686095"],
  [/firefox/i, "F", "#9b5b3a"], [/discord|messages/i, "M", "#67678f"],
];

/** Letters and a color for an app, always the same ones. Dark enough for white letters. */
export function appLook(app: string, bundleId = ""): { letters: string; color: string } {
  const found = known.find(([pattern]) => pattern.test(bundleId) || pattern.test(app));
  if (found) return { letters: found[1], color: found[2] };
  let hash = 0;
  for (const char of (bundleId || app).trim().toLowerCase()) hash = (Math.imul(hash, 31) + char.codePointAt(0)!) >>> 0;
  const words = app.split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 2);
  return { letters: words.map((word) => [...word][0]).join("").toUpperCase() || "?", color: `hsl(${hash % 360}, 28%, 34%)` };
}
