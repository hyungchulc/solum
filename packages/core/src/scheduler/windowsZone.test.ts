import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";
import { nextSlot } from "./cron.js";
import { readZone, regPath, savedWindowsZone, windowsZoneFollower, zoneOf, type WindowsZone } from "./windowsZone.js";
import { WINDOWS_ZONES } from "./windowsZones.js";

const zone = process.env.TZ, here = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
afterEach(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });

/** What `reg query` prints for the key. */
const said = (name: string, bias: string, off = "0x0") => ["", "HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\TimeZoneInformation", "    ActiveTimeBias    REG_DWORD    0xffffff88",
  `    Bias    REG_DWORD    ${bias}`, "    DaylightBias    REG_DWORD    0xffffffc4", "    DaylightName    REG_SZ    @tzres.dll,-321", "    StandardStart    REG_BINARY    00000A00050003000000000000000000",
  `    TimeZoneKeyName    REG_SZ    ${name}`, `    DynamicDaylightTimeDisabled    REG_DWORD    ${off}`, "", ""].join("\r\n");
const windows = (name: string, bias: number, summer = true): WindowsZone => ({ name, bias, summer });
const seoul = windows("Korea Standard Time", -540), berlin = windows("W. Europe Standard Time", -60), kiritimati = windows("Line Islands Standard Time", -840);

describe("the time zone of Windows", () => {
  it("is read from what its own tool says, with zones east of UTC as numbers below zero", () => {
    expect(readZone(said("W. Europe Standard Time", "0xffffffc4"))).toEqual(berlin);
    expect(readZone(said("Eastern Standard Time", "0x12c", "0x1"))).toEqual(windows("Eastern Standard Time", 300, false));
    for (const nothing of ["", "ERROR: The system was unable to find the specified registry key or value.", said("", "0x0"), said("UTC", "?")]) expect(readZone(nothing)).toBeUndefined();
  });

  it("is asked of a program that can also be missing or fail", async () => {
    const dir = mkdtempSync(join(tmpdir(), "solum-zone-"));
    const reg = (text: string, code = 0) => runnable(join(dir, "reg"), `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(text)}); process.exitCode = ${code};\n`);
    try {
      expect(await savedWindowsZone(reg(said("Korea Standard Time", "0xfffffde4")))).toEqual(seoul);
      expect(await savedWindowsZone(reg(said("Korea Standard Time", "0xfffffde4"), 1))).toBeUndefined();
      expect(await savedWindowsZone(join(dir, "none"))).toBeUndefined();
      expect(await savedWindowsZone("")).toBeUndefined();
    } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); }
    expect(regPath({})).toBeUndefined();
    expect(regPath({ SystemRoot: "C:\\Windows" })).toBe("C:\\Windows\\System32\\reg.exe");
  });

  it("has a name that Node knows, or none", () => {
    expect(WINDOWS_ZONES.size).toBeGreaterThan(130);
    for (const name of WINDOWS_ZONES.values()) expect(() => new Intl.DateTimeFormat("en", { timeZone: name }), name).not.toThrow();
    expect(zoneOf(seoul)).toBe("Asia/Seoul");
    expect(zoneOf(windows("Eastern Standard Time", 300))).toBe("America/New_York");
    for (const name of ["Base on Mars", "korea standard time", "constructor", ""]) expect(zoneOf(windows(name, 0))).toBeUndefined();
  });

  it("stands still all year when the user has switched summer time off", () => {
    expect(zoneOf(windows("Eastern Standard Time", 300, false))).toBe("Etc/GMT+5");
    expect(zoneOf(windows("W. Europe Standard Time", -60, false))).toBe("Etc/GMT-1");
    expect(zoneOf(windows("GMT Standard Time", 0, false))).toBe("Etc/UTC");
    // One without summer time keeps its name, and nobody has one for half an hour.
    expect(zoneOf({ ...seoul, summer: false })).toBe("Asia/Seoul");
    expect(zoneOf(windows("Newfoundland Standard Time", 210, false))).toBeUndefined();
  });
});

