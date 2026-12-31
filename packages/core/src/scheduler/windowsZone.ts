import { execFile } from "node:child_process";
import { win32 } from "node:path";
import { WINDOWS_ZONES } from "./windowsZones.js";

const KEY = "HKLM\\SYSTEM\\CurrentControlSet\\Control\\TimeZoneInformation";
const READ_MS = 5_000;

/** The zone that Windows is set to, by its own name for it. */
export interface WindowsZone {
  name: string;
  /** How far UTC is ahead of it without summer time, in minutes. */
  bias: number;
  /** False when the user has switched off that the clock follows summer time. */
  summer: boolean;
}

/** Windows' own tool, and never one of that name from the PATH. */
export function regPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const root = env.SystemRoot ?? env.windir;
  return root && win32.isAbsolute(root) ? win32.join(root, "System32", "reg.exe") : undefined;
}

/** Asks the registry, which takes a few hundredths of a second. Undefined when Windows does not say it. */
export function savedWindowsZone(reg = regPath()): Promise<WindowsZone | undefined> {
  return new Promise((resolve) => {
    if (!reg) return resolve(undefined);
    execFile(reg, ["query", KEY], { timeout: READ_MS, windowsHide: true }, (error, stdout) => resolve(error ? undefined : readZone(stdout)));
  });
}

/** What `reg query` says of the key. The names and kinds of the values are the same in every language of Windows. */
export function readZone(said: string): WindowsZone | undefined {
  const of = (value: string, kind: string) => new RegExp(`^[ \\t]+${value}[ \\t]+${kind}[ \\t]+(\\S.*?)\\s*$`, "m").exec(said)?.[1];
  const name = of("TimeZoneKeyName", "REG_SZ"), bias = Number(of("Bias", "REG_DWORD") ?? NaN);
  return name && Number.isInteger(bias) ? { name, bias: bias | 0, summer: !Number(of("DynamicDaylightTimeDisabled", "REG_DWORD") ?? 0) } : undefined;
}

/** How far a zone is ahead of UTC in the middle of winter and of summer, in minutes. Undefined for one that this Node does not know. */
function aheadOf(zone: string): number[] | undefined {
  try {
    const format = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" }), year = new Date().getUTCFullYear();
    return [0, 6].map((month) => {
      const [, sign, hours, minutes] = /GMT(?:([+-])(\d\d):(\d\d))?/.exec(format.format(Date.UTC(year, month, 1)))!;
      return hours ? Number(`${sign}1`) * (Number(hours) * 60 + Number(minutes)) : 0;
    });
  } catch {
    return undefined;
  }
}

/** The name that Node has for it. Undefined when nobody can say it for sure. */
export function zoneOf({ name, bias, summer }: WindowsZone): string | undefined {
  const zone = WINDOWS_ZONES.get(name), ahead = zone && aheadOf(zone);
  if (!ahead) return undefined;
  if (summer || ahead.every((minutes) => minutes === -bias)) return zone;
  // Such a clock stands still all year. There are names for that, but only for whole hours, and with the sign the other way round.
  const hours = bias / 60;
  return !Number.isInteger(hours) || hours > 12 || hours < -14 ? undefined : hours ? `Etc/GMT${hours > 0 ? "+" : ""}${hours}` : "Etc/UTC";
}

/**
 * Makes this program go by a zone. Node on Windows takes it from the variable at once and stays with it when that is gone again. It
 * must go, because the programs that Solum starts would get it too, and many on Windows read such a name as UTC.
 */
function take(zone: string): void {
  process.env.TZ = zone;
  delete process.env.TZ;
}

/**
 * Asks Windows for its zone each time that it is called, and takes the new one when it is another than the time before. Nothing changes
 * with the first answer, because Node has just asked by itself, nor for a zone that nobody can say for sure.
 */
export function windowsZoneFollower(read: () => Promise<WindowsZone | undefined> = savedWindowsZone, use = take): () => Promise<void> {
  let first: { said: string; zone: string } | undefined, now = "", asking: Promise<void> | undefined;
  return () => asking ??= read().then((found) => {
    if (!found) return;
    const said = JSON.stringify(found);
    if (!first) { first = { said, zone: Intl.DateTimeFormat().resolvedOptions().timeZone }; now = said; }
    // One that somebody has set stays, because it is a choice.
    if (said === now || process.env.TZ !== undefined) return;
    // Node knows its own first one better, because it also looks at the country.
    const zone = said === first.said ? first.zone : zoneOf(found);
    if (!zone) return;
    use(zone);
    now = said;
  }).catch(() => { /* It stays as it is, and is asked again. */ }).finally(() => { asking = undefined; });
}

/** Made when it is first needed, which is never on macOS and Linux. */
let askWindows: (() => Promise<void>) | undefined;

/**
 * Node looks up the zone of this computer once and keeps it, also when the computer has travelled or was set to another one since.
 * Taking the variable away, even one that is not there, makes it look again. One that is set stays, because it is a choice.
 * On Windows Node never looks again, so Solum asks Windows itself. Only there it takes a moment, and gives something to wait for.
 */
export function followTimeZone(platform: NodeJS.Platform = process.platform): Promise<void> | undefined {
  if (process.env.TZ !== undefined) return undefined;
  if (platform === "win32") return (askWindows ??= windowsZoneFollower())();
  delete process.env.TZ;
  return undefined;
}
