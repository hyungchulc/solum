import type { AssistantIcon } from "../types.js";

export const ASSISTANT_ICONS = ["solum", "sparkles", "orbit", "leaf", "star", "bot", "moon", "rabbit", "cat", "dog", "panda", "bird", "turtle", "snail", "squirrel", "fish", "paw", "flower", "heart", "cloud"] as const satisfies readonly AssistantIcon[];
export const DEFAULT_ASSISTANT_ICON: AssistantIcon = "solum";
export const ASSISTANT_NAME_LIMIT = 40;

/** Cosmetic, local text only; no control/bidi formatting, multiline or unbounded names. */
export function normalizeAssistantName(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 160 || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)) return undefined;
  const name = value.normalize("NFC").trim();
  return [...name].length <= ASSISTANT_NAME_LIMIT ? name : undefined;
}

export function normalizeAssistantIcon(value: unknown): AssistantIcon {
  return ASSISTANT_ICONS.includes(value as AssistantIcon) ? value as AssistantIcon : DEFAULT_ASSISTANT_ICON;
}

export function assistantIdentity(value: {assistantName?:unknown;assistantIcon?:unknown} = {}) {
  return {assistantName:normalizeAssistantName(value.assistantName) ?? "",assistantIcon:normalizeAssistantIcon(value.assistantIcon)};
}
