import type { NoticeList } from "@solum/core";
import { expect, it } from "vitest";
import { WaitingNotices } from "./waitingNotices.js";

const START = Date.parse("2026-12-31T10:00:00Z");
const list = (unseen: number, nextAt?: string) => ({ notices: [...Array(unseen).fill({ seen: false }), { seen: true }], unchecked: [], ...(nextAt && { nextAt }) }) as unknown as NoticeList;
/** Each look waits until the test answers it. */
function setUp() {
  const looks: { answer: (list: NoticeList) => void; fail: () => void }[] = [];
  let now = START;
  const waiting = new WaitingNotices(() => new Promise((resolve, reject) => { looks.push({ answer: resolve, fail: () => reject(new Error("away")) }); }), () => now);
  return { looks, waiting, pass: (ms: number) => { now += ms; } };
}
const settled = () => new Promise((resolve) => { setImmediate(resolve); });

it("answers at once with what is known, and looks again after a minute", async () => {
  const { looks, waiting, pass } = setUp();
  expect([waiting.current(), waiting.current(), looks.length]).toEqual([undefined, undefined, 1]);
  looks[0]!.answer(list(2)); await settled();
  expect([waiting.current(), looks.length]).toEqual([2, 1]);
  pass(59_000); expect([waiting.current(), looks.length]).toEqual([2, 1]);
  // While it looks, and when that fails, the last number stays, and it does not ask every two seconds.
  pass(1000); expect([waiting.current(), looks.length]).toEqual([2, 2]);
  looks[1]!.fail(); await settled();
  expect([waiting.current(), looks.length]).toEqual([2, 2]);
  pass(60_000); waiting.current(); expect(looks.length).toBe(3);
});

it("looks when the next task or event is due, but not more than once a second", async () => {
  const { looks, waiting, pass } = setUp();
  waiting.current(); looks[0]!.answer(list(0, new Date(START + 5000).toISOString())); await settled();
  pass(4999); expect([waiting.current(), looks.length]).toEqual([0, 1]);
  pass(1); waiting.current(); expect(looks.length).toBe(2);
  looks[1]!.answer(list(1, new Date(START).toISOString())); await settled();
  expect([waiting.current(), looks.length]).toEqual([1, 2]);
  pass(1000); waiting.current(); expect(looks.length).toBe(3);
});

it("takes the number of every list that the bell gets, and none from an older look", async () => {
  const { looks, waiting } = setUp();
  waiting.current();
  const bell = waiting.list();
  looks[1]!.answer(list(0)); await bell;
  // It began before somebody has seen them.
  looks[0]!.answer(list(3)); await settled();
  expect([waiting.current(), looks.length]).toEqual([0, 2]);
  await expect((async () => { const again = waiting.list(); looks[2]!.fail(); return again; })()).rejects.toThrow("away");
  expect(waiting.current()).toBe(0);
});
