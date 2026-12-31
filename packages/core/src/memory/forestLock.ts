import { existsSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { findExecutable } from "../models/providers.js";
import { startProgram } from "../startProgram.js";
import { told } from "../texts.js";
import { ForestError, type ForestRunner } from "./agentForest.js";

/** What the forest itself does to take its lock, because Node has no `flock`. It ends with its input, so also when Solum does. */
const HOLD = `
import fcntl, json, os, secrets, socket, sys, time
from datetime import datetime, timezone
fd = os.open(sys.argv[1], os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
until = time.monotonic() + float(sys.argv[2])
while True:
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        break
    except BlockingIOError:
        if time.monotonic() > until:
            print("busy", flush=True)
            sys.exit()
        time.sleep(0.05)
os.ftruncate(fd, 0)
os.write(fd, (json.dumps({"host": socket.gethostname(), "label": "Solum", "pid": os.getpid(), "since": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "token": secrets.token_hex(16)}, sort_keys=True) + "\\n").encode())
os.fsync(fd)
print("held", flush=True)
sys.stdin.read()
`;

/** The Python that `forest` runs with, by its own first lines. That one is there when `forest` works. */
async function pythons(): Promise<string[]> {
  const forest = await findExecutable("forest"), head = forest ? readFileSync(forest).subarray(0, 1000).toString("latin1") : "";
  // An installer writes the second form when the path is long or has a space.
  const own = /^#!(\/\S*python[\d.]*)\s*$/m.exec(head)?.[1] ?? /^'''exec' "?(\/[^"\n]*?python[\d.]*)"? /m.exec(head)?.[1];
  return [...(own ? [own] : []), "python3"];
}

const busy = () => told(ForestError, "Something else is writing into the forest right now. Try again later.");

function hold(python: string, file: string, seconds: number): Promise<(() => Promise<void>) | "busy" | undefined> {
  return new Promise<(() => Promise<void>) | "busy" | undefined>((done) => {
    const child = startProgram(python, ["-I", "-c", HOLD, file, String(seconds)], { stdio: ["pipe", "pipe", "ignore"] });
    let said = "";
    const gone = new Promise<void>((over) => child.once("close", () => over()));
    child.on("error", () => done(undefined));
    child.stdin.on("error", () => {});
    child.stdout.on("data", (part) => {
      said += part;
      if (said.startsWith("held")) done(() => { child.stdin.end(); return gone; });
      else if (said.startsWith("busy")) done("busy");
    });
    child.once("close", () => done(undefined));
    // Windows throws at once when the file is no program.
  }).catch(() => undefined);
}

/**
 * Takes the one lock that every command of the forest takes before it writes. What a stopped command has left unfinished is rolled
 * back first, by the forest. The function that comes back lets go of it. An agent that writes pages with an editor of its own holds
 * no lock, so this alone does not keep it out.
 */
export async function lockForest(real: string, run: ForestRunner, { seconds = 20 } = {}): Promise<() => Promise<void>> {
  const locks = join(real, ".forest", "locks");
  for (let once = 0; once < 2; once++) {
    await run(["recover", "--json", `--root=${real}`]);
    await mkdir(locks, { recursive: true, mode: 0o700 });
    let held: Awaited<ReturnType<typeof hold>>;
    for (const python of await pythons()) if ((held = await hold(python, join(locks, "writer.lock"), seconds))) break;
    if (held === "busy") throw busy();
    if (!held) throw told(ForestError, "Solum could not take the lock of the forest, because it did not find the Python that forest runs with.");
    // A command that was stopped right between the two.
    if (!existsSync(join(real, ".forest", "journal", "commit.json"))) return held;
    await held();
  }
  throw busy();
}
