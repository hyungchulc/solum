import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureWindow, chooseCapture, mayCapture, OneDb, RecordSearch, SECURE_SKIPS_KEY, updateSettings } from "@solum/core";
import { captureHelper, HEIC_PICTURE, PICTURE, WINDOW } from "./nativeCapture.testPrograms.js";
import { NativeCaptureOwner } from "./nativeCaptureOwner.js";

let root: string, db: OneDb, other: OneDb, owner: NativeCaptureOwner | undefined, helper: ReturnType<typeof captureHelper>;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "solum-owned-capture-"));
  const workspaceDir = join(root, "workspace"), fixture = join(root, "fixture");
  mkdirSync(fixture);
  db = new OneDb({ workspaceDir }); other = new OneDb({ workspaceDir });
  chooseCapture(db, true);
  helper = captureHelper(fixture);
});
afterEach(() => {
  owner?.close(); owner = undefined; other.close(); db.close();
  const second = helper.count("second");
  rmSync(root, { recursive: true, force: true, maxRetries: 10 });
  expect(second, "two helpers that look at the screen").toBe(0);
});
const another = async (authorized: () => boolean) => { owner?.close(); await helper.gone(); return owner = new NativeCaptureOwner(db, helper.launch, authorized); };
const start = async () => (await another(() => mayCapture(db))).open();
const uploads = () => { const dir = join(root, "workspace", "uploads"); return existsSync(dir) ? readdirSync(dir) : []; };
async function nothingStored() {
  // A picture stored at once and removed again when its text was refused may leave the empty uploads folder.
  expect([db.listRecords({ captures: true }), await new RecordSearch(db).search("nightjar"), db.listAttachments(), uploads()]).toEqual([[], [], [], []]);
}

