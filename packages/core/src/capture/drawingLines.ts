/**
 * A drawing as a model writes it: one line for each thing that the hand draws, in that order, as in
 *
 *     card 60
 *     box glass 40,6 4x40 sky "glass"
 *     arrow sun glass yellow "light"
 *
 * It takes a third of the letters that the same drawing takes as JSON. So within the same seconds a model draws three times as much, and
 * each line is there to be drawn as soon as it ends. What is read here is a value like that of the JSON, which `sanitizeAnswerDrawing`
 * then looks through: it alone decides what can be drawn. A line that cannot be read is left out, and the others stay.
 *
 * The desktop app imports this file too, so nothing here may need Node at run time.
 */

/** The pens. Each has a tone of its own for light and dark (`--pen-…` in `apps/desktop/src/index.css`). */
export const DRAWING_COLORS = ["black", "gray", "brown", "red", "orange", "yellow", "green", "teal", "sky", "blue", "purple", "pink"] as const;
export type DrawingColor = (typeof DRAWING_COLORS)[number];

/** Things that are known by their picture. They are icons of Lucide, and the desktop app has the lines of each (`apps/desktop/src/drawing/icons.ts`). */
export const DRAWING_ICONS = `
  sun moon star cloud cloud-rain snowflake flame droplet droplets waves wind zap leaf sprout flower tree-pine tree-deciduous mountain earth thermometer
  magnet atom dna microscope telescope flask-conical test-tube pill syringe bone brain heart eye ear hand footprints user users baby dog cat bird fish
  bug smartphone tablet laptop monitor tv watch camera video mic speaker headphones radio printer keyboard mouse gamepad-2 battery plug power lightbulb
  cpu memory-stick hard-drive server database router wifi bluetooth antenna satellite-dish radio-tower fingerprint glasses projector fan heater
  refrigerator washing-machine microwave cooking-pot coffee utensils lamp-desk bed armchair shirt umbrella car bus truck train-front plane ship bike
  rocket fuel house building-2 factory store hospital school landmark warehouse key lock shield mail message-circle phone bell calendar clock hourglass
  timer file-text folder book-open newspaper image music film map map-pin compass flag gift package shopping-cart credit-card banknote coins wallet
  receipt piggy-bank chart-line chart-column chart-pie scale calculator wrench hammer cog gauge scissors pencil paintbrush ruler funnel search trash-2
  recycle link code terminal bot graduation-cap briefcase check x triangle-alert thumbs-up smile
`.trim().split(/\s+/);

/** Most points of one outline, and of all in a shape. A curve of a path is so many short lines that none of them is longer than `SHORT`. */
const MOST_POINTS = 480, SHORT = 2;
const partsOf = (...points: PathPoint[]) => Math.min(40, Math.max(6, Math.ceil(points.reduce((sum, [x, y], at) => (at ? sum + Math.hypot(x - points[at - 1]![0], y - points[at - 1]![1]) : 0), 0) / SHORT)));
export type PathPoint = readonly [x: number, y: number];

/** How many numbers each command of a path takes. */
const TAKES: Readonly<Record<string, number>> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
const PIECE = /\s*,?\s*(?:([MLHVCSQTAZ])|([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?))/iy;
/** The fourth and the fifth number of an arc are one digit, and the next number can follow at once. */
const FLAG = /\s*,?\s*()([01])/y;

/** The points of an arc of an ellipse, as SVG describes it (F.6.5 of SVG 1.1). */
function arc([x1, y1]: PathPoint, rx: number, ry: number, lean: number, large: boolean, sweep: boolean, [x2, y2]: PathPoint): PathPoint[] {
  rx = Math.abs(rx); ry = Math.abs(ry);
  if (!rx || !ry || (x1 === x2 && y1 === y2)) return [[x2, y2]];
  const turn = (lean * Math.PI) / 180, [cos, sin] = [Math.cos(turn), Math.sin(turn)], [dx, dy] = [(x1 - x2) / 2, (y1 - y2) / 2], px = cos * dx + sin * dy, py = cos * dy - sin * dx;
  const wide = Math.sqrt((px / rx) ** 2 + (py / ry) ** 2);
  if (wide > 1) { rx *= wide; ry *= wide; }
  const part = (rx * py) ** 2 + (ry * px) ** 2, by = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, ((rx * ry) ** 2 - part) / (part || 1)));
  const [qx, qy] = [(by * rx * py) / ry, (-by * ry * px) / rx], [cx, cy] = [cos * qx - sin * qy + (x1 + x2) / 2, sin * qx + cos * qy + (y1 + y2) / 2];
  const from = Math.atan2((py - qy) / ry, (px - qx) / rx);
  let round = Math.atan2((-py - qy) / ry, (-px - qx) / rx) - from;
  if (sweep && round < 0) round += 2 * Math.PI;
  if (!sweep && round > 0) round -= 2 * Math.PI;
  const steps = Math.min(60, Math.max(3, Math.ceil(Math.abs(round) / (Math.PI / 12)), Math.ceil((Math.abs(round) * Math.max(rx, ry)) / SHORT)));
  return Array.from({ length: steps }, (_, at): PathPoint => {
    if (at === steps - 1) return [x2, y2];
    const angle = from + (round * (at + 1)) / steps, [u, v] = [rx * Math.cos(angle), ry * Math.sin(angle)];
    return [cx + cos * u - sin * v, cy + sin * u + cos * v];
  });
}

