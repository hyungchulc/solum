import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { afterWorking, ASLEEP_MS, sinceStart, type Sleep } from "./workTime.js";

/** The computer sleeps when both clocks jump, and somebody sets the clock when only `wall` does. */
let jump = 0, wall = 0;
const watch = () => performance.now() + jump, now = () => Date.now() + jump + wall;
beforeEach(() => { jump = wall = 0; vi.useFakeTimers({ now: Date.parse("2030-01-01T12:00:00Z") }); });
afterEach(() => { vi.useRealTimers(); });

it("goes on with the time that was left when the computer was asleep for an hour, and tells when that was", () => {
  const over = vi.fn(), sleeps: [Sleep, number][] = [];
  const time = afterWorking(60_000, over, { watch, now, onSleep: (sleep, left) => sleeps.push([sleep, left]) });
  vi.advanceTimersByTime(20_000);
  jump += 3_600_000;
  // Who asks before the next look gets the same answer.
  expect(time.left()).toBe(40_000);
  expect(time.slept()).toEqual({ from: Date.parse("2030-01-01T12:00:20Z"), to: Date.parse("2030-01-01T13:00:20Z") });
  vi.advanceTimersByTime(39_999);
  expect(over).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(over).toHaveBeenCalledTimes(1);
  expect(sleeps).toHaveLength(1);
  expect(sleeps[0]![1]).toBe(40_000);
});

it("knows of a sleep also when nobody wants to be told", () => {
  const time = afterWorking(60_000, () => {}, { watch, now });
  jump += 3_600_000;
  expect(time.slept()).toEqual({ from: Date.parse("2030-01-01T12:00:00Z"), to: Date.parse("2030-01-01T13:00:00Z") });
  time.clear();
});

it("ends work that really takes too long, and counts a gap that is too short to be told from a busy moment", () => {
  const over = vi.fn();
  afterWorking(30_000, over, { watch, now });
  vi.advanceTimersByTime(5_000);
  jump += ASLEEP_MS - 2_000;
  vi.advanceTimersByTime(30_000 - 5_000 - ASLEEP_MS + 2_000 - 1);
  expect(over).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(over).toHaveBeenCalledTimes(1);
});

it("does not care when somebody sets the clock, and says nothing any more once it is cleared", () => {
  const over = vi.fn(), first = afterWorking(10_000, over, { watch, now });
  wall = 86_400_000;
  vi.advanceTimersByTime(4_000);
  wall = -86_400_000;
  expect(first.left()).toBe(6_000);
  expect(first.slept()).toBeUndefined();
  first.clear();
  vi.advanceTimersByTime(60_000);
  expect(over).not.toHaveBeenCalled();
});

it("reads a clock of this computer that goes forward", async () => {
  vi.useRealTimers();
  const before = sinceStart();
  await new Promise((done) => setTimeout(done, 100));
  // The clock of Windows goes on in steps of about 16 ms, so a wait can end that much too early.
  expect(sinceStart() - before).toBeGreaterThanOrEqual(60);
  expect(sinceStart() - before).toBeLessThan(5_000);
});