// Only a Mac captures, and the pipes and time limits here are those of its helper.
describe.skipIf(process.platform === "win32")("the pipe to the helper", () => {
  it("stores the picture and the text of the window that was allowed, for the Timeline and the search", async () => {
    expect(await start()).toBe(true);
    expect([await owner!.capture(), helper.log()]).toEqual(["stored", ["start", "prepare", "pixels"]]);
    const [record] = db.listRecords({ captures: true });
    expect(record).toMatchObject({ type: "capture", provenance: "ocr", body: "synthetic nightjar 예산안", properties: { source: "solum-native-screen" }, attachments: [{ name: "screen.heic", mimeType: "image/heic", sizeBytes: HEIC_PICTURE.length }] });
    expect(readFileSync(join(root, "workspace", record!.attachments[0]!.relativePath))).toEqual(HEIC_PICTURE);
    expect(await new RecordSearch(db).search("예산안")).toMatchObject([{ recordId: record!.id }]);
    expect(captureWindow(db).frames).toMatchObject([{ id: record!.id, app: "Fixture editor", picture: record!.attachments[0]!.id }]);
    owner!.close(); expect(await owner!.capture()).toBe("skipped");
  });

  it("stores the picture before the text is read, and adds the text when it arrives", async () => {
    helper.put({ ms: 1500 });
    expect(await start()).toBe(true);
    const work = owner!.capture();
    await vi.waitFor(() => expect(db.listRecords({ captures: true })).toHaveLength(1), { timeout: 1200 });
    const [early] = db.listRecords({ captures: true });
    expect(early).toMatchObject({ title: "Invented window", body: "", attachments: [{ mimeType: "image/heic", sizeBytes: HEIC_PICTURE.length }] });
    expect(await new RecordSearch(db).search("nightjar")).toEqual([]);
    expect(await work).toBe("stored");
    const [record] = db.listRecords({ captures: true });
    expect(record).toMatchObject({ id: early!.id, body: "synthetic nightjar 예산안" });
    expect(await new RecordSearch(db).search("예산안")).toMatchObject([{ recordId: record!.id }]);
  });

  describe("for a question about the screen (#954)", () => {
    /** One that somebody asked for while recording is off, and the helper that took it. */
    const ask = async (at?: { x: number; y: number }) => {
      chooseCapture(db, false);
      const taken = await (await another(() => true)).freeze(false, at);
      if (taken?.state !== "frozen") throw new Error(JSON.stringify(taken));
      return taken;
    };

    it("has the picture at once and the text later, says which display is meant, and writes nothing", async () => {
      helper.put({ ms: 1_500 });
      const taken = await ask({ x: 720, y: 450 }), busy = await Promise.race([taken.text, "still reading"]);
      expect(taken).toMatchObject({ app: "Fixture editor", title: "Invented window", at: expect.stringMatching(/Z$/) });
      expect(taken.picture).toEqual(PICTURE);
      expect(busy).toBe("still reading");
      // The next one does not wait for that text either.
      const next = await owner!.freeze(false);
      expect([next?.state, await Promise.race([taken.text, "still reading"])]).toEqual(["frozen", "still reading"]);
      expect(await taken.text).toBe("synthetic nightjar 예산안");
      expect([db.countRecords({ type: "capture" }), db.listAttachments(), uploads()]).toEqual([0, [], []]);
      expect(helper.log()).toEqual(["start", 'question {"x":720,"y":450}', "pixels", "question {}", "pixels"]);
    });

    it("looks again when another window came to the front in between, and gives up after three times", async () => {
      helper.put({ switches: 2 });
      expect((await ask()).app).toBe("Fixture editor");
      expect([helper.count("question {}"), helper.count("pixels")]).toEqual([3, 1]);
      for (const screen of [{ switches: 3 }, { switches: 0, fault: "failed" }] as const) {
        helper.put(screen);
        const before = helper.count("question {}");
        expect(await (await another(() => true)).freeze(false)).toEqual({ state: "refused", reason: "helper" });
        expect(helper.count("question {}") - before).toBe(3);
      }
    });

    it("keeps the picture without a text when the helper ends, and says when the rules refuse what was read", async () => {
      helper.put({ fault: "dead", ms: 50 });
      expect(await (await ask()).text).toBe("");
      for (const fault of ["refused-text", "secure-later"] as const) {
        helper.put({ fault });
        expect(await (await ask()).text, fault).toBeUndefined();
      }
    });

    it("believes no helper that gives a picture of another window or without a yes", async () => {
      chooseCapture(db, false);
      for (const fault of ["ungranted", "other-window", "silent"] as const) {
        helper.put({ fault });
        const work = (await another(() => true)).freeze(false);
        if (fault === "silent") { await vi.waitFor(() => expect(helper.log().at(-1)).toBe("start")); setTimeout(() => owner!.close(), 100); }
        expect((await work)?.state ?? "gone", fault).not.toBe("frozen");
      }
      expect(helper.count("pixels")).toBe(0);
    });

    it("leaves what the recording remembers of the screen alone", async () => {
      await start();
      helper.put({ still: true });
      expect(await owner!.capture()).toBe("stored");
      const taken = await owner!.freeze(false);
      expect(taken?.state === "frozen" && await taken.text).toBe("synthetic nightjar 예산안");
      expect([await owner!.capture(), helper.count("start")]).toEqual(["unchanged", 1]);
    });

    it("has its picture while the recording still reads a screen, and the recording while a question is read, from one helper", async () => {
      helper.put({ ms: 800 });
      await start();
      const stored = owner!.capture();
      await vi.waitFor(() => expect(db.listRecords({ captures: true })).toMatchObject([{ body: "" }]));
      const taken = await owner!.freeze(false), body = db.listRecords({ captures: true })[0]!.body;
      expect([taken?.state, body, await stored]).toEqual(["frozen", "", "stored"]);
      const again = owner!.capture();
      await vi.waitFor(() => expect(db.countRecords({ type: "capture" })).toBe(2));
      expect([taken?.state === "frozen" && await taken.text, await again, helper.count("start")]).toEqual(["synthetic nightjar 예산안", "stored", 1]);
    });

    it("asks for one screen after the other when all come at once", async () => {
      helper.put({ ms: 50 });
      await start();
      const [stored, ...questions] = await Promise.all([owner!.capture(), owner!.freeze(false), owner!.freeze(false, { x: 1, y: 2 }), owner!.open()]);
      expect([stored, questions]).toMatchObject(["stored", [{ state: "frozen" }, { state: "frozen" }, true]]);
      expect(helper.log()).toEqual(["start", "prepare", "pixels", "question {}", "pixels", 'question {"x":1,"y":2}', "pixels"]);
    });
  });

  it("starts one helper for all who ask, and the next one only when that is gone", async () => {
    await another(() => mayCapture(db));
    expect([await Promise.all([owner!.open(), owner!.open(), owner!.freeze(false)]), helper.count("start")]).toMatchObject([[true, true, { state: "frozen" }], 1]);
    for (let round = 2; round < 6; round++) {
      owner!.close();
      expect([await owner!.open(), await owner!.capture(), helper.count("start")]).toEqual([true, "stored", round]);
    }
    // Ended again before the last one was gone: nobody starts.
    owner!.close();
    const late = owner!.open();
    owner!.close();
    expect([await late, owner!.alive]).toEqual([undefined, false]);
    expect([await owner!.open(), helper.count("start")]).toEqual([true, 6]);
  });

  it("says when macOS gives no picture although everything allows it, which is no screen that was left out", async () => {
    helper.put({ fault: "failed" });
    await start();
    expect([await owner!.capture(), owner!.alive, helper.count("pixels")]).toEqual(["failed", true, 0]);
    await nothingStored();
    helper.put({ fault: "" });
    expect(await owner!.capture()).toBe("stored");
  });

  it("asks nothing about the screen without the permission of macOS, and ends when it is taken away", async () => {
    helper.put({ allowed: false });
    expect([await start(), owner!.permitted, helper.log()]).toEqual([false, false, ["start"]]);
    helper.put({ answer: true }); expect(await owner!.ask()).toBe(true);
    helper.put({ allowed: false });
    expect([await owner!.capture(), owner!.alive, owner!.permitted, helper.count("prepare")]).toEqual(["skipped", false, false, 0]);
    await nothingStored();
  });

  it("stores nothing once the user has switched it off, paused it or excluded the app, also in the middle", async () => {
    for (const change of [() => chooseCapture(other, false), () => updateSettings(other, { privacy: { excludeApps: ["Fixture editor"] } }), () => owner!.close()]) {
      chooseCapture(db, true); updateSettings(db, { privacy: { excludeApps: [] } });
      helper.put({ ms: 150 });
      expect(await start()).toBe(true);
      const before = helper.count("pixels"), work = owner!.capture();
      while (helper.count("pixels") === before) await new Promise((done) => setTimeout(done, 5));
      change();
      expect(await work).toBe("skipped");
    }
    await nothingStored();
  });

  it("asks for no pixels of an excluded app or title, a password field or no window at all", async () => {
    updateSettings(db, { privacy: { excludeApps: ["Bank"] } });
    const bank = { name: "Bank", bundleId: "example.bank" };
    await start();
    for (const window of [{ ...WINDOW, activeApp: bank, visibleApps: [bank] }, { ...WINDOW, windowTitle: "My Bank" }, { ...WINDOW, secureFieldActive: true }, { ...WINDOW, secureFieldActive: undefined }, null]) {
      helper.put({ window });
      expect(await owner!.capture()).toBe("skipped");
    }
    expect([helper.count("pixels"), helper.count("prepare"), db.getSetting(SECURE_SKIPS_KEY)]).toEqual([0, 5, 2]);
    await nothingStored();
  });

  it("goes by the user's switch for password fields", async () => {
    helper.put({ window: { ...WINDOW, secureFieldActive: true } });
    updateSettings(db, { privacy: { skipSecureFields: false } });
    await start();
    expect(await owner!.capture()).toBe("stored");
    updateSettings(db, { privacy: { skipSecureFields: true } });
    expect([await owner!.capture(), db.listRecords({ captures: true }).length]).toEqual(["skipped", 1]);
  });

  it.each(["ungranted", "lost", "other-window", "dead", "noise", "secure-later"] as const)("believes no helper that is %s", async (fault) => {
    helper.put({ fault });
    expect(await start()).toBe(true);
    expect(await owner!.capture()).toBe("skipped");
    await nothingStored();
  });

  it("keeps a screen that stands still once, but not when the first one was not stored", async () => {
    updateSettings(db, { privacy: { excludeNotificationKeywords: ["invented code"] } });
    helper.put({ still: true, text: "Your invented code" });
    await start();
    expect(await owner!.capture()).toBe("skipped");
    updateSettings(db, { privacy: { excludeNotificationKeywords: [] } });
    expect([await owner!.capture(), await owner!.capture(), await owner!.capture()]).toEqual(["stored", "unchanged", "unchanged"]);
    helper.put({ still: false }); expect(await owner!.capture()).toBe("stored");
    expect(db.listRecords({ captures: true })).toHaveLength(2);
  });

  it.runIf(process.platform === "linux")("leaves no other program that solumd starts a way to the helper", async () => {
    const pipes = (pid: number | undefined) => readdirSync(`/proc/${pid}/fd`)
      .map((fd) => { try { return readlinkSync(`/proc/${pid}/fd/${fd}`); } catch { return ""; } }).filter((name) => /^(?:socket|pipe):/.test(name));
    // Whoever runs the tests can have left this process pipes that every program gets, as a runner of GitHub does. Those are not the helper's.
    const before = new Set(pipes(process.pid));
    expect(await start()).toBe(true);
    const helpers = pipes(process.pid).filter((name) => !before.has(name));
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: ["ignore", "ignore", "ignore"] });
    try {
      // The pipes are there, and they are not among what the other program got.
      expect(helpers.length).toBeGreaterThan(1);
      expect(pipes(child.pid).filter((name) => helpers.includes(name))).toEqual([]);
    } finally { child.kill("SIGKILL"); }
    expect(await owner!.capture()).toBe("stored");
  });

  it.skipIf(!process.env.SOLUM_SYNTHETIC_SWIFT_FIXTURE)("takes what the real Swift encoder sends over the same pipes", async () => {
    const binary = process.env.SOLUM_SYNTHETIC_SWIFT_FIXTURE!;
    owner = new NativeCaptureOwner(db, () => spawn(binary, ["--synthetic-owned-capture-test"], { stdio: ["pipe", "pipe", "ignore"], env: { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" } }), () => mayCapture(db));
    expect([await owner.open(), await owner.warm()]).toEqual([true, true]);
    const stored = owner.capture();
    await vi.waitFor(() => expect(db.listRecords({ captures: true })).toMatchObject([{ body: "" }]));
    // The text of that capture is still read.
    const taken = await owner.freeze(false, { x: 720, y: 450 });
    expect([db.listRecords({ captures: true })[0]!.body, await stored]).toEqual(["", "stored"]);
    expect(await new RecordSearch(db).search("nightjar")).toMatchObject([{ recordId: db.listRecords({ captures: true })[0]!.id }]);
    expect(taken).toMatchObject({ state: "frozen", app: "Fixture Editor", title: "Synthetic native fixture" });
    expect(taken?.state === "frozen" && [taken.picture.subarray(0, 3).toString("hex"), await taken.text]).toEqual(["ffd8ff", "Synthetic nightjar fixture 예산안"]);
  }, 30_000);
});
