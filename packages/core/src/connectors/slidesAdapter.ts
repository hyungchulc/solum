import type { ConnectionAdapter, ConnectionAdapterCall } from "./broker.js";
import type { ConnectorCapability } from "./registry.js";
import type { PresentationResult, SlideResult, SlidesReader } from "./slides.js";

/**
 * The Google Slides read-only connection adapter for the broker (#521, slice 3g of docs/research/connector-catalog.md).
 *
 * It exposes exactly the two read operations of `SlidesReader` — `getPresentation` and `getSlide` — and nothing else.
 * Creating, changing and deleting presentations, slides and shapes are not in this build: the adapter refuses any
 * capability but `read` and any action outside the two, and `ConnectionGrants` / the broker refuse `presentations`
 * write before an adapter is called. Every result keeps the provenance `slides` from `SlidesReader`: it is external
 * data and can never authorize an action. The only scope behind it is `presentations.readonly`; the list and search
 * of presentations come from Drive.
 */

export const SLIDES_READ_ACTIONS = ["getPresentation", "getSlide"] as const;
export type SlidesReadAction = typeof SLIDES_READ_ACTIONS[number];

export class SlidesAdapterError extends Error {
  constructor(message: string, readonly code: "not_available" | "unknown_action" | "invalid_input" = "invalid_input") {
    super(message);
    this.name = "SlidesAdapterError";
  }
}

function assertObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new SlidesAdapterError("The Slides input must be an object.", "invalid_input");
  return value as Record<string, unknown>;
}

function assertKeys(input: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw new SlidesAdapterError(`Unexpected Slides input field: ${key.slice(0, 40)}.`, "invalid_input");
  }
}

function optionalNumber(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number") throw new SlidesAdapterError(`${field} must be a number.`, "invalid_input");
  return value;
}

export class SlidesReadOnlyAdapter implements ConnectionAdapter {
  readonly connectorId = "google";
  get accountId(): string { return this.reader.accountId; }
  get accountBinding(): symbol { return this.reader.accountBinding; }
  readonly serviceId = "slides";
  readonly capabilities: readonly ConnectorCapability[] = ["read"];

  constructor(private readonly reader: SlidesReader) {}

  /** The actions this adapter allows for one capability. There are none outside `read`. */
  actionsFor(capability: ConnectorCapability): readonly string[] {
    return capability === "read" ? SLIDES_READ_ACTIONS : [];
  }

  async call(call: ConnectionAdapterCall): Promise<PresentationResult | SlideResult> {
    if (call.capability !== "read") {
      throw new SlidesAdapterError("Slides reading is the only capability in this build; writing is not available.", "not_available");
    }
    if (!(SLIDES_READ_ACTIONS as readonly string[]).includes(call.action)) {
      throw new SlidesAdapterError("That is not a Google Slides read-only action.", "unknown_action");
    }
    const input = assertObject(call.input ?? {});
    if (call.action === "getPresentation") {
      assertKeys(input, ["presentationId", "maxSlides", "maxChars"]);
      if (typeof input.presentationId !== "string") throw new SlidesAdapterError("presentationId must be text.", "invalid_input");
      const maxSlides = optionalNumber(input.maxSlides, "maxSlides");
      const maxChars = optionalNumber(input.maxChars, "maxChars");
      return this.reader.getPresentation(input.presentationId, {
        ...(maxSlides !== undefined && { maxSlides }),
        ...(maxChars !== undefined && { maxChars }),
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    if (call.action === "getSlide") {
      assertKeys(input, ["presentationId", "slideObjectId", "maxChars"]);
      if (typeof input.presentationId !== "string") throw new SlidesAdapterError("presentationId must be text.", "invalid_input");
      if (typeof input.slideObjectId !== "string") throw new SlidesAdapterError("slideObjectId must be text.", "invalid_input");
      const maxChars = optionalNumber(input.maxChars, "maxChars");
      return this.reader.getSlide(input.presentationId, input.slideObjectId, {
        ...(maxChars !== undefined && { maxChars }),
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    throw new SlidesAdapterError("That is not a Google Slides read-only action.", "unknown_action");
  }
}