/**
 * The lines of a path in SVG, each as points. One that ends where it began is closed. Undefined when the path has anything that is not of
 * its grammar, or too much.
 */
export function outlinesOf(path: string): PathPoint[][] | undefined {
  const pieces: (string | number)[] = [];
  for (let end = 0, curve = false, since = 0; end < path.trimEnd().length;) {
    const piece = curve && (since % 7 === 3 || since % 7 === 4) ? FLAG : PIECE;
    piece.lastIndex = end;
    const found = piece.exec(path);
    if (!found || pieces.length > 4 * MOST_POINTS) return undefined;
    end = piece.lastIndex;
    if (found[1]) { curve = /a/i.test(found[1]); since = 0; } else since++;
    pieces.push(found[1] || Number(found[2]));
  }
  const lines: PathPoint[][] = [];
  let at: PathPoint = [0, 0], start: PathPoint = at, command = "", bend: PathPoint | undefined, bent = "", count = 0;
  const go = (...points: PathPoint[]) => { if (!lines.length) return; lines.at(-1)!.push(...points); at = points.at(-1)!; count += points.length; };
  for (let index = 0; index < pieces.length;) {
    if (typeof pieces[index] === "string") command = pieces[index++] as string;
    else if (!command || /z/i.test(command)) return undefined;
    const kind = command.toUpperCase(), takes = TAKES[kind]!, n = pieces.slice(index, index + takes) as number[];
    if (n.length < takes || n.some((value) => typeof value !== "number" || !Number.isFinite(value)) || (kind !== "M" && !lines.length)) return undefined;
    index += takes;
    const own = command === kind, [x, y] = own ? [0, 0] : at, on = (from: number): PathPoint => [n[from]! + x, n[from + 1]! + y];
    const mirrored = (after: string): PathPoint => (bend && after.includes(bent) ? [2 * at[0] - bend[0], 2 * at[1] - bend[1]] : at);
    let control: PathPoint | undefined;
    if (kind === "M") { at = start = on(0); lines.push([at]); count++; command = own ? "L" : "l"; }
    else if (kind === "L") go(on(0));
    else if (kind === "H") go([n[0]! + x, at[1]]);
    else if (kind === "V") go([at[0], n[0]! + y]);
    else if (kind === "A") go(...arc(at, n[0]!, n[1]!, n[2]!, n[3] !== 0, n[4] !== 0, on(5)));
    else if (kind === "Z") { if (at[0] !== start[0] || at[1] !== start[1]) go(start); }
    else {
      const cubic = kind === "C" || kind === "S", from = at, to = on(takes - 2), one = kind === "C" ? on(0) : kind === "S" ? mirrored("CS") : kind === "Q" ? on(0) : mirrored("QT");
      control = kind === "C" ? on(2) : kind === "S" ? on(0) : one;
      const two = control, parts = partsOf(from, one, two, to);
      go(...Array.from({ length: parts }, (_, step): PathPoint => {
        const t = (step + 1) / parts, u = 1 - t, value = (axis: 0 | 1) => cubic ? u ** 3 * from[axis] + 3 * u * u * t * one[axis] + 3 * u * t * t * two[axis] + t ** 3 * to[axis] : u * u * from[axis] + 2 * u * t * one[axis] + t * t * to[axis];
        return [value(0), value(1)];
      }));
    }
    [bend, bent] = [control, kind];
    if (count > MOST_POINTS) return undefined;
  }
  const whole = lines.filter((line) => line.length > 1);
  return whole.length ? whole : undefined;
}

/** What a model may also call a pen. */
const ALSO: Readonly<Record<string, DrawingColor>> = { grey: "gray", white: "gray", silver: "gray", gold: "yellow", cyan: "sky", lightblue: "sky", navy: "blue", violet: "purple", magenta: "pink", lime: "green" };
const colorOf = (word: string): DrawingColor | undefined => { const name = word.toLowerCase(); return DRAWING_COLORS.find((color) => color === name) ?? (Object.hasOwn(ALSO, name) ? ALSO[name] : undefined); };

