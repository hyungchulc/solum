import type { GrokCompatibility } from "../types.js";
import type { SolumText } from "../texts.js";

/** The shared status texts of a Grok program, each with its own name (#941). */
export const GROK_COMPATIBILITY_NOTES = {
  unchecked: "{name} is installed, but its required safety controls have not been checked. Check compatibility before choosing it.",
  compatible: "{name} is installed, and its required safety controls are checked. It can answer questions.",
  incompatible: "{name} is installed, but this version is missing a required safety control. Solum will not send requests to it.",
  unknown: "{name} is installed, but its safety controls could not be verified. Check compatibility again before choosing it.",
} as const satisfies Record<GrokCompatibility, string>;

/** A version that lacks one property, naming what it cannot do and what helps (#941). */
export const GROK_MISSING_TEXT = "This version of {name} cannot {missing}. Update it, then check again.";

/** The words of one compatibility outcome for one program. */
export function grokCompatibilityText(name: string, compatibility: GrokCompatibility, missing?: string): SolumText {
  if (compatibility === "incompatible" && missing) return { key: GROK_MISSING_TEXT, params: { name, missing } };
  return { key: GROK_COMPATIBILITY_NOTES[compatibility], params: { name } };
}
