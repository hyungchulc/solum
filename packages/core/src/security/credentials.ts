import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { told } from "../texts.js";

const UNUSED_MS = 60 * 60 * 1000;

/**
 * Passwords and tokens for the services that the user connects, each in a file of its own that only this account can read. They
 * never go into the settings or the database, and no request answers with one. A name is used once and never gets another value,
 * so what one process saves or removes cannot touch what another one uses.
 */
export class Credentials {
  private readonly dir: string;

  /** Each folder has one owner, because `removeUnused` takes away what its caller does not know. */
  constructor(workspaceDir: string, folder = "credentials") {
    this.dir = join(workspaceDir, folder);
  }

  private path(name: string) {
    if (!/^[\w-]+$/.test(name)) throw new Error("Not a name for a password: " + name);
    return join(this.dir, name);
  }

  get(name: string): string | undefined {
    try {
      return readFileSync(this.path(name), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw told(Error, "The file with a saved password cannot be read.");
    }
  }

  /** Refuses where other accounts could read the file. */
  add(name: string, value: string) {
    const path = this.path(name);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const temporary = path + ".new";
    try {
      writeFileSync(temporary, "", { mode: 0o600, flag: "wx" });
      // Some drives refuse it, or accept it without effect. What counts is the mode that the file has then.
      try { chmodSync(temporary, 0o600); } catch { /* Checked below. */ }
      // Windows has no such modes.
      if (process.platform !== "win32" && statSync(temporary).mode & 0o077) {
        throw told(Error, "Solum saves no password here, because the drive of this workspace lets other accounts read it.");
      }
      writeFileSync(temporary, value);
      renameSync(temporary, path);
    } finally {
      rmSync(temporary, { force: true });
    }
  }

  delete(name: string) {
    rmSync(this.path(name), { force: true });
  }

  /** Removes what Solum left behind when it stopped in the middle of a change. A new file may still be about to be used. */
  removeUnused(used: string[]) {
    if (!existsSync(this.dir)) return;
    for (const name of readdirSync(this.dir)) {
      const age = Date.now() - (statSync(join(this.dir, name), { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (!used.includes(name) && age > UNUSED_MS) rmSync(join(this.dir, name), { force: true });
    }
  }
}
