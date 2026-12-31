import { closeSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openPlain, openPlainSync, READ, READ_NOW } from "./openPlain.js";

/** What somebody does with the folder right before or right after the file is opened. */
const meanwhile = vi.hoisted(() => ({ before: () => {}, after: () => {} }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, openSync: (...args: Parameters<typeof fs.openSync>) => { meanwhile.before(); const file = fs.openSync(...args); meanwhile.after(); return file; } };
});
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, open: async (...args: Parameters<typeof fs.open>) => { meanwhile.before(); const file = await fs.open(...args); meanwhile.after(); return file; } };
});

let dir: string, mine: string, secret: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-open-")); mine = join(dir, "mine.txt"); secret = join(dir, "secret.txt");
  writeFileSync(mine, "mine"); writeFileSync(secret, "secret");
});
const nothing = () => { meanwhile.before = meanwhile.after = () => {}; };
afterEach(() => { nothing(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;
/** Undefined for the way of this system, and 0 for the one of Windows, which works everywhere. */
const SYSTEMS = [["this system", undefined], ["Windows", 0]] as const;
const WAYS = [
  ["openPlain", async (path: string, flag?: number) => { const file = await openPlain(path, READ, flag); try { return await file.readFile("utf8"); } finally { await file.close(); } }],
  ["openPlainSync", async (path: string, flag?: number) => { const file = openPlainSync(path, READ, flag); try { return readFileSync(file, "utf8"); } finally { closeSync(file); } }],
] as const;

/** Only with a right of its own on Windows, which a user usually does not have. */
function link(target: string, path: string): string | undefined {
  try { symlinkSync(target, path); return undefined; } catch (error) { if (process.platform === "win32" && codeOf(error) === "EPERM") return "This account may not make links to files."; throw error; }
}

describe.each(WAYS)("%s", (_, read) => {
  describe.each(SYSTEMS)("in the way of %s", (_, flag) => {
    it("reads a plain file, and says as usual when there is none", async () => {
      expect(await read(mine, flag)).toBe("mine");
      expect(await read(join(dir, "none"), flag).catch(codeOf)).toBe("ENOENT");
    });

    it("refuses a link to a file, also one that leads nowhere", async (context) => {
      const why = link(secret, join(dir, "link"));
      if (why) return context.skip(why);
      link(join(dir, "none"), join(dir, "nowhere"));
      for (const name of ["link", "nowhere"]) expect(await read(join(dir, name), flag).catch(codeOf)).toBe("ELOOP");
    });

    // Everybody may make a junction on Windows. The other systems make a plain link of it.
    it("refuses a junction", async () => {
      mkdirSync(join(dir, "folder")); symlinkSync(join(dir, "folder"), join(dir, "junction"), "junction");
      expect(await read(join(dir, "junction"), flag).catch(codeOf)).toBe("ELOOP");
    });
  });

  it("refuses a folder where the system does not see to links", async () => {
    mkdirSync(join(dir, "folder"));
    expect(await read(join(dir, "folder"), 0).catch(codeOf)).toBe("EISDIR");
  });

  it("refuses another file that came between the looking and the opening, and one that came after it", async () => {
    const swap = () => { renameSync(mine, join(dir, "aside")); renameSync(secret, mine); };
    const back = () => { renameSync(mine, secret); renameSync(join(dir, "aside"), mine); };
    meanwhile.before = swap;
    expect(await read(mine, 0).catch(codeOf)).toBe("ELOOP");
    nothing(); back();
    // It was there only while the file was opened.
    meanwhile.before = swap; meanwhile.after = back;
    expect(await read(mine, 0).catch(codeOf)).toBe("ELOOP");
    nothing();
    expect(await read(mine, 0)).toBe("mine");
    meanwhile.after = swap;
    expect(await read(mine, 0).catch(codeOf)).toBe("ELOOP");
  });

  it("refuses a link that came between the looking and the opening", async (context) => {
    const why = link(secret, join(dir, "link"));
    if (why) return context.skip(why);
    meanwhile.before = () => { nothing(); rmSync(mine); renameSync(join(dir, "link"), mine); };
    expect(await read(mine, 0).catch(codeOf)).toBe("ELOOP");
  });
});

it("waits for no pipe with the name of the file, where a system has them", () => {
  expect(READ_NOW & READ).toBe(READ);
  if (process.platform !== "win32") expect(READ_NOW).not.toBe(READ);
});
