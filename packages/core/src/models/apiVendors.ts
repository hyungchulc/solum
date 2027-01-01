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

const SLOT = /^([a-z-]+)(@[0-9a-f]{8})?$/;
/**
 * The company of a key: "openai-api" is the first one there, and "openai-api@1a2b3c4d" one that was added beside it. The first keeps
 * the plain name, so nothing changes for somebody with one key.
 */
export function vendorOf(slot: string): ApiVendorId | undefined {
  const vendor = SLOT.exec(slot)?.[1];
  return vendor && isApiVendor(vendor) ? vendor : undefined;
}

/** "openai-api/<its own name of the model>", or with a key that was added "openai-api@1a2b3c4d/<...>". A key alone says nothing about the model, so it is none by itself. */
export function apiChoice(id: string): { vendor: ApiVendorId; slot: string; model: string } | undefined {
  const at = id.indexOf("/"), slot = id.slice(0, at), model = id.slice(at + 1), vendor = at > 0 ? vendorOf(slot) : undefined;
  return vendor && MODEL.test(model) ? { vendor, slot, model } : undefined;
}
/** The same model whichever key asks for it. */
export const withoutKey = (id: string): string => { const found = apiChoice(id); return found ? `${found.vendor}/${found.model}` : id; };

export const API_KEY_NAME_MAX = 40;
/** The company, with the name that the user gave to a key that was added: "OpenAI API (Work)". */
export const apiKeyLabel = ({ vendor, name }: { vendor: ApiVendorId; name?: string }): string => name === undefined ? API_VENDORS[vendor].name : `${API_VENDORS[vendor].name} (${name})`;

/** One model as the company lists it for this key. */
export interface ApiModel {
  id: string;
  name?: string;
  /** Only the levels that the company has said this model takes. Missing for one without, or where it does not say. */
  efforts?: ("low" | "medium" | "high" | "xhigh" | "max")[];
  /** The longest answer that it can write, where the request has to name one. */
  maxTokens?: number;
  /** True only when the company's own list of this key's models says the model takes an image (#520). Missing means the list did not say, so it is not given a picture. */
  seesPictures?: true;
}

/** What the settings show of one key, or of a company without one. Never the key or a part of it. */
export interface ApiKeyInfo {
  vendor: ApiVendorId;
  /** What the key goes by, see `vendorOf`. */
  slot: string;
  /** The user's name for it. Only one that was added beside the first has one. */
  name?: string;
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
