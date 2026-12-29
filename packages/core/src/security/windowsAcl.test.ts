import { describe, expect, it } from "vitest";
import {
  ADMINISTRATORS_SID, currentUserSid, grantPrivateWindowsAcl, inspectWindowsAcl, OWNER_RIGHTS_SID,
  parseIcaclsSidOutput, SYSTEM_SID, type AclRun,
} from "./windowsAcl.js";

const USER_SID = "S-1-5-21-1111111111-2222222222-3333333333-1001";
const OTHER_USER_SID = "S-1-5-21-1111111111-2222222222-3333333333-2002";
const USERS_SID = "S-1-5-32-545";
const EVERYONE_SID = "S-1-1-0";
const ROOT = "D:\\Windows";
const TARGET = "C:\\Users\\me\\.solum";

interface FakeAce { sid: string; flags: string }

/** A fake icacls and whoami that keeps one folder's access list, so a grant can be inspected afterwards. */
function fakeWindows(initial: readonly FakeAce[], options: { userSid?: string; failWhoami?: boolean; failIcacls?: boolean; ignoreGrant?: boolean } = {}) {
  const aces = [...initial];
  const calls: { program: string; args: string[] }[] = [];
  const run: AclRun = (program, args) => {
    calls.push({ program, args });
    if (program.endsWith("whoami.exe")) {
      return options.failWhoami
        ? { status: 1, stdout: "", stderr: "denied" }
        : { status: 0, stdout: `"PC\\user","${options.userSid ?? USER_SID}"\r\n`, stderr: "" };
    }
    if (!program.endsWith("icacls.exe")) return { status: 1, stdout: "", stderr: "unexpected program" };
    if (options.failIcacls) return { status: 1, stdout: "", stderr: "failed" };
    const target = args[0]!;
    if (args.includes("/sid")) return { status: 0, stdout: `${target} ${aces.map((ace) => `*${ace.sid}:${ace.flags}`).join("\n    ")}\n`, stderr: "" };
    if (args.includes("/inheritance:r")) {
      for (let i = aces.length - 1; i >= 0; i--) if (aces[i]!.flags.includes("(I)")) aces.splice(i, 1);
      return { status: 0, stdout: "", stderr: "" };
    }
    if (args.includes("/remove")) {
      const sids = args.slice(args.indexOf("/remove") + 1).filter((arg) => arg.startsWith("*")).map((arg) => arg.slice(1).toUpperCase());
      for (let i = aces.length - 1; i >= 0; i--) if (sids.includes(aces[i]!.sid.toUpperCase())) aces.splice(i, 1);
      return { status: 0, stdout: "", stderr: "" };
    }
    if (args.includes("/grant:r")) {
      if (options.ignoreGrant) return { status: 0, stdout: "", stderr: "" };
      for (let i = 0; i < args.length; i++) if (args[i] === "/grant:r") {
        const [rawSid, flags] = args[i + 1]!.split(":");
        const sid = rawSid!.replace(/^\*/, "").toUpperCase();
        for (let j = aces.length - 1; j >= 0; j--) if (aces[j]!.sid === sid) aces.splice(j, 1);
        aces.push({ sid, flags: flags! });
      }
      return { status: 0, stdout: "", stderr: "" };
    }
    return { status: 1, stdout: "", stderr: "unexpected arguments" };
  };
  return { run, calls, aces };
}

const privateAces: FakeAce[] = [
  { sid: USER_SID, flags: "(OI)(CI)(F)" },
  { sid: SYSTEM_SID, flags: "(OI)(CI)(F)" },
  { sid: ADMINISTRATORS_SID, flags: "(OI)(CI)(F)" },
  { sid: OWNER_RIGHTS_SID, flags: "(OI)(CI)(F)" },
];

describe("icacls /sid output", () => {
  it("reads SID entries with their inheritance flags and leaves the integrity label out", () => {
    const output = [
      `${TARGET} *S-1-5-18:(OI)(CI)(F)`,
      "          *S-1-5-32-544:(OI)(CI)(F)",
      "          *S-1-5-21-1-2-3-1001:(I)(OI)(CI)(RX)",
      "          *S-1-16-12288:(OI)(NP)(IO)",
    ].join("\n");
    expect(parseIcaclsSidOutput(output)).toEqual([
      { sid: SYSTEM_SID, flags: "(OI)(CI)(F)" },
      { sid: ADMINISTRATORS_SID, flags: "(OI)(CI)(F)" },
      { sid: "S-1-5-21-1-2-3-1001", flags: "(I)(OI)(CI)(RX)" },
    ]);
    expect(parseIcaclsSidOutput("No mapping between account names and security IDs was done.")).toEqual([]);
  });
});

