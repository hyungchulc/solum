import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

/** How the app answers, when it does not do so with what it has. */
export interface FakeEnd {
  /** An error number of macOS for the first word to the app. */
  error?: number;
  /** It ends as osascript does when the script cannot catch the error. */
  dies?: string;
  /** It never answers. */
  hangs?: boolean;
  /** It answers with this many characters. */
  floods?: number;
}

/**
 * A made-up osascript. It takes the arguments of the real one, runs the very script that Solum gives it, and answers for one app from a
 * file. Every word to the app goes into another file, so a test sees what was asked and that nothing was written. It says how the script
 * behaves with these answers, and nothing about the real app.
 */
export function fakeProgram<T extends FakeEnd>(dir: string, app: "Notes" | "Contacts" | "Mail", world: T, body: string) {
  const data = join(dir, `${app}.json`), log = join(dir, `${app}.log`);
  writeFileSync(log, "");
  const set = (next: T) => writeFileSync(data, JSON.stringify(next));
  set(world);
  const program = runnable(join(dir, `osascript-${app}`), `#!${process.execPath}
const fs = require("node:fs"), vm = require("node:vm")
const [flag, language, how, script, ...more] = process.argv.slice(2)
if (flag !== "-l" || language !== "JavaScript" || how !== "-e" || more.length) process.exit(64)
const world = JSON.parse(fs.readFileSync(${JSON.stringify(data)}, "utf8")), { error, dies, hangs, floods } = world
const input = fs.readFileSync(0)
fs.appendFileSync(${JSON.stringify(log)}, "run " + process.pid + " " + Object.keys(process.env).sort().join(",") + "\\n")
if (dies) { process.stderr.write(dies + "\\n"); process.exit(1) }
if (hangs) { setInterval(() => {}, 1000) }
else if (floods) process.stdout.write("x".repeat(floods))
else {
  const failed = number => Object.assign(new Error("Error."), { errorNumber: number })
  const word = name => { fs.appendFileSync(${JSON.stringify(log)}, name + "\\n"); if (error) throw failed(error) }
  // Something that is not there: every question to it, or to what would be in it, fails.
  const nothing = name => new Proxy(() => {}, { get: (_, key) => nothing(name + "." + String(key)), apply: () => { word(name); throw failed(-1728) } })
  // A list of things in the app: called it gives each, and a property of it gives that of each.
  const many = (name, items, one, properties) => new Proxy(() => { word(name); return items().map(one) }, {
    get(_, key) {
      if (key === "byId") return id => { const item = items().find(item => item.id === id); return item ? one(item) : nothing(name) }
      if (key === "at") return i => { const item = items()[i]; return item ? one(item) : nothing(name) }
      if (key === "length") { word(name + ".length"); return items().length }
      if (!(key in properties)) throw new Error("No such word: " + String(key))
      return () => { word(name + "." + key); return items().map(properties[key]) }
    },
  })
  const single = (name, item, properties, lists) => new Proxy({}, {
    get(_, key) {
      if (key in lists) return lists[key]
      if (!(key in properties)) throw new Error("No such word: " + String(key))
      return () => { word(name + "." + key); return properties[key](item) }
    },
  })
  const Application = name => {
    if (name !== ${JSON.stringify(app)}) throw new Error("Another app: " + name)
${body}
  }
  const ObjC = { import() {}, unwrap: value => value }
  const $ = { NSUTF8StringEncoding: 4, NSFileHandle: { fileHandleWithStandardInput: { readDataToEndOfFile: input } }, NSString: { alloc: { initWithDataEncoding: data => data.toString("utf8") } } }
  const run = vm.runInNewContext(script + "\\nrun", { Application, ObjC, $, Date })
  process.stdout.write(run([]) + "\\n")
}
`);
  return { program, log, set };
}
