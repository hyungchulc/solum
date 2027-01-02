import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import type { CaptureChild } from "./nativeCaptureOwner.js";

/** Invented. Three bytes of a JPEG, and something behind them; the frozen screen of #954 keeps this format. */
export const PICTURE = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200_000, 9)]);
/** Invented. A HEIC header, as a stored capture has had since #955. */
export const HEIC_PICTURE = Buffer.concat([Buffer.from("\0\0\0\x18ftypheic", "latin1"), Buffer.alloc(200_000, 9)]);
export const WINDOW = {
  activeApp: { name: "Fixture editor", bundleId: "example.fixture" }, windowTitle: "Invented window", windowIdentity: "fixture:1", displayId: 1,
  visibleApps: [{ name: "Fixture editor", bundleId: "example.fixture" }], visibleNotificationApps: [], visibleWindowTitles: ["Invented window"],
  hasCompleteSourceInventory: true, secureFieldActive: false,
};
/** How the invented screen and the invented macOS are at this moment. */
export interface Screen {
  allowed: boolean;
  /** What the user would answer when macOS asks. */
  answer: boolean;
  window: object | null;
  text: string;
  /** Nothing has changed since the last picture that this helper has sent. */
  still: boolean;
  picture: boolean;
  /** How it behaves against the rules. */
  fault: "" | "ungranted" | "lost" | "other-window" | "dead" | "noise" | "silent" | "secure-later";
  /** How long it works on a picture after the grant. */
  ms: number;
  holdWarm?: boolean;
}

/** A program that speaks the wire of `solum-native-capture` over real pipes and never looks at a screen. */
export function captureHelper(dir: string, first: Partial<Screen> = {}) {
  const state = join(dir, "screen.json"), log = join(dir, "helper.log"), file = join(dir, "helper.cjs"), picture = join(dir, "screen.jpg"), heic = join(dir, "screen.heic");
  let screen: Screen = { allowed: true, answer: false, window: WINDOW, text: "synthetic nightjar 예산안", still: false, picture: true, fault: "", ms: 0, ...first };
  const put = (next: Partial<Screen>) => { if (next.holdWarm) writeFileSync(state + ".hold", ""); screen = { ...screen, ...next }; writeFileSync(state, JSON.stringify(screen)); };
  put({});
  writeFileSync(log, ""); writeFileSync(picture, PICTURE); writeFileSync(heic, HEIC_PICTURE);
  writeFileSync(file, `
const fs = require("node:fs"), [state, log, picture, heic] = ${JSON.stringify([state, log, picture, heic])};
const screen = () => JSON.parse(fs.readFileSync(state, "utf8")), note = (what) => fs.appendFileSync(log, what + "\\n");
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
let shown = false, last = 0, now, wantPicture = "heic";
note("start");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const p = JSON.parse(line), s = screen(), id = p.id, permitted = s.allowed;
  if (p.type !== "grant") { if (id <= last) process.exit(9); last = id; }
  if (s.fault === "silent" && p.type !== "status") return;
  if (p.type === "status") return send({ type: "status", id, permitted });
  if (p.type === "warm") {
    if (s.holdWarm) note("warm");
    const ready = () => fs.existsSync(state + ".hold") ? setTimeout(ready, 10) : send({ type: "ready", id, permitted });
    return ready();
  }
  if (p.type === "ask") { note("ask"); fs.writeFileSync(state, JSON.stringify({ ...s, allowed: s.answer })); return send({ type: "asked", id, permitted: s.answer }); }
  if (p.type === "prepare") { now = s.window; if (!permitted) return send({ type: "prepared", id, permitted }); note("prepare"); return send({ type: "prepared", id, permitted, ...(now && { context: now }) }); }
  const at = new Date().toISOString();
  const sample = (more) => ({ type: "sample", id, permitted: true, sample: { context: now, text: s.text, capturedAt: at, ...more } });
  if (p.type === "capture") {
    wantPicture = p.picture === "jpeg" ? "jpeg" : "heic";
    if (p.fresh) shown = false;
    if (s.fault === "ungranted") return send(sample());
    return send({ type: "revalidate", id, permitted, context: s.fault === "other-window" ? { ...now, windowIdentity: "fixture:2" } : now });
  }
  if (p.type !== "grant") process.exit(9);
  if (!p.allowed) return send({ type: "sample", id, permitted });
  note("pixels");
  // The picture goes at once, before the text is ready; a screen that did not change sends neither. HEIC for a stored
  // capture (or its JPEG fallback); JPEG for the frozen screen, as the daemon asked in the capture request.
  const same = s.still && shown;
  if (!same && s.picture) send({ type: "frame", id, permitted, frame: { context: now, capturedAt: at, picture: fs.readFileSync(wantPicture === "jpeg" ? picture : heic).toString("base64") } });
  const finish = () => {
    if (s.fault === "dead") process.exit(1);
    if (s.fault === "noise") return process.stdout.write("something else\\n");
    if (s.fault === "lost") return send({ ...sample(), permitted: false });
    if (s.fault === "secure-later") return send(sample({ context: { ...now, secureFieldActive: true } }));
    if (same) return send({ type: "sample", id, permitted, unchanged: true });
    shown = true; send(sample());
  };
  if (s.ms === 0) return finish();
  setTimeout(finish, s.ms);
});
`);
  return {
    put,
    releaseWarm: () => unlinkSync(state + ".hold"),
    launch: (): CaptureChild => spawn(process.execPath, [file], { stdio: ["pipe", "pipe", "ignore"], env: { PATH: "/usr/bin:/bin" } }),
    /** What it was asked to do, in order. */
    log: () => readFileSync(log, "utf8").split("\n").filter(Boolean),
    count: (what: string) => readFileSync(log, "utf8").split("\n").filter((line) => line === what).length,
  };
}