describe("Windows access lists", () => {
  it("reads the list through the fixed icacls path with /sid and compares against the SID of whoami", () => {
    const fake = fakeWindows(privateAces);
    expect(inspectWindowsAcl(TARGET, { platform: "win32", run: fake.run, systemRoot: ROOT })).toBe("private");
    expect(fake.calls).toEqual([
      { program: "D:\\Windows\\System32\\icacls.exe", args: [TARGET, "/sid"] },
      { program: "D:\\Windows\\System32\\whoami.exe", args: ["/user", "/fo", "csv", "/nh"] },
    ]);
  });

  it("does not ask whoami when the SID of the current account is given", () => {
    const fake = fakeWindows(privateAces);
    expect(inspectWindowsAcl(TARGET, { platform: "win32", run: fake.run, systemRoot: ROOT, userSid: USER_SID })).toBe("private");
    expect(fake.calls.map(({ program }) => program)).toEqual(["D:\\Windows\\System32\\icacls.exe"]);
  });

  it("counts inherited entries of the current account, SYSTEM, Administrators and OWNER RIGHTS as private", () => {
    const fake = fakeWindows([
      { sid: USER_SID, flags: "(I)(OI)(CI)(F)" },
      { sid: SYSTEM_SID, flags: "(I)(OI)(CI)(F)" },
      { sid: ADMINISTRATORS_SID, flags: "(I)(OI)(CI)(F)" },
    ]);
    expect(inspectWindowsAcl(TARGET, { platform: "win32", run: fake.run, systemRoot: ROOT, userSid: USER_SID })).toBe("private");
  });

  it("calls a list shared when Users or Everyone is allowed", () => {
    for (const entry of [{ sid: USERS_SID, flags: "(I)(OI)(CI)(RX)" }, { sid: EVERYONE_SID, flags: "(R)" }]) {
      const fake = fakeWindows([...privateAces, entry]);
      expect(inspectWindowsAcl(TARGET, { platform: "win32", run: fake.run, systemRoot: ROOT, userSid: USER_SID }), entry.sid).toBe("shared");
    }
  });

  it("ignores deny entries when deciding who is allowed", () => {
    const fake = fakeWindows([...privateAces, { sid: EVERYONE_SID, flags: "(DENY)(F)" }]);
    expect(inspectWindowsAcl(TARGET, { platform: "win32", run: fake.run, systemRoot: ROOT, userSid: USER_SID })).toBe("private");
  });

  it("answers unknown when icacls fails, prints no entry, or the current account SID cannot be read", () => {
    expect(inspectWindowsAcl(TARGET, { platform: "win32", run: fakeWindows(privateAces, { failIcacls: true }).run, systemRoot: ROOT, userSid: USER_SID })).toBe("unknown");
    expect(inspectWindowsAcl(TARGET, { platform: "win32", run: fakeWindows([]).run, systemRoot: ROOT, userSid: USER_SID })).toBe("unknown");
    const noWhoami = fakeWindows([{ sid: SYSTEM_SID, flags: "(OI)(CI)(F)" }, { sid: USER_SID, flags: "(OI)(CI)(F)" }], { failWhoami: true });
    expect(inspectWindowsAcl(TARGET, { platform: "win32", run: noWhoami.run, systemRoot: ROOT })).toBe("unknown");
  });

  it("leaves other systems alone", () => {
    const fake = fakeWindows(privateAces);
    expect(inspectWindowsAcl(TARGET, { platform: "linux", run: fake.run })).toBe("unknown");
    expect(grantPrivateWindowsAcl(TARGET, { platform: "darwin", run: fake.run })).toBe(true);
    expect(fake.calls).toEqual([]);
  });

  it("reads the current account SID from whoami /user, and nothing elsewhere or when whoami fails", () => {
    expect(currentUserSid({ platform: "win32", run: fakeWindows([]).run, systemRoot: ROOT })).toBe(USER_SID);
    expect(currentUserSid({ platform: "win32", run: fakeWindows([], { failWhoami: true }).run, systemRoot: ROOT })).toBeUndefined();
    expect(currentUserSid({ platform: "linux", run: fakeWindows([]).run })).toBeUndefined();
  });
});

describe("granting a private Windows folder", () => {
  it("removes inheritance and other accounts, grants only the user, SYSTEM and Administrators, and verifies the result", () => {
    const fake = fakeWindows([
      { sid: USERS_SID, flags: "(I)(OI)(CI)(RX)" },
      { sid: OTHER_USER_SID, flags: "(OI)(CI)(RX)" },
      { sid: USER_SID, flags: "(OI)(CI)(F)" },
    ]);
    expect(grantPrivateWindowsAcl(TARGET, { platform: "win32", run: fake.run, systemRoot: ROOT, userSid: USER_SID })).toBe(true);
    expect(fake.aces.map(({ sid }) => sid).sort()).toEqual([ADMINISTRATORS_SID, SYSTEM_SID, USER_SID].sort());
    expect(fake.aces.every(({ flags }) => flags === "(OI)(CI)F")).toBe(true);
    const icaclsCalls = fake.calls.filter(({ program }) => program.endsWith("icacls.exe")).map(({ args }) => args);
    expect(icaclsCalls).toEqual([
      [TARGET, "/inheritance:r", "/Q"],
      [TARGET, "/sid"],
      [TARGET, "/remove", `*${OTHER_USER_SID}`, "/Q"],
      [TARGET, "/grant:r", `*${SYSTEM_SID}:(OI)(CI)F`, "/grant:r", `*${ADMINISTRATORS_SID}:(OI)(CI)F`, "/grant:r", `*${USER_SID}:(OI)(CI)F`, "/Q"],
      [TARGET, "/sid"],
    ]);
    expect(fake.calls.filter(({ program }) => program.endsWith("whoami.exe"))).toHaveLength(0);
  });

  it("fails closed when icacls refuses, when the result is not private, or when the current SID is unknown", () => {
    expect(grantPrivateWindowsAcl(TARGET, { platform: "win32", run: fakeWindows(privateAces, { failIcacls: true }).run, systemRoot: ROOT, userSid: USER_SID })).toBe(false);
    const ignored = fakeWindows([{ sid: USERS_SID, flags: "(I)(OI)(CI)(RX)" }], { ignoreGrant: true });
    expect(grantPrivateWindowsAcl(TARGET, { platform: "win32", run: ignored.run, systemRoot: ROOT, userSid: USER_SID })).toBe(false);
    const noWhoami = fakeWindows(privateAces, { failWhoami: true });
    expect(grantPrivateWindowsAcl(TARGET, { platform: "win32", run: noWhoami.run, systemRoot: ROOT })).toBe(false);
    expect(noWhoami.calls.filter(({ program }) => program.endsWith("icacls.exe"))).toEqual([]);
  });
});
