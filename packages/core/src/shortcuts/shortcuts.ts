// Shortcut strings use the vocabulary of global accelerators, such as "CommandOrControl+Shift+C".
// The desktop app imports this file too, so nothing here may need Node at run time.

const MODIFIERS: Record<string, string> = {
  commandorcontrol: "CommandOrControl", cmdorctrl: "CommandOrControl",
  command: "Command", cmd: "Command",
  control: "Control", ctrl: "Control",
  alt: "Alt", option: "Alt",
  shift: "Shift",
  super: "Super", meta: "Super", win: "Super",
};
const MODIFIER_ORDER = ["CommandOrControl", "Command", "Control", "Alt", "Shift", "Super"];

const NAMED_KEYS: Record<string, string> = {
  space: "Space", enter: "Enter", return: "Enter", tab: "Tab", escape: "Escape", esc: "Escape",
  backspace: "Backspace", delete: "Delete", insert: "Insert", home: "Home", end: "End",
  pageup: "PageUp", pagedown: "PageDown", up: "Up", down: "Down", left: "Left", right: "Right",
  backquote: "Backquote", comma: "Comma", period: "Period", slash: "Slash", backslash: "Backslash",
  minus: "Minus", equal: "Equal", bracketleft: "BracketLeft", bracketright: "BracketRight",
  semicolon: "Semicolon", quote: "Quote",
};

export interface ParsedShortcut {
  modifiers: string[];
  key: string;
}

/** Reads a key with or without others that are held down, such as "Shift+Left" inside a window of the app. */
function parseKeys(shortcut: string): ParsedShortcut | null {
  if (typeof shortcut !== "string") return null;
  const parts = shortcut.split("+").map((part) => part.trim());
  if (parts.some((part) => !part)) return null;
  const keyText = parts.pop()!.toLowerCase();
  const modifiers = new Set<string>();
  for (const part of parts) {
    const modifier = MODIFIERS[part.toLowerCase()];
    if (!modifier || modifiers.has(modifier)) return null;
    modifiers.add(modifier);
  }
  let key: string | undefined;
  if (/^[a-z]$/.test(keyText)) key = keyText.toUpperCase();
  else if (/^[0-9]$/.test(keyText)) key = keyText;
  else if (/^f([1-9]|1[0-9]|2[0-4])$/.test(keyText)) key = keyText.toUpperCase();
  else key = NAMED_KEYS[keyText];
  return key ? { modifiers: MODIFIER_ORDER.filter((modifier) => modifiers.has(modifier)), key } : null;
}

/** Reads a shortcut, or returns null when it is not one that a global shortcut can use. */
export function parseShortcut(shortcut: string): ParsedShortcut | null {
  const parsed = parseKeys(shortcut);
  // Shift alone would take over typing capital letters, so one of Command, Control, Alt or Super is needed.
  return parsed?.modifiers.some((modifier) => modifier !== "Shift") ? parsed : null;
}

export const isValidShortcut = (shortcut: string) => parseShortcut(shortcut) !== null;

/** One spelling for the same shortcut, or null when it is not valid. */
export function normalizeShortcut(shortcut: string): string | null {
  const parsed = parseShortcut(shortcut);
  return parsed ? [...parsed.modifiers, parsed.key].join("+") : null;
}

/** The modifier keys that are held down on one kind of computer, as KeyboardEvent names them. */
function heldKeys({ modifiers }: ParsedShortcut, mac: boolean): string {
  const keys = modifiers.map((modifier) => modifier === "CommandOrControl" ? (mac ? "meta" : "ctrl")
    : modifier === "Command" || modifier === "Super" ? "meta" : modifier === "Control" ? "ctrl" : modifier.toLowerCase());
  return [...new Set(keys)].sort().join("+");
}

/** Whether two shortcuts are the same keys on a Mac or on another computer, because settings can move from one to the other. */
export function shortcutsClash(a: string, b: string): boolean {
  const first = parseShortcut(a), second = parseShortcut(b);
  if (!first || !second || first.key !== second.key) return false;
  return [true, false].some((mac) => heldKeys(first, mac) === heldKeys(second, mac));
}

/** What the app itself listens to, and what people press all day while they write. */
const TAKEN = [
  ..."KP".split("").map((key) => `CommandOrControl+${key}`), "CommandOrControl+Comma", "Command+Alt+S", "Command+Alt+I",
  ..."ACVXZYSWQNTR".split("").map((key) => `CommandOrControl+${key}`), "CommandOrControl+Shift+Z", "CommandOrControl+Enter",
];
/** The sidebar and the inspector outside of a Mac. */
const TAKEN_ELSEWHERE = ["Control+Shift+S", "Control+Shift+I"];
/** For a shortcut that stays on the Mac where it was chosen. */
export const isTakenOnMac = (shortcut: string) => TAKEN.some((taken) => shortcutsClash(taken, shortcut));
export const isTakenShortcut = (shortcut: string) => isTakenOnMac(shortcut) || TAKEN_ELSEWHERE.some((taken) => shortcutsClash(taken, shortcut));

export type ShortcutKeyboardEvent = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"> & Partial<Pick<KeyboardEvent, "code" | "repeat" | "isComposing" | "getModifierState">>;

const CODE_KEYS: Record<string, string> = {
  Space: "Space", Enter: "Enter", Tab: "Tab", Escape: "Escape", Backspace: "Backspace", Delete: "Delete", Insert: "Insert",
  Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
  Backquote: "Backquote", Comma: "Comma", Period: "Period", Slash: "Slash", Backslash: "Backslash", Minus: "Minus", Equal: "Equal",
  BracketLeft: "BracketLeft", BracketRight: "BracketRight", Semicolon: "Semicolon", Quote: "Quote",
};