describe("following it", () => {
  const follower = () => {
    delete process.env.TZ;
    const windows = { now: seoul as WindowsZone | undefined }, use = vi.fn<(zone: string) => void>(), read = vi.fn(async () => windows.now);
    return { windows, use, read, ask: windowsZoneFollower(read, use) };
  };

  it("takes a new one once, and the first one again by the name that Node had for it", async () => {
    const { windows, use, ask } = follower(), before = here();
    await ask(); await ask();
    expect(use).not.toHaveBeenCalled();
    windows.now = berlin; await ask(); await ask();
    expect(use.mock.calls).toEqual([["Europe/Berlin"]]);
    windows.now = seoul; await ask();
    expect(use.mock.calls).toEqual([["Europe/Berlin"], [before]]);
  });

  it("stays as it was for a name that nobody knows, and when Windows says nothing", async () => {
    const { windows, use, read, ask } = follower();
    await ask();
    for (const now of [undefined, { name: "Base on Mars", bias: 0, summer: true }]) { windows.now = now; await ask(); }
    read.mockRejectedValueOnce(new Error("no")); await ask();
    windows.now = seoul; await ask();
    expect(use).not.toHaveBeenCalled();
    windows.now = berlin; await ask();
    expect(use).toHaveBeenCalledOnce();
  });

  it("leaves one that somebody has set, and asks only once at a time", async () => {
    const { windows, use, read, ask } = follower();
    await Promise.all([ask(), ask()]);
    expect(read).toHaveBeenCalledOnce();
    windows.now = berlin; process.env.TZ = "Asia/Kathmandu"; await ask();
    expect(use).not.toHaveBeenCalled();
    delete process.env.TZ; await ask();
    expect(use).toHaveBeenCalledOnce();
  });
});

describe.runIf(process.platform === "win32")("on Windows itself", () => {
  it("is what Windows says, and has the same clock as a Node that has just started", async () => {
    const found = await savedWindowsZone();
    expect(found?.name).toBe(execFileSync(join(process.env.SystemRoot!, "System32", "tzutil.exe"), ["/g"], { encoding: "utf8" }).trim().replace(/_dstoff$/, ""));
    const { TZ: _, ...env } = process.env, fresh = execFileSync(process.execPath, ["-p", "Intl.DateTimeFormat().resolvedOptions().timeZone"], { env, encoding: "utf8" }).trim();
    const at = new Date(), slots = (timeZone: string) => ["0 8 1 1 *", "0 8 1 7 *", "* * * * *"].map((schedule) => nextSlot(schedule, at, timeZone)!.toISOString());
    expect(slots(zoneOf(found!)!)).toEqual(slots(fresh));
  });

  it("gives a job the right time after it changed, and leaves no trace for the programs that Solum starts", async () => {
    delete process.env.TZ;
    const before = here(), away = before === "Pacific/Kiritimati" ? { zone: seoul, name: "Asia/Seoul" } : { zone: kiritimati, name: "Pacific/Kiritimati" };
    let now = berlin;
    const ask = windowsZoneFollower(async () => now), at8 = (timeZone?: string) => nextSlot("0 8 * * *", new Date("2030-01-10T00:00:00Z"), timeZone)!.toISOString();
    try {
      await ask();
      expect(at8()).toBe(at8(before));
      now = away.zone; await ask();
      expect([here(), at8(), new Date(2030, 0, 1).getTime()]).toEqual([away.name, at8(away.name), nextSlot("0 0 1 1 *", new Date("2029-12-20T00:00:00Z"), away.name)!.getTime()]);
      expect(process.env.TZ).toBeUndefined();
      expect(execFileSync(process.execPath, ["-p", "String(process.env.TZ)"], { encoding: "utf8" }).trim()).toBe("undefined");
    } finally { now = berlin; await ask(); }
    expect([here(), at8()]).toEqual([before, at8(before)]);
  });
});
