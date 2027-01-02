import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { madePdf, madePicture, madeRtf, madeSound, readingProgram } from "./fileHelper.testProgram.js";

// Only the Mac app has this program.
const it = test.skipIf(process.platform === "win32");
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-file-helper-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });
const isRunning = (pid: number) => { try { return process.kill(pid, 0); } catch { return false; } };

it("gives a picture before the words in it, and hands over the file without its name", async () => {
  const { helper, log } = readingProgram(dir), has = vi.fn();
  expect(await helper.picture(madePicture({ shows: "a boat", words: "Hafen 7" }), true, undefined, has)).toEqual({ jpeg: expect.any(Buffer), text: "Hafen 7" });
  expect(has.mock.calls[0]![0].toString("latin1")).toMatch(/^\xff\xd8\xff\xe0Upright: a boat$/);
  expect(await helper.picture(madePicture({ words: "Hafen 7" }), false)).toMatchObject({ text: "" });
  expect(log()).toEqual([true, false].map((words) => expect.objectContaining({ argv: ["read-file"], version: 1, what: "readFile", kind: "picture", more: [2000, 1_500_000, words], env: expect.not.arrayContaining(["HOME"]) })));
});

it("gives each page of a PDF its text, and says which of them were only pictures", async () => {
  const { helper } = readingProgram(dir), file = madePdf(["Erste Seite", { looked: "둘째 쪽" }, "", "Fourth"]);
  expect(await helper.pdf(file)).toEqual({ pages: 4, texts: ["Erste Seite", "둘째 쪽", "", "Fourth"], looked: [2] });
  // One that is not there leaves its place empty.
  expect((await helper.pages(file, [2, 9, 4])).map((page) => page?.toString("latin1", 4))).toEqual(["Page 2", undefined, "Page 4"]);
  expect(await helper.document(madeRtf("An old letter"))).toBe("An old letter");
});

it("says why nothing of a file can be read", async () => {
  const { helper } = readingProgram(dir, 400);
  for (const [end, why] of [["locked", "locked"], ["tooLarge", "tooLarge"], ["silent", "empty"], ["unreadable", "damaged"], ["something new", "damaged"]] as const) await expect(helper.pdf(madePdf(["a"], { end }))).rejects.toMatchObject({ why });
  // It falls over the file, or never comes back from it.
  await expect(helper.picture(madePicture({ dies: true }), true)).rejects.toMatchObject({ why: "damaged" });
  await expect(helper.pdf(madePdf(["a"], { hangs: true }))).rejects.toMatchObject({ why: "damaged" });
});

it("ends with the one who asked, and leaves no program behind", async () => {
  const { helper, log } = readingProgram(dir), stop = new AbortController(), ended = helper.pdf(madePdf(["a"], { hangs: true }), stop.signal);
  ended.catch(() => undefined);
  await vi.waitFor(() => expect(log()).toHaveLength(1), 5000);
  stop.abort();
  await expect(ended).rejects.toThrow("aborted");
  await vi.waitFor(() => expect(isRunning(log()[0]!.pid)).toBe(false), 5000);
});

it("gives a sound piece by piece, and lets the program go when nobody wants the rest of it", async () => {
  const { helper, log } = readingProgram(dir), path = join(dir, "talk.m4a");
  writeFileSync(path, madeSound(60));
  const parts = helper.sound(path, 3600);
  expect((await parts.next()).value).toEqual({ facts: { seconds: 60, film: false } });
  await parts.return(undefined); expect(isRunning(log()[0]!.pid)).toBe(false);
  let bytes = 0; for await (const part of helper.sound(path, 30)) if ("bytes" in part) bytes += part.bytes.length;
  expect(bytes).toBe(30 * 32_000);
});

it("starts nothing that is not the program of the app any more, and does not blame the file for it", async () => {
  const { helper, swap, log } = readingProgram(dir);
  swap();
  await expect(helper.document(madeRtf("a"))).rejects.toThrow("could not be started");
  expect(log()).toEqual([]);
});