const keyOf = (code = ""): string | undefined => /^Key[A-Z]$/.test(code) ? code.slice(3) : /^Digit[0-9]$/.test(code) ? code.slice(5)
  : /^F([1-9]|1[0-9]|2[0-4])$/.test(code) ? code : CODE_KEYS[code];

/** The shortcut a key press stands for, from physical keys so that Option and other layouts record the same keys. */
export function shortcutFromEvent(event: ShortcutKeyboardEvent, mac: boolean): string | null {
  if (event.repeat || event.isComposing || event.getModifierState?.("AltGraph") || ["Meta", "Control", "Alt", "Shift", "AltGraph"].includes(event.key)) return null;
  const parts: string[] = [];
  if (event.metaKey) parts.push(mac ? "CommandOrControl" : "Super");
  if (event.ctrlKey) parts.push(mac ? "Control" : "CommandOrControl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  const key = keyOf(event.code);
  if (!key) return null;
  const shortcut = [...parts, key].join("+");
  return isValidShortcut(shortcut) ? shortcut : null;
}

/** Whether exactly the modifiers of the shortcut are held. AltGr arrives as Control and Alt, but it writes a letter. */
const holds = (event: ShortcutKeyboardEvent, parsed: ParsedShortcut, mac: boolean) => !event.getModifierState?.("AltGraph")
  && [event.altKey && "alt", event.ctrlKey && "ctrl", event.metaKey && "meta", event.shiftKey && "shift"].filter(Boolean).join("+") === heldKeys(parsed, mac);

/** Whether exactly these keys of this computer are pressed. A key that is held down stays the same press, so look at `repeat` too. */
export function matchesShortcut(event: ShortcutKeyboardEvent, shortcut: string, mac: boolean): boolean {
  const parsed = parseShortcut(shortcut);
  return !!parsed && !event.isComposing && keyOf(event.code) === parsed.key && holds(event, parsed, mac);
}

/**
 * Whether letting go of this key ends a shortcut that is held down. Any of its keys does: a Mac says nothing of a letter that is let go
 * of while Command is down, and only of Command.
 */
export function endsShortcut(event: Pick<ShortcutKeyboardEvent, "key" | "code">, shortcut: string, mac: boolean): boolean {
  const parsed = parseShortcut(shortcut), modifier = { Meta: "meta", Control: "ctrl", Alt: "alt", Shift: "shift" }[event.key];
  return !!parsed && (modifier ? heldKeys(parsed, mac).split("+").includes(modifier) : keyOf(event.code) === parsed.key);
}

/** The key as it is printed, where that is shorter than its name. */
const PRINTED: Record<string, string> = {
  Comma: ",", Period: ".", Slash: "/", Backslash: "\\", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Semicolon: ";", Quote: "'", Backquote: "`",
  Up: "↑", Down: "↓", Left: "←", Right: "→", Escape: "Esc",
};

/**
 * Whether a key of the app itself is pressed, such as "CommandOrControl+B" or "Enter". These are named by what is printed on the
 * key, so they are where people look for them on every layout. When the key writes nothing that is printed there, as with Hangul
 * or while Option is held, its place counts. Without a modifier in `keys` only Shift makes it another key, so ⌘Enter is an Enter.
 */
export function matchesKeys(event: ShortcutKeyboardEvent, keys: string, mac: boolean): boolean {
  if (event.isComposing) return false;
  // Written in another way on each layout, so only what it writes counts.
  if (keys === "?" || keys === "+") return event.key === keys && !event.metaKey && !event.ctrlKey && !event.altKey;
  const parsed = parseKeys(keys);
  if (!parsed) return false;
  const plain = parsed.modifiers.every((modifier) => modifier === "Shift");
  if (plain ? event.shiftKey !== parsed.modifiers.includes("Shift") : !holds(event, parsed, mac)) return false;
  const written = !event.altKey && /^[!-~]$/.test(event.key) ? event.key.toUpperCase() : undefined;
  return (written ? written === (PRINTED[parsed.key] ?? parsed.key) : (CODE_KEYS[event.key] ?? keyOf(event.code)) === parsed.key);
}

/** How the shortcut is written for people: ⌘⇧C on a Mac, Ctrl+Shift+C elsewhere. */
export function formatShortcut(shortcut: string, mac: boolean): string {
  const parsed = parseKeys(shortcut);
  if (!parsed) return shortcut;
  const labels: Record<string, [mac: string, other: string]> = {
    CommandOrControl: ["⌘", "Ctrl"], Command: ["⌘", "Win"], Control: ["⌃", "Ctrl"],
    Alt: ["⌥", "Alt"], Shift: ["⇧", "Shift"], Super: ["⌘", "Win"],
  };
  const names = parsed.modifiers.map((modifier) => labels[modifier]![mac ? 0 : 1]);
  return [...names, PRINTED[parsed.key] ?? parsed.key].join(mac ? "" : "+");
}

/** How a screen reader is told of it, as `aria-keyshortcuts` wants it: Meta+Alt+S on a Mac, Control+Shift+S elsewhere. */
export function ariaShortcut(shortcut: string, mac: boolean): string {
  const parsed = parseKeys(shortcut);
  if (!parsed) return shortcut;
  const names: Record<string, string> = { CommandOrControl: mac ? "Meta" : "Control", Command: "Meta", Super: "Meta" }, printed = PRINTED[parsed.key];
  const key = printed && /^[!-~]$/.test(printed) ? printed : /^(Up|Down|Left|Right)$/.test(parsed.key) ? "Arrow" + parsed.key : parsed.key;
  return [...parsed.modifiers.map((modifier) => names[modifier] ?? modifier), key].join("+");
}
