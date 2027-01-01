// The desktop app imports this file too, so nothing here may need Node at run time.

/** Apple's model that is part of macOS. See appleModel.ts. */
export const APPLE_MODEL = "apple-intelligence";

/** Of Ollama or of Apple: it needs no account and has no limit. One of Ollama can still run on its servers, which only `placeOf` knows. */
export const needsNoAccount = (id: string): boolean => id === APPLE_MODEL || id === "ollama" || id.startsWith("ollama/");
