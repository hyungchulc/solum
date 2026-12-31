import { describe, expect, it } from "vitest";
import { computerAbilities } from "./computer.js";

describe("what a computer can do", () => {
  it("is everything on a Mac, and no part that only a Mac has elsewhere", () => {
    expect(computerAbilities("darwin")).toEqual({ system: "mac", capture: true, speech: true, appleApps: true, smallWindows: true, globalKeys: true, staysAwake: true });
    expect(computerAbilities("win32")).toEqual({ system: "windows", capture: false, speech: false, appleApps: false, smallWindows: true, globalKeys: true, staysAwake: false });
    expect(computerAbilities("freebsd", { DISPLAY: ":0" })).toEqual({ system: "other", capture: false, speech: false, appleApps: false, smallWindows: false, globalKeys: false, staysAwake: false });
  });
  it("has a key for every app on Linux only where X11 is seen", () => {
    for (const [env, there] of [
      [{ XDG_SESSION_TYPE: "x11", DISPLAY: ":0" }, true], [{ DISPLAY: ":0" }, true],
      // Programs for X11 run beside Wayland, so DISPLAY is there too.
      [{ XDG_SESSION_TYPE: "wayland", WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":0" }, false], [{ WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":0" }, false], [{ XDG_SESSION_TYPE: "wayland", DISPLAY: ":0" }, false],
      // Started without a screen, such as by the system, it cannot know.
      [{}, false], [{ XDG_SESSION_TYPE: "tty" }, false],
    ] as const) {
      const { system, globalKeys, smallWindows } = computerAbilities("linux", env);
      expect([system, globalKeys, smallWindows], JSON.stringify(env)).toEqual(["linux", there, there]);
    }
  });
});
