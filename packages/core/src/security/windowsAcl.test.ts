import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { systemTool } from "../processTree.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";
import { assessAnswer, lookAtRights, windowsRights, workspaceRights, worstRights } from "./windowsAcl.js";

const ME = "S-1-5-21-1-2-3-1001", SYSTEM = "S-1-5-18", ADMINS = "S-1-5-32-544", USERS = "S-1-5-32-545";
const ace = (sid: string, more = {}) => ({ type: 0, flags: 0, mask: 0x1f01ff, sid, ...more });
const file = (more = {}) => ({ folder: false, link: false, owner: ME, given: true, empty: false, aces: [ace(ME), ace(SYSTEM), ace(ADMINS)], ...more });
const rights = (...files: object[]) => assessAnswer(JSON.stringify({ user: ME, files }), files.length).map((one) => one.rights);

describe("what Windows says about files", () => {
  it("is private only when nobody but the user, the system and its administrators is named", () => {
    expect(rights(file(), file({ folder: true }), file({ aces: [ace(ME), ace(USERS)] }), file({ aces: [ace(ME), ace(USERS, { type: 1 })] }), file({ owner: USERS }))).toEqual(["private", "private", "shared", "private", "shared"]);
    // A right that .NET gives as a negative number, and a list that is not there, which lets everybody in.
    expect(rights(file({ aces: [ace(ME), ace(USERS, { mask: -2147483648 })] }), file({ given: false, aces: [] }), file({ empty: true, aces: [] }), file({ aces: [] }))).toEqual(["shared", "shared", "shared", "private"]);
  });

  it("is unknown when a link, another kind of rule or anything else leaves a doubt", () => {
    expect(rights(file({ link: true }), file({ link: undefined }), file({ aces: [ace(ME), ace(USERS, { type: 9 })] }), file({ aces: [ace("somebody")] }), file({ owner: "" }), {})).toEqual(Array(6).fill("unknown"));
    for (const answer of ["", "null", "[]", "{}", '{"files":[]}', JSON.stringify({ files: [file()] }), JSON.stringify({ user: ME, files: [file(), file()] })]) expect(assessAnswer(answer, 1).map((one) => one.rights), answer).toEqual(["unknown"]);
  });

  it("counts for several files together as its worst part", () => {
    const [mine, shared, unknown] = assessAnswer(JSON.stringify({ user: ME, files: [file(), file({ aces: [ace(USERS)] }), {}] }), 3) as [never, never, never];
    expect([[mine], [mine, unknown], [mine, unknown, shared], []].map(worstRights)).toEqual(["private", "unknown", "shared", "unknown"]);
  });

  it("is unknown where nobody can be asked", async () => {
    expect(worstRights(await windowsRights(["x"], join(tmpdir(), "no-such-powershell")))).toBe("unknown");
  });

  it("is asked once for a workspace, about the folder and the files that are there, and is then what the open database says", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "solum-acl-"))), workspace = join(dir, "workspace"), db = new OneDb({ workspaceDir: workspace });
    /** Stands for PowerShell. It says that the folder is private, and the last of the files is not. */
    const powershell = (open: boolean) => runnable(join(dir, "powershell"), `#!${process.execPath}
      let said = ""; process.stdin.on("data", (part) => { said += part; }).on("end", () => {
        const paths = JSON.parse(said), [mine, other] = ${JSON.stringify([file(), file({ aces: [ace(USERS)] })])};
        require("node:fs").appendFileSync(${JSON.stringify(join(dir, "asked"))}, said + "\\n");
        console.log(JSON.stringify({ user: ${JSON.stringify(ME)}, files: paths.map((_, at) => ${open} && at === paths.length - 1 ? other : mine) }));
      });`);
    try {
      expect(await workspaceRights(workspace, powershell(true))).toEqual({ folder: "private", database: "shared" });
      expect(readFileSync(join(dir, "asked"), "utf8").trim().split("\n").map((line) => JSON.parse(line))).toEqual([[workspace, ...["", "-wal", "-shm"].map((end) => join(workspace, `solum.db${end}`))]]);
      for (const [open, rights] of [[true, "shared"], [false, "private"]] as const) { await lookAtRights(db, powershell(open)); expect(db.rights).toBe(rights); }
      // No file, or nobody to ask.
      expect(await workspaceRights(join(dir, "nothing"), powershell(false))).toEqual({ folder: "private", database: "unknown" });
      await lookAtRights(db, join(dir, "no-such-powershell")); expect(db.rights).toBe("unknown");
    } finally { db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); }
  });
});

// On the Windows of CI, with made-up files in a folder of their own. `icacls` only sets what the test needs.
describe.runIf(process.platform === "win32")("real files on Windows", () => {
  let dir: string;
  const icacls = (...args: string[]) => execFileSync(systemTool("icacls.exe")!, args, { stdio: "ignore", windowsHide: true });
  /** For the user, the system and its administrators alone, and for what will be in it too. */
  const closed = (path: string) => icacls(path, "/inheritance:r", "/grant:r", `${process.env.USERNAME}:(OI)(CI)F`, `*${SYSTEM}:(OI)(CI)F`, `*${ADMINS}:(OI)(CI)F`);
  beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), "solum-acl-민수-"))); closed(dir); });
  afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  it("finds a workspace and its database private in a private folder, and says when the folder or one file is open to others", async () => {
    const workspace = join(dir, "workspace"), db = new OneDb({ workspaceDir: workspace }), all = ["solum.db", "solum.db-wal", "solum.db-shm"].map((name) => join(workspace, name));
    try {
      expect((await windowsRights([workspace, ...all])).map((one) => one.rights)).toEqual(["private", "private", "private", "private"]);
      icacls(all[0]!, "/grant", `*${USERS}:R`);
      expect((await windowsRights([workspace, ...all])).map((one) => one.rights)).toEqual(["private", "shared", "private", "private"]);
      expect(await workspaceRights(workspace)).toEqual({ folder: "private", database: "shared" });
    } finally { db.close(); }
    const open = join(dir, "open"); mkdirSync(open); icacls(open, "/grant", "*S-1-1-0:(OI)(CI)R"); writeFileSync(join(open, "a.txt"), "");
    expect(await windowsRights([open, join(open, "a.txt")])).toMatchObject([{ rights: "shared", untrustedInheritableGrant: true }, { rights: "shared" }]);
  }, 60_000);

  it("knows nothing about a link and a file that is not there, and changes nothing", async () => {
    writeFileSync(join(dir, "a.txt"), ""); symlinkSync(dir, join(dir, "link"), "junction");
    const before = execFileSync(systemTool("icacls.exe")!, [join(dir, "a.txt")], { encoding: "utf8" });
    expect((await windowsRights([join(dir, "link"), join(dir, "nothing"), join(dir, "a.txt")])).map((one) => one.rights)).toEqual(["unknown", "unknown", "private"]);
    expect(execFileSync(systemTool("icacls.exe")!, [join(dir, "a.txt")], { encoding: "utf8" })).toBe(before);
  }, 60_000);
});
