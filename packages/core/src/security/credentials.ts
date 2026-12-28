import { randomUUID } from "node:crypto";
import { chmodSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Passwords and tokens for the services that the user connects, in a file that only this account can read. They never go
 * into the settings or the database, and no request answers with one.
 */
export class Credentials {
  private readonly file: string;

  constructor(workspaceDir: string) {
    this.file = join(workspaceDir, "credentials.json");
  }

  private all(): Record<string, string> {
    try {
      return JSON.parse(readFileSync(this.file, "utf8")) as Record<string, string>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw new Error("The file with the saved passwords cannot be read.");
    }
  }

  get(name: string): string | undefined {
    const all = this.all();
    return Object.hasOwn(all, name) ? all[name] : undefined;
  }

  /** Refuses where other accounts could read the file. */
  set(name: string, value: string) {
    this.save({ ...this.all(), [name]: value });
  }

  delete(name: string) {
    const { [name]: gone, ...others } = this.all();
    if (gone !== undefined) this.save(others);
  }

  private save(all: Record<string, string>) {
    const temporary = `${this.file}.${randomUUID()}`;
    try {
      writeFileSync(temporary, "{}", { mode: 0o600, flag: "wx" });
      // Some drives refuse it, or accept it without effect. What counts is the mode that the file has then.
      try { chmodSync(temporary, 0o600); } catch { /* Checked below. */ }
      // Windows has no such modes.
      if (process.platform !== "win32" && statSync(temporary).mode & 0o077) {
        throw new Error("Solum saves no password here, because the drive of this workspace lets other accounts read it.");
      }
      writeFileSync(temporary, JSON.stringify(all));
      renameSync(temporary, this.file);
    } finally {
      rmSync(temporary, { force: true });
    }
  }
}
