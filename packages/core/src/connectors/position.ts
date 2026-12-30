/**
 * Where the Mac was once, and the words for it (#490). The window and solumd both read this file, so what the user sees before their yes
 * is what a model gets. Nothing here asks macOS, looks up the name of a place, or keeps anything.
 */

/** One position, as macOS gave it for one press of the user. Times are milliseconds since 1970. */
export interface Position {
  latitude: number;
  longitude: number;
  /** How far off it can be, in metres. */
  accuracy: number;
  /** When it was measured, which can be long before it was read. */
  at: number;
  read: number;
  /** Not rounded, because the user has chosen that and macOS allows it. */
  exact: boolean;
}

/** Why there is no position. */
export const NOWHERE = ["not-asked", "denied", "restricted", "services-off", "timeout", "unknown"] as const;
export type Nowhere = typeof NOWHERE[number];

/** An older one may no longer be where somebody is. */
export const OLD_MS = 5 * 60_000;
const COARSE_METRES = 1000, DEGREE_KM = 111.32, LEAST_KM = 0.7;
/** In hundredths of a degree. Each divides 180 degrees, so that the date line is on the grid. */
const STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 4500] as const;

/** Away from zero, as Rust rounds, and never -0. */
const round = (value: number) => (Math.sign(value) * Math.round(Math.abs(value))) || 0;

/**
 * About a kilometre: two decimals. Degrees of longitude get narrower towards the poles, so there the grid gets wider, or two decimals
 * would be a few metres. Rounding it again changes nothing. src-tauri/src/position.rs does the same before the window gets it, and both
 * are tested with position.cases.json.
 */
export function coarse(position: Position): Position {
  if (!position.exact) return position;
  const north = round(position.latitude * 100), wide = Math.cos(north / 100 * Math.PI / 180) * DEGREE_KM / 100;
  const step = STEPS.find((step) => step * wide >= LEAST_KM);
  // At a pole there is no longitude.
  const east = step ? round(position.longitude * 100 / step) * step : 0;
  // What rounding can add at most, so that "within about" stays true.
  const added = Math.hypot(DEGREE_KM / 100, (step ?? 0) * wide) / 2 * 1000;
  return { ...position, latitude: north / 100, longitude: (east === -18000 ? 18000 : east) / 100, accuracy: Math.ceil((position.accuracy + added) / COARSE_METRES) * COARSE_METRES, exact: false };
}

/** What the window hands over, checked. Undefined when it is no position. */
export function positionOf(value: unknown): Position | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { latitude, longitude, accuracy, at, read, exact, ...rest } = value as Record<string, unknown>;
  const within = (number: unknown, least: number, most: number): number is number => typeof number === "number" && number >= least && number <= most;
  if (Object.keys(rest).length || !within(latitude, -90, 90) || !within(longitude, -180, 180) || !within(accuracy, 0, 10_000_000) || !within(at, 0, 8e15) || !within(read, at, 8e15) || typeof exact !== "boolean") return undefined;
  const position = { latitude, longitude, accuracy, at, read, exact };
  // One that says that it is rounded has to be.
  const again = coarse({ ...position, exact: true });
  return exact || again.latitude === latitude && again.longitude === longitude && accuracy >= COARSE_METRES ? position : undefined;
}

export const ageOf = ({ at, read }: Pick<Position, "at" | "read">) => read - at;
export const isOld = (position: Pick<Position, "at" | "read">) => ageOf(position) > OLD_MS;
export const coordinates = ({ latitude, longitude, exact }: Position) => [latitude, longitude].map((degrees) => degrees.toFixed(exact ? 5 : 2)) as [string, string];

/** Exactly what a model gets of it. It has numbers only, so nothing in it can be an instruction. */
export function positionText(position: Position): string {
  const { accuracy, at, exact } = position, [latitude, longitude] = coordinates(position), minutes = Math.round(ageOf(position) / 60_000);
  const about = accuracy < 1000 ? `${Math.max(1, Math.ceil(accuracy))} m` : `${Math.ceil(accuracy / 1000)} km`;
  return `The user is ${exact ? "at" : "near"} latitude ${latitude}, longitude ${longitude}, within about ${about}. Measured ${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC.`
    + (isOld(position) ? ` That was already ${minutes < 120 ? `${minutes} minutes` : `${Math.round(minutes / 60)} hours`} old when it was read, so the user can be somewhere else by now.` : "");
}

/**
 * Takes the coordinates out of a text that is written down, such as the log of what was sent or the words of a search. A model can have
 * shortened or lengthened them, so what counts are the first two decimals.
 */
export function withoutPosition(position: Position): (text: string) => string {
  const forms = [position.latitude, position.longitude].flatMap((degrees) => {
    const size = Math.abs(degrees), cut = size.toFixed(6).slice(0, -4), near = size.toFixed(2);
    return [cut, near].flatMap((form) => /\.\d0$/.test(form) && !form.endsWith(".00") ? [form, form.slice(0, -1)] : [form]);
  });
  const found = new RegExp(`(?<![\\d.])(?:${[...new Set(forms)].sort((a, b) => b.length - a.length).map((form) => form.replace(".", "\\.")).join("|")})\\d*`, "g");
  return (text) => text.replace(found, "…");
}
