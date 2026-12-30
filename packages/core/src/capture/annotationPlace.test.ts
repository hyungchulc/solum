import { expect, it } from "vitest";
import { annotationPlaceInWords } from "./annotationPlace.js";

it("says where a marked part is and how much of the picture it covers", () => {
  expect(annotationPlaceInWords({ x: 0.7, y: 0.05, width: 0.25, height: 0.4 }))
    .toBe("upper right, from 70% to 95% of the width and from 5% to 45% of the height, about 10% of the picture");
  const place = (x: number, y: number) => annotationPlaceInWords({ x, y, width: 0.02, height: 0.02 }).split(",")[0];
  expect([place(0, 0), place(0.5, 0), place(0, 0.5), place(0.5, 0.5), place(0.98, 0.5), place(0.5, 0.98), place(0.1, 0.9)])
    .toEqual(["upper left", "upper middle", "middle left", "middle", "middle right", "lower middle", "lower left"]);
  expect(annotationPlaceInWords({ x: 0.5, y: 0.5, width: 0.02, height: 0.02 })).toMatch(/about 1% of the picture$/);
  expect(annotationPlaceInWords({ x: 0, y: 0, width: 1, height: 1 })).toMatch(/^middle, from 0% to 100% .* about 100% of the picture$/);
});
