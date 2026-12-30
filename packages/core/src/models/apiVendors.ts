/**
 * The companies whose official API Solum can ask with a key of the user's own. That is apart from their programs on this computer
 * (`claude`, `codex` ...): other ids, other bills. Both ends read this file, so nothing here may need Node.
 */
export const API_VENDORS = {
  "openai-api": { name: "OpenAI API", keys: "https://platform.openai.com/api-keys" },
  "anthropic-api": { name: "Anthropic API", keys: "https://platform.claude.com/settings/keys" },
  "xai-api": { name: "xAI API", keys: "https://console.x.ai/team/default/api-keys" },
  "gemini-api": { name: "Gemini API", keys: "https://aistudio.google.com/apikey" },
} as const;

export type ApiVendorId = keyof typeof API_VENDORS;
export const API_VENDOR_IDS = Object.keys(API_VENDORS) as ApiVendorId[];
export const isApiVendor = (id: string): id is ApiVendorId => Object.hasOwn(API_VENDORS, id);

/** What the user agrees to with each key. The app shows it in the user's language. */
export const API_BILLING_TEXT = "I know that {name} bills me for each use of this key at its own prices, apart from any subscription that I have there.";
/** The version of these words. A yes is for exactly what was shown, so new words get a new version and need a new yes. */
export const API_BILLING_TERMS = "2026-12-30";

/** What a company calls a model. Those with more in it, such as a path, are not offered. */
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,149}$/;

/** "openai-api/<its own name of the model>". A key alone says nothing about the model, so the company by itself is none. */
export function apiChoice(id: string): { vendor: ApiVendorId; model: string } | undefined {
  const at = id.indexOf("/"), vendor = id.slice(0, at), model = id.slice(at + 1);
  return at > 0 && isApiVendor(vendor) && MODEL.test(model) ? { vendor, model } : undefined;
}

/** One model as the company lists it for this key. */
export interface ApiModel {
  id: string;
  name?: string;
  /** Only the levels that the company has said this model takes. Missing for one without, or where it does not say. */
  efforts?: ("low" | "medium" | "high" | "xhigh" | "max")[];
  /** The longest answer that it can write, where the request has to name one. */
  maxTokens?: number;
}

/** What the settings show of one company. Never the key or a part of it. */
export interface ApiKeyInfo {
  vendor: ApiVendorId;
  /** There is a key, and the user has agreed to the bill as it is described now. */
  ready: boolean;
  /** There is one, but the words about the bill have changed since. */
  hasKey: boolean;
  savedAt?: string;
  /** When the list was read last. Missing until the user has checked this key. */
  checkedAt?: string;
  /** All that the company lists for this key and that writes text. */
  models: ApiModel[];
  /** Those that the user wants to have in Solum. One that the company lists no more stays here until the user takes it out. */
  chosen: string[];
}
