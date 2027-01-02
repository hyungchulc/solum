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

/** A silence longer than this is folded on the rail, and this is how much room it then takes (Reprise `gapThreshold` and `gapWidth`). */
export const GAP_THRESHOLD_MS = 300_000, GAP_WIDTH_MS = 32_000;

/** How much of the rail a silence takes: as much as it was long, unless it is folded. */
export const displayDuration = (ms: number): number => (ms > GAP_THRESHOLD_MS ? GAP_WIDTH_MS : Math.max(0, ms));

/** A capture as the rail draws it: when it was, and of which app. */
export type RailCapture = Pick<TimelineFrame, "id" | "at" | "app" | "bundleId">;

/** What the rail shows around a moment, oldest first. It is light, so it reaches much further than a part of the frames. */
export interface TimelineOverview {
  captures: RailCapture[];
  /** Whether there is more before and after it. */
  older: boolean;
  newer: boolean;
  pauses?: SpacePause[];
}

/** Leaves out the captures that change nothing on the rail: of the same app as the one before, where no silence is folded without them. */
export function thinned(captures: readonly RailCapture[]): RailCapture[] {
  const kept: RailCapture[] = [];
  captures.forEach((capture, index) => {
    const last = kept.at(-1), next = captures[index + 1];
    const same = last && last.app === capture.app && last.bundleId === capture.bundleId;
    if (!same || !next || next.at - last.at > GAP_THRESHOLD_MS) kept.push(capture);
  });
  return kept;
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
