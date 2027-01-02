import { describe, expect, it } from "vitest";
import { isFrozenScreen, type FrozenScreen } from "./screenFreeze.js";

const screen: FrozenScreen = {
  state: "frozen", id: "12345678-1234-4234-8234-123456789abc", at: "2027-01-02T01:30:00.000Z",
  app: "Browser", title: "A projector page", picture: "/9j/AAAA",
};

describe("the screen that somebody draws on", () => {
  it("takes only one with an id, a time and a JPEG as the answer", () => {
    expect(isFrozenScreen(screen)).toBe(true);
    expect(isFrozenScreen({ ...screen, id: "not-an-id" })).toBe(false);
    expect(isFrozenScreen({ ...screen, at: "never" })).toBe(false);
    expect(isFrozenScreen({ ...screen, picture: "" })).toBe(false);
    expect(isFrozenScreen({ ...screen, picture: "data:image/jpeg;base64,/9j/" })).toBe(false);
    expect(isFrozenScreen({ ...screen, picture: "<script>" })).toBe(false);
    expect(isFrozenScreen({ state: "refused", reason: "permission" })).toBe(false);
    expect(isFrozenScreen(null)).toBe(false);
  });
});
