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

/** Reads a shortcut, or returns null when it is not one that a global shortcut can use. */
export function parseShortcut(shortcut: string): ParsedShortcut | null {
  if (typeof shortcut !== "string") return null;
  const parts = shortcut.split("+").map((part) => part.trim());
  if (parts.length < 2 || parts.some((part) => !part)) return null;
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
  // Shift alone would take over typing capital letters, so one of Command, Control, Alt or Super is needed.
  if (!key || ![...modifiers].some((modifier) => modifier !== "Shift")) return null;
  return { modifiers: MODIFIER_ORDER.filter((modifier) => modifiers.has(modifier)), key };
}

export const isValidShortcut = (shortcut: string) => parseShortcut(shortcut) !== null;

/** One spelling for the same shortcut, or null when it is not valid. */
export function normalizeShortcut(shortcut: string): string | null {
  const parsed = parseShortcut(shortcut);
  return parsed ? [...parsed.modifiers, parsed.key].join("+") : null;
}

/**
 * Whether two shortcuts press the same keys. CommandOrControl is Command on macOS and Control elsewhere,
 * so it counts as the same as either of them.
 */
export function shortcutsClash(a: string, b: string): boolean {
  const first = parseShortcut(a), second = parseShortcut(b);
  if (!first || !second || first.key !== second.key) return false;
  const expand = (modifiers: string[], command: boolean) =>
    new Set(modifiers.map((modifier) => modifier === "CommandOrControl" ? (command ? "Command" : "Control") : modifier));
  return [true, false].some((command) => {
    const left = expand(first.modifiers, command), right = expand(second.modifiers, command);
    return left.size === right.size && [...left].every((modifier) => right.has(modifier));
  });
}

type ShortcutKeyboardEvent = Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "repeat" | "isComposing">;

const CODE_KEYS: Record<string, string> = {
  Space: "Space", Enter: "Enter", Tab: "Tab", Escape: "Escape", Backspace: "Backspace", Delete: "Delete", Insert: "Insert",
  Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
  Backquote: "Backquote", Comma: "Comma", Period: "Period", Slash: "Slash", Backslash: "Backslash", Minus: "Minus", Equal: "Equal",
  BracketLeft: "BracketLeft", BracketRight: "BracketRight", Semicolon: "Semicolon", Quote: "Quote",
};

/** The shortcut a key press stands for, from physical keys so that Option and other layouts record the same keys. */
export function shortcutFromEvent(event: ShortcutKeyboardEvent, mac: boolean): string | null {
  if (event.repeat || event.isComposing || ["Meta", "Control", "Alt", "Shift", "AltGraph"].includes(event.key)) return null;
  const parts: string[] = [];
  if (event.metaKey) parts.push(mac ? "CommandOrControl" : "Super");
  if (event.ctrlKey) parts.push(mac ? "Control" : "CommandOrControl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  const code = event.code || "";
  const key = /^Key[A-Z]$/.test(code) ? code.slice(3) : /^Digit[0-9]$/.test(code) ? code.slice(5)
    : /^F([1-9]|1[0-9]|2[0-4])$/.test(code) ? code : CODE_KEYS[code];
  if (!key) return null;
  const shortcut = [...parts, key].join("+");
  return isValidShortcut(shortcut) ? shortcut : null;
}

/** Whether a key press in the app is this shortcut. */
export function matchesShortcut(event: ShortcutKeyboardEvent, shortcut: string, mac: boolean): boolean {
  // KeyboardEvent keeps its fields on the prototype, so they are copied one by one.
  const pressed = shortcutFromEvent({
    key: event.key, code: event.code, metaKey: event.metaKey, ctrlKey: event.ctrlKey, altKey: event.altKey,
    shiftKey: event.shiftKey, repeat: false, isComposing: event.isComposing,
  }, mac);
  return pressed !== null && shortcutsClash(pressed, shortcut);
}

/** How the shortcut is written for people: ⌘⇧C on a Mac, Ctrl+Shift+C elsewhere. */
export function formatShortcut(shortcut: string, mac: boolean): string {
  const parsed = parseShortcut(shortcut);
  if (!parsed) return shortcut;
  const labels: Record<string, [mac: string, other: string]> = {
    CommandOrControl: ["⌘", "Ctrl"], Command: ["⌘", "Win"], Control: ["⌃", "Ctrl"],
    Alt: ["⌥", "Alt"], Shift: ["⇧", "Shift"], Super: ["⌘", "Win"],
  };
  const names = parsed.modifiers.map((modifier) => labels[modifier]![mac ? 0 : 1]);
  return mac ? [...names, parsed.key].join("") : [...names, parsed.key].join("+");
}
