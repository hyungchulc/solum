import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import type { CaptureChild } from "./nativeCaptureOwner.js";

/** How the invented Mac is at this moment. */
export interface Mac {
  using: string[];
  /** What macOS shows as the name of a program. One that is not in it has its own name there, and an empty one has none. */
  names: Record<string, string>;
  awake: boolean;
  /** False as before macOS 14.2. */
  known: boolean;
  allowed: boolean;
  /** What the user would answer when macOS asks. */
  answer: boolean;
  /** The value of every sample of the call app. */
  level: number;
  /** Ends the sound by itself. */
  gone: boolean;
  fault: "" | "silent" | "noise" | "ungranted" | "dead";
}

/** A program that speaks the wire of `solum-native-capture --meeting-v1` over real pipes. It opens no microphone and hears no program. */
export function meetingHelper(dir: string, first: Partial<Mac> = {}) {
  const state = join(dir, "mac.json"), log = join(dir, "meeting.log"), file = join(dir, "meeting.cjs");
  let mac: Mac = { using: [], names: {}, awake: true, known: true, allowed: true, answer: false, level: 1000, gone: false, fault: "", ...first };
  const put = (next: Partial<Mac>) => { mac = { ...mac, ...next }; writeFileSync(state, JSON.stringify(mac)); };
  put({});
  writeFileSync(log, "");
  writeFileSync(file, `
const fs = require("node:fs"), [state, log] = ${JSON.stringify([state, log])};
let mac = JSON.parse(fs.readFileSync(state, "utf8")), last = 0;
const look = () => { try { mac = JSON.parse(fs.readFileSync(state, "utf8")); } catch { /* Being written. */ } return mac; };
const note = (what) => fs.appendFileSync(log, what + "\\n"), send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
note("start");
const sound = (from) => { let at = 0; const began = Date.now();
  setInterval(() => {
    const { level, gone } = look();
    if (gone) return send({ type: "ended" });
    for (; at + 1600 <= (Date.now() - began) * 16; at += 1600) { const pcm = Buffer.alloc(3200); for (let i = 0; i < 1600; i++) pcm.writeInt16LE(level, i * 2); send({ type: "sound", at, pcm: pcm.toString("base64") }); }
  }, 20); };
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const p = JSON.parse(line), m = look(), id = p.id, permitted = m.allowed;
  if (id <= last) process.exit(9); last = id;
  if (m.fault === "silent" && p.type !== "status") return;
  if (m.fault === "dead" && p.type !== "status") process.exit(1);
  if (m.fault === "noise" && p.type !== "status") return process.stdout.write("something else\\n");
  if (m.fault === "ungranted") send({ type: "sound", at: 0, pcm: "AAA=" });
  if (p.type === "status") return send({ type: "status", id, permitted });
  if (p.type === "ask") { note("ask"); fs.writeFileSync(state, JSON.stringify({ ...m, allowed: m.answer })); return send({ type: "asked", id, permitted: m.answer }); }
  const belongs = (name) => p.programs.some((one) => name === one || name.startsWith(one + "."));
  if (p.type === "look") return send({ type: "signs", id, permitted, awake: m.awake, known: m.known, using: m.known ? m.using.filter(belongs) : [], names: Object.fromEntries(p.programs.map((one) => [one, m.names[one] ?? one]).filter(([, name]) => name)) });
  if (p.type !== "listen") process.exit(9);
  note("listen " + p.programs.join(" "));
  send({ type: "listening", id, permitted, on: permitted });
  if (permitted) sound();
});
process.stdin.on("end", () => process.exit(0));
`);
  return {
    put,
    launch: (): CaptureChild => spawn(process.execPath, [file], { stdio: ["pipe", "pipe", "ignore"], env: { PATH: "/usr/bin:/bin" } }),
    log: () => readFileSync(log, "utf8").split("\n").filter(Boolean),
  };
}
