import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";
import { useAppleModel } from "./appleModel.js";

/** For tests. What the program of the Mac app does, with the same requests and answers. `does` is the body of a function that gets `say`, `system` and `prompt`. */
export class AppleStandIn {
  readonly dir = mkdtempSync(join(tmpdir(), "solum-apple-"));
  readonly path: string;
  ours = true;
  constructor() {
    this.path = runnable(join(this.dir, "helper"), `#!${process.execPath}
const fs = require("node:fs"), dir = ${JSON.stringify(this.dir)}, note = (line) => fs.appendFileSync(dir + "/log", JSON.stringify(line) + "\\n");
const say = (line) => fs.writeSync(1, JSON.stringify(line) + "\\n"), request = JSON.parse(fs.readFileSync(0, "utf8"));
note({ args: process.argv.slice(2), env: Object.keys(process.env).filter((name) => !name.startsWith("__")), request });
if (request[1] === "state") say(JSON.parse(fs.readFileSync(dir + "/state", "utf8")));
else new Function("say", "system", "prompt", "note", fs.readFileSync(dir + "/does", "utf8"))(say, request[2], request[3], note);
`);
    this.state({ state: "ready", window: 4096 });
    this.does(`say({ window: 4096, input: 120 }); say({ more: "Hel" }); say({ more: "lo" }); say({ done: true, output: 7 });`);
  }
  state(line: object): void { writeFileSync(join(this.dir, "state"), JSON.stringify(line)); this.use(); }
  does(body: string): void { writeFileSync(join(this.dir, "does"), body); }
  /** Also forgets the state that was seen last. */
  use(): void { useAppleModel({ path: this.path, current: () => this.ours }); }
  log(): { args?: string[]; env?: string[]; request?: string[]; [more: string]: unknown }[] {
    return existsSync(join(this.dir, "log")) ? readFileSync(join(this.dir, "log"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
  }
  /** Instructions and prompt of each question. */
  asked(): { system: string; prompt: string }[] { return this.log().flatMap(({ request }) => request?.[1] === "answer" ? [{ system: request[2]!, prompt: request[3]! }] : []); }
  end(): void { useAppleModel(undefined); rmSync(this.dir, { recursive: true, force: true, maxRetries: 10 }); }
}
