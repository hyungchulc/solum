import type { AnnotationRect } from "./annotation.js";

const third = (middle: number, names: readonly [string, string, string]) => names[middle < 1 / 3 ? 0 : middle > 2 / 3 ? 2 : 1];
const percent = (value: number) => Math.round(value * 100);

/**
 * Where a marked part of the screen is, in words (#520). A model that gets no picture has only this to go by, so it says both the
 * rough place and the exact edges.
 */
export function annotationPlaceInWords({ x, y, width, height }: AnnotationRect): string {
  const down = third(y + height / 2, ["upper", "", "lower"]), across = third(x + width / 2, ["left", "", "right"]);
  const place = down && across ? `${down} ${across}` : down ? `${down} middle` : across ? `middle ${across}` : "middle";
  return `${place}, from ${percent(x)}% to ${percent(x + width)}% of the width and from ${percent(y)}% to ${percent(y + height)}% of the height, `
    + `about ${Math.max(1, percent(width * height))}% of the picture`;
}
