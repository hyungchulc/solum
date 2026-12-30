import type { AccentPreference, AccentPreset } from "../types.js";

export const ACCENT_PRESETS = ["blue", "purple", "pink", "orange", "green", "graphite"] as const satisfies readonly AccentPreset[];

/** The stored value is a color, not arbitrary CSS or a CSS variable. */
export function isCustomAccent(value: unknown): value is `#${string}` {
  return typeof value === "string" && value.length === 7 && /^#[0-9a-f]{6}$/i.test(value);
}

export function normalizeAccent(value: unknown): AccentPreference | undefined {
  if (isCustomAccent(value)) return value.toUpperCase() as `#${string}`;
  if (ACCENT_PRESETS.includes(value as AccentPreset)) return value as AccentPreset;
  return undefined;
}
