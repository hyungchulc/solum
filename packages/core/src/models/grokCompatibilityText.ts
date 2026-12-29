import type { GrokCompatibility } from "../types.js";

/** Shared provider status and rejection text, keyed by actual compatibility outcomes. */
export const GROK_COMPATIBILITY_NOTES = {
  unchecked:"Grok is installed, but its required safety controls have not been checked. Check compatibility before choosing it.",
  compatible:"Grok advertises the required safety options, but Solum has not verified an isolated account profile. Local Grok requests remain unavailable.",
  incompatible:"Grok is installed, but this version lacks required safety controls. Solum will not send requests to it.",
  unknown:"Grok is installed, but its safety controls could not be verified. Check compatibility again before choosing it.",
} as const satisfies Record<GrokCompatibility,string>;
