import { basename, isAbsolute, join } from "node:path";
import { openPlain, READ_NOW } from "../openPlain.js";
import { catalogIdentity, type CatalogIdentity } from "./catalogProcess.js";

export interface GrokIdentity extends CatalogIdentity {
  /** The login folder selected by a launcher, never the working home of a probe or chat. */
  profile?: string;
}

// A profile launcher replaces GROK_HOME, undoing the temporary home and bringing
// back the user's hooks. Only this complete forwarding form can be unwrapped
// without evaluating shell code or discarding other arguments or settings.
async function launcherProfile(file: string, home?: string): Promise<string | undefined> {
  const input = await openPlain(file, READ_NOW);
  try {
    const limit = 8192, buffer = Buffer.alloc(limit + 1);
    const { bytesRead } = await input.read(buffer, 0, buffer.length, 0);
    if (buffer[0] !== 35 || buffer[1] !== 33) return;
    const text = buffer.toString("utf8", 0, bytesRead);
    if (bytesRead > limit && /^#![^\n]*\b(?:ba|z|da|k)?sh\b/.test(text)) throw new Error("Cannot establish the program’s login folder.");
    if (!/\bGROK_(?:HOME|AUTH_PATH)=/.test(text)) return;
    const [shell, ...rest] = text.split(/\r?\n/);
    const lines = rest.map(line => line.trim()).filter(line => line && !line.startsWith("#"));
    const folder = /^export\s+GROK_HOME="\$HOME\/([a-zA-Z0-9._-]+)"$/.exec(lines[0] ?? "")?.[1];
    if (bytesRead > limit || shell !== "#!/bin/sh" || lines.length !== 2 || !folder || folder === "." || folder === ".."
      || lines[1] !== 'exec "$GROK_HOME/bin/${0##*/}" "$@"' || !home || !isAbsolute(home)) {
      throw new Error("Cannot isolate this program's login folder.");
    }
    return join(home, folder);
  } finally { await input.close(); }
}

/** Preserve the command name at launch. A single binary can serve several names. */
export async function grokIdentity(path: string, base: NodeJS.ProcessEnv = process.env): Promise<GrokIdentity | undefined> {
  try {
    const origin = await catalogIdentity(path);
    if (!origin) return;
    const profile = process.platform === "win32" ? undefined : await launcherProfile(origin.executable, base.HOME);
    if (!profile) return { key: origin.key, executable: path };
    const executable = join(profile, "bin", basename(path)), target = await catalogIdentity(executable);
    if (!target || target.executable === origin.executable || await launcherProfile(target.executable, base.HOME)) return;
    if ((await catalogIdentity(path))?.key !== origin.key) return;
    return { key: JSON.stringify([origin.key, target.key]), executable, profile };
  } catch { return; }
}
