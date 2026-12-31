/**
 * What this computer can do for the parts of Solum that need something of its system. Only this says it: solumd answers with its own
 * platform, and the app shows and hides by that answer instead of the name of a browser. A part that comes to another system is
 * switched on here. The app imports this file too, so nothing here may need Node at run time.
 */
export interface ComputerAbilities {
  system: "mac" | "windows" | "linux" | "other";
  /** Solum has a way to take what is on the screen. Captures of an import or a backup are shown everywhere. */
  capture: boolean;
  /** What is said can be written down on this computer. On a Mac the system does it. Elsewhere solumd says so once whisper.cpp and a model are there (#828). */
  speech: boolean;
  /** Notes, Contacts, Mail and the other apps of Apple. */
  appleApps: boolean;
  /** A small window can stay above the app that somebody uses. */
  smallWindows: boolean;
  /** A key can work while another app is in front. */
  globalKeys: boolean;
  /** The system itself can be told not to fall asleep for want of somebody at the keys, and still sleeps with a closed lid. */
  staysAwake: boolean;
}

/** Wayland lets no app see a key that another app gets, nor choose where its window is. So this wants to see X11 and does not guess it. */
const onX11 = ({ XDG_SESSION_TYPE: type, WAYLAND_DISPLAY: wayland, DISPLAY: x11 }: Record<string, string | undefined>) => type === "x11" || type !== "wayland" && !wayland && !!x11;

export function computerAbilities(platform: string, env: Record<string, string | undefined> = {}): ComputerAbilities {
  const mac = platform === "darwin", windows = platform === "win32", linux = platform === "linux", above = mac || windows || linux && onX11(env);
  return { system: mac ? "mac" : windows ? "windows" : linux ? "linux" : "other", capture: mac, speech: mac, appleApps: mac, smallWindows: above, globalKeys: above, staysAwake: mac };
}
