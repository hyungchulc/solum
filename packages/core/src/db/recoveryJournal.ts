import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

/** The durable journal beside the workspace database. */
export const RECOVERY_JOURNAL_FILE = ".recovery-journal.json";
const MAX_JOURNAL_BYTES = 64 * 1024;
export const exactRecoveryJournal = (fingerprint: string): boolean => /^sha256:[0-9a-f]{64}$/.test(fingerprint);

/** A bounded, regular-file snapshot, not a link, directory or generic error marker. Unknown markers are never consent. */
export function recoveryJournalFingerprint(workspaceDir: string): string {
  const path = join(workspaceDir, RECOVERY_JOURNAL_FILE);
  let fd: number | undefined;
  try {
    const named = lstatSync(path);
    if (!named.isFile() || named.isSymbolicLink()) return "not-a-file";
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const first = fstatSync(fd);
    if (!first.isFile() || first.dev !== named.dev || first.ino !== named.ino || first.size > MAX_JOURNAL_BYTES) return "unreadable";
    const bytes = Buffer.alloc(MAX_JOURNAL_BYTES + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, length);
      if (!count) break;
      length += count;
    }
    const after = fstatSync(fd), latest = lstatSync(path);
    if (!latest.isFile() || latest.isSymbolicLink() || latest.dev !== first.dev || latest.ino !== first.ino ||
      length > MAX_JOURNAL_BYTES || length !== first.size || after.size !== first.size ||
      after.mtimeMs !== first.mtimeMs || after.ctimeMs !== first.ctimeMs ||
      latest.size !== after.size || latest.mtimeMs !== after.mtimeMs || latest.ctimeMs !== after.ctimeMs) return "unreadable";
    return `sha256:${createHash("sha256").update(bytes.subarray(0, length)).digest("hex")}`;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "unreadable";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
