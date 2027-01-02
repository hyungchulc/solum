import { describe, expect, it } from "vitest";
import { ariaShortcut, endsShortcut, formatShortcut, isValidShortcut, matchesKeys, matchesShortcut } from "./shortcuts.js";

const press = (more: object) => ({ key: "", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...more });

describe("the keys of the app itself", () => {
  it("go by what is written on the key, and by its place when nothing of that is written", () => {
    const command = (more: object) => press({ metaKey: true, ...more });
    expect(matchesKeys(command({ key: "k", code: "KeyK" }), "CommandOrControl+K", true)).toBe(true);
    // Hangul writes a letter that is on no key of the shortcut.
    expect(matchesKeys(command({ key: "ㅏ", code: "KeyK" }), "CommandOrControl+K", true)).toBe(true);
    // On Dvorak, the key at the place of K writes T, and ⌘T is something else.
    expect(matchesKeys(command({ key: "t", code: "KeyK" }), "CommandOrControl+K", true)).toBe(false);
    expect(matchesKeys(command({ key: "k", code: "KeyV" }), "CommandOrControl+K", true)).toBe(true);
    // Option changes what a key writes.
    expect(matchesKeys(command({ key: "ß", code: "KeyS", altKey: true }), "Command+Alt+S", true)).toBe(true);
    expect(matchesKeys(command({ key: "," }), "Command+Comma", true)).toBe(true);
    expect(matchesKeys(command({ key: "w", code: "Comma" }), "Command+Comma", true)).toBe(false);
  });

  it("need exactly the modifiers that they name, on this kind of computer", () => {
    for (const held of [{}, { ctrlKey: true }, { metaKey: true, shiftKey: true }, { metaKey: true, altKey: true }, { metaKey: true, ctrlKey: true }]) {
      expect(matchesKeys(press({ key: "k", code: "KeyK", ...held }), "CommandOrControl+K", true), JSON.stringify(held)).toBe(false);
    }
    expect(matchesKeys(press({ key: "k", ctrlKey: true }), "CommandOrControl+K", false)).toBe(true);
    expect(matchesKeys(press({ key: "k", ctrlKey: true, isComposing: true }), "CommandOrControl+K", false)).toBe(false);
  });

  it("are held no longer once any of them is let go of, because a Mac says nothing of a letter under Command", () => {
    const ends = (key: string, code: string, shortcut: string, mac: boolean) => endsShortcut({ key, code }, shortcut, mac);
    for (const [key, code] of [["Meta", "MetaLeft"], ["Meta", "MetaRight"], ["d", "KeyD"], ["ㅇ", "KeyD"]] as const) expect(ends(key, code, "CommandOrControl+D", true), key).toBe(true);
    for (const [key, code] of [["Control", "ControlLeft"], ["Shift", "ShiftLeft"], ["f", "KeyF"]] as const) expect(ends(key, code, "CommandOrControl+D", true), key).toBe(false);
    expect([ends("Control", "ControlLeft", "CommandOrControl+D", false), ends("Meta", "MetaLeft", "CommandOrControl+D", false)]).toEqual([true, false]);
    expect([ends("Shift", "ShiftLeft", "Control+Shift+Space", true), ends(" ", "Space", "Control+Shift+Space", true), ends("d", "KeyD", "no shortcut", true)]).toEqual([true, true, false]);
  });

  it("without a modifier only tell Shift apart", () => {
    expect(matchesKeys(press({ key: "Enter" }), "Enter", true)).toBe(true);
    expect(matchesKeys(press({ key: "Enter", metaKey: true }), "Enter", true)).toBe(true);
    expect(matchesKeys(press({ key: "Enter", shiftKey: true }), "Enter", true)).toBe(false);
    expect(matchesKeys(press({ key: "ArrowLeft", shiftKey: true }), "Shift+Left", true)).toBe(true);
    expect(matchesKeys(press({ key: "ArrowLeft" }), "Shift+Left", true)).toBe(false);
    expect(matchesKeys(press({ key: "Enter", isComposing: true }), "Enter", true)).toBe(false);
  });

  it("know a question mark and a plus wherever they are", () => {
    expect(matchesKeys(press({ key: "?", code: "Slash", shiftKey: true }), "?", true)).toBe(true);
    expect(matchesKeys(press({ key: "?", code: "Minus", shiftKey: true }), "?", false)).toBe(true);
    expect(matchesKeys(press({ key: "/", code: "Slash" }), "?", true)).toBe(false);
    expect(matchesKeys(press({ key: "?", metaKey: true, shiftKey: true }), "?", true)).toBe(false);
    expect(matchesKeys(press({ key: "+", code: "Equal", shiftKey: true }), "+", true)).toBe(true);
    expect(matchesKeys(press({ key: "+", code: "BracketRight" }), "+", false)).toBe(true);
    expect(matchesKeys(press({ key: "=", code: "Equal" }), "+", true)).toBe(false);
    expect(matchesKeys(press({ key: "+", metaKey: true }), "+", true)).toBe(false);
  });

  it("are written as they are printed", () => {
    for (const [keys, mac, other] of [["Command+Comma", "⌘,", "Win+,"], ["CommandOrControl+Alt+Slash", "⌘⌥/", "Ctrl+Alt+/"], ["Shift+Left", "⇧←", "Shift+←"], ["Escape", "Esc", "Esc"], ["?", "?", "?"], ["+", "+", "+"]]) {
      expect([formatShortcut(keys!, true), formatShortcut(keys!, false)]).toEqual([mac, other]);
    }
  });

  it("are told to a screen reader by the names it knows", () => {
    for (const [keys, mac, other] of [["CommandOrControl+Comma", "Meta+,", "Control+,"], ["Command+Alt+S", "Meta+Alt+S", "Meta+Alt+S"], ["Control+Shift+I", "Control+Shift+I", "Control+Shift+I"], ["Shift+Left", "Shift+ArrowLeft", "Shift+ArrowLeft"], ["Escape", "Escape", "Escape"]]) {
      expect([ariaShortcut(keys!, true), ariaShortcut(keys!, false)]).toEqual([mac, other]);
    }
  });

  it("are no shortcut that the user can choose without a modifier", () => {
    for (const keys of ["Enter", "Shift+Left", "?", "K", ""]) {
      expect(isValidShortcut(keys), keys).toBe(false);
      expect(matchesShortcut({ ...press({ key: "k", code: "KeyK" }) }, keys, true), keys).toBe(false);
    }
  });
});
