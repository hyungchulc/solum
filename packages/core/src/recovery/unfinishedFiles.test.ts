import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { Recordings } from "../meetings/recordings.js";
import { clearUnfinishedFiles } from "./unfinishedFiles.js";

let dir: string, db: OneDb;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-unfinished-")); db = new OneDb({ workspaceDir: join(dir, "workspace") }); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const ID = "0b1f1a2a-696c-4230-b113-083ac437031f";
const old = (path: string, days: number, bytes = 10) => {
  const full = join(db.workspaceDir, path), at = new Date(Date.now() - days * 86_400_000);
  mkdirSync(dirname(full), { recursive: true }); writeFileSync(full, Buffer.alloc(bytes)); utimesSync(full, at, at);
  return full;
};

it("removes what a stop in the middle of writing has left, once it is old enough", async () => {
  const gone = [
    old(`model-updates.json.${ID}.tmp`, 2), old(`.workspace-identity.${ID}.tmp`, 2), old(`.recovery-journal.json.${ID}.tmp`, 2), old(`.backup-folder.${ID}.tmp`, 2),
    old("recovery/.run.json.4711.0a1b2c3d.new", 2), old(`recordings/${ID}.wav`, 2, 44),
    old(`incoming/${ID}.mp4`, 2, 5000), old(`incoming/${ID.replace("0", "1")}`, 2),
    old(`memory-forest/04-stm/노트.md.${ID}.tmp`, 31), old(`llm-wiki/.solum-meta/state.json.${ID}.tmp`, 31),
  ];
  const kept = [
    // Another program may be writing it now, and a page can hold words that are nowhere else.
    old(`.workspace-identity.${ID.replace("0", "1")}.tmp`, 0), old(`memory-forest/04-stm/new.md.${ID}.tmp`, 29),
    old(`incoming/${ID.replace("0", "2")}.wav`, 0), old(`incoming/${"0a".repeat(16)}.part`, 90),
    old("mine.tmp", 90), old(`notes.md.${ID}.tmp`, 90), old("memory-forest/04-stm/page.md", 90), old("memory-forest/04-stm/page.tmp", 90),
    // A recording with sound in it is somebody's meeting, also when nothing knows it.
    old(`recordings/${ID.replace("0", "1")}.wav`, 90, 46), old("recordings/mine.wav", 90, 44),
  ];
  expect(await clearUnfinishedFiles(db)).toBe(gone.length);
  expect(gone.filter(existsSync)).toEqual([]);
  expect(kept.filter((path) => !existsSync(path))).toEqual([]);
});

it("leaves the recording that is going on, and follows no link", async () => {
  new Recordings(db).start("Weekly");
  const live = join(db.workspaceDir, "recordings"), outside = join(dir, "outside"), theirs = join(outside, `page.md.${ID}.tmp`);
  const long = Date.now() + 90 * 86_400_000;
  mkdirSync(outside); writeFileSync(theirs, "mine"); symlinkSync(outside, join(db.workspaceDir, "llm-wiki"));
  mkdirSync(join(db.workspaceDir, "memory-forest")); symlinkSync(outside, join(db.workspaceDir, "memory-forest", "04-stm"));
  symlinkSync(theirs, join(db.workspaceDir, `.workspace-identity.${ID}.tmp`));
  expect(await clearUnfinishedFiles(db, long)).toBe(0);
  expect(existsSync(theirs)).toBe(true);
  expect(new Recordings(db).state()).not.toBeNull();
  expect(existsSync(live)).toBe(true);
});
