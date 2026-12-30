import { closeSync, constants, lstatSync, openSync, readFileSync, writeSync, type BigIntStats } from "node:fs";
import { createHash } from "node:crypto";

/** A drive can keep times in steps of two seconds. A file that changed that recently could change again without its time telling it. */
const SETTLED_NS = 3_000_000_000n;
/** What is lost when a start is cut off: so many files, or so much time. */
const BATCH = 200, BATCH_MS = 1000;

/** What a file is, as far as the disk tells it without reading it. */
const stand = ({ size, mtimeNs, ctimeNs, ino }: BigIntStats) => [size, mtimeNs, ctimeNs, ino].join(" ");

/**
 * Which files of the prepared copy of a backup were read and found right, so that the start that puts it in place need not read
 * all of them again, and one that was cut off goes on where it was (#726). A file counts as checked only while its size, its two
 * times and its number on the disk are what they were when it was read, and only with the hash that the manifest asks for. A program
 * can set the time of a file back, but not the time of that change (`ctime`). Each line is sealed with the name of this one copy and
 * the digest of its manifest, so one of another restore, or half of one, counts for nothing. When anything is in doubt, the file is
 * read again. It takes nothing on trust that `state.json` beside it, which names the digest, does not take on trust as well.
 */
export class CheckedFiles {
  private readonly known = new Map<string, string>();
  private waiting: string[] = [];
  private wrote = performance.now();

  constructor(private readonly file: string, private readonly copy: string, private readonly digest: string) {
    let text = "";
    // None yet, or one that cannot be read: everything is read again.
    try { text = readFileSync(file, "utf8"); } catch { return; }
    for (const line of text.split("\n")) {
      try {
        const [seal, what, sha256, as] = JSON.parse(line) as string[];
        if (seal === this.seal(what!, sha256!, as!)) this.known.set(what!, `${sha256} ${as}`);
      } catch { /* Half a line, or none of ours. */ }
    }
  }

  private seal(what: string, sha256: string, as: string): string {
    return createHash("sha256").update(JSON.stringify([this.copy, this.digest, what, sha256, as])).digest("hex");
  }

  has(what: string, sha256: string, now: BigIntStats): boolean {
    return now.isFile() && this.known.get(what) === `${sha256} ${stand(now)}`;
  }

  /** `before` is how the file was when the check began, and `since` that moment. */
  add(what: string, sha256: string, path: string, before: BigIntStats, since: number): void {
    const as = stand(before), latest = BigInt(since) * 1_000_000n - SETTLED_NS;
    if (!before.isFile() || before.mtimeNs > latest || before.ctimeNs > latest || stand(lstatSync(path, { bigint: true })) !== as) return;
    this.waiting.push(JSON.stringify([this.seal(what, sha256, as), what, sha256, as]));
    if (this.waiting.length >= BATCH || performance.now() - this.wrote >= BATCH_MS) this.write();
  }

  /** Without it the next start only takes longer. So nothing fails here, and nothing waits for the disk. */
  write(): void {
    if (!this.waiting.length) return;
    try {
      const fd = openSync(this.file, constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0), 0o600);
      // The line before can be half of one.
      try { writeSync(fd, `\n${this.waiting.join("\n")}\n`); } finally { closeSync(fd); }
    } catch { /* See above. */ }
    this.waiting = [];
    this.wrote = performance.now();
  }
}