const WORDS = /["“”„]((?:[^"“”„\\]|\\.)*)["“”]/;
const NUMBER = "-?(?:\\d+\\.?\\d*|\\.\\d+)", NUMBERS = new RegExp(`^${NUMBER}(?:[,x×]${NUMBER})*$`), POINT = new RegExp(`^(${NUMBER}),(${NUMBER})$`);
/** A path begins with a point that it moves to. */
const PATH = /(?:^|\s)[Mm]\s*-?[\d.]/;
const round = (value: number) => Math.round(value * 1e4) / 1e4;

interface Frame { place: "card" | "picture"; high: number }
/** The first line: what the drawing stands on. A card is 100 wide and so high, and on the picture 100 is its whole width and its whole height. */
function frameOf(line: string): Frame | undefined {
  const [, place, high] = /^(card|picture)\b\s*:?\s*(?:100\s*[x×]\s*)?(\d+(?:\.\d+)?)?/i.exec(line) ?? [];
  if (!place) return undefined;
  return place.toLowerCase() === "picture" ? { place: "picture", high: 100 } : { place: "card", high: Number(high) || 60 };
}

/** One line, as the value of a shape. `known` has the names of the parts before it. */
function shapeOf(line: string, { place, high }: Frame, known: Set<string>): Record<string, unknown> | undefined {
  const words = WORDS.exec(line), text = words?.[1]!.replace(/\\n/g, " ").replace(/\\(.)/g, "$1");
  let rest = (words ? `${line.slice(0, words.index)} ${line.slice(words.index + words[0].length)}` : line).trim();
  const kind = /^[a-z]+/i.exec(rest)?.[0].toLowerCase() ?? "", path = kind === "shape" ? PATH.exec(rest) : null, lines = path && outlinesOf(rest.slice(path.index));
  if (path) rest = rest.slice(0, path.index);
  const tokens = rest.slice(kind.length).replace(/(\d)\s*([,x×])\s*(?=-?[\d.])/g, "$1$2").split(/\s+/).filter(Boolean);
  const x = (value: number) => round(value / 100), y = (value: number) => round(value / high), size = (value: number) => round(value / Math.min(100, high));
  const point = (value: string) => { const found = POINT.exec(value); return found ? { x: x(Number(found[1])), y: y(Number(found[2])) } : undefined; };

  if (kind === "arrow" || kind === "line") {
    const stops: (string | { x: number; y: number })[] = [], more: Record<string, unknown> = {};
    for (const token of tokens) {
      const on = point(token), color = known.has(token) ? undefined : colorOf(token);
      if (on) stops.push(on);
      else if (/^(?:dashed|dotted)$/i.test(token)) more.dashed = true;
      else if (color) more.color = color;
      else if (known.has(token) || !NUMBERS.test(token)) stops.push(token);
    }
    // A line can have a name too, as a wall has to which something goes.
    if (stops.length > 2 && typeof stops[0] === "string" && !known.has(stops[0])) more.id = stops.shift();
    if (stops.length < 2) return undefined;
    const via = stops.slice(1, -1).filter((stop) => typeof stop !== "string");
    return { kind, from: stops[0], to: stops.at(-1), ...(via.length && { via }), ...more, text };
  }

  const names: string[] = [], n: number[] = [], points: { x: number; y: number }[] = [];
  let color: DrawingColor | undefined;
  tokens.forEach((token, index) => {
    const pen = index || kind === "dots" || kind === "text" ? colorOf(token) : undefined, on = point(token);
    if (on) points.push(on);
    if (!index && /^\d+$/.test(token) && POINT.test(tokens[1] ?? "")) names.push(token);
    else if (NUMBERS.test(token)) n.push(...token.split(/[,x×]/).map(Number));
    else if (pen) color = pen;
    else names.push(token);
  });
  const [id, picture = id] = names, more = { ...(color && { color }), text };
  if (kind === "text") return { kind: "label", x: x(n[0]!), y: y(n[1]!), centred: true, ...more };
  if (kind === "dots") return { kind, points, ...(names[0] && { id }), ...more };
  if (kind === "shape") return lines ? { kind, lines: lines.map((line) => line.map(([a, b]) => ({ x: x(a), y: y(b) }))), id, ...more } : undefined;
  if (kind === "box" || kind === "area") return { kind, x: x(n[0]!), y: y(n[1]!), width: x(n[2]!), height: y(n[3]!), id, ...more };
  if (kind === "circle") return { kind, x: x(n[0]!), y: y(n[1]!), r: size(n[2]!), id, ...more };
  if (kind === "icon") return { kind, icon: picture, x: x(n[0]!), y: y(n[1]!), size: size(n[2] ?? 14), id, ...more };
  return undefined;
}

/**
 * The drawing in these lines as far as they are complete, for `sanitizeAnswerDrawing`. `ended` is false while the last line can still go on.
 * Undefined until the first line says what the drawing stands on. What cannot be read is there as undefined, so that it is counted.
 */
export function readDrawingLines(text: string, ended: boolean): Record<string, unknown> | undefined {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (!ended) lines.pop();
  const all = lines.map((line) => line.trim().replace(/^[-*•]\s+/, "")).filter((line) => line && !/^(?:#|\/\/)/.test(line)), frame = all.length ? frameOf(all[0]!) : undefined;
  if (!frame) return undefined;
  const known = new Set<string>(), shapes = all.slice(1).map((line) => { const shape = shapeOf(line, frame, known); if (typeof shape?.id === "string") known.add(shape.id); return shape; });
  return { place: frame.place, ...(frame.place === "card" && { height: frame.high / 100 }), shapes };
}
