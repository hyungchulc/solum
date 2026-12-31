import type { OneDb } from "../db/oneDb.js";
import { getSettings } from "../settings/settings.js";
import { placeholdersIn, readableName, redactOutbound, restoreOutbound, type OutboundKind, type OutboundReplacement } from "./outboundRedaction.js";

/** How many different values of each kind were taken out. */
export type HiddenCounts = Partial<Record<OutboundKind, number>>;

/** Only when something was taken out, or can be later on. It says nothing about the values. */
const ABOUT = `Personal data was taken out of this request. A text like [EMAIL_1] or [PERSON_2] stands for one real value that you do not see. Where that value belongs, write the text exactly as it is, with its brackets. Do not guess what it stands for, and do not ask for it.`;

/** It is in no text that the user has written, so what is on its two sides can be told apart again. */
const BETWEEN = "\u0000\u0000";

const looksLikeJson = (text: string) => /^\s*(?:```(?:json)?\s*)?[[{]/.test(text);

/**
 * Private mode for one request: takes personal data out of what goes to a model that does not run on this computer, and puts it back into what
 * comes from there. What stands for what is only in here, and is gone with the request.
 */
export class PrivateCover {
  private known: OutboundReplacement[] = [];
  private readonly avoid = new Set<string>();

  constructor(private readonly names: readonly string[]) {}

  hide(text: string): string {
    const { text: clean, replacements } = redactOutbound(text, { names: this.names, known: this.known, avoid: [...this.avoid] });
    for (const one of placeholdersIn(text)) this.avoid.add(one);
    this.known = replacements;
    return clean;
  }

  /** Both at once, so that a placeholder stands for the same value in each. With `more`, tools can bring personal data later. */
  hideRequest(system: string, prompt: string, more = false): { system: string; prompt: string } {
    const clean = this.hide(system + BETWEEN + prompt), at = clean.indexOf(BETWEEN);
    const rules = clean.slice(0, at);
    return { system: this.known.length || more ? `${rules}${rules && "\n\n"}${ABOUT}` : rules, prompt: clean.slice(at + BETWEEN.length) };
  }

  /** What a placeholder is in an answer. A name can have stood in the escapes of JSON, which nobody wants to read. */
  private get values(): OutboundReplacement[] {
    return this.known.map((one) => (one.kind === "person" ? { ...one, value: readableName(one.value) } : one));
  }

  show(text: string): string {
    // A value with a quote or a line break would break an answer that a program reads.
    return restoreOutbound(text, looksLikeJson(text) ? this.values.map((one) => ({ ...one, value: JSON.stringify(one.value).slice(1, -1) })) : this.values);
  }

  /** Of an answer that is still written. A placeholder that is cut in two at its end is not there yet, so nobody sees half of one. */
  showPart(text: string): string {
    return this.show(text.replace(/\[(?:[A-Z]{1,6}(?:_\d*)?)?$/, ""));
  }

  /** The same in every text of what a model wants a tool to do. */
  showIn(value: unknown): unknown {
    if (typeof value === "string") return restoreOutbound(value, this.values);
    if (Array.isArray(value)) return value.map((one) => this.showIn(one));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, this.showIn(one)]));
    return value;
  }

  get counts(): HiddenCounts {
    const counts: HiddenCounts = {};
    for (const { kind } of this.known) counts[kind] = (counts[kind] ?? 0) + 1;
    return counts;
  }
}

/** Private mode as it is set now. The settings are read each time, so a change counts from the next request on. */
export function privateMode(db: Pick<OneDb, "sqlite">): { on: boolean; localOnly: boolean; cover(): PrivateCover } {
  const { privateMode: on, privateLocalOnly, privateNames } = getSettings(db).privacy;
  return { on, localOnly: on && privateLocalOnly, cover: () => new PrivateCover(privateNames) };
}

/** What would go out instead of a text of the user. Nothing is sent or kept, and it does not matter whether private mode is on. */
export function tryPrivateMode(db: Pick<OneDb, "sqlite">, text: string): { text: string; counts: HiddenCounts } {
  const cover = privateMode(db).cover();
  return { text: cover.hide(text), counts: cover.counts };
}
